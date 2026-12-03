import { expect, test } from "bun:test"
import type { Gray } from "../src/pixels.ts"
import { grayFromPng } from "../src/pixels.ts"
import type { Token } from "../src/device/iphone/pinyin.ts"
import { iconAt, openFromSpotlight, spotlightApps, spotlightField, type Look, type SpotlightPhone } from "../src/device/iphone/spotlight.ts"
import fixtures from "./fixtures/spotlight.json"

// Selected Spotlight labels and icon pixels (iOS 26.7, Chinese). Documents and keyboard tokens are synthetic.
// OCR rows are [text, left, top, right, bottom] in fractions of the 720 x 1560 image.
type Name = keyof typeof fixtures
const screen = (typed: Name): Token[] =>
  (fixtures[typed] as [string, number, number, number, number][]).map(([text, left, top, right, bottom]) => ({ text, left, top, right, bottom }))
const pictures = new Map<Name, Gray>()
for (const typed of Object.keys(fixtures) as Name[]) {
  const file = `${import.meta.dir}/fixtures/spotlight/${typed.toLowerCase().replace(", ", "-").replace(/ /g, "-")}.jpg`
  pictures.set(typed, grayFromPng(await new Bun.Image(await Bun.file(file).bytes()).png().bytes()))
}
const picture = (typed: Name) => pictures.get(typed)!
const apps = (typed: Name, app: string, tokens = screen(typed)) => spotlightApps(tokens, picture(typed), app)

test("an app shown among the top hits is found under its name, and tapped on its icon above the name", () => {
  expect(apps("Settings", "设置")).toEqual({ field: true, apps: ["设置"], spot: [173, 164] })
  expect(apps("Maps", "地图").spot).toEqual([169, 164])
  expect(apps("Maps", "Google Maps").spot).toEqual([390, 165])
  expect(apps("Google", "Gmail").spot).toEqual([390, 165])
  expect(apps("Calculator", "计算器").spot).toEqual([171, 164])
  // The name read in a different case or with its words run together is still that name.
  expect(apps("Google", "google  maps").spot).toEqual([172, 165])
})

test("an app listed under the App heading is found there, and tapped on its icon left of the name", () => {
  expect(apps("Google", "Google Keep").spot).toEqual([122, 469])
  expect(apps("Notes", "UltraNotes").spot).toEqual([122, 492])
})

test("an app's shortcuts beside it among the top hits are never taken for apps", () => {
  // Circles with a glyph, named like apps: Google Maps' 搜索, 餐厅 and 路线, and Notes' 新备忘录.
  expect(apps("Google Maps", "x").apps).toEqual(["Google Maps", "Google Keep"])
  for (const shortcut of ["搜索", "餐厅", "路线"]) expect(apps("Google Maps", shortcut).spot).toBeUndefined()
  expect(apps("Notes", "新备忘录").spot).toBeUndefined()
  // A shortcut named exactly like an app is still a circle.
  const renamed = screen("Google Maps").map((t) => (t.text === "路线" ? { ...t, text: "Routes" } : t))
  expect(apps("Google Maps", "Routes", renamed).spot).toBeUndefined()
  // Measured on the pictures: the icons are rounded squares, the shortcuts circles.
  const row = (x: number) => iconAt(picture("Google Maps"), x, 0.165, 0.079)
  expect([0.172, 0.39, 0.608, 0.827].map(row)).toEqual([true, false, false, false])
  expect(iconAt(picture("Notes"), 0.39, 0.162, 0.079)).toBe(false)
})

test("the top hits are only taken under their own heading", () => {
  const titled = (title: string) => screen("Settings").map((t) => (t.text === "最佳搜索结果" ? { ...t, text: title } : t))
  expect(apps("Settings", "设置", titled("Top Hit")).spot).toEqual([173, 164])
  // The same row under any other heading is not the top hits, though its picture is an app's.
  expect(apps("Settings", "设置", titled("Photos"))).toEqual({ field: true, apps: [] })
})

test("without an app's icon on the picture, a name in the right place is not taken", () => {
  const blank: Gray = { width: 720, height: 1560, data: new Uint8Array(720 * 1560).fill(60) }
  expect(spotlightApps(screen("Settings"), blank, "设置")).toEqual({ field: true, apps: [] })
  expect(spotlightApps(screen("Google"), blank, "Google Keep")).toEqual({ field: true, apps: [] })
})

