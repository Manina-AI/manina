import { afterEach, expect, spyOn, test } from "bun:test"
import { logLine, logLines, logTime } from "../src/log.ts"

afterEach(() => logLines(false))

test("log lines are said only once the server turns the log on, each after the time", () => {
  const said = spyOn(console, "error").mockImplementation(() => {})
  try {
    logLine("before")
    expect(said).not.toHaveBeenCalled()
    logLines()
    logLine("aim %d", 5)
    expect(said).toHaveBeenCalledTimes(1)
    expect(String(said.mock.calls[0]![0])).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d aim 5$/)
  } finally {
    said.mockRestore()
  }
  expect(logTime(new Date(2026, 11, 11, 9, 30, 5))).toBe("2026-12-11 09:30:05")
})
