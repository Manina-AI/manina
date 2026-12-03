import { afterAll, beforeEach, expect, test } from "bun:test"
import { chmodSync, closeSync, existsSync, mkdtempSync, openSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { holdStatsOff, invalid, setStatsSink } from "@manina/core"
import { checkBatch, makeStats, send } from "../src/telemetry.ts"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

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
/** A batch as the sender posts it: without the epoch it was noted in, which is for the sender alone. */
const posted = (body: string) => {
  const { epoch, ...rest } = JSON.parse(body)
  expect(epoch).toBe(state().epoch ?? "")
  return JSON.stringify(rest)
}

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
    s.flush()
    expect(s.offBecause()).toBeDefined()
    expect(said).toEqual([])
    expect(s.bodies).toEqual([])
  }
  const s = stats()
  s.notice(() => {})
  s.setOff(true)
  s.track("cli_command", command)
  s.flush()
  expect(s.offBecause()).toContain("telemetry off")
  expect(s.bodies).toEqual([])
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
  expect(s.sent().map((e) => e.event)).toEqual(["active_day", "funnel", "phone_used"])
})

test("a notice seen before this version is shown again, an upgrade is not a new install, and an id that is not a random UUID is replaced", () => {
  writeFileSync(stateFile(), JSON.stringify({ id: "alice@example.com", noticed: true }))
  const s = stats()
  s.track("cli_command", command)
  s.flush()
  expect(s.bodies).toEqual([])
  const said: string[] = []
  s.notice((text) => said.push(text))
  expect(said).toHaveLength(1)
  s.track("cli_command", command)
  s.flush()
  const sent = s.sent()
  expect(sent.find((e) => e.event === "funnel")!.properties).toMatchObject({ step: "first_run", new_install: false })
  expect(sent[0]!.distinct_id).toMatch(UUID)
  expect(JSON.stringify(sent)).not.toContain("alice")
  expect(state().id).toBe(sent[0]!.distinct_id)
})

test("a repaired id is saved before sending even when today and the first run were already counted", () => {
  const now = new Date()
  writeFileSync(stateFile(), JSON.stringify({ id: "old-id", noticed: 2, first: now.toISOString(), day: now.toLocaleDateString("sv"), funnel: ["first_run"] }))
  const s = stats({ now: () => now.getTime() })
  s.track("cli_command", command)
  s.flush()
  expect(s.sent()).toHaveLength(1)
  expect(state().id).toMatch(UUID)
  expect(s.sent()[0]!.distinct_id).toBe(state().id)
  expect(checkBatch(s.bodies[0]!, { key: "test-key", env: {} })).toBe(posted(s.bodies[0]!))
})