test("an app that is not installed is not found, though its name is typed in the field and suggested", () => {
  // The name stands in the search field and as a suggestion right under the heading: neither is an app.
  expect(apps("MissingApp", "MissingApp")).toEqual({ field: true, apps: [] })
  // The name in the search field and nothing else.
  expect(apps("MissingApp", "MissingApp", screen("MissingApp").filter((t) => t.top > 0.5 || t.top < 0.06))).toEqual({ field: true, apps: [] })
  // The Google Drive suggestion and the Google Keep app are not the requested app.
  expect(apps("Google Drive", "Google Drive")).toEqual({ field: true, apps: ["Google Keep"] })
})

test("an app sharing a word with the one asked for is not taken for it", () => {
  const google = apps("Google", "Google")
  expect(google.spot).toBeUndefined()
  expect(google.apps).toEqual(["Google Maps", "Gmail", "Chrome", "Gemini", "Google Keep"])
  // "Maps" stands in the field, as a web suggestion, and as part of Google Maps: no app is Maps.
  expect(apps("Maps", "Maps")).toEqual({ field: true, apps: ["地图", "Google Maps"] })
  // Google Drive alone on the screen is no Google Maps.
  const drive = screen("Google").filter((t) => t.text !== "Maps" && t.text !== "Gmail" && t.text !== "Chrome" && t.text !== "Gemini")
  const onlyDrive = drive.map((t) => (t.text === "Google" && t.top < 0.25 ? [t, { ...t, text: "Drive", left: t.right, right: t.right + 0.08 }] : [t])).flat()
  expect(apps("Google", "Google Maps", onlyDrive)).toMatchObject({ apps: ["Google Drive", "Google Keep"], spot: undefined })
})

test("an app shown under another name, in the phone's language, is not guessed at", () => {
  expect(apps("Settings", "Settings")).toEqual({ field: true, apps: ["设置"] })
  expect(apps("Calculator", "Calculator")).toEqual({ field: true, apps: ["计算器"] })
})

test("a document among the top hits, and a setting of the app's, are not the app", () => {
  // Example and Sample A are notes: their pictures show their text.
  expect(apps("Notes", "Example").spot).toBeUndefined()
  expect(apps("Notes", "Sample A").spot).toBeUndefined()
  expect(apps("Notes", "备忘录").spot).toEqual([173, 164])
  // A note's title on two lines, with nothing drawn on its picture, is still no app.
  const plain = screen("Notes").filter((t) => t.top > 0.15)
  expect(apps("Notes", "Sample A", plain).spot).toBeUndefined()
  // 计算器 is both the top hit and a row under the 设置 heading (its settings): only the top hit counts, once.
  expect(apps("jisuanqi", "计算器")).toEqual({ field: true, apps: ["计算器"], spot: [171, 164] })
  // The folder the app is in, at the right of the top hits, is no app.
  expect(apps("Calculator", "实用工具").spot).toBeUndefined()
})

test("the search field is the magnifying glass with what was typed after it and the keyboard below", () => {
  // A simulated page result with a Q icon in a row above the field.
  const page = [{ text: "Q", left: 0.08, top: 0.44, right: 0.15, bottom: 0.48 }, { text: "Example Page", left: 0.226, top: 0.44, right: 0.42, bottom: 0.46 }]
  expect(apps("Google", "Google Keep", [...screen("Google"), ...page]).spot).toEqual([122, 469])
  // The same glass read as "〇", with that page's row above it.
  expect(apps("ditu", "地图")).toEqual({ field: true, apps: ["地图", "高德地图"], spot: [171, 164] })
  expect(spotlightField(screen("Settings"))).toBe(true)
  // A search field with no keyboard under it takes no keys: an app's own search bar looks the same.
  expect(spotlightField(screen("Settings").filter((t) => t.top < 0.62))).toBe(false)
})

test("with no search field seen nothing is found, though the app is listed", () => {
  // Spotlight came back with the last search and the keyboard down: what was typed went nowhere.
  expect(apps("Notes, keyboard down", "UltraNotes")).toEqual({ field: false, apps: [] })
  expect(apps("Settings", "设置", [])).toEqual({ field: false, apps: [] })
})

test("an app shown twice as an app is not tapped: which one is meant cannot be told", () => {
  // Google Keep's row under the App heading, renamed Gmail.
  const twice = screen("Google").flatMap((t) => (t.top < 0.4 || t.top > 0.5 ? [t] : t.text === "Google" ? [{ ...t, text: "Gmail" }] : []))
  expect(apps("Google", "Gmail", twice).spot).toBeUndefined()
})

