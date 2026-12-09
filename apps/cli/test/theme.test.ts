import { expect, test } from "bun:test"
import { colorAllowed } from "../src/theme.ts"

test("colour is off with NO_COLOR, FORCE_COLOR=0 or TERM=dumb, and on otherwise", () => {
  expect(colorAllowed({})).toBe(true)
  expect(colorAllowed({ NO_COLOR: "1" })).toBe(false)
  // https://no-color.org: set and empty does not count.
  expect(colorAllowed({ NO_COLOR: "" })).toBe(true)
  expect(colorAllowed({ FORCE_COLOR: "0" })).toBe(false)
  expect(colorAllowed({ TERM: "dumb" })).toBe(false)
})
