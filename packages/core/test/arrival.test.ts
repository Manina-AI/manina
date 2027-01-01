import { expect, test } from "bun:test"
import { destination, otherScript, inSettings, fieldContains, hasTitle, PageVisits, rowAt, sameRow } from "../src/arrival.ts"
import { clientCapabilities } from "../src/manina/socket.ts"
import { makeShot } from "../src/shot.ts"
import { png } from "./png.ts"

test("the socket advertises adaptive prediction unless it is disabled", () => {
  expect(clientCapabilities({})).toContain("predict-v1")
  expect(clientCapabilities({ MANINA_ACT_PREDICT: "0" })).not.toContain("predict-v1")
})

const word = (text: string, top = 0.08, left = 0.4, right = 0.6) => ({ text, top, left, right, bottom: top + 0.024 })

test("OCR distinguishes entered text from a gray hint and ignores matching results outside the field", async () => {
  const field = { left: 0.1, right: 0.9, top: 0.06, bottom: 0.13 }
  for (const [ink, paper, present] of [[20, 240, true], [160, 240, false], [230, 35, true], [110, 35, false]] as const) {
    const shot = await makeShot(png(540, 1170, (x, y) => y > 95 && y < 120 && x % 8 < 2 ? ink : paper))
    expect(await fieldContains(shot, [word("NFC")], field, "NFC")).toBe(present)
    expect(await fieldContains(shot, [word("NFC", 0.28)], field, "NFC")).toBe(false)
    expect(await fieldContains(shot, [word("NFC")], field, "NF")).toBe(false)
  }
})

test("a back link, a row and a substring of a different title do not verify arrival", () => {
  const words = [word("General", 0.08, 0.04, 0.19), word("About"), word("Keyboard", 0.18, 0.08, 0.36)]
  expect(hasTitle(words, "General")).toBe(false)
  expect(hasTitle(words, "Keyboard")).toBe(false)
  expect(hasTitle(words, "About")).toBe(true)
  expect(hasTitle([word("About this phone")], "About")).toBe(false)
  expect(hasTitle([word("Picture", 0.08, 0.25, 0.43), word("in", 0.08, 0.44, 0.51), word("Picture", 0.08, 0.52, 0.74)], "Picture in Picture")).toBe(true)
  expect(hasTitle([word("General", 0.28, 0.09, 0.31)], "General")).toBe(true)
  expect(destination('Open "General", then "About". Leave that page visible.')).toBe("About")
  expect(destination("Show the current region on the Language & Region page in Settings.")).toBe("Language & Region")
  expect(destination("Open General and then Keyboard in Settings without changing anything. Stop on the Keyboard screen.")).toBe("Keyboard")
  expect(destination("Open Notes then type a note")).toBeUndefined()
  // "then stop ..." ends the task, it is not a page to find
  expect(destination("Open Calculator and work out 17 times 23, then stop with the answer on the screen")).toBeUndefined()
  expect(destination("Open Clock and look at the stopwatch tab, then stop")).toBeUndefined()
  expect(destination("Open Chrome and search for weather in Paris, then stop on the results page")).toBeUndefined()
  // A chain names its last place, not the rest of the chain.
  expect(destination("Open Settings > General > About")).toBe("About")
  expect(destination("Open Settings, go to General, then open About")).toBe("About")
  expect(destination("Open Settings, then Accessibility, then Touch")).toBe("Touch")
  expect(destination("Open Settings, then General, then Keyboard, then stop on that page")).toBe("Keyboard")
  expect(destination("\u6253\u5f00\u8bbe\u7f6e > \u901a\u7528 > \u5173\u4e8e\u672c\u673a")).toBe("\u5173\u4e8e\u672c\u673a")
  expect(destination("\u6253\u5f00\u8bbe\u7f6e\uff0c\u8fdb\u5165\u901a\u7528\uff0c\u7136\u540e\u6253\u5f00\u5173\u4e8e\u672c\u673a")).toBe("\u5173\u4e8e\u672c\u673a")
  // "then" after a go-back is no place.
  expect(destination("\u8fdb\u5165\u901a\u7528\uff0c\u518d\u8fd4\u56de\u8bbe\u7f6e")).toBeUndefined()
})

test("a visit is recorded once and a skipped page stays due", () => {
  const tour = new PageVisits("In Settings, check About, AirDrop and Picture in Picture, then finish on the Keyboard settings page.")
  tour.observe([word("About"), word("AirDrop", 0.4)])
  tour.observe([word("About")])
  tour.observe([word("Keyboard")])
  expect(tour.remaining).toEqual(["AirDrop", "Picture in Picture"])
  expect(tour.history("")).toContain("About, Keyboard")
  const rows = [word("About", 0.49), word("AirDrop", 0.55)]
  expect(tour.repeatsRow(rows, "AirDrop", 0.506)).toBe(true)
  expect(tour.repeatsRow(rows, "AirDrop", 0.56)).toBe(false)
  expect(tour.repeatsRow(rows, "General", 0.506)).toBe(false)
  expect(new PageVisits("Check the weather and tell me whether to walk.").pages).toEqual([])
})

test("a thin final letter can disappear from a large heading but an ordinary row is still a miss", () => {
  const heading = { ...word("Genera", 0.285, 0.094, 0.28), bottom: 0.304 }
  expect(hasTitle([heading], "General")).toBe(true)
  expect(hasTitle([word("Settings"), heading], "General")).toBe(false)
})

test("a narrow l can read as a capital I and an icon above a heading is not a parent title", () => {
  expect(rowAt([word("Battery", 0.55, 0.09, 0.23), word("HeaIth", 0.55, 0.24, 0.37)], "Battery Health", 0.56)).toBeDefined()
  expect(hasTitle([word("AccessibiIity")], "Accessibility")).toBe(true)
  expect(hasTitle([word("0", 0.26, 0.25, 0.29), word("General", 0.285, 0.09, 0.3)], "General")).toBe(true)
  expect(hasTitle([word("Settings"), word("General", 0.285, 0.09, 0.3)], "General")).toBe(false)
})

