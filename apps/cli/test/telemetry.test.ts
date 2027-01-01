import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { invalid, VERSION } from "@manina/core"
import { doctorStat } from "../src/doctor.ts"
import { checkBatch, makeStats, send } from "../src/telemetry.ts"


beforeEach(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-stats-"))
})
const stateFile = () => join(process.env.MANINA_CONFIG_DIR!, "telemetry.json")
const state = () => JSON.parse(readFileSync(stateFile(), "utf8"))

type Sent = { event: string; distinct_id: string; timestamp: string; properties: Record<string, unknown> }

/** Stats as a release build keeps them, with what would be sent kept here. */
function stats(options: { key?: string; env?: Record<string, string | undefined>; now?: () => number } = {}) {
  const bodies: string[] = []
  let recalled = 0
  const s = makeStats({ key: options.key ?? "test-key", deliver: (body) => bodies.push(body), recall: () => recalled++, env: options.env ?? {}, now: options.now })
  const sent = () => bodies.flatMap((body) => JSON.parse(body).batch as Sent[])
  return { ...s, bodies, sent, recalled: () => recalled }
}
const command = { command: "run", subcommand: "", ok: true, agent: "none" } as const
/** A direct command that failed on an Android phone, with its code. */
const failed = { command: "tap", subcommand: "", ok: false, agent: "none", failure_code: "unauthorized", failure_stage: "android.adb", error_class: "Error" } as const
/** A batch as the sender posts it: without the epoch it was noted in, which is for the sender alone. */
const posted = (body: string) => {
  const { epoch, ...rest } = JSON.parse(body)
  expect(epoch).toBe(state().epoch ?? "")
  return JSON.stringify(rest)
}

test("the doctor result carries both the CLI version and the outcome of the version check", () => {
  const s = stats()
  s.notice(() => {})
  s.track("doctor_ended", doctorStat([{ name: "version", ok: false, saw: "unavailable" }], false))
  s.flush()
  const report = s.sent().find(e => e.event === "doctor_ended")
  expect(report?.properties).toMatchObject({ version: VERSION, version_check: "fail", ready: false })
})

test("a build from source sends nothing, and says why", () => {
  const s = stats({ key: "" })
  expect(s.offBecause()).toContain("build from source")
  const said: string[] = []
  s.notice((text) => said.push(text))
  s.track("cli_command", command)
  s.flush()
  expect(said).toEqual([])
  expect(s.bodies).toEqual([])
})

test("turned off by the environment or by `manina telemetry off`, nothing is noted and no notice is shown", () => {
  for (const env of [{ DO_NOT_TRACK: "1" }, { MANINA_TELEMETRY: "0" }, { MANINA_TELEMETRY: "off" }, { CI: "true" }]) {
    const s = stats({ env })
    const said: string[] = []
    s.notice((text) => said.push(text))
    s.track("cli_command", command)
    s.track("cli_command", failed)
    s.flush()
    expect(s.offBecause()).toBeDefined()
    expect(said).toEqual([])
    expect(s.bodies).toEqual([])
  }
  const s = stats()
  s.notice(() => {})
  s.setOff(true)
  s.track("cli_command", command)
  s.track("cli_command", failed)
  s.flush()
  expect(s.offBecause()).toContain("telemetry off")
  expect(s.bodies).toEqual([])
})

test("an install reports only its outcome and leaves first use to the first command", () => {
  const s = stats()
  const notices: string[] = []
  const show = (text: string) => notices.push(text)
  s.notice(show, "7")
  s.track("install_ended", { kind: "new", script: "sh", result: "succeeded" })
  s.flush()
  expect(s.sent().map((e) => e.event)).toEqual(["install_ended"])
  s.notice(show)
  expect(notices).toHaveLength(0)
  s.track("cli_command", command)
  s.flush()
  expect(s.sent().map((e) => e.event)).toEqual(["install_ended", "active_day", "funnel", "cli_command"])
  expect(s.sent()[2]!.properties.step).toBe("first_run")
})

test("nothing is sent before the notice was shown in a terminal, and the notice is shown once", () => {
  const s = stats()
  // The server notes this before any command said so: it is dropped.
  s.track("phone_used", { via: "web", agent: "none" })
  s.flush()
  expect(s.bodies).toEqual([])
  const said: string[] = []
  s.notice((text) => said.push(text))
  s.notice((text) => said.push(text))
  expect(said).toHaveLength(1)
  expect(said[0]).toContain("never goals, screens, apps or what you type")
  expect(said[0]).toContain("manina telemetry off")
  s.track("phone_used", { via: "web", agent: "none" })
  s.flush()
  expect(s.sent().map((e) => e.event)).toEqual(["active_day", "funnel", "funnel", "phone_used"])
})

