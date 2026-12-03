import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { invalid } from "@manina/core"
import { makeStats, send } from "../src/telemetry.ts"

beforeEach(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-stats-"))
})

/** Stats as a release build keeps them, with what would be sent kept here. */
function stats(options: { key?: string; env?: Record<string, string | undefined>; now?: () => number } = {}) {
  const bodies: string[] = []
  const s = makeStats({ key: options.key ?? "test-key", deliver: (body) => bodies.push(body), env: options.env ?? {}, now: options.now })
  const sent = () => bodies.flatMap((body) => JSON.parse(body).batch as { event: string; properties: Record<string, unknown> }[])
  return { ...s, bodies, sent }
}

test("a build from source sends nothing, and says why", () => {
  const s = stats({ key: "" })
  expect(s.offBecause()).toContain("build from source")
  const said: string[] = []
  s.notice((text) => said.push(text))
  s.track("cli_command", { command: "run" })
  s.flush()
  expect(said).toEqual([])
  expect(s.bodies).toEqual([])
})

test("turned off by the environment or by `manina telemetry off`, nothing is noted and no notice is shown", () => {
  for (const env of [{ DO_NOT_TRACK: "1" }, { MANINA_TELEMETRY: "0" }, { MANINA_TELEMETRY: "off" }, { CI: "true" }]) {
    const s = stats({ env })
    const said: string[] = []
    s.notice((text) => said.push(text))
    s.track("cli_command", { command: "run" })
    s.flush()
    expect(s.offBecause()).toBeDefined()
    expect(said).toEqual([])
    expect(s.bodies).toEqual([])
  }
  const s = stats()
  s.notice(() => {})
  s.setOff(true)
  s.track("cli_command", { command: "run" })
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

test("a notice seen before this version is shown again, and an upgrade is not counted as a new install", () => {
  writeFileSync(join(process.env.MANINA_CONFIG_DIR!, "telemetry.json"), JSON.stringify({ id: "old-id", noticed: true }))
  const s = stats()
  s.track("cli_command", { command: "run" })
  s.flush()
  expect(s.bodies).toEqual([])
  const said: string[] = []
  s.notice((text) => said.push(text))
  expect(said).toHaveLength(1)
  s.track("cli_command", { command: "run" })
  s.flush()
  const funnel = s.sent().find((e) => e.event === "funnel")!
  expect(funnel.properties).toMatchObject({ step: "first_run", new_install: false })
})

test("each step of the way in is sent once, the first event of a day says how long since the first run, and all of it is declared", () => {
  let now = Date.parse("2026-12-01T10:00:00Z")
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
  expect(Object.keys(body)).toEqual(["api_key", "batch"])
  expect(Object.keys(body.batch[0]).sort()).toEqual(["distinct_id", "event", "properties", "timestamp"])
  expect(body.batch[0].distinct_id).toBe(JSON.parse(readFileSync(join(process.env.MANINA_CONFIG_DIR!, "telemetry.json"), "utf8")).id)
})

test("an event that is not declared is not sent, whoever notes it", () => {
  const s = stats()
  s.notice(() => {})
  s.track("cli_command", { command: "buy milk" } as never)
  s.track("goal" as never, {})
  s.flush()
  expect(s.bodies).toEqual([])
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

test("the sender posts the batch as it was given, to a local stand-in here", async () => {
  process.env.MANINA_STATS = JSON.stringify({ api_key: "test-key", batch: [] })
  try {
    await send(`http://127.0.0.1:${standIn.port}`)
  } finally {
    delete process.env.MANINA_STATS
  }
  expect(received).toEqual([`POST /batch/ {"api_key":"test-key","batch":[]}`])
})
