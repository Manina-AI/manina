import { expect, test } from "bun:test"
import { VERSION } from "../src/index.ts"

test("the version is a release number", () => {
  expect(VERSION).toMatch(/^\d+\.\d+\.\d+$/)
})
