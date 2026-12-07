import { expect, test } from "bun:test"
import { keyFor } from "../src/device/simulator.ts"

test("a simulator's keys are the keyboard's HID usages, with Shift where the character needs it", () => {
  expect(keyFor("a")).toEqual([4, false])
  expect(keyFor("Z")).toEqual([29, true])
  expect(keyFor("0")).toEqual([39, false])
  expect(keyFor(" ")).toEqual([44, false])
  expect(keyFor("@")).toEqual([31, true])
  expect(keyFor("?")).toEqual([56, true])
  expect(keyFor("蓝")).toBeUndefined()
})
