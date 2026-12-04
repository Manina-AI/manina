import { beforeAll, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { localIntents, VERSION } from "@manina/core"
import { lastRuns, nextRuns, phoneFor, Scheduler } from "../src/index.ts"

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

test("the phone is the flag's, else the intent's platform", () => {
  const intent = { title: "t", goal: "g", steps: null, schedule: null, enabled: true }
  expect(phoneFor({ ...intent, platform: "iphone" })).toBe("iphone")
  expect(phoneFor({ ...intent, platform: "iphone" }, "android:x")).toBe("android:x")
  expect(phoneFor({ ...intent, platform: "any" })).toBe("")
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
