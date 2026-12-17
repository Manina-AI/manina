import { expect, test } from "bun:test"
import type { SkydiveEvent } from "@manina/contracts"
import { drawn, staged, told } from "../src/skydive.tsx"

const mark = (shape: string, text = ""): SkydiveEvent => ({ type: "drawing", drawing: { shape, x: 10, y: 20, width: 30, height: 40, radius: 0, start: 0, end: 360, points: [], text } })

test("Skydive's words are its reply in the transcript, once when said again right after; marks without words are not told", () => {
  const entries = told([{ type: "voice" }], [
    mark("label", "Opening Settings"), { type: "move", x: 1, y: 2 }, mark("label", " Opening Settings "), mark("circle"), { type: "path", points: [[1, 2], [3, 4]] },
    { type: "acting", step: 1, label: "Tap" }, { type: "done", step: 1, op: "tap", effect: true, ms: 300 }, mark("label", "Opening Settings"), mark("box", "Here"),
  ])
  expect(entries.map((e) => e.type === "drawing" ? e.drawing.text : e.type)).toEqual(["voice", "Opening Settings", "acting", "done", "Opening Settings", "Here"])
  // The same words in the next poll still show once.
  expect(told(entries, [mark("label", "Here")])).toHaveLength(entries.length)
})

test("marks are drawn on the preview until a clear, and labels are not drawn", () => {
  const marks = drawn([], [mark("circle"), mark("label", "Hi"), mark("box", "Here")])
  expect(marks.map((m) => m.shape)).toEqual(["circle", "box"])
  expect(drawn(marks, [mark("clear"), mark("line")]).map((m) => m.shape)).toEqual(["line"])
  expect(drawn(marks, [mark("clear_annotations")])).toEqual([])
})

test("a voice session listens again after each action, and works while it acts", () => {
  const acting: SkydiveEvent = { type: "acting", step: 1, label: "Tap" }
  const done: SkydiveEvent = { type: "done", step: 1, op: "tap", effect: true, ms: 300 }
  expect(staged("listening", acting, true)).toBe("acting")
  expect(staged("acting", done, true)).toBe("listening")
  expect(staged("acting", done, false)).toBe("acting")
  expect(staged("connecting", { type: "ready" }, true)).toBe("connecting")
  expect(staged("connecting", { type: "ready" }, false)).toBe("acting")
  expect(staged("acting", { type: "listening" }, true)).toBe("listening")
})