test("each step of the way in is sent once, the first event of a day says how long since the first run, and all of it is declared", () => {
  let now = Date.parse("2026-12-01T10:17:23.456Z")
  const s = stats({ now: () => now })
  s.notice(() => {})
  s.track("cli_command", { command: "iphone", subcommand: "pair", ok: true, agent: "none" })
  s.track("cli_command", { command: "doctor", subcommand: "", ok: false, agent: "none", failure_code: "no_phone" })
  now += 3 * 60_000
  s.track("pairing_started", {})
  s.track("pairing_started", {})
  now += 2 * 86_400_000
  s.track("run_ended", { status: "done", actions: 3 })
  s.flush()
  const sent = s.sent()
  expect(sent.map((e) => [e.event, e.properties.step ?? e.properties.days_since_first ?? ""])).toEqual([
    ["active_day", 0],
    ["funnel", "first_run"],
    ["cli_command", ""],
    ["funnel", "doctor_run"],
    ["funnel", "stuck_no_phone"],
    ["cli_command", ""],
    ["funnel", "pairing_started"],
    ["pairing_started", ""],
    ["pairing_started", ""],
    ["active_day", 2],
    ["funnel", "phone_found"],
    ["funnel", "first_action"],
    ["funnel", "first_done"],
    ["run_ended", ""],
  ])
  expect(sent.find((e) => e.properties.step === "pairing_started")!.properties).toMatchObject({ since_first: "1_5m", new_install: true })
  for (const e of sent) expect(invalid(e.event, e.properties)).toBeUndefined()
  const body = JSON.parse(s.bodies[0]!)
  expect(Object.keys(body)).toEqual(["api_key", "epoch", "batch"])
  expect(body.epoch).toBe(state().epoch)
  expect(Object.keys(body.batch[0]).sort()).toEqual(["distinct_id", "event", "properties", "timestamp"])
  expect(body.batch[0].distinct_id).toBe(state().id)
  // The time to the hour, never the minute or the millisecond; and PostHog makes no profile and looks up no place.
  expect(sent.map((e) => e.timestamp)).toEqual([...Array(9).fill("2026-12-01T10:00:00.000Z"), ...Array(5).fill("2026-12-03T10:00:00.000Z")])
  for (const e of sent) expect(e.properties).toMatchObject({ $process_person_profile: false, $geoip_disable: true })
})

test("an event that is not declared is not sent, whoever notes it", () => {
  const s = stats()
  s.notice(() => {})
  s.track("cli_command", { command: "buy milk" } as never)
  s.track("goal" as never, {})
  s.flush()
  expect(s.bodies).toEqual([])
})

test("turned off by another process (a command, while the server holds events), what is waiting is not sent", () => {
  const server = stats()
  const command = stats()
  server.notice(() => {})
  server.track("phone_used", { via: "web", agent: "none" })
  expect(server.pending()).toBe(4)
  command.setOff(true)
  server.flush()
  expect(server.bodies).toEqual([])
  expect(server.pending()).toBe(0)
})

const received: string[] = []
const standIn = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    received.push(`${req.method} ${new URL(req.url).pathname} ${await req.text()}`)
    return Response.json({ status: 1 })
  },
})
afterAll(() => standIn.stop(true))
const host = () => `http://127.0.0.1:${standIn.port}`

/** A batch as this program makes it, and the stats that made it. */
function batch() {
  const s = stats()
  s.notice(() => {})
  s.track("cli_command", command)
  s.flush()
  return { s, body: s.bodies[0]! }
}

test("the sender posts a batch it has checked, made again from what it checked, to a local stand-in here", async () => {
  received.length = 0
  const { body } = batch()
  expect(await send({ body, key: "test-key", env: {}, host: host() })).toBe(true)
  expect(received).toEqual([`POST /batch/ ${checkBatch(body, { key: "test-key", env: {} })}`])
  expect(received[0]!.slice("POST /batch/ ".length)).toBe(posted(body))
})

