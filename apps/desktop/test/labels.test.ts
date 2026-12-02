import { expect, test } from "bun:test"
import { scheduleLabel, whenLabel } from "../src/renderer/app.tsx"

test("when a saved intent runs is told in a few letters", () => {
  expect(scheduleLabel({ schedule: null, enabled: true })).toBe("—")
  expect(scheduleLabel({ schedule: { kind: "daily", time: "08:30" }, enabled: true })).toBe("daily 08:30")
  expect(scheduleLabel({ schedule: { kind: "weekly", time: "09:15", days: [1, 5] }, enabled: true })).toBe("mon fri 09:15")
  expect(scheduleLabel({ schedule: { kind: "interval", minutes: 30 }, enabled: true })).toBe("every 30 min")
  expect(scheduleLabel({ schedule: { kind: "daily", time: "08:30" }, enabled: false })).toBe("off")
})

test("when a task was run: the time today, the day within a week, else the date", () => {
  const now = new Date(2026, 11, 2, 16, 0)
  expect(whenLabel(new Date(2026, 11, 2, 8, 5).toISOString(), now)).toBe("08:05")
  expect(whenLabel(new Date(2026, 11, 1, 23, 59).toISOString(), now)).toBe("Tue")
  expect(whenLabel(new Date(2026, 10, 20, 9, 0).toISOString(), now)).toBe("20 Nov")
  expect(whenLabel("", now)).toBe("")
})
