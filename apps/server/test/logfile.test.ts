import { expect, test } from "bun:test"
import { appendFileSync, closeSync, existsSync, mkdtempSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { rotateLog, stepWords } from "../src/logfile.ts"

test("server.log is turned over past its size: the lines go to .1, older files move up, a few kept, the file goes on empty", () => {
  const log = join(mkdtempSync(join(tmpdir(), "manina-log-")), "server.log")
  expect(rotateLog(log, 10, 2)).toBe(false) // no file yet
  writeFileSync(log, "small\n")
  expect(rotateLog(log, 10, 2)).toBe(false)
  writeFileSync(log, "first version's lines\n")
  expect(rotateLog(log, 10, 2)).toBe(true)
  expect(readFileSync(log, "utf8")).toBe("")
  expect(readFileSync(log + ".1", "utf8")).toBe("first version's lines\n")
  writeFileSync(log, "second version's lines\n")
  rotateLog(log, 10, 2)
  writeFileSync(log, "third version's lines\n")
  rotateLog(log, 10, 2)
  expect(readFileSync(log + ".1", "utf8")).toBe("third version's lines\n")
  expect(readFileSync(log + ".2", "utf8")).toBe("second version's lines\n")
  expect(existsSync(log + ".3")).toBe(false)
})

test("a server writing through a handle opened for appending goes on at the start of the emptied file", () => {
  const log = join(mkdtempSync(join(tmpdir(), "manina-log-")), "server.log")
  const fd = openSync(log, "a")
  writeSync(fd, "x".repeat(50) + "\n")
  expect(rotateLog(log, 10, 3)).toBe(true)
  writeSync(fd, "after\n")
  closeSync(fd)
  appendFileSync(log, "more\n")
  expect(readFileSync(log, "utf8")).toBe("after\nmore\n")
})

test("a step in the log: op, what it was for, where it went; a typed text only by its length", () => {
  expect(stepWords({ n: 3, op: "TAP", text: 'Tap "Send"', at: { x: 512, y: 340 }, capture_ms: 1, act_ms: 1 })).toBe('step 3 TAP "Tap \\"Send\\"" at 512,340')
  const typed = stepWords({ n: 4, op: "TYPE", text: "Type the code 482913", value: "482913 秘密", capture_ms: 1, act_ms: 1, failed: true })
  expect(typed).toBe("step 4 TYPE (9 characters) failed")
  expect(typed).not.toContain("482913")
  expect(stepWords({ n: 5, op: "TYPE", text: "Type hi", capture_ms: 1, act_ms: 1 })).toBe("step 5 TYPE (text not chosen)")
  expect(stepWords({ n: 6, op: "BACK", text: "Go back", by: "you", capture_ms: 1, act_ms: 1 })).toBe('step 6 BACK "Go back" by you')
})