test("screen reads between Bluetooth failures change nothing; a pause of half an hour reports the failure again", () => {
  let now = Date.parse("2026-12-01T10:00:00.000Z")
  const server = stats({ now: () => now })
  server.notice(() => {})
  const tap = { ...command, command: "tap", ok: false, failure_stage: "phones.ready", failure_code: "bluetooth_not_connected" } as const
  // An agent reading the screen (works without Bluetooth) and tapping (fails), one process per command.
  const loop = (times: number) => {
    const events: string[] = []
    for (let i = 0; i < times; i++) {
      for (const [event, props] of [["phone_used", { via: "phone", acted: false }], ["cli_command", tap]] as const) {
        const cli = stats({ now: () => now })
        cli.track(event, props)
        cli.flush()
        events.push(...cli.sent().map((e) => e.event))
        now += 10_000
      }
    }
    return events.filter((e) => e === "cli_command")
  }
  expect(loop(20)).toEqual(["cli_command"])
  now += 30 * 60_000
  const cli = stats({ now: () => now })
  cli.track("cli_command", tap)
  cli.flush()
  expect(cli.sent().map((e) => [e.event, e.properties.commands, e.properties.lasted])).toEqual([["bluetooth_retries", 19, "5_15m"], ["cli_command", undefined, undefined]])
  // A tap that reached the phone is a change: the next failure is said again.
  expect(loop(3)).toEqual([])
  const acted = stats({ now: () => now })
  acted.track("phone_used", { via: "phone", acted: true })
  acted.flush()
  expect(acted.sent().filter((e) => e.event === "bluetooth_retries").map((e) => [e.event, e.properties.commands])).toEqual([["bluetooth_retries", 3]])
  expect(loop(2)).toEqual(["cli_command"])
})

test("scripted status repeats are counted across processes, preserving changes, actions and recovery", () => {
  let now = Date.now()
  const fresh = () => stats({ now: () => now })
  fresh().notice(() => {})
  const android = { ...failed, via: "cli", command: "android", failure_code: "several_phones", adb_command: "devices" }
  const doctor = { ready: false, iphone: "fail", phone: "ok" }
  const check = (ok = false) => {
    const s = fresh()
    s.track("cli_command", ok ? { command: "android", ok, via: "cli" } : { ...android, ms: now % 100 }, "android")
    s.flush()
    now += 2001
    return s.sent().filter(e => ["check_retries", "cli_command"].includes(e.event)).map(e => [e.event, e.properties.repeats])
  }
  expect(check()).toEqual([["cli_command", undefined]])
  expect(check()).toEqual([])
  const s = fresh()
  s.track("doctor_ended", doctor, "doctor")
  s.track("doctor_ended", doctor, "doctor")
  s.track("doctor_ended", { ...doctor, phone: "fail" }, "doctor")
  s.track("cli_command", android)
  s.track("cli_command", { ...android, command: "tap" })
  s.flush()
  expect(s.sent().map(e => e.event)).toEqual(["doctor_ended", "check_retries", "doctor_ended", "cli_command", "cli_command"])
  expect(check()).toEqual([])
  expect(check(true)).toEqual([["check_retries", 2], ["cli_command", undefined]])
  expect(check()).toEqual([["cli_command", undefined]])
  expect(check()).toEqual([])
  now += 10 * 60_000
  expect(check()).toEqual([["check_retries", 1]])
  now += 31 * 60_000
  expect(check()).toEqual([["check_retries", 1], ["cli_command", undefined]])
  fresh().setOff(true)
  expect(state().checks).toBeUndefined()
})

test("other redirected commands failing on the same missing phone again are one event and a count, a different command is its own", () => {
  let now = Date.now()
  const s = stats({ now: () => now })
  s.notice(() => {})
  const miss = { ...failed, via: "cli", command: "screen", failure_code: "several_phones", failure_stage: "phones.ready" }
  for (let i = 0; i < 5; i++, now += 2000) s.track("cli_command", { ...miss, ms: i }, "other")
  s.track("cli_command", { ...miss, command: "tap" }, "other")
  s.flush()
  const events = s.sent().filter(e => ["check_retries", "cli_command"].includes(e.event))
  expect(events.map(e => [e.event, e.properties.command ?? e.properties.check, e.properties.repeats])).toEqual([
    ["cli_command", "screen", undefined],
    ["check_retries", "other", 4],
    ["cli_command", "tap", undefined],
  ])
})

