import { expect, test } from "bun:test"
import { didWords } from "../src/runs.ts"

test("a step says what was done apart from the plan's step it was for", () => {
  const step = { n: 5, op: "SWIPE_DOWN", text: 'Tap "General"', capture_ms: 0, act_ms: 0 }
  expect(didWords(step)).toBe("swipe down")
  expect(didWords({ ...step, op: "TAP", at: { x: 276, y: 168 } })).toBe("tap at 276,168")
  expect(didWords({ ...step, op: "TYPE", value: "About", failed: true })).toBe('type "About" (failed)')
})