// `open` on a phone played from a script: each look is the next screen in the list.
const thumb = (level: number): Gray => ({ width: 90, height: 195, data: new Uint8Array(90 * 195).fill(level) })
const HOME: Look = { tokens: [], picture: thumb(10), thumb: thumb(10) }
const APP: Look = { tokens: [], picture: thumb(200), thumb: thumb(200) }
const NOTE: Look = { tokens: screen("Settings").filter((t) => t.top > 0.6), picture: thumb(230), thumb: thumb(230) } // a text field with the keyboard up
const spotlight = (typed: Name, tokens = screen(typed)): Look => ({ tokens, picture: picture(typed), thumb: thumb(100) })

function phone(screens: Look[]) {
  const sent: string[] = []
  let shown = 0
  const fake: SpotlightPhone = {
    home: async () => void sent.push("home"),
    input: async (line) => void sent.push(line),
    look: async () => screens[Math.min(shown++, screens.length - 1)]!,
    frame: async () => new Uint8Array(),
    tapAt: async (x, y) => void sent.push(`tap ${x} ${y}`),
    sleep: async () => {},
  }
  return { fake, sent }
}

test("nothing is typed when Spotlight's field does not come up, with a model looking or not", async () => {
  // The screen changes, but no search field with a keyboard shows: the keys could go into any text field.
  for (const locate of [undefined, async () => [500, 500] as [number, number]]) {
    let asked = 0
    const { fake, sent } = phone([HOME, APP])
    const located = locate && (async () => (asked++, locate()))
    await expect(openFromSpotlight(fake, "设置", located)).rejects.toThrow("Nothing was typed or tapped")
    expect(sent.filter((line) => /cmd\+a|backspace|^type|^tap/.test(line))).toEqual([])
    expect(asked).toBe(0)
  }
})

test("Spotlight is not called up over a text field that has the keyboard", async () => {
  // Home did not leave the app: a note is open with its keyboard up.
  const { fake, sent } = phone([NOTE])
  await expect(openFromSpotlight(fake, "设置")).rejects.toThrow("Nothing was typed or tapped")
  expect(sent).toEqual(["home", "home", "home"])
})

test("open taps the app once, and is done when the next two looks are neither Spotlight nor the Home Screen", async () => {
  const { fake, sent } = phone([HOME, spotlight("Settings"), spotlight("Settings"), spotlight("Settings"), APP, APP])
  await openFromSpotlight(fake, "设置")
  expect(sent).toEqual(["home", "key cmd+space", "key cmd+a", "key backspace", "type shezhi", "tap 173 164"])
})

test("reads that miss the app in between do not add up to a tap", async () => {
  const missed = spotlight("Settings", screen("Settings").filter((t) => t.text !== "设置"))
  const { fake, sent } = phone([HOME, spotlight("Settings"), spotlight("Settings"), missed, spotlight("Settings"), missed, spotlight("Settings"), missed])
  await expect(openFromSpotlight(fake, "设置")).rejects.toThrow("Nothing was tapped")
  expect(sent.filter((line) => line.startsWith("tap"))).toEqual([])
})

test("a tap is no success while Spotlight is still there, though a read misses the app's name", async () => {
  const missed = spotlight("Google Maps", screen("Google Maps").filter((t) => t.text !== "Google" || t.top > 0.25))
  const { fake, sent } = phone([HOME, spotlight("Google Maps"), spotlight("Google Maps"), spotlight("Google Maps"), missed, missed, missed])
  await expect(openFromSpotlight(fake, "Google Maps")).rejects.toThrow("tapped once on its icon in Spotlight, but the app was not seen to open: Spotlight is still open")
  expect(sent.filter((line) => line.startsWith("tap"))).toEqual(["tap 172 165"])
})

test("a tap is no success when the Home Screen comes back, or a new screen shows only once", async () => {
  const home = phone([HOME, spotlight("Settings"), spotlight("Settings"), spotlight("Settings"), HOME])
  await expect(openFromSpotlight(home.fake, "设置")).rejects.toThrow("the Home Screen came back")
  const once = phone([HOME, spotlight("Settings"), spotlight("Settings"), spotlight("Settings"), APP, spotlight("Settings")])
  await expect(openFromSpotlight(once.fake, "设置")).rejects.toThrow("Spotlight is still open")
  expect(once.sent.filter((line) => line.startsWith("tap"))).toEqual(["tap 173 164"])
})

test("a Quick Action named as asked is refused with nothing tapped", async () => {
  const { fake, sent } = phone([HOME, spotlight("Google Maps")])
  await expect(openFromSpotlight(fake, "路线")).rejects.toThrow(`the apps Spotlight shows are "Google Maps", "Google Keep". Nothing was tapped`)
  expect(sent.filter((line) => line.startsWith("tap"))).toEqual([])
})