test("a plural keyboard heading also needs the settings controls", () => {
  const controls = [word("Text", 0.24, 0.1, 0.18), word("RepIacement", 0.24, 0.19, 0.45)]
  expect(hasTitle([word("Keyboards"), ...controls], "Keyboard")).toBe(true)
  expect(hasTitle([word("Keyboards")], "Keyboard")).toBe(false)
  expect(hasTitle([word("General"), word("Keyboards", 0.2), ...controls], "Keyboard")).toBe(false)
})

test("AirPlay & Handoff requires the renamed page title and Handoff control on newer iPhones", () => {
  const page = word("AirPlay & Continuity")
  const control = word("Handoff", 0.56, 0.08, 0.28)
  expect(hasTitle([page, control], "AirPlay & Handoff")).toBe(true)
  const split = [word("AirPIay", 0.08, 0.3, 0.44), word("&", 0.08, 0.45, 0.48), word("Continuity", 0.08, 0.49, 0.7)]
  expect(hasTitle([...split, control], "AirPlay & Handoff")).toBe(true)
  expect(hasTitle(split, "AirPlay & Handoff")).toBe(false)
  expect(hasTitle([word("General"), word("AirPIay & Continuity", 0.25), control], "AirPlay & Handoff")).toBe(false)
  expect(hasTitle([page], "AirPlay & Handoff")).toBe(false)
  expect(hasTitle([word("General"), word(page.text, 0.25), control], "AirPlay & Handoff")).toBe(false)
  expect(hasTitle([word("AirPlay & Handoff")], "AirPlay & Handoff")).toBe(true)
})

test("Settings is told from its own text: its root, one of its pages, in two languages; not the Home Screen", () => {
  const word = (text: string, left: number, top: number) => ({ text, left, right: left + 0.04 * text.length, top, bottom: top + 0.03 })
  const root = (title: string, rows: string[]) => [word(title, 0.42, 0.04), ...rows.map((row, i) => word(row, 0.2, 0.2 + 0.07 * i))]
  expect(inSettings(root("Settings", ["General", "Control Center", "Accessibility"]))).toBe(true)
  expect(inSettings(root("\u8bbe\u7f6e", ["\u901a\u7528", "\u63a7\u5236\u4e2d\u5fc3", "\u8f85\u52a9\u529f\u80fd"]))).toBe(true)
  expect(inSettings([word("Settings", 0.05, 0.04), word("General", 0.42, 0.04), word("About", 0.2, 0.2)])).toBe(true)
  expect(inSettings([word("Calendar", 0.3, 0.8), word("Settings", 0.6, 0.8), word("General", 0.2, 0.5)])).toBe(false)
  expect(inSettings([word("Settings", 0.42, 0.04), word("Wallpaper", 0.2, 0.3)])).toBe(false)
  expect(inSettings([])).toBe(false)
})

test("a title the Windows text reader breaks into pieces, its U read as IJ, still verifies; other titles do not", () => {
  const split = (u: string) => [word("Software", 0.088, 0.33, 0.51), word(u, 0.088, 0.52, 0.55), word("pdate", 0.088, 0.56, 0.67), word("Automatic", 0.176, 0.09, 0.29)]
  for (const u of ["U", "IJ"]) expect(hasTitle(split(u), "Software Update")).toBe(true)
  expect(hasTitle(split("X"), "Software Update")).toBe(false)
  expect(hasTitle([word("Software", 0.088, 0.33, 0.51), word("Upgrade", 0.088, 0.52, 0.67)], "Software Update")).toBe(false)
})

test("a Latin title is not looked for on a screen in another script", () => {
  const tok = (text: string, top: number) => ({ text, left: 0.1, right: 0.5, top, bottom: top + 0.02 })
  const chinese = [tok("\u663e\u793a", 0.1), tok("\u4eae\u5ea6", 0.3), tok("\u6df1\u8272\u6a21\u5f0f", 0.4)]
  expect(otherScript(chinese, "Display")).toBe(true)
  expect(otherScript(chinese, "\u663e\u793a")).toBe(false)
  expect(otherScript([tok("Display", 0.1), tok("Brightness", 0.3), tok("\u4eae\u5ea6", 0.4)], "Display")).toBe(false)
  expect(otherScript([], "Display")).toBe(false)
})

test("a row read again on its own strip, a little lower and in pieces, is the same row; a scrolled one is not", () => {
  // Reproduced on our test iPhone 15: the whole screen read "Touch" at 0.222, the strip under it "Tou" "ch" at 0.236.
  const row = { text: "Touch", left: 0.194, right: 0.29, top: 0.21, bottom: 0.234 }
  const strip = (dy: number, text = ["Tou", "ch"]) => [
    { text: text[0]!, left: 0.194, right: 0.262, top: 0.224 + dy, bottom: 0.248 + dy },
    ...(text[1] ? [{ text: text[1], left: 0.268, right: 0.3, top: 0.22 + dy, bottom: 0.244 + dy }] : []),
  ]
  expect(sameRow(strip(0), row)).toBe(true)
  // One row further (iPhone list rows are about 0.057 apart): another label there, or this one outside the band.
  expect(sameRow(strip(0.057), row)).toBe(false)
  expect(sameRow(strip(0, ["Face ID", ""]), row)).toBe(false)
  // The same label further along the row is not its start.
  expect(sameRow(strip(0).map(w => ({ ...w, left: w.left + 0.1, right: w.right + 0.1 })), row)).toBe(false)
})
