import { expect, test } from "bun:test"
import { VERSION } from "../src/index.ts"

// X.Y.Z, or a prerelease X.Y.Z-tag.N. The release workflow takes any version that is not X.Y.Z for a prerelease
// and publishes it to npm `next`; this keeps "1.2.3-" and the like, which npm refuses, from reaching a tag.
test("the version is a release number", () => {
  expect(VERSION).toMatch(/^\d+\.\d+\.\d+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$/)
})
