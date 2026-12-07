import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { intentBody } from "@manina/contracts"
import { describeSchedule, findIntent, intentStore, nextRun, parseSchedule } from "../src/index.ts"

// The settings folder this file was started with, put back after every test (one that fails too): a test that
// sets its own leaves neither it nor an unset one (the real folder) to the tests after it.
import { afterEach } from "bun:test"
const configBefore = process.env.MANINA_CONFIG_DIR
afterEach(() => {
  if (configBefore === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = configBefore
})

test("the next run is the first one strictly after", () => {
  const after = new Date(2026, 10, 29, 10, 0) // a Sunday
  expect(nextRun({ kind: "daily", time: "09:00" }, after)).toEqual(new Date(2026, 10, 30, 9, 0))
  expect(nextRun({ kind: "daily", time: "11:30" }, after)).toEqual(new Date(2026, 10, 29, 11, 30))
  expect(nextRun({ kind: "weekly", time: "09:00", days: [3] }, after)).toEqual(new Date(2026, 11, 2, 9, 0))
  expect(nextRun({ kind: "interval", minutes: 30 }, after)).toEqual(new Date(2026, 10, 29, 10, 30))
})

// An interval with no minutes was saved, then ran on every check and was listed as "Every undefined min".
test("a schedule missing what its kind needs is refused, and one from the account never runs", () => {
  const intent = { title: "t", goal: "g" }
  for (const schedule of [{ kind: "interval" }, { kind: "interval", minutes: 2 }, { kind: "daily" }, { kind: "daily", time: "8:30am" }, { kind: "weekly", time: "09:00", days: [] }, { kind: "weekly", time: "09:00", days: [7] }, { kind: "interval", minutes: 1_000_000_000_000 }])
    expect(intentBody.safeParse({ ...intent, schedule }).success).toBe(false)
  expect(intentBody.parse({ ...intent, schedule: { kind: "interval", minutes: 30 } }).schedule).toEqual({ kind: "interval", minutes: 30 })
  expect(nextRun({ kind: "interval" }, new Date())).toBeNull()
  expect(nextRun({ kind: "weekly", time: "09:00" }, new Date())).toBeNull()
  expect(nextRun({ kind: "interval", minutes: 1_000_000_000_000 }, new Date())).toBeNull()
  expect(nextRun({ kind: "interval", minutes: 30 }, new Date("garbage"))).toBeNull()
  expect(describeSchedule({ kind: "daily" })).toBe("Incomplete schedule")
})

test("schedule flags are read and described", () => {
  expect(parseSchedule({ weekly: "mon,Wednesday@09:00" })).toEqual({ kind: "weekly", time: "09:00", days: [1, 3] })
  expect(describeSchedule(parseSchedule({ weekly: "wed,mon@09:00" }))).toBe("Mon, Wed 09:00")
  expect(() => parseSchedule({ every: "1m" })).toThrow("5m to 168h")
  expect(() => parseSchedule({ daily: "8:30am" })).toThrow("HH:MM")
  expect(describeSchedule(parseSchedule({ every: "2h" }))).toBe("Every 120 min")
  expect(parseSchedule({})).toBeNull()
})

test("with no account, intents are kept on this computer", async () => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
  const store = intentStore()
  expect(store.kind).toBe("local")
  const saved = await store.save({ title: "Wi-Fi", goal: "Open Wi-Fi", steps: null, platform: "", schedule: null, enabled: true })
  expect(saved).toMatchObject({ platform: "any" })
  await store.save({ ...saved, goal: "Open WLAN" })
  const list = await store.list()
  expect(list.map((i) => i.goal)).toEqual(["Open WLAN"])
  expect(findIntent(list, "wi-fi").id).toBe(saved.id!)
  expect(() => findIntent(list, "nope")).toThrow("no intent")
  await store.remove(saved.id!)
  expect(await store.list()).toEqual([])
  delete process.env.MANINA_CONFIG_DIR
})
