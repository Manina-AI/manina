import { afterAll, beforeEach, expect, test } from "bun:test"
import { chmodSync, closeSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { holdStatsOff, invalid, setStatsSink, VERSION } from "@manina/core"
import type { Socket } from "bun"
import { Database } from "bun:sqlite"
import { checkEvent, makeStats } from "../src/telemetry.ts"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

beforeEach(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-stats-"))
})
const stateFile = () => join(process.env.MANINA_CONFIG_DIR!, "telemetry.json")
const state = () => JSON.parse(readFileSync(stateFile(), "utf8"))

type Sent = { event: string; distinct_id: string; timestamp: string; uuid: string; properties: Record<string, unknown> }

/**
 * Stats as a release build keeps them, with what would be sent kept here: a batch is due at once (unless `due`
 * says otherwise), and the sender started then takes everything waiting, as if PostHog took it.
 */
function stats(options: { key?: string; env?: Record<string, string | undefined>; now?: () => number; due?: { count: number; wait: number }; start?: () => void } = {}) {
  const bodies: string[] = []
  let started = 0
  const drain = () => {
    started++
    for (let batch = s.claim(true); batch; batch = s.claim(false)) {
      bodies.push(batch.body)
      s.settle(batch, "sent")
    }
  }
  const s: ReturnType<typeof makeStats> = makeStats({
    key: options.key ?? "test-key",
    start: options.start ?? drain,
    env: options.env ?? {},
    now: options.now,
    due: options.due ?? { count: 1, wait: 0 },
  })
  const sent = () => bodies.flatMap((body) => JSON.parse(body).batch as Sent[])
  return { ...s, bodies, sent, started: () => started }
}
const command = { command: "run", subcommand: "", ok: true, agent: "none" } as const
/** The queue on disk, as another process sees it. */
const queue = () => new Database(join(process.env.MANINA_CONFIG_DIR!, "telemetry.lock"))
const lockFile = () => join(process.env.MANINA_CONFIG_DIR!, "telemetry.lock")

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

test.each([true, 3])("a previous notice (%s) is shown again, an upgrade is not a new install, and an invalid id is replaced", (noticed) => {
  writeFileSync(stateFile(), JSON.stringify({ id: "alice@example.com", noticed }))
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
  writeFileSync(stateFile(), JSON.stringify({ id: "old-id", noticed: 4, first: now.toISOString(), day: now.toLocaleDateString("sv"), funnel: ["first_run"] }))
  const s = stats({ now: () => now.getTime() })
  s.track("cli_command", command)
  s.flush()
  expect(s.sent()).toHaveLength(1)
  expect(state().id).toMatch(UUID)
  expect(s.sent()[0]!.distinct_id).toBe(state().id)
  expect(checkEvent(JSON.stringify(s.sent()[0]), state().id)).toEqual(s.sent()[0]!)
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
  // All of it in one batch, though noted over two days: the epoch stays here, and each event has a random id of its own.
  expect(s.bodies).toHaveLength(1)
  const body = JSON.parse(s.bodies[0]!)
  expect(Object.keys(body)).toEqual(["api_key", "batch"])
  expect(s.bodies[0]).not.toContain(state().epoch)
  expect(Object.keys(body.batch[0]).sort()).toEqual(["distinct_id", "event", "properties", "timestamp", "uuid"])
  expect(body.batch[0].distinct_id).toBe(state().id)
  for (const e of sent) expect(e.uuid).toMatch(UUID)
  expect(new Set(sent.map((e) => e.uuid)).size).toBe(sent.length)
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
  expect(state().noticed).toBe(4)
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
  expect(state().noticed).toBe(4)
})

