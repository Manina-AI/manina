import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import * as fs from "node:fs"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { credentials, saveCredential } from "../src/auth.ts"
import { writePrivate } from "../src/paths.ts"

let dir: string
let before: string | undefined

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "manina-paths-"))
  before = process.env.MANINA_CONFIG_DIR
  process.env.MANINA_CONFIG_DIR = dir
})

afterEach(() => {
  if (before === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = before
  rmSync(dir, { recursive: true, force: true })
})

test.skipIf(process.platform === "win32")("a credential saved under a tight umask survives the next save", () => {
  const umask = process.umask(0o477)
  try {
    saveCredential("a", { type: "api_key", key: "A" })
  } finally {
    process.umask(umask)
  }
  process.umask(0o022)
  try {
    saveCredential("b", { type: "api_key", key: "B" })
  } finally {
    process.umask(umask)
  }
  expect(Object.keys(credentials()).sort()).toEqual(["a", "b"])
  expect(statSync(join(dir, "auth.json")).mode & 0o777).toBe(0o600)
})

test("a name as long as the filesystem allows is written", () => {
  const file = join(dir, `${"a".repeat(251)}.jpg`)
  writePrivate(file, "picture")
  expect(readFileSync(file, "utf8")).toBe("picture")
  expect(readdirSync(dir)).toEqual([`${"a".repeat(251)}.jpg`])
})

test("a failed rename closes the new file once and removes it", () => {
  const file = join(dir, "taken")
  mkdirSync(file)
  const open = spyOn(fs, "openSync")
  const close = spyOn(fs, "closeSync")
  try {
    expect(() => writePrivate(file, "data")).toThrow()
    const fd = open.mock.results[0]?.value
    expect(close.mock.calls.filter(([closed]) => closed === fd)).toHaveLength(1)
  } finally {
    open.mockRestore()
    close.mockRestore()
  }
  expect(readdirSync(dir)).toEqual(["taken"])
})
