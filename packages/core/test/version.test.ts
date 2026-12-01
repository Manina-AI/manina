import { expect, test } from "bun:test"
import { VERSION } from "../src/index.ts"

// X.Y.Z, or a prerelease X.Y.Z-tag.N, which the release workflow publishes to npm `next`
test("the version is a release number", () => {
  expect(VERSION).toMatch(/^\d+\.\d+\.\d+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$/)
})
