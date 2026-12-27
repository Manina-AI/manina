import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { RunResult } from "@manina/core"
import { appOf, identifierBoxes, stepAction, stepsOf, tappedWords } from "../src/share.ts"
import { FRAME_WIDTH, framePicture, previewPicture } from "../src/share-image.ts"

const screen = async (width: number, height: number) => {
  // A plain picture made here: Bun.Image writes a JPEG of a PNG of one colour.
  const rgba = new Uint8Array(width * height * 4).fill(200)
  const raw = new Uint8Array((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1)
  const { deflateSync } = await import("node:zlib")
  const crc = (await import("node:zlib")).crc32
  const chunk = (type: string, data: Uint8Array) => {
    const body = Buffer.concat([Buffer.from(type), data])
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0)
    body.copy(out, 4)
    out.writeUInt32BE(crc(body) >>> 0, 8 + data.length)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 6, 0, 0, 0], 8)
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))])
  return new Bun.Image(png).jpeg({ quality: 80 }).bytes()
}

test("a step's action: a tap where it went, and a TYPE never more than that it typed", () => {
  expect(stepAction("TAP", true)).toBe("tap")
  expect(stepAction("TYPE", false)).toBe("type")
  expect(stepAction("TAP", false)).toBe("tap")
  expect(stepAction("OPEN", false)).toBe("open")
  expect(stepAction("SWIPE up", false)).toBe("swipe")
  expect(stepAction("HOME", false)).toBe("press")
  expect(stepAction("DONE", false)).toBe("done")
  expect(stepAction("CHECK", false)).toBe("info")
})

test("steps of a run: only those with a picture, typed text never in a label, --skip leaves steps out", async () => {
  const dir = mkdtempSync(join(tmpdir(), "manina-share-"))
  process.env.MANINA_CONFIG_DIR = dir
  const id = "run-share-test"
  mkdirSync(join(dir, "replay", id), { recursive: true })
  for (const n of [1, 2, 3, 4, 5]) writeFileSync(join(dir, "replay", id, `${n}.jpg`), "x")
  const run = {
    id, at: "2026-12-28T00:00:00Z", goal: "Add a contact", phone: "iOS Simulator iPhone 17 Pro", planner: "auto", plan: "", status: "done", seconds: 30,
    steps: [
      { n: 1, op: "OPEN", text: "Contacts", capture_ms: 0, act_ms: 0 },
      { n: 2, op: "TAP", text: "Tap the + button", at: { x: 905, y: 80 }, capture_ms: 0, act_ms: 0 },
      { n: 3, op: "TYPE", text: "Type 'my secret' into First name", value: "my secret", capture_ms: 0, act_ms: 0 },
      { n: 4, op: "TAP", text: "Type the name 'my secret' in the field", at: { x: 500, y: 300 }, did: "tap at 500,300", capture_ms: 0, act_ms: 0 },
      { n: 5, op: "CHECK", text: "Auto-Correction is off", capture_ms: 0, act_ms: 0 },
      { n: 6, op: "DONE", text: "done", capture_ms: 0, act_ms: 0 },
    ],
  } as unknown as RunResult
  const steps = await stepsOf([run], "en")
  expect(steps.map((s) => s.action)).toEqual(["open", "tap", "type", "tap"])
  expect(steps[1]).toMatchObject({ label: "Tap the + button", x: 905, y: 80 })
  expect(JSON.stringify(steps)).not.toContain("secret")
  expect(steps[2]!.label).toBe("Type the text")
  expect(steps[3]!.label).toBe("Tap")
  expect((await stepsOf([run], "zh"))[2]!.label).toBe("输入文字")
  expect((await stepsOf([run], "en", new Set([1, 3]))).map((s) => s.label)).toEqual(["Tap the + button", "Tap"])
  // With a text reader, a tap that says nothing of its own is named by the words where it went.
  const read = async () => [{ text: "First name", left: 0.4, top: 0.28, right: 0.6, bottom: 0.32 }]
  expect((await stepsOf([run], "en", new Set(), read))[3]!.label).toBe('Tap "First name"')
  expect(appOf([run])).toBe("Contacts")
  delete process.env.MANINA_CONFIG_DIR
})

