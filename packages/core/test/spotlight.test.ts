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
  expect(spotlightField(screen("Settings"))).toBe("holding")
  // A search field with no keyboard under it takes no keys: an app's own search bar looks the same.
  expect(spotlightField(screen("Settings").filter((t) => t.top < 0.62))).toBeUndefined()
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
const KEYBOARD = screen("Settings").filter((t) => t.top > 0.6)
const HOME: Look = { tokens: [], picture: thumb(10), thumb: thumb(10) }
const APP: Look = { tokens: [], picture: thumb(200), thumb: thumb(200) }
const NOTE: Look = { tokens: KEYBOARD, picture: thumb(230), thumb: thumb(230) } // a text field with the keyboard up
// Spotlight just come up: its field (synthetic, at the place measured) shows only its placeholder.
const field = (text: string): Token[] => [{ text: "Q", left: 0.053, top: 0.579, right: 0.116, bottom: 0.603 }, { text, left: 0.117, top: 0.578, right: 0.2, bottom: 0.603 }]
const EMPTY: Look = { tokens: [...field("搜索"), ...KEYBOARD], picture: thumb(90), thumb: thumb(90) }
// An ordinary editor that has just taken the keys: its line "1 Draft" stands where Spotlight's field would.
const draft: Token[] = [{ text: "1", left: 0.05, top: 0.58, right: 0.08, bottom: 0.6 }, { text: "Draft", left: 0.1, top: 0.58, right: 0.25, bottom: 0.6 }]
const EDITOR: Look = { tokens: [...draft, ...KEYBOARD], picture: thumb(240), thumb: thumb(240) }
const spotlight = (typed: Name, tokens = screen(typed)): Look => ({ tokens, picture: picture(typed), thumb: thumb(100) })

function phone(screens: (Look | Error)[], tap?: Error) {
  const sent: string[] = []
  let shown = 0
  const fake: SpotlightPhone = {
    home: async () => void sent.push("home"),
    input: async (line) => void sent.push(line),
    look: async () => {
      const next = screens[Math.min(shown++, screens.length - 1)]!
      if (next instanceof Error) throw next
      return next
    },
    frame: async () => new Uint8Array(),
    tapAt: async (x, y) => {
      sent.push(`tap ${x} ${y}`)
      if (tap) throw tap
    },
    sleep: async () => {},
  }
  return { fake, sent }
}

/** Keys that delete what a text field holds: `open` sends none, whatever it sees. */
const deleting = (sent: string[]) => sent.filter((line) => /cmd\+a|backspace|delete/.test(line))
const model = async () => [500, 500] as [number, number]

test("the field is Spotlight's only with its glass and the keyboard, and it is empty only with just its placeholder", () => {
  expect(spotlightField(EMPTY.tokens)).toBe("empty")
  expect(spotlightField([...field("Search"), ...KEYBOARD])).toBe("empty")
  // The glass and the placeholder read as one word.
  expect(spotlightField([{ text: "Q搜索", left: 0.053, top: 0.579, right: 0.2, bottom: 0.603 }, ...KEYBOARD])).toBe("empty")
  expect(spotlightField([...field("搜索")])).toBeUndefined()
  // A digit or letter alone at the left of an editor's line is no glass.
  expect(spotlightField(EDITOR.tokens)).toBeUndefined()
  expect(spotlightField([{ ...draft[0]!, text: "I" }, draft[1]!, ...KEYBOARD])).toBeUndefined()
  expect(spotlightField([{ text: "Quick", left: 0.05, top: 0.58, right: 0.2, bottom: 0.6 }, ...KEYBOARD])).toBeUndefined()
  // An earlier search in it.
  expect(spotlightField([...field("Settings"), ...KEYBOARD])).toBe("holding")
})

test("nothing is typed when Spotlight's field does not come up, with a model looking or not", async () => {
  // The screen changes, but no search field with a keyboard shows: the keys could go into any text field.
  for (const locate of [undefined, model]) {
    let asked = 0
    const { fake, sent } = phone([HOME, APP])
    const located = locate && (async () => (asked++, locate()))
    await expect(openFromSpotlight(fake, "设置", located)).rejects.toThrow("Nothing was typed or tapped")
    expect(sent.filter((line) => /cmd\+a|backspace|^type|^tap/.test(line))).toEqual([])
    expect(asked).toBe(0)
  }
})

test("an editor line that comes up with the keyboard after Cmd+Space gets no key that deletes, and no text", async () => {
  // A changed screen with "1 Draft" above a keyboard: closed with Esc, and refused, on both paths.
  for (const locate of [undefined, model]) {
    const { fake, sent } = phone([HOME, EDITOR, EDITOR])
    await expect(openFromSpotlight(fake, "设置", locate)).rejects.toThrow("Nothing was typed or tapped")
    expect(sent).toEqual(["home", "key cmd+space", "key esc", "key esc"])
  }
  // The same with a line like an earlier search in Spotlight's field: Esc empties no editor, so it is refused.
  const held: Look = { ...EDITOR, tokens: [...field("Draft"), ...KEYBOARD] }
  for (const locate of [undefined, model]) {
    const { fake, sent } = phone([HOME, held, held, held])
    await expect(openFromSpotlight(fake, "设置", locate)).rejects.toThrow("still held text after Esc")
    expect(sent).toEqual(["home", "key cmd+space", "key esc", "key esc", "key esc"])
  }
})

