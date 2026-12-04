import { expect, test } from "bun:test"
import { editDraft, phoneLabel, scheduleLabel, whenLabel } from "../src/app.tsx"

test("the phone label uses its platform in the rail and the server's device name on a task", () => {
  expect(phoneLabel("iPhone16,2", "iphone")).toBe("iPhone")
  expect(phoneLabel("iPhone (iPhone16,2)")).toBe("iPhone")
  expect(phoneLabel("Pixel 8", "android")).toBe("Pixel 8")
  expect(phoneLabel("iPhone Lab", "android")).toBe("iPhone Lab")
  expect(phoneLabel("Android iPhone Lab")).toBe("Android iPhone Lab")
  expect(phoneLabel(undefined, "android")).toBe("android")
  expect(phoneLabel()).toBe("")
})

test("when a saved intent runs is told in a few letters", () => {
  expect(scheduleLabel({ schedule: null, enabled: true })).toBe("—")
  expect(scheduleLabel({ schedule: { kind: "daily", time: "08:30" }, enabled: true })).toBe("daily 08:30")
  expect(scheduleLabel({ schedule: { kind: "weekly", time: "09:15", days: [1, 5] }, enabled: true })).toBe("mon fri 09:15")
  expect(scheduleLabel({ schedule: { kind: "interval", minutes: 30 }, enabled: true })).toBe("every 30 min")
  expect(scheduleLabel({ schedule: { kind: "daily", time: "08:30" }, enabled: false })).toBe("off")
  // An interval an older version saved with no minutes was shown as "every undefined min".
  expect(scheduleLabel({ schedule: { kind: "interval" }, enabled: true })).toBe("Incomplete schedule")
  expect(scheduleLabel({ schedule: { kind: "weekly", time: "09:00", days: [7] }, enabled: false })).toBe("Incomplete schedule")
})

test("when a task was run: the time today, the day within a week, else the date", () => {
  const now = new Date(2026, 11, 2, 16, 0)
  expect(whenLabel(new Date(2026, 11, 2, 8, 5).toISOString(), now)).toBe("08:05")
  expect(whenLabel(new Date(2026, 11, 1, 23, 59).toISOString(), now)).toBe("Tue")
  expect(whenLabel(new Date(2026, 10, 20, 9, 0).toISOString(), now)).toBe("20 Nov")
  expect(whenLabel("", now)).toBe("")
})

test("clearing or submitting the code box leaves the age of the main input intact", () => {
  const message = editDraft({ text: "" }, "y", 10)
  const digits = editDraft({ text: "" }, "12", 500)
  expect(editDraft(digits, "1234", 900).since).toBe(500)
  expect(editDraft(digits, "", 1000).since).toBeUndefined()
  expect(editDraft(message, "yes", 1200).since).toBe(10)
})