test("held off by a client whose stats are off, the server drops what it noted and is waiting", () => {
  const s = stats()
  const other = stats()
  setStatsSink(s.track, s.hold)
  try {
    s.notice(() => {})
    s.track("phone_used", { via: "web", agent: "none" })
    other.track("cli_command", command)
    expect(s.pending()).toBe(4)
    holdStatsOff()
    // Only what another process (a command whose stats are on) noted is left, and no mark stays behind.
    expect(s.pending()).toBe(1)
    expect(existsSync(join(process.env.MANINA_CONFIG_DIR!, "telemetry.held", "x"))).toBe(false)
    expect(readdirSync(join(process.env.MANINA_CONFIG_DIR!, "telemetry.held"))).toEqual([])
    expect(s.offBecause()).toContain("a client whose stats are off")
    s.track("phone_used", { via: "web", agent: "none" })
    s.flush()
    expect(s.bodies).toEqual([])
  } finally {
    holdStatsOff(false)
    setStatsSink(undefined)
  }
})

test("a hold while the queue is busy is kept on disk: after the server ended, no other process sends what it noted", () => {
  const server = stats()
  setStatsSink(server.track, server.hold)
  try {
    server.notice(() => {})
    server.track("phone_used", { via: "web", agent: "none" })
    // Another connection holds the queue longer than the hold waits for it.
    const busy = queue()
    busy.run("BEGIN IMMEDIATE")
    holdStatsOff()
    busy.run("ROLLBACK")
    busy.close()
    expect(server.pending()).toBe(3)
  } finally {
    holdStatsOff(false)
    setStatsSink(undefined)
  }
  // The server has ended; a command notes its own and a batch is due.
  const s = stats()
  s.track("cli_command", command)
  s.flush()
  expect(s.sent().map((e) => e.event)).toEqual(["cli_command"])
  expect(s.pending()).toBe(0)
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

test("processes at once on one file: what each notes waits in one queue, and the first event of the day and each step of the way in are sent once in all", async () => {
  writeFileSync(stateFile(), JSON.stringify({ id: crypto.randomUUID(), noticed: 4, first: new Date().toISOString() }))
  const lines = await workers(Array.from({ length: 6 }, () => ["track", "15"]))
  expect(lines).not.toContain("FAILED")
  // None of them sent anything (a batch is not due yet): the next command takes it all.
  const s = stats()
  expect(s.pending()).toBe(92)
  s.flush()
  const sent = s.sent()
  expect(sent.filter((e) => e.event === "cli_command")).toHaveLength(90)
  expect(sent.filter((e) => e.event === "active_day")).toHaveLength(1)
  expect(sent.filter((e) => e.event === "funnel")).toHaveLength(1)
  expect(s.pending()).toBe(0)
}, 30_000)

test("processes at once on one file: the off setting saved by one is never written back by another, and the queue is empty after it", async () => {
  for (let round = 0; round < 3; round++) {
    writeFileSync(stateFile(), JSON.stringify({ id: crypto.randomUUID(), noticed: 4, first: new Date().toISOString() }))
    const lines = await workers([["track", "40"], ["track", "40"], ["off"], ["track", "40"]])
    expect(lines).not.toContain("FAILED")
    expect(state().off).toBe(true)
    expect(stats().pending()).toBe(0)
  }
}, 60_000)

// When a batch is due, and what the queue keeps.

test("a batch is due when enough are waiting or the oldest has waited long enough; a command that ends before only looks", () => {
  let now = Date.parse("2026-12-01T10:17:23.456Z")
  const s = stats({ now: () => now, due: { count: 5, wait: 15 * 60_000 } })
  s.notice(() => {})
  s.track("cli_command", command)
  s.flush()
  expect(s.started()).toBe(0)
  expect(s.pending()).toBe(3)
  now += 14 * 60_000
  s.flush()
  expect(s.started()).toBe(0)
  now += 60_000
  s.flush()
  expect(s.started()).toBe(1)
  expect(s.sent().map((e) => e.event)).toEqual(["active_day", "funnel", "cli_command"])
  expect(statSync(join(process.env.MANINA_CONFIG_DIR!, "telemetry.lock")).mode & 0o777).toBe(0o600)
  // Five waiting: due at once.
  for (let i = 0; i < 5; i++) s.track("cli_command", command)
  s.flush()
  expect(s.started()).toBe(2)
  expect(s.pending()).toBe(0)
})

test("one sender at a time: while one holds the sender's lock no other is started, and one started anyway posts nothing", async () => {
  let started = 0
  const s = stats({ start: () => started++ })
  s.notice(() => {})
  s.track("cli_command", command)
  const sender = new Database(join(process.env.MANINA_CONFIG_DIR!, "telemetry.send"))
  sender.run("BEGIN IMMEDIATE")
  s.flush()
  expect(started).toBe(0)
  expect(await s.send(host())).toBe(0)
  sender.close()
  s.flush()
  expect(started).toBe(1)
})

test("a sender started when no batch is due, or the way an older server starts it, posts nothing", async () => {
  received.length = 0
  reply = 200
  const s = stats({ due: { count: 10, wait: 15 * 60_000 } })
  s.notice(() => {})
  s.track("cli_command", command)
  expect(await s.send(host())).toBe(0)
  // An older server hands its sender a batch made the old way; the queue is due, and still left alone.
  const due = stats({ env: { MANINA_STATS: JSON.stringify({ api_key: "test-key", epoch: state().epoch, batch: [] }) } })
  for (let i = 0; i < 10; i++) due.track("cli_command", command)
  expect(await due.send(host())).toBe(0)
  expect(received).toEqual([])
  expect(s.pending()).toBe(13)
})

test("the queue keeps 1000 events at most and none older than a week", () => {
  let now = Date.parse("2026-12-01T10:17:23.456Z")
  const s = stats({ now: () => now, due: { count: 10_000, wait: 86_400_000 * 30 } })
  s.notice(() => {})
  s.track("cli_command", command)
  // Filled to just below the cap in one go, as many commands would.
  const db = queue()
  const [row] = db.query<{ epoch: string; origin: string; event: string }, []>("SELECT epoch, origin, event FROM events ORDER BY rowid DESC LIMIT 1").all()
  db.transaction(() => {
    for (let i = 0; i < 996; i++) {
      const uuid = crypto.randomUUID()
      db.run("INSERT INTO events (uuid, epoch, origin, at, event) VALUES (?, ?, ?, ?, ?)", [uuid, row!.epoch, row!.origin, now, row!.event.replace(/"uuid":"[^"]+"/, `"uuid":"${uuid}"`)])
    }
  })()
  db.close()
  expect(s.pending()).toBe(999)
  s.track("cli_command", command)
  s.track("cli_command", command)
  expect(s.pending()).toBe(1000)
  // The oldest went: the first event of the day first.
  const after = queue()
  expect(after.query<{ event: string }, []>("SELECT event FROM events ORDER BY at, rowid LIMIT 1").get()!.event).toContain('"funnel"')
  after.close()
  now += 7 * 86_400_000 + 1
  s.track("cli_command", command)
  // The week-old ones go when the queue is next looked at (here, by a command that ends); today's are kept.
  expect(s.pending()).toBe(1000)
  s.flush()
  expect(s.pending()).toBe(2)
})

// The sender: a process of its own that takes what is waiting from the queue and checks it all once more before
// it posts.

let reply = 200
const received: string[] = []
const standIn = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    received.push(`${req.method} ${new URL(req.url).pathname} ${await req.text()}`)
    return Response.json({ status: 1 }, { status: reply })
  },
})
afterAll(() => standIn.stop(true))
const host = () => `http://127.0.0.1:${standIn.port}`
const bodyOf = (line: string) => JSON.parse(line.slice("POST /batch/ ".length))

/** Stats with an event waiting and a batch due, for the sender here to take: none is started on its own. */
function waiting(o: { now?: () => number } = {}) {
  received.length = 0
  reply = 200
  const s = stats({ now: o.now, start: () => {} })
  s.notice(() => {})
  s.track("cli_command", command)
  return s
}

test("the sender posts what is waiting, as it checked it, to a local stand-in here, and it leaves the queue once taken", async () => {
  const s = waiting()
  expect(await s.send(host())).toBe(3)
  expect(received).toHaveLength(1)
  const body = bodyOf(received[0]!)
  expect(Object.keys(body)).toEqual(["api_key", "batch"])
  expect(body.api_key).toBe("test-key")
  expect(body.batch.map((e: Sent) => e.event)).toEqual(["active_day", "funnel", "cli_command"])
  for (const e of body.batch) expect(checkEvent(JSON.stringify(e), state().id)).toEqual(e)
  expect(s.pending()).toBe(0)
  expect(await s.send(host())).toBe(0)
  expect(received).toHaveLength(1)
})

test("a send that failed is tried again later, waiting longer each time, with the same events: at least once, and PostHog keeps one by its uuid", async () => {
  let now = Date.parse("2026-12-01T10:17:23.456Z")
  const s = waiting({ now: () => now })
  let started = 0
  const look = stats({ now: () => now, start: () => started++ })
  reply = 503
  expect(await s.send(host())).toBe(0)
  expect(s.pending()).toBe(3)
  // Not again for a minute, then for two after the second failure.
  look.flush()
  expect(started).toBe(0)
  now += 60_000
  look.flush()
  expect(started).toBe(1)
  expect(await s.send(host())).toBe(0)
  now += 60_000
  look.flush()
  expect(started).toBe(1)
  now += 60_000
  look.flush()
  expect(started).toBe(2)
  reply = 200
  expect(await s.send(host())).toBe(3)
  expect(s.pending()).toBe(0)
  expect(received).toHaveLength(3)
  const [first, second, third] = received.map(bodyOf)
  expect(second).toEqual(first)
  expect(third).toEqual(first)
  // A success starts the waits over.
  s.track("cli_command", command)
  reply = 503
  await s.send(host())
  now += 60_000
  look.flush()
  expect(started).toBe(3)
})

test("a batch PostHog refuses for good (a 4xx other than 408 and 429) leaves the queue", async () => {
  const s = waiting()
  reply = 400
  expect(await s.send(host())).toBe(0)
  expect(s.pending()).toBe(0)
  s.track("cli_command", command)
  reply = 429
  expect(await s.send(host())).toBe(0)
  expect(s.pending()).toBe(1)
})

test("the sender posts nothing when stats are off where it runs or were turned off after the events were noted", async () => {
  waiting()
  for (const [why, o] of [
    ["no key in this build", { key: "" }],
    ["off by its environment", { env: { DO_NOT_TRACK: "1" } }],
    ["in CI", { env: { CI: "1" } }],
  ] as const) {
    const other = stats(o)
    expect([why, await other.send(host())]).toEqual([why, 0])
  }
  expect(stats().pending()).toBe(3)
  // Turned off: what is waiting is gone, and it does not come back when they are on again.
  const s = stats()
  s.setOff(true)
  expect(s.pending()).toBe(0)
  s.setOff(false)
  expect(await s.send(host())).toBe(0)
  // Noted in an epoch that is not the file's: dropped, never sent.
  s.track("cli_command", command)
  const db = queue()
  db.run("UPDATE events SET epoch = '000000000000'")
  db.close()
  expect(await s.send(host())).toBe(0)
  expect(s.pending()).toBe(0)
  // The file unreadable.
  s.track("cli_command", command)
  writeFileSync(stateFile(), "{")
  expect(await s.send(host())).toBe(0)
  expect(received).toEqual([])
})

test("the sender drops anything in the queue that is not as this program makes it, and posts the rest", async () => {
  const s = waiting()
  const db = queue()
  const good = db.query<{ event: string }, []>("SELECT event FROM events WHERE event LIKE '%cli_command%'").get()!.event
  db.run("DELETE FROM events")
  const changed = (change: (e: any) => void) => {
    const copy = JSON.parse(good)
    change(copy)
    return JSON.stringify(copy)
  }
  const wrong = [
    changed((e) => (e.distinct_id = crypto.randomUUID())),
    changed((e) => (e.timestamp = "2026-12-01T10:17:23.456Z")),
    changed((e) => (e.uuid = "0190b2a0-7c3e-7f00-8000-000000000000")),
    changed((e) => delete e.uuid),
    changed((e) => (e.properties.goal = "SECRET")),
    changed((e) => (e.properties.command = "buy milk")),
    changed((e) => (e.properties.$geoip_disable = false)),
    changed((e) => (e.properties.$process_person_profile = true)),
    changed((e) => (e.$set = { name: "Alice" })),
    "SECRET",
  ]
  const epoch = state().epoch
  // Each under a uuid of its own in the queue; one row says another uuid than its event.
  for (const event of [...wrong, good]) db.run("INSERT INTO events (uuid, epoch, origin, at, event) VALUES (?, ?, 'x', ?, ?)", [event === good ? JSON.parse(good).uuid : crypto.randomUUID(), epoch, Date.now(), event])
  db.run("INSERT INTO events (uuid, epoch, origin, at, event) VALUES (?, ?, 'x', ?, ?)", [crypto.randomUUID(), epoch, Date.now(), good])
  db.close()
  expect(await s.send(host())).toBe(1)
  expect(received).toHaveLength(1)
  expect(received[0]).not.toContain("SECRET")
  expect(received[0]).not.toContain("Alice")
  expect(bodyOf(received[0]!).batch).toEqual([JSON.parse(good)])
  expect(s.pending()).toBe(0)
})

test.each(["sent", "refused"] as const)("an answer (%s) that comes after an off and on again takes out only what it was for, never what was noted since", (outcome) => {
  const s = stats({ start: () => {} })
  s.notice(() => {})
  s.track("cli_command", command)
  const batch = s.claim(true)!
  expect(batch.uuids).toHaveLength(3)
  stats().setOff(true)
  stats().setOff(false)
  s.track("phone_used", { via: "web", agent: "none" })
  const since = s.pending()
  expect(since).toBeGreaterThan(0)
  s.settle(batch, outcome)
  expect(s.pending()).toBe(since)
})

test("events an older version noted are sent with the version they say; anything else in its place is not", () => {
  const s = stats({ start: () => {} })
  s.notice(() => {})
  s.track("cli_command", command)
  const db = queue()
  const from = `"version":"${VERSION}"`
  db.run("UPDATE events SET event = replace(event, ?, ?) WHERE event LIKE '%\"active_day\"%'", [from, '"version":"0.1.9"'])
  db.run("UPDATE events SET event = replace(event, ?, ?) WHERE event LIKE '%\"funnel\"%'", [from, '"version":"buy milk"'])
  db.close()
  const batch = s.claim(true)!
  const sent = JSON.parse(batch.body).batch as Sent[]
  expect(sent.map((e) => [e.event, e.properties.version])).toEqual([
    ["active_day", "0.1.9"],
    ["cli_command", VERSION],
  ])
})

test("with the queue's database unreadable, off is still saved", () => {
  const s = stats()
  s.notice(() => {})
  for (const end of ["-wal", "-shm"]) rmSync(lockFile() + end, { force: true })
  writeFileSync(lockFile(), "not a database ".repeat(100))
  s.setOff(true)
  expect(state().off).toBe(true)
  expect(s.offBecause()).toContain("telemetry off")
})

test.skipIf(process.platform === "win32")("noting events leaves no file open, nor does a transaction that fails; and a failed one keeps neither the event nor its mark", () => {
  const s = stats({ start: () => {} })
  s.notice(() => {})
  expect(s.pending()).toBe(0)
  const open = () => readdirSync("/dev/fd").length
  const before = open()
  for (let i = 0; i < 50; i++) s.track("cli_command", command)
  expect(open()).toBe(before)
  expect(s.pending()).toBe(52)
  const db = queue()
  db.run("DELETE FROM events")
  db.run("DELETE FROM marks")
  db.run("CREATE TRIGGER refuse BEFORE INSERT ON marks BEGIN SELECT RAISE(ABORT, 'refused'); END")
  db.close()
  for (let i = 0; i < 20; i++) s.track("cli_command", command)
  expect(open()).toBe(before)
  expect(s.pending()).toBe(0)
  const again = queue()
  again.run("DROP TRIGGER refuse")
  again.close()
  s.track("cli_command", command)
  expect(s.claim(true)!.body).toContain('"active_day"')
  // What was counted once is in the queue's database, not in telemetry.json.
  expect(state().day).toBeUndefined()
})

test.skipIf(process.platform === "win32")("a queue file an older version left readable by others is made this account's only before anything is put in it", () => {
  const old = new Database(lockFile())
  old.run("BEGIN IMMEDIATE")
  old.run("COMMIT")
  old.close()
  chmodSync(lockFile(), 0o644)
  const s = stats({ start: () => {} })
  s.notice(() => {})
  s.track("cli_command", command)
  expect(s.pending()).toBe(3)
  for (const path of [lockFile(), lockFile() + "-wal"]) expect(statSync(path).mode & 0o777).toBe(0o600)
})

// Off and a hold are immediate: a sender with a batch on its way stops, and nothing of it is posted after.

/**
 * A sender in a process of its own (stats-worker.ts), its request held at a proxy here before even its TLS
 * handshake. `release` lets it go on; `after` is what the proxy got from it since.
 */
async function heldSender() {
  const got: string[] = []
  let socket: Socket | undefined
  const proxy = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: (s) => void (socket = s),
      data: (_s, data) => void got.push(data.toString("latin1")),
    },
  })
  const url = `http://127.0.0.1:${proxy.port}`
  const env = { ...process.env, NODE_ENV: "production", HTTPS_PROXY: url, https_proxy: url, NO_PROXY: "", no_proxy: "" }
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "stats-worker.ts"), "send", "https://stats.invalid"], { env, stdout: "ignore", stderr: "inherit" })
  for (let i = 0; i < 400 && !got.length; i++) await Bun.sleep(25)
  expect(got.join("")).toStartWith("CONNECT stats.invalid:443")
  return {
    child,
    async release() {
      try {
        socket?.write("HTTP/1.1 200 Connection established\r\n\r\n")
      } catch {}
      await Bun.sleep(500)
      proxy.stop(true)
      return got.slice(1)
    },
  }
}

test("turned off while a sender's batch waits for its connection, it is never posted: off returns once that sender has ended", async () => {
  const s = stats({ start: () => {}, due: { count: 10_000, wait: 86_400_000 } })
  s.notice(() => {})
  s.track("cli_command", command)
  const sender = await heldSender()
  const started = performance.now()
  stats().setOff(true)
  expect(performance.now() - started).toBeLessThan(5_000)
  expect(await sender.release()).toEqual([])
  // It ended because stats were turned off, and nothing it took is left.
  expect(await sender.child.exited).toBe(3)
  expect(s.pending()).toBe(0)
}, 30_000)

test("held off while a sender's batch waits for its connection, it is never posted", async () => {
  const server = stats({ start: () => {}, due: { count: 10_000, wait: 86_400_000 } })
  setStatsSink(server.track, server.hold)
  try {
    server.notice(() => {})
    server.track("phone_used", { via: "web", agent: "none" })
    const sender = await heldSender()
    holdStatsOff()
    expect(await sender.release()).toEqual([])
    expect(await sender.child.exited).toBe(3)
    expect(server.pending()).toBe(0)
  } finally {
    holdStatsOff(false)
    setStatsSink(undefined)
  }
}, 30_000)