test("continuous scripted doctor failures keep the first failure and report counts every ten minutes", () => {
  let now = Date.now()
  const s = stats({ now: () => now })
  s.notice(() => {})
  const error = { ...failed, command: "doctor", via: "cli", failure_stage: "cli", failure_code: "bluetooth_not_connected" }
  for (let i = 0; i <= 150; i++, now += 5000) s.track("cli_command", { ...error, ms: i }, "doctor")
  s.track("cli_command", { ...error, failure_code: "not_mirroring" }, "doctor")
  s.flush()
  const events = s.sent().filter(e => ["check_retries", "cli_command"].includes(e.event))
  expect(events.map(e => [e.event, e.properties.failure_code, e.properties.repeats])).toEqual([
    ["cli_command", "bluetooth_not_connected", undefined],
    ["check_retries", "bluetooth_not_connected", 119],
    ["check_retries", "bluetooth_not_connected", 31],
    ["cli_command", "not_mirroring", undefined],
  ])
})

test("a tap at x, y says whether the help, doctor or the model came before it, until half an hour's pause or stats are turned off", () => {
  let now = Date.parse("2026-12-01T10:00:00.000Z")
  const s = stats({ now: () => now })
  s.notice(() => {})
  const signedIn = { signedIn: true, help: false }
  const tap = { command: "tap", form: "tap_xy" } as const
  expect(s.recall(tap, { signedIn: false, help: false })).toEqual({ help_before: false, doctor_before: false, model_before: false })
  expect(s.recall({ command: "doctor" }, { ...signedIn, credit: "has" })).toEqual({ credit: "has" })
  now += 20 * 60_000
  expect(s.recall({ command: "find", form: "find" }, signedIn)).toEqual({ credit: "has" })
  now += 20 * 60_000
  // Another process, from the file alone.
  expect(stats({ now: () => now }).recall(tap, signedIn)).toEqual({ credit: "has", help_before: false, doctor_before: true, model_before: true })
  now += 31 * 60_000
  expect(s.recall(tap, signedIn)).toEqual({ credit: "has", help_before: false, doctor_before: false, model_before: false })
  expect(s.recall({ command: "login" }, signedIn)).toEqual({ credit: "unknown" })
  s.setOff(true)
  expect(s.recall(tap, signedIn)).toEqual({})
  expect(state().session).toBeUndefined()
})

test("a scripted check that backs off past ten seconds is one event, its count sent with the next change", () => {
  let now = Date.now()
  const s = stats({ now: () => now })
  s.notice(() => {})
  const miss = { ...failed, via: "cli", command: "screen", failure_code: "several_phones", failure_stage: "phones.ready" }
  // The waits poll.ts makes: 0.5 s doubling up to its cap, jitter included.
  for (const wait of [0, 500, 1000, 2000, 4000, 8000, 16000, 30000, 37000]) {
    now += wait
    s.track("cli_command", { ...miss, ms: wait }, "other")
  }
  s.track("cli_command", { ...miss, command: "tap" }, "other")
  s.flush()
  expect(s.sent().filter(e => ["check_retries", "cli_command"].includes(e.event)).map(e => [e.event, e.properties.repeats])).toEqual([["cli_command", undefined], ["check_retries", 8], ["cli_command", undefined]])
})

test("a check repeated about once a minute for an hour is six counts, not one event each", () => {
  let now = Date.now()
  const s = stats({ now: () => now })
  s.notice(() => {})
  const miss = { ...failed, via: "cli", command: "android", failure_code: "several_phones", adb_command: "devices" }
  for (let i = 0; i < 60; i++, now += 61_000) s.track("cli_command", { ...miss, ms: i }, "android")
  s.flush()
  const events = s.sent().filter(e => ["check_retries", "cli_command"].includes(e.event))
  expect(events.filter(e => e.event === "cli_command")).toHaveLength(1)
  expect(events.filter(e => e.event === "check_retries").length).toBeLessThanOrEqual(7)
  expect(events.filter(e => e.event === "check_retries").reduce((n, e) => n + Number(e.properties.repeats), 0)).toBeGreaterThanOrEqual(45)
})

test("an agent's tool calls that fail on the same missing phone again are one event and a count, as scripted ones are", () => {
  let now = Date.now()
  const s = stats({ now: () => now })
  s.notice(() => {})
  const miss = { ...failed, via: "mcp", command: "tap", failure_code: "several_phones", failure_stage: "phones.pick" }
  for (let i = 0; i < 6; i++, now += 3000) s.track("cli_command", { ...miss, ms: i })
  s.track("cli_command", { ...miss, command: "screen" })
  s.flush()
  expect(s.sent().filter(e => ["check_retries", "cli_command"].includes(e.event)).map(e => [e.event, e.properties.command ?? e.properties.check, e.properties.repeats])).toEqual([
    ["cli_command", "tap", undefined],
    ["check_retries", "other", 5],
    ["cli_command", "screen", undefined],
  ])
})