test("the words where a tap went: in their box, a switch at the end of a row, the back button", () => {
  const tokens = [
    { text: "General >", left: 0.1, top: 0.30, right: 0.3, bottom: 0.33 },
    { text: "Auto-Correction", left: 0.06, top: 0.50, right: 0.4, bottom: 0.53 },
    { text: "9:41", left: 0.1, top: 0.01, right: 0.2, bottom: 0.03 },
  ]
  expect(tappedWords(tokens, 200, 315)).toEqual({ text: "General", kind: "inside" })
  expect(tappedWords(tokens, 880, 515)).toEqual({ text: "Auto-Correction", kind: "switch" })
  expect(tappedWords(tokens, 90, 95)).toEqual({ kind: "back" })
  expect(tappedWords(tokens, 500, 800)).toBeUndefined()
  // A "+" at the end of a search field or beside a title is not a switch.
  expect(tappedWords([{ text: "Search", left: 0.2, top: 0.95, right: 0.3, bottom: 0.97 }], 930, 960)).toBeUndefined()
  expect(tappedWords([{ text: "Edit", left: 0.82, top: 0.05, right: 0.88, bottom: 0.07 }], 950, 60)).toBeUndefined()
  // Words read apart on one line are one label.
  const row = [{ text: "Location", left: 0.06, top: 0.2, right: 0.22, bottom: 0.22 }, { text: "Services", left: 0.235, top: 0.2, right: 0.4, bottom: 0.22 }, { text: "On", left: 0.85, top: 0.2, right: 0.9, bottom: 0.22 }]
  expect(tappedWords(row, 150, 210)).toEqual({ text: "Location Services", kind: "inside" })
  const amp = [{ text: "Display", left: 0.1, top: 0.4, right: 0.22, bottom: 0.42 }, { text: "&", left: 0.235, top: 0.4, right: 0.25, bottom: 0.42 }, { text: "Text Size", left: 0.265, top: 0.4, right: 0.42, bottom: 0.42 }]
  expect(tappedWords(amp, 243, 410)).toEqual({ text: "Display & Text Size", kind: "inside" })
  expect(tappedWords(row.slice(0, 2), 900, 210)).toEqual({ text: "Location Services", kind: "switch" })
})

test("pictures: at most 720 px wide with the mark drawn in, and a 1200x630 preview", async () => {
  const big = await screen(1179, 2556)
  const frame = await framePicture(big)
  expect(frame.width).toBe(FRAME_WIDTH)
  expect(frame.height).toBe(Math.round((2556 * FRAME_WIDTH) / 1179))
  const meta = await new Bun.Image(frame.bytes).metadata()
  expect(meta.format).toBe("jpeg")
  const small = await framePicture(await screen(400, 860))
  expect(small.width).toBe(400)
  const preview = await previewPicture([frame.bytes, frame.bytes, small.bytes])
  const p = await new Bun.Image(preview).metadata()
  expect([p.width, p.height]).toEqual([1200, 630])
})

test("what names the phone is hidden: the value beside a row (iPhone), or under it (Android)", () => {
  const row = (text: string, left: number, top: number, right: number) => ({ text, left, top, right, bottom: top + 0.02 })
  const about = [row("Name", 0.06, 0.15, 0.15), row("Test Phone", 0.7, 0.15, 0.94), row("Model", 0.06, 0.33, 0.16), row("Number", 0.17, 0.33, 0.3), row("A0000LL/A", 0.7, 0.33, 0.94), row("Serial Number", 0.06, 0.40, 0.3), row("SYNTH3T1C0", 0.66, 0.40, 0.94), row("Model", 0.06, 0.25, 0.16), row("Name", 0.17, 0.25, 0.26), row("iPhone 17 Pro", 0.7, 0.25, 0.94), row("Songs", 0.06, 0.5, 0.18), row("0", 0.9, 0.5, 0.94)]
  const boxes = identifierBoxes(about)
  expect(boxes.length).toBe(3)
  expect(boxes[2]!.left).toBeLessThan(0.66)
  expect(boxes[2]!.right).toBeGreaterThan(0.94)
  expect(boxes.some((b) => b.top < 0.51 && b.bottom > 0.5)).toBe(false)
  const android = [row("IMEI", 0.08, 0.3, 0.2), row("358240051111110", 0.08, 0.325, 0.5)]
  expect(identifierBoxes(android)).toHaveLength(1)
  expect(identifierBoxes(android)[0]!.top).toBeGreaterThan(0.3)
})

