import { beforeAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { localIntents } from "@manina/core"
import { lastRuns, nextRuns, phoneFor, Scheduler, serveCommand } from "../src/index.ts"

beforeAll(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
})

test("an intent is first seen, then run when due, one at a time, and never caught up", async () => {
  const base = { steps: null, platform: "android", enabled: true }
  const a = await localIntents.save({ ...base, title: "A", goal: "do a", schedule: { kind: "interval", minutes: 30 } })
  await localIntents.save({ ...base, title: "B", goal: "do b", schedule: { kind: "interval", minutes: 30 } })
  await localIntents.save({ ...base, title: "Off", goal: "never", schedule: { kind: "interval", minutes: 5 }, enabled: false })
  const started: object[] = []
  const runs = { start: async (request: object) => (started.push(request), { finished: Promise.resolve({ status: "done", text: "done" }) }) }
  const scheduler = new Scheduler(runs as never, () => {})
  const t0 = new Date(2026, 11, 1, 8, 0)
  await scheduler.check(t0)
  expect(started).toEqual([])
  expect(Object.keys(lastRuns()).length).toBe(2)
  await scheduler.check(new Date(t0.getTime() + 29 * 60_000))
  expect(started).toEqual([])
  await scheduler.check(new Date(t0.getTime() + 31 * 60_000))
  expect(started).toEqual([{ goal: "do a", steps: undefined, phone: "android", intentId: a.id }])
  await scheduler.check(new Date(t0.getTime() + 31.5 * 60_000))
  expect(started.map((r: any) => r.goal)).toEqual(["do a", "do b"])
  expect(nextRuns(await localIntents.list())[a.id!]).toEqual(new Date(t0.getTime() + 61 * 60_000))
})

test("the phone is the flag's, else the intent's platform", () => {
  const intent = { title: "t", goal: "g", steps: null, schedule: null, enabled: true }
  expect(phoneFor({ ...intent, platform: "iphone" })).toBe("iphone")
  expect(phoneFor({ ...intent, platform: "iphone" }, "android:x")).toBe("android:x")
  expect(phoneFor({ ...intent, platform: "any" })).toBe("")
})

test("a server that ran schedules is started again with them", () => {
  expect(serveCommand().slice(-1)).toEqual(["serve"])
  expect(serveCommand(true).slice(-2)).toEqual(["serve", "--schedules"])
})
