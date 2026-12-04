import { expect, test } from "bun:test"
import { whenNext } from "../src/index.ts"

// `manina schedule list` and /schedule said an interval with no minutes "starts counting when schedules run".
test("a schedule that cannot run says so, apart from a valid one not seen yet", () => {
  const row = { title: "t", describes: "", enabled: true, next: null }
  expect(whenNext({ ...row, schedule: { kind: "interval" } })).toBe("never runs: set the schedule again")
  expect(whenNext({ ...row, schedule: { kind: "interval", minutes: 1_000_000_000_000 } })).toBe("never runs: set the schedule again")
  expect(whenNext({ ...row, schedule: { kind: "interval", minutes: 30 } })).toBe("starts counting when schedules run")
  expect(whenNext({ ...row, schedule: { kind: "interval", minutes: 30 }, next: new Date(2026, 11, 7, 9, 5).toISOString() })).toBe("next Mon 09:05")
  expect(whenNext({ ...row, schedule: { kind: "interval" }, enabled: false })).toBe("off")
})
