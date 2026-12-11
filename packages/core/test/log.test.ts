import { afterEach, expect, spyOn, test } from "bun:test"
import { logLine, logLines, logTime } from "../src/log.ts"
import { aimWords } from "../src/device/iphone/phone.ts"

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

test("an aim in the log: the place, the travel in use and where it comes from, and what the looks came to", () => {
  expect(aimWords([512.4, 340], [120, 1800, 3900], "measured", { corrections: 1, notFound: false, gaveUp: false }, [510, 341])).toBe("aim 512,340 with travel 120 1800 3900 (measured): 1 correction, on it at 510,341")
  expect(aimWords([10, 20], [1, 2, 3], "default", { corrections: 0, notFound: true, gaveUp: false })).toBe("aim 10,20 with travel 1 2 3 (default): no correction, pointer not seen")
  expect(aimWords([10, 20], [1, 2, 3], "saved", { corrections: 2, notFound: false, gaveUp: true })).toBe("aim 10,20 with travel 1 2 3 (saved): 2 corrections, still off after the last correction")
})
