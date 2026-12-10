import { expect, test } from "bun:test"
import { parse, UsageError } from "../src/args.ts"

const spec = { phone: "value", yes: true } as const

test("flags may come before, between or after the rest", () => {
  const a = parse(["open", "--phone", "android:abc", "settings", "--yes"], spec, "usage")
  expect(a.rest).toEqual(["open", "settings"])
  expect(a.value("phone")).toBe("android:abc")
  expect(a.flag("yes")).toBe(true)
  expect(parse(["--phone=x"], spec, "usage").value("phone")).toBe("x")
  expect(parse(["--phone android:192.168.1.2:5555"], spec, "usage").value("phone")).toBe("android:192.168.1.2:5555")
})

test("an unknown flag, or one without its value, is a usage error", () => {
  expect(() => parse(["--nope"], spec, "usage")).toThrow(UsageError)
  expect(() => parse(["--phone"], spec, "usage")).toThrow("usage")
})