test("each step of the way in is sent once, the first event of a day says how long since the first run, and all of it is declared", () => {
  let now = Date.parse("2026-12-01T10:17:23.456Z")
  const s = stats({ now: () => now })
  s.notice(() => {})
  s.track("cli_command", { command: "iphone", subcommand: "pair", ok: true, agent: "none" })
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
    ["funnel", "pairing_started"],
    ["pairing_started", ""],
    ["pairing_started", ""],
    ["active_day", 2],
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
  expect(sent.map((e) => e.timestamp)).toEqual([...Array(6).fill("2026-12-01T10:00:00.000Z"), ...Array(4).fill("2026-12-03T10:00:00.000Z")])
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

test("only a direct command that did something on the phone is the first action; one that only looked is not", () => {
  const s = stats()
  s.notice(() => {})
  s.track("phone_used", { via: "phone", agent: "none", acted: false })
  s.track("phone_used", { via: "run", agent: "none" })
  expect(s.sent()).toEqual([])
  s.flush()
  expect(s.sent().filter((e) => e.event === "funnel").map((e) => e.properties.step)).toEqual(["first_run"])
  s.track("phone_used", { via: "phone", agent: "none", acted: true })
  s.flush()
  expect(s.sent().filter((e) => e.event === "funnel").map((e) => e.properties.step)).toEqual(["first_run", "first_action"])
})

// What was noted before stats were turned off is never sent after.

test("turned off by another process (a command, while the server holds events), what is waiting is not sent", () => {
  const server = stats()
  const command = stats()
  server.notice(() => {})
  server.track("phone_used", { via: "web", agent: "none" })
  expect(server.pending()).toBe(3)
  command.setOff(true)
  server.flush()
  expect(server.bodies).toEqual([])
  expect(server.pending()).toBe(0)
})

test("turned off in this process, what is waiting is dropped at once", () => {
  const s = stats()
  s.notice(() => {})
  s.track("phone_used", { via: "web", agent: "none" })
  s.setOff(true)
  expect(s.pending()).toBe(0)
  s.setOff(false)
  s.flush()
  expect(s.bodies).toEqual([])
})

test("turned off and on again by other processes, nothing noted before the off is sent, and what is noted after it is", () => {
  const server = stats()
  server.notice(() => {})
  server.track("cli_command", command)
  expect(server.pending()).toBe(3)
  // Two other commands: `manina telemetry off`, then `manina telemetry on`.
  stats().setOff(true)
  stats().setOff(false)
  expect(server.offBecause()).toBeUndefined()
  // Noted after it was on again: this one goes, in the same batch as those from before the off, which do not.
  server.track("phone_used", { via: "web", agent: "none" })
  server.flush()
  expect(server.sent().map((e) => e.event)).toEqual(["phone_used"])
  expect(server.pending()).toBe(0)
  // A batch made before the off is refused by the sender too.
  const before = stats()
  before.track("cli_command", command)
  stats().setOff(true)
  stats().setOff(false)
  before.flush()
  expect(before.bodies).toEqual([])
})

test("a notice that could not be shown is not taken as shown: nothing is sent, and it is shown at the next command", () => {
  const s = stats()
  s.notice(() => {
    throw new Error("EPIPE")
  })
  expect(existsSync(stateFile()) ? state().noticed : undefined).toBeUndefined()
  s.track("cli_command", command)
  s.flush()
  expect(s.bodies).toEqual([])
  const said: string[] = []
  s.notice((text) => said.push(text))
  expect(said).toHaveLength(1)
  expect(state().noticed).toBe(2)
  s.track("cli_command", command)
  s.flush()
  expect(s.sent().map((e) => e.event)).toContain("cli_command")
})

test("the CLI retries the notice after stderr could not be written", () => {
  const cli = [process.execPath, "--define", 'MANINA_TELEMETRY_KEY="test-key"', join(import.meta.dir, "../src/index.ts")]
  const env = { ...process.env, CI: "", DO_NOT_TRACK: "0", MANINA_TELEMETRY: "1", HTTPS_PROXY: "http://127.0.0.1:9", NO_PROXY: "" }
  const fd = openSync(import.meta.filename, "r")
  try {
    expect(Bun.spawnSync([...cli, "version"], { env, stderr: fd }).exitCode).toBe(0)
  } finally {
    closeSync(fd)
  }
  expect(existsSync(stateFile())).toBe(false)
  const retry = Bun.spawnSync([...cli, "--json", "telemetry", "on"], { env, stderr: "pipe" })
  expect(retry.exitCode).toBe(0)
  expect(retry.stderr.toString()).toContain("anonymous usage stats")
  expect(state().noticed).toBe(2)
})

test("held off by a client whose stats are off, the server drops what is waiting and stops the senders going", () => {
  const s = stats()
  setStatsSink(s.track, s.hold)
  try {
    s.notice(() => {})
    s.track("phone_used", { via: "web", agent: "none" })
    holdStatsOff()
    expect(s.pending()).toBe(0)
    expect(s.recalled()).toBe(1)
    expect(s.offBecause()).toContain("a client whose stats are off")
    s.track("phone_used", { via: "web", agent: "none" })
    s.flush()
    expect(s.bodies).toEqual([])
  } finally {
    holdStatsOff(false)
    setStatsSink(undefined)
  }
})

test("a stats file that cannot be read turns stats off and is not written over, until they are turned on", () => {
  writeFileSync(stateFile(), '{"id": "5e1c0a4e-9f3b-4c2a-8d7e-1a2b3c4d5e6f", "off": tr')
  const s = stats()
  expect(s.offBecause()).toContain("could not be read")
  s.notice(() => {})
  s.track("cli_command", command)
  s.flush()
  expect(s.bodies).toEqual([])
  expect(readFileSync(stateFile(), "utf8")).toContain('"off": tr')
  s.setOff(false)
  expect(s.offBecause()).toBeUndefined()
  expect(state().id).toMatch(UUID)
})

test("an invalid saved opt-out stays untouched until an explicit opt-in", () => {
  const raw = JSON.stringify({ id: crypto.randomUUID(), off: "true", noticed: 2 })
  writeFileSync(stateFile(), raw)
  const s = stats()
  s.notice(() => { throw new Error("unexpected notice") })
  s.track("cli_command", command)
  s.flush()
  expect(s.offBecause()).toContain("could not be read")
  expect(s.bodies).toEqual([])
  expect(readFileSync(stateFile(), "utf8")).toBe(raw)
  s.setOff(false)
  expect(s.offBecause()).toBeUndefined()
})

test("an off setting that cannot be saved is an error, never taken as done", () => {
  const s = stats()
  s.notice(() => {})
  chmodSync(process.env.MANINA_CONFIG_DIR!, 0o500)
  try {
    expect(() => s.setOff(true)).toThrow()
  } finally {
    chmodSync(process.env.MANINA_CONFIG_DIR!, 0o700)
  }
})

// Two processes on one file: what each claims once is claimed once, and the off setting is never lost.

test("another process stepping in between (here, while the time is taken), each first is still sent once and off stays off", () => {
  const other = stats()
  let between: (() => void) | undefined
  const s = stats({
    now: () => {
      const once = between
      between = undefined
      once?.()
      return Date.now()
    },
  })
  other.notice(() => {})
  between = () => other.track("cli_command", command)
  s.track("cli_command", command)
  s.flush()
  other.flush()
  const all = [...s.sent(), ...other.sent()]
  expect(all.filter((e) => e.event === "active_day")).toHaveLength(1)
  expect(all.filter((e) => e.properties.step === "first_run")).toHaveLength(1)
  const before = s.bodies.length
  between = () => other.setOff(true)
  s.track("cli_command", command)
  s.flush()
  expect(state().off).toBe(true)
  expect(s.bodies.length).toBe(before)
})

/** Run stats-worker.ts in processes of their own, all at once. */
async function workers(runs: string[][]): Promise<string[]> {
  const going = runs.map((args) =>
    Bun.spawn([process.execPath, join(import.meta.dir, "stats-worker.ts"), ...args], { env: { ...process.env, NODE_ENV: "production" }, stdout: "pipe", stderr: "inherit" }),
  )
  const outs = await Promise.all(going.map(async (child) => (await new Response(child.stdout).text()) + ((await child.exited) === 0 ? "" : "FAILED")))
  return outs.flatMap((out) => out.split("\n")).filter(Boolean)
}

test("processes at once on one file: the first event of the day and each step of the way in are sent once in all", async () => {
  writeFileSync(stateFile(), JSON.stringify({ id: crypto.randomUUID(), noticed: 2, first: new Date().toISOString() }))
  const lines = await workers(Array.from({ length: 6 }, () => ["track", "15"]))
  expect(lines).not.toContain("FAILED")
  const sent = lines.flatMap((line) => JSON.parse(line).batch as Sent[])
  expect(sent.filter((e) => e.event === "cli_command")).toHaveLength(90)
  expect(sent.filter((e) => e.event === "active_day")).toHaveLength(1)
  expect(sent.filter((e) => e.event === "funnel")).toHaveLength(1)
}, 30_000)

test("processes at once on one file: the off setting saved by one is never written back by another", async () => {
  for (let round = 0; round < 3; round++) {
    writeFileSync(stateFile(), JSON.stringify({ id: crypto.randomUUID(), noticed: 2, first: new Date().toISOString() }))
    const lines = await workers([["track", "40"], ["track", "40"], ["off"], ["track", "40"]])
    expect(lines).not.toContain("FAILED")
    expect(state().off).toBe(true)
  }
}, 60_000)

// The sender: a process of its own that is handed a batch, and checks it all once more before it posts.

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

test("the sender posts nothing when stats were turned off after the batch was made, or anything is not as this program makes it", async () => {
  received.length = 0
  const { s, body } = batch()
  const parsed = JSON.parse(body)
  const changed = (change: (b: any) => void) => {
    const copy = structuredClone(parsed)
    change(copy)
    return JSON.stringify(copy)
  }
  const refused: [string, { body?: string; key?: string; env?: Record<string, string> }][] = [
    ["no key in this build", { key: "" }],
    ["off by its environment", { env: { DO_NOT_TRACK: "1" } }],
    ["in CI", { env: { CI: "1" } }],
    ["another project's key", { key: "other-key" }],
    ["another id", { body: changed((b) => (b.batch[0].distinct_id = crypto.randomUUID())) }],
    ["a time to the millisecond", { body: changed((b) => (b.batch[0].timestamp = "2026-12-01T10:17:23.456Z")) }],
    ["an undeclared property", { body: changed((b) => (b.batch[0].properties.goal = "SECRET")) }],
    ["an undeclared word", { body: changed((b) => (b.batch[0].properties.command = "buy milk")) }],
    ["a place looked up", { body: changed((b) => (b.batch[0].properties.$geoip_disable = false)) }],
    ["a person profile", { body: changed((b) => (b.batch[0].properties.$process_person_profile = true)) }],
    ["more in the envelope", { body: changed((b) => (b.batch[0].$set = { name: "Alice" })) }],
    ["more beside the batch", { body: changed((b) => (b.sent_at = "x")) }],
    ["no batch", { body: "{}" }],
    ["not JSON", { body: "SECRET" }],
  ]
  for (const [why, o] of refused) expect([why, await send({ body, key: "test-key", env: {}, host: host(), ...o })]).toEqual([why, false])
  // Turned off after the batch was made: by the setting, also when it is on again by the time it is sent, and the file unreadable.
  s.setOff(true)
  expect(await send({ body, key: "test-key", env: {}, host: host() })).toBe(false)
  s.setOff(false)
  expect(s.offBecause()).toBeUndefined()
  expect(await send({ body, key: "test-key", env: {}, host: host() })).toBe(false)
  writeFileSync(stateFile(), "{")
  expect(await send({ body, key: "test-key", env: {}, host: host() })).toBe(false)
  expect(received).toEqual([])
})
