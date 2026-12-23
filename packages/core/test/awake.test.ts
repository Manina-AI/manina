import { expect, test } from "bun:test"
import { awakeDue } from "../src/device/iphone/phone.ts"

test("a phone is nudged to stay awake only while it mirrors and listens, within the minutes after its last use, and when nothing else was sent", () => {
  const now = 1_000_000
  const at = { now, usedAt: now - 60_000, lastInput: now - 30_000, minutes: 10, mirroring: true, listening: true }
  expect(awakeDue(at)).toBe(true)
  // Left alone longer than that: it locks as it always did.
  expect(awakeDue({ ...at, usedAt: now - 11 * 60_000 })).toBe(false)
  expect(awakeDue({ ...at, minutes: 0 })).toBe(false)
  expect(awakeDue({ ...at, usedAt: 0 })).toBe(false)
  // Being driven now, or no picture or no keyboard: nothing is sent.
  expect(awakeDue({ ...at, lastInput: now - 2000 })).toBe(false)
  expect(awakeDue({ ...at, mirroring: false })).toBe(false)
  expect(awakeDue({ ...at, listening: false })).toBe(false)
})
