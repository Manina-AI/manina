import { expect, test } from "bun:test"
import type { Token } from "../src/device/iphone/pinyin.ts"
import { spotlightApps } from "../src/device/iphone/spotlight.ts"
import fixtures from "./fixtures/spotlight.json"

// Selected Chinese Spotlight labels and positions (iOS 26.7), with synthetic documents and keyboard tokens: [text, left, top, right, bottom] in fractions of the screen.
const screen = (typed: keyof typeof fixtures): Token[] =>
  (fixtures[typed] as [string, number, number, number, number][]).map(([text, left, top, right, bottom]) => ({ text, left, top, right, bottom }))

test("an app shown among the top hits is found under its name, and tapped on its icon above the name", () => {
  expect(spotlightApps(screen("Settings"), "设置")).toEqual({ field: true, apps: ["设置"], spot: [173, 163] })
  expect(spotlightApps(screen("Maps"), "地图").spot).toEqual([169, 164])
  expect(spotlightApps(screen("Maps"), "Google Maps").spot).toEqual([390, 165])
  expect(spotlightApps(screen("Google"), "Gmail").spot).toEqual([390, 164])
  // The name read in a different case or with its words run together is still that name.
  expect(spotlightApps(screen("Google"), "google  maps").spot).toEqual([172, 164])
})

test("an app listed under the App heading is found there, and tapped on its icon left of the name", () => {
  expect(spotlightApps(screen("Google"), "Google Keep").spot).toEqual([134, 469])
  expect(spotlightApps(screen("Notes"), "UltraNotes").spot).toEqual([135, 492])
})

test("an app that is not installed is not found, though its name is typed in the field and suggested", () => {
  // The name stands in the search field and as a suggestion right under the heading: neither is an app.
  expect(spotlightApps(screen("MissingApp"), "MissingApp")).toEqual({ field: true, apps: [] })
  // The case the review made up: the name in the search field and nothing else.
  expect(spotlightApps(screen("MissingApp").filter((t) => t.top > 0.5 || t.top < 0.06), "MissingApp")).toEqual({ field: true, apps: [] })
  // The Google Drive suggestion and the Google Keep app are not the requested app.
  expect(spotlightApps(screen("Google Drive"), "Google Drive")).toEqual({ field: true, apps: ["Google Keep"] })
})

test("an app sharing a word with the one asked for is not taken for it", () => {
  const google = spotlightApps(screen("Google"), "Google")
  expect(google.spot).toBeUndefined()
  expect(google.apps).toEqual(["Google Maps", "Gmail", "Chrome", "Gemini", "Google Keep"])
  // "Maps" stands in the field, as a web suggestion, and as part of Google Maps: no app is Maps.
  expect(spotlightApps(screen("Maps"), "Maps")).toEqual({ field: true, apps: ["地图", "Google Maps"] })
  // The case the review made up: Google Drive alone on the screen is no Google Maps.
  const drive = screen("Google").filter((t) => t.text !== "Maps" && t.text !== "Gmail" && t.text !== "Chrome" && t.text !== "Gemini")
  const onlyDrive = drive.map((t) => (t.text === "Google" && t.top < 0.25 ? [t, { ...t, text: "Drive", left: t.right, right: t.right + 0.08 }] : [t])).flat()
  expect(spotlightApps(onlyDrive, "Google Maps")).toMatchObject({ apps: ["Google Drive", "Google Keep"], spot: undefined })
})

test("an app shown under another name, in the phone's language, is not guessed at", () => {
  expect(spotlightApps(screen("Settings"), "Settings")).toEqual({ field: true, apps: ["设置"] })
  expect(spotlightApps(screen("Calculator"), "Calculator")).toEqual({ field: true, apps: ["计算器"] })
})

test("a document among the top hits, and a setting of the app's, are not the app", () => {
  // Example and Sample A are notes: their pictures show their text.
  expect(spotlightApps(screen("Notes"), "Example").spot).toBeUndefined()
  expect(spotlightApps(screen("Notes"), "Sample A").spot).toBeUndefined()
  expect(spotlightApps(screen("Notes"), "备忘录").spot).toEqual([173, 164])
  // 计算器 is both the top hit and a row under the 设置 heading (its settings): only the top hit counts, once.
  expect(spotlightApps(screen("jisuanqi"), "计算器")).toEqual({ field: true, apps: ["计算器"], spot: [171, 164] })
  // The folder the app is in, at the right of the top hits, is no app.
  expect(spotlightApps(screen("Calculator"), "实用工具").spot).toBeUndefined()
})

test("the search field is the magnifying glass with what was typed after it, not a Q standing alone", () => {
  // A simulated page result with a Q icon in a row above the field.
  const page = [{ text: "Q", left: 0.08, top: 0.44, right: 0.15, bottom: 0.48 }, { text: "Example Page", left: 0.226, top: 0.44, right: 0.42, bottom: 0.46 }]
  expect(spotlightApps([...screen("Google"), ...page], "Google Keep").spot).toEqual([134, 469])
  // The same glass read as "〇", with that page's row above it.
  expect(spotlightApps(screen("ditu"), "地图")).toEqual({ field: true, apps: ["地图", "高德地图"], spot: [171, 164] })
})

test("with no search field seen nothing is found, though the app is listed", () => {
  // Spotlight came back with the last search and the keyboard down: what was typed went nowhere.
  expect(spotlightApps(screen("Notes, keyboard down"), "UltraNotes")).toEqual({ field: false, apps: [] })
  expect(spotlightApps([], "设置")).toEqual({ field: false, apps: [] })
})

test("an app shown twice as an app is not tapped: which one is meant cannot be told", () => {
  const twice = [...screen("Google"), { text: "Gmail", left: 0.226, top: 0.52, right: 0.33, bottom: 0.545 }]
  expect(spotlightApps(twice, "Gmail").spot).toBeUndefined()
})
