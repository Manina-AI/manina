import { beforeAll, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { coded, localIntents, VERSION } from "@manina/core"
import { createApp, lastRuns, nextRuns, phoneFor, Scheduler } from "../src/index.ts"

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

// A schedule turned off and on again counted from its run days before, was past, and ran within 30 s.
test("a schedule turned on again waits for its time", async () => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
  const base = { title: "A", goal: "do a", steps: null, platform: "android", schedule: { kind: "interval" as const, minutes: 30 } }
  const a = await localIntents.save({ ...base, enabled: true })
  const started: object[] = []
  const runs = { start: async (request: object) => (started.push(request), { finished: Promise.resolve({ status: "done", text: "done" }) }) }
  const scheduler = new Scheduler(runs as never, () => {})
  const t0 = new Date(2026, 11, 1, 8, 0)
  const at = async (minutes: number) => (scheduler.refresh(), scheduler.check(new Date(t0.getTime() + minutes * 60_000)))
  await at(0)
  await at(31)
  expect(started.length).toBe(1)
  await localIntents.save({ ...base, id: a.id, enabled: false })
  await at(40)
  await localIntents.save({ ...base, id: a.id, enabled: true })
  await at(100)
  await at(129)
  expect(started.length).toBe(1)
  await at(131)
  expect(started.length).toBe(2)
})

// A run that waited for the phone, then the computer slept until evening: the morning's run went out at 19:00.
test("a run waiting for the phone is dropped after the hour, not caught up after a sleep", async () => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
  await localIntents.save({ title: "A", goal: "do a", steps: null, platform: "android", enabled: true, schedule: { kind: "daily", time: "08:30" } })
  let phone = false
  const started: object[] = []
  const runs = { start: async (request: object) => {
    if (!phone) throw coded(new Error("no phone"), "no_phone", "run.start")
    return started.push(request), { finished: Promise.resolve({ status: "done", text: "done" }) }
  } }
  const scheduler = new Scheduler(runs as never, () => {})
  await scheduler.check(new Date(2026, 11, 1, 8, 0))
  await scheduler.check(new Date(2026, 11, 2, 8, 30))
  phone = true
  await scheduler.check(new Date(2026, 11, 2, 19, 0))
  expect(started).toEqual([])
})

test("an intent from the account whose schedule misses what it needs never runs, and is logged once", async () => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
  await localIntents.save({ title: "Broken", goal: "never", steps: null, platform: "android", enabled: true, schedule: { kind: "interval" } })
  const started: object[] = []
  const lines: string[] = []
  const runs = { start: async (request: object) => (started.push(request), { finished: Promise.resolve({ status: "done", text: "done" }) }) }
  const scheduler = new Scheduler(runs as never, (line) => lines.push(line))
  const t0 = new Date(2026, 11, 1, 8, 0)
  for (const minutes of [0, 1, 60]) await scheduler.check(new Date(t0.getTime() + minutes * 60_000))
  expect(started).toEqual([])
  expect(lines).toEqual(['"Broken" has an incomplete schedule and does not run'])
  expect(nextRuns(await localIntents.list())).toEqual({})
})

// An older version saved `minutes: 1000000000000`: after the upgrade the intent ran at every check, 30 s apart, and
// GET /schedule answered 500 with an Invalid Date for the whole list.
test("a stored schedule that cannot run is listed but never runs, and the one beside it still does", async () => {
  const dir = mkdtempSync(join(tmpdir(), "manina-"))
  process.env.MANINA_CONFIG_DIR = dir
  const base = { steps: null, platform: "android", enabled: true, goal: "never" }
  await localIntents.save({ ...base, title: "Huge", schedule: { kind: "interval", minutes: 1_000_000_000_000 } })
  await localIntents.save({ ...base, title: "Day 7", schedule: { kind: "weekly", time: "09:00", days: [7] } })
  const ok = await localIntents.save({ ...base, title: "OK", goal: "do ok", schedule: { kind: "interval", minutes: 30 } })
  const started: { goal: string }[] = []
  const runs = { start: async (request: { goal: string }) => (started.push(request), { finished: Promise.resolve({ status: "done", text: "done" }) }) }
  const scheduler = new Scheduler(runs as never, () => {})
  const t0 = new Date(2026, 11, 1, 8, 0)
  for (const seconds of [0, 30, 60]) await scheduler.check(new Date(t0.getTime() + seconds * 1000))
  expect(started).toEqual([])
  await scheduler.check(new Date(t0.getTime() + 31 * 60_000))
  expect(started.map((r) => r.goal)).toEqual(["do ok"])

  const { app } = createApp({ token: "t" })
  const list = async () => {
    const res = await app.request("/schedule", { headers: { Authorization: "Bearer t" } })
    expect(res.status).toBe(200)
    return ((await res.json()) as { schedules: { title: string; describes: string; next: string | null }[] }).schedules.map((row) => [row.title, row.describes, row.next])
  }
  const next = new Date(t0.getTime() + 61 * 60_000).toISOString()
  expect(await list()).toEqual([["Huge", "Incomplete schedule", null], ["Day 7", "Incomplete schedule", null], ["OK", "Every 30 min", next]])
  // A last run that is no date is as if the intent was not seen yet.
  writeFileSync(join(dir, "schedule-last.json"), JSON.stringify({ [ok.id!]: "garbage" }))
  expect(await list()).toEqual([["Huge", "Incomplete schedule", null], ["Day 7", "Incomplete schedule", null], ["OK", "Every 30 min", null]])
})

test("the phone is the flag's, else the intent's platform", () => {
  const intent = { title: "t", goal: "g", steps: null, schedule: null, enabled: true }
  expect(phoneFor({ ...intent, platform: "iphone" })).toBe("iphone")
  expect(phoneFor({ ...intent, platform: "iphone" }, "android:x")).toBe("android:x")
  expect(phoneFor({ ...intent, platform: "any" })).toBe("auto")
})

test("a server of another version that ran schedules is replaced by one that runs them", async () => {
  const dir = mkdtempSync(join(tmpdir(), "manina-"))
  // The old server, a process of its own: it says it runs schedules, and ends when asked.
  const old = Bun.spawn(["bun", "-e", `
    const server = Bun.serve({ port: 0, fetch(req) {
      if (new URL(req.url).pathname === "/shutdown") setTimeout(() => process.exit(0), 10)
      return Response.json({ version: "0.0.1", pid: process.pid, schedules: true })
    } })
    require("node:fs").writeFileSync(${JSON.stringify(join(dir, "server.json"))}, JSON.stringify({ port: server.port, token: "t", pid: process.pid, version: "0.0.1", schedules: true }))
  `])
  while (!existsSync(join(dir, "server.json"))) await Bun.sleep(20)
  const cli = (...args: string[]) => Bun.spawn(["bun", join(import.meta.dir, "../../cli/src/index.ts"), ...args], { env: { ...process.env, MANINA_CONFIG_DIR: dir }, stdout: "ignore", stderr: "ignore" }).exited
  try {
    expect(await cli("history")).toBe(0)
    expect(JSON.parse(readFileSync(join(dir, "server.json"), "utf8"))).toMatchObject({ version: VERSION, schedules: true })
    expect(await old.exited).toBe(0)
  } finally {
    await cli("serve", "--stop")
  }
}, 30_000)