test("Spotlight come back with an earlier search is emptied with Esc, not by deleting", async () => {
  for (const locate of [undefined, model]) {
    const { fake, sent } = phone([HOME, spotlight("Settings"), EMPTY, spotlight("Settings"), spotlight("Settings"), APP, APP])
    await openFromSpotlight(fake, "设置", locate)
    expect(sent).toEqual(["home", "key cmd+space", "key esc", "type shezhi", locate ? "tap 500 500" : "tap 173 164"])
  }
})

test("Spotlight is not called up over a text field that has the keyboard", async () => {
  // Home did not leave the app: a note is open with its keyboard up.
  const { fake, sent } = phone([NOTE])
  await expect(openFromSpotlight(fake, "设置")).rejects.toThrow("Nothing was typed or tapped")
  expect(sent).toEqual(["home", "home", "home"])
})

test("open taps the app once, and is done when the next two looks are neither Spotlight nor the Home Screen", async () => {
  const { fake, sent } = phone([HOME, EMPTY, spotlight("Settings"), spotlight("Settings"), APP, APP])
  await openFromSpotlight(fake, "设置")
  expect(sent).toEqual(["home", "key cmd+space", "type shezhi", "tap 173 164"])
  // An app that opens with its own editor and keyboard up is an app, not Spotlight.
  const editing = phone([HOME, EMPTY, spotlight("Settings"), spotlight("Settings"), EDITOR, EDITOR])
  await openFromSpotlight(editing.fake, "设置")
  expect(deleting(editing.sent)).toEqual([])
})

test("reads that miss the app in between do not add up to a tap", async () => {
  const missed = spotlight("Settings", screen("Settings").filter((t) => t.text !== "设置"))
  const { fake, sent } = phone([HOME, EMPTY, spotlight("Settings"), missed, spotlight("Settings"), missed, spotlight("Settings"), missed])
  await expect(openFromSpotlight(fake, "设置")).rejects.toThrow("Nothing was tapped")
  expect(sent.filter((line) => line.startsWith("tap"))).toEqual([])
})

test("a tap is no success while Spotlight is still there, though a read misses the app's name", async () => {
  const missed = spotlight("Google Maps", screen("Google Maps").filter((t) => t.text !== "Google" || t.top > 0.25))
  const { fake, sent } = phone([HOME, EMPTY, spotlight("Google Maps"), spotlight("Google Maps"), missed, missed, missed])
  await expect(openFromSpotlight(fake, "Google Maps")).rejects.toThrow("tapped once on its icon in Spotlight, but the app was not seen to open: Spotlight is still open")
  expect(sent.filter((line) => line.startsWith("tap"))).toEqual(["tap 172 165"])
})

test("a tap is no success while Spotlight's results stay on the screen with its keyboard gone", async () => {
  // The recorded keyboard-down Spotlight, its lower part changed (the keyboard going): the results are still there.
  const down: Look = { ...spotlight("Notes, keyboard down"), thumb: thumb(150) }
  const { fake, sent } = phone([HOME, EMPTY, spotlight("Notes"), spotlight("Notes"), down, down, down, down, down, down])
  await expect(openFromSpotlight(fake, "备忘录")).rejects.toThrow("tapped once on its icon in Spotlight, but the app was not seen to open: Spotlight is still open")
  expect(sent).toEqual(["home", "key cmd+space", "type beiwanglu", "tap 173 164"])
})

test("a tap is no success when the Home Screen comes back, or a new screen shows only once", async () => {
  const home = phone([HOME, EMPTY, spotlight("Settings"), spotlight("Settings"), HOME])
  await expect(openFromSpotlight(home.fake, "设置")).rejects.toThrow("the Home Screen came back")
  const once = phone([HOME, EMPTY, spotlight("Settings"), spotlight("Settings"), APP, spotlight("Settings")])
  await expect(openFromSpotlight(once.fake, "设置")).rejects.toThrow("Spotlight is still open")
  expect(once.sent.filter((line) => line.startsWith("tap"))).toEqual(["tap 173 164"])
})

test("when the screen cannot be read after the tap, or the tap fails, the error still says it tapped", async () => {
  const unread = phone([HOME, EMPTY, spotlight("Settings"), spotlight("Settings"), new Error("reading the screen failed: no frame")])
  await expect(openFromSpotlight(unread.fake, "设置")).rejects.toThrow(
    `"设置" was tapped once on its icon in Spotlight, but the app was not seen to open: the screen could not be read after the tap (reading the screen failed: no frame)`,
  )
  expect(unread.sent.filter((line) => line.startsWith("tap"))).toEqual(["tap 173 164"])
  const lost = phone([HOME, EMPTY, spotlight("Settings"), spotlight("Settings")], new Error("the pointer did not answer"))
  await expect(openFromSpotlight(lost.fake, "设置")).rejects.toThrow("a tap on its icon in Spotlight was sent but may not have arrived (the pointer did not answer)")
})

test("a Quick Action named as asked is refused with nothing tapped", async () => {
  const { fake, sent } = phone([HOME, EMPTY, spotlight("Google Maps")])
  await expect(openFromSpotlight(fake, "路线")).rejects.toThrow(`the apps Spotlight shows are "Google Maps", "Google Keep". Nothing was tapped`)
  expect(sent.filter((line) => line.startsWith("tap"))).toEqual([])
  expect(deleting(sent)).toEqual([])
})
