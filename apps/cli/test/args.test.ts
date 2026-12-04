import { expect, test } from "bun:test"
import { parse, UsageError } from "../src/args.ts"

const spec = { phone: "value", yes: true } as const

test("flags may come before, between or after the rest", () => {
  const a = parse(["open", "--phone", "android:abc", "settings", "--yes"], spec, "usage")
  expect(a.rest).toEqual(["open", "settings"])
  expect(a.value("phone")).toBe("android:abc")
  expect(a.flag("yes")).toBe(true)
  expect(parse(["--phone=x"], spec, "usage").value("phone")).toBe("x")
})

test("an unknown flag, or one without its value, is a usage error", () => {
  expect(() => parse(["--nope"], spec, "usage")).toThrow(UsageError)
  expect(() => parse(["--phone"], spec, "usage")).toThrow("usage")
})

// The review of #107: `intents add n g --daily 08:30 --daily 09:00` saved 09:00 and dropped 08:30 without a word.
test("a flag that takes a value, given twice, is a usage error", () => {
  expect(() => parse(["--phone", "iphone", "--phone=android"], spec, "usage")).toThrow("--phone is given more than once: give it once")
  expect(parse(["--yes", "--yes"], spec, "usage").flag("yes")).toBe(true)
})
