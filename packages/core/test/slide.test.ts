import { expect, test } from "bun:test"
import { correction, moved, readings, slideTarget, type Token } from "../src/index.ts"

const token = (text: string, x: number, y: number): Token => ({ text, left: x - 0.05, right: x + 0.05, top: y - 0.01, bottom: y + 0.01 })

test("after a slide to 1:17, the time it moved is read, not the video's length beside it", () => {
  const target = slideTarget("Drag the progress bar to 1:17", "", "Go back to 1:17 and pause")!
  expect(target).toEqual({ kind: "time", value: 77 })
  const before = readings([token("0:12 / 1:33", 0.5, 0.51), token("Paused", 0.6, 0.58)], "time")
  const after = readings([token("1:08 / 1:33", 0.5, 0.51), token("Paused", 0.6, 0.58)], "time")
  expect(moved(before, after, target)).toEqual({ from: 12, to: 68 })
  expect(slideTarget("Set the Volume slider to 37%")).toEqual({ kind: "percent", value: 37 })
})

test("a slide that stopped short goes on by what the first move did for what is left, and not past what it could mean", () => {
  // 300 px moved 0:12 to 1:08 (56 s): 9 s more is 9/56 of it.
  expect(correction({ x: 300, y: 0 }, 12, 68, 77)).toEqual({ x: (300 * 9) / 56, y: 0 })
  // Overshot: back by the share it went past.
  expect(correction({ x: 300, y: 0 }, 12, 80, 77)!.x).toBeCloseTo((300 * -3) / 68)
  // A reading that says the knob must go more than the whole first move again is not of this knob.
  expect(correction({ x: 300, y: 0 }, 70, 72, 90)).toBeUndefined()
})
