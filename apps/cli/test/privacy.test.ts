// The usage stats end to end: tasks run on a fake phone through the server, as a terminal starts them, and what
// would be sent is read back. Nothing of the goal, the plan, the screen's text, the apps, what was typed, the
// messages, the phone's name or an error's words may be in it; everything in it must be declared.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Connection, STATS_HEADERS } from "@manina/client"
import { holdStatsOff, invalid, postJson, readAct, setStatsSink, stat, statsHeldOff, type Actor, type Device, type Planner } from "@manina/core"
import { createApp, NotReadyError, SeveralError } from "@manina/server"
import { png } from "../../../packages/core/test/png.ts"
import { commandFailure, commandStat } from "../src/command-stats.ts"
import { phone as directPhone, PHONE_COMMANDS } from "../src/phone.ts"
import { Output } from "../src/output.ts"
import { follow, runFailure } from "../src/tasks.ts"
import { makeStats } from "../src/telemetry.ts"

/** What a run here sees and is told, none of which may be sent. */
const SECRETS = ["SECRET", "Alice", "Bob", "recipe", "设置", "TestApp", "hunter2", "13800138000", "对话", "tell"]

const config = mkdtempSync(join(tmpdir(), "manina-privacy-"))
process.env.MANINA_CONFIG_DIR = config

const did: string[] = []
/** The phone: an iPhone by its kind, with its owner's name; `broken` fails at the first tap with words of its own. */
function phone(broken = false): Device {
  return {
    name: "Alice's iPhone SECRET-PHONE 13800138000",
    id: broken ? "broken" : "iphone",
    source: "iphone",
    frame: async () => png(390, 844, (x, y) => ((x + y) % 7 === 0 ? 255 : 0)),
    tap: async (x, y) => {
      if (broken) throw new Error(`SECRET-ERROR: the tap on Alice's 设置 at ${x},${y} failed`)
      did.push(`tap ${x} ${y}`)
    },
    press: async (x, y) => void did.push(`press ${x} ${y}`),
    drag: async (x, y) => void did.push(`drag ${x} ${y}`),
    swipe: async () => {},
    back: async () => {},
    home: async () => {},
    type: async (text) => void did.push("type " + text),
    open: async (app) => void did.push("open " + app),
  }
}

/** A provider that refuses whatever it is asked, saying why in words of its own. */
const provider = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("SECRET-REFUSAL: Alice's recipe breaks the policy", { status: 400 }) })

const answer = (fields: object) => readAct({ op: "TAP", op_prob: 0.95, step: "step 1", latency_ms: 1, ...fields })
let script: object[] = []
/** Held by a test that stops the run while it looks at the screen. */
let hold: Promise<void> | undefined
let refuse = false
const actor: Actor = {
  id: "deepseek/SECRET-model-name",
  act: async ({ runId }) => {
    await hold
    if (refuse) await postJson(`http://127.0.0.1:${provider.port}/v1/act`, "SECRET-KEY", { goal: "SECRET" })
    const next = script.shift() ?? { op: "DONE", step: "done" }
    // The person changes the task while the first step is being decided.
    if ((next as { message?: string }).message) runs.message(runs.get(runId)!, (next as { message: string }).message)
    return answer(next)
  },
  locate: async () => ({ point: { x: 100, y: 200 }, on_screen: true, present_prob: 0.9 }),
}
const planner: Planner = {
  id: "my-lab/SECRET-planner",
  sees: true,
  // It sees the screen, so it checks before done; the check finds it done: the screen here is a test pattern, and the plan is not what is checked.
  plan: async ({ ask }) => (ask.kind === "check" ? "DONE" : ask.kind === "type" ? "hunter2 SECRET-TYPED" : '1. 打开设置 SECRET-PLAN\n2. 点 Alice 的对话\n3. 输入"hunter2 recipe"'),
}

const { app, runs } = createApp({
  token: "secret",
  resolveBrain: () => ({ actor, planner }),
  // A synthetic OCR result for `tap --text`, also on hosts without the reader.
  readText: async () => [{ text: "SECRET-LABEL", x: 12, y: 34, left: 2, top: 24, right: 22, bottom: 44 }],
  pickOne: async (spec) => {
    if (!spec) throw new SeveralError(["iphone", "SECRET-OTHER-PHONE"])
    return { phone: spec, device: phone() }
  },
  pickDevice: async (spec) => {
    if (spec === "away") throw new NotReadyError("not_mirroring", "SECRET: Alice's iPhone is not mirroring")
    if (spec === "none") throw new Error("SECRET: no phone near Alice")
    return phone(spec === "broken")
  },
})
let server: ReturnType<typeof Bun.serve>
/** A terminal's connection, from a run that Claude Code started. */
let api: Connection
const bodies: string[] = []
/** A batch is due at once, and the sender started then takes everything waiting, as if PostHog took it. */
const stats: ReturnType<typeof makeStats> = makeStats({
  key: "test-key",
  start: () => {
    for (let batch = stats.claim(true); batch; batch = stats.claim(false)) {
      bodies.push(batch.body)
      stats.settle(batch, "sent")
    }
  },
  env: {},
  due: { count: 1, wait: 0 },
})

beforeAll(() => {
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/phones/screen" && url.searchParams.has("text")) {
      // A synthetic OCR result, also on hosts without the reader.
      return Response.json({ phone: "SECRET-PHONE", width: 100, height: 100, text: [{ text: "SECRET-LABEL", x: 12, y: 34 }] })
    }
    return app.fetch(request)
  } })
  api = new Connection({ url: `http://127.0.0.1:${server.port}`, token: "secret" }, { [STATS_HEADERS.way]: "run", [STATS_HEADERS.agent]: "claude_code" })
  stats.notice(() => {})
  setStatsSink(stats.track, stats.hold)
})
afterAll(() => {
  setStatsSink(undefined)
  server.stop(true)
  provider.stop(true)
})

/** The id of every task started here, kept as each starts: none of them may be sent. */
const ids: string[] = []
async function task(body: object) {
  const { id } = await api.post<{ id: string }>("/runs", body)
  ids.push(id)
  return { id, result: await runs.get(id)!.finished }
}

/** Everything sent so far, as PostHog would get it. */
function sent() {
  stats.flush()
  return bodies.flatMap((body) => JSON.parse(body).batch as { event: string; properties: Record<string, unknown> }[])
}
const ended = (status: string) => sent().filter((e) => e.event === "run_ended" && e.properties.status === status)

test("a task that is done, with a message that changed it", async () => {
  script = [
    { step_text: "打开设置 SECRET-SCREEN-TEXT", confidence: 0.91, message: "SECRET-MESSAGE: tell Bob instead" },
    { step: "step 2", step_text: "点 Alice 的对话", point: { x: 120, y: 300 }, present_prob: 0.9, confidence: 0.8 },
    { op: "TYPE", step: "step 3", step_text: '输入"hunter2 recipe"' },
    { op: "DONE", step: "done" },
  ]
  const { result } = await task({ goal: "SECRET-GOAL: send Alice the recipe in 设置 (TestApp), call 13800138000" })
  expect(result.status).toBe("done")
  expect(did).toEqual(["open 设置 SECRET-SCREEN-TEXT", "tap 120 300", "type hunter2 SECRET-TYPED"])
  const done = ended("done")[0]!.properties
  expect(done).toMatchObject({ via: "run", agent: "claude_code", phone: "iphone", failure_code: "none", actor: "deepseek", plan_model: "custom", model: "own", opens: 1, taps: 1, types: 1, actions: 3, messages: 1, done_checks: 1, not_done: 0, stalls: 0 })
  expect(sent().filter((e) => e.event === "run_corrected").map((e) => e.properties)).toMatchObject([{ via: "run", kind: "message", step: 1 }])
}, 30_000)

test("a task whose phone fails: what failed, where, and at which step and action", async () => {
  script = [{ step_text: "点 Alice", point: { x: 10, y: 10 }, present_prob: 0.9, confidence: 0.77 }]
  const { result } = await task({ goal: "SECRET-GOAL: call Alice", phone: "broken", steps: "点 Alice SECRET-OWN-STEP" })
  expect(result.status).toBe("error")
  expect(result.text).toContain("SECRET-ERROR")
  expect(ended("error")[0]!.properties).toMatchObject({
    failure_code: "phone_error", failure_stage: "run.phone", error_class: "Error", http_status: 0, failed_step: 1, failed_action: "tap",
    failed_confidence: 0.77, step_attempts: 1, steps_done: 0, planner: "own",
  })
}, 30_000)

test("a task whose model refuses: its code and HTTP status, never what it said", async () => {
  refuse = true
  try {
    const { result } = await task({ goal: "SECRET-GOAL: post Alice's recipe" })
    expect(result.status).toBe("error")
    expect(result.text).toContain("SECRET-REFUSAL")
  } finally {
    refuse = false
  }
  expect(ended("error")[1]!.properties).toMatchObject({
    failure_code: "model_refused", failure_stage: "provider.http", error_class: "ProviderError", http_status: 400, call_retries: 0, failed_step: 1, failed_action: "none", steps_done: 0,
  })
}, 30_000)

test("a task that is stopped, and ones that cannot start: the command that ran each counts the same failure as the server", async () => {
  let let_go!: () => void
  hold = new Promise((resolve) => (let_go = resolve))
  // Followed as `manina run` follows it.
  const followed = follow(api, new Output(true), { goal: "SECRET-GOAL: stop me, Alice" }, { attended: false })
  while (runs.going().length === 0) await Bun.sleep(20)
  const { id } = runs.going()[0]!
  ids.push(id)
  await Bun.sleep(300)
  // Another task for the same phone meanwhile: busy.
  const busy = await api.post("/runs", { goal: "SECRET-GOAL: Alice again" }).catch((error) => error)
  expect(commandFailure(busy, undefined)).toEqual({ failure_code: "busy", failure_stage: "run.start", error_class: "ServerError", http_status: 409 })
  await api.post(`/runs/${id}/stop`)
  let_go()
  hold = undefined
  expect((await followed).status).toBe("stopped")
  const stopped = ended("stopped")[0]!.properties
  expect(stopped).toMatchObject({ failure_code: "stopped", failed_step: 1 })
  expect(commandFailure(undefined, runFailure()) as object).toEqual({ failure_code: "stopped", failure_stage: stopped.failure_stage, error_class: stopped.error_class })
  expect(sent().filter((e) => e.event === "run_corrected").at(-1)!.properties).toMatchObject({ via: "run", kind: "stop", step: 1 })

  // Not ready, and no phone at all: refusals, never the server's fault, with the code the server counts.
  const refused = await api.post("/runs", { goal: "SECRET-GOAL: Alice", phone: "away" }).catch((error) => error)
  expect(commandFailure(refused, undefined)).toEqual({ failure_code: "not_mirroring", failure_stage: "phones.ready", error_class: "ServerError", http_status: 409 })
  const none = await api.post("/runs", { goal: "SECRET-GOAL: Alice", phone: "none" }).catch((error) => error)
  expect(commandFailure(none, undefined)).toEqual({ failure_code: "no_phone", failure_stage: "phones.pick", error_class: "ServerError", http_status: 409 })
  expect(sent().filter((e) => e.event === "run_not_started").map((e) => e.properties)).toMatchObject([
    { via: "run", agent: "claude_code", failure_code: "busy", failure_stage: "run.start", error_class: "BusyError" },
    { via: "run", agent: "claude_code", failure_code: "not_mirroring", failure_stage: "phones.ready", error_class: "NotReadyError" },
    { via: "run", agent: "claude_code", failure_code: "no_phone", failure_stage: "phones.pick", error_class: "Error" },
  ])
}, 30_000)

test("each direct command counts only its name and whether it acted, including a refusal before the action", async () => {
  const out = new Output(true)
  out.print = () => {}
  const args = {
    screen: [join(config, "SECRET-screen.jpg")], tap: ["12", "34"], press: ["12", "34", "--for", "800"], drag: ["12", "34", "56", "78", "--hold", "500"],
    swipe: ["up"], back: [], home: [], type: ["SECRET-TYPED"], wait: ["SECRET-LABEL"],
  }
  const before = sent().length
  for (const name of PHONE_COMMANDS) {
    const argv = [...args[name], "--phone", "SECRET-PHONE"]
    await directPhone(api, out, name, argv)
    stat("cli_command", commandStat([name, ...argv], { code: 0 })!)
  }
  await directPhone(api, out, "tap", ["--text", "SECRET-LABEL", "--phone", "SECRET-PHONE"])
  stat("cli_command", commandStat(["tap", "--text", "SECRET-LABEL", "--phone", "SECRET-PHONE"], { code: 0 })!)
  stat("cli_command", commandStat(["doctor", "--phone", "SECRET-PHONE"], { code: 0 })!)
  const error = await directPhone(api, out, "home", []).catch((e: unknown) => e)
  expect(error).toMatchObject({ status: 409, code: "several_phones", stage: "phones.pick" })
  stat("cli_command", commandStat(["home"], { code: 1, failed: error })!)

  const events = sent().slice(before)
  expect(events.filter((e) => e.event === "phone_used").map((e) => e.properties)).toMatchObject(
    [...PHONE_COMMANDS.map((name) => ({ via: "phone", acted: name !== "screen" && name !== "wait" })), { via: "phone", acted: true }],
  )
  const commands = events.filter((e) => e.event === "cli_command").map((e) => e.properties)
  expect(commands).toMatchObject([
    ...PHONE_COMMANDS.map((command) => ({ command, subcommand: "", ok: true })),
    { command: "tap", subcommand: "", ok: true },
    { command: "doctor", subcommand: "", ok: true },
    { command: "home", ok: false, failure_code: "several_phones", failure_stage: "phones.pick", http_status: 409 },
  ])
})

test("nothing from the goal, the screen, the apps, the messages, the phone or an error is in what would be sent, and all of it is declared", () => {
  const all = sent()
  expect(all.map((e) => e.event)).toContain("phone_used")
  expect(new Set(all.map((e) => e.event))).toEqual(new Set(["active_day", "funnel", "phone_used", "run_corrected", "run_ended", "run_not_started", "cli_command"]))
  const text = bodies.join("\n")
  for (const secret of SECRETS) expect(text.toLowerCase()).not.toContain(secret.toLowerCase())
  // Nor this computer's paths, the run's ids, or the key the model was called with.
  expect(text).not.toContain(config)
  expect(text).not.toContain(tmpdir())
  expect(ids).toHaveLength(4)
  for (const id of ids) {
    expect(text).not.toContain(id)
    expect(text).not.toContain(id.slice(0, 8))
  }
  for (const e of all) {
    expect(invalid(e.event, e.properties)).toBeUndefined()
    for (const value of Object.values(e.properties)) expect(["string", "number", "boolean"]).toContain(typeof value)
  }
})

test("a client whose stats are off holds them off in the server: what the server was holding is dropped, and nothing more is noted", async () => {
  sent()
  const before = bodies.length
  // The server has noted a task that came in from the page, not sent yet.
  stat("phone_used", { via: "web", agent: "none" })
  expect(stats.pending()).toBeGreaterThan(0)
  try {
    const quiet = new Connection({ url: `http://127.0.0.1:${server.port}`, token: "secret" }, { [STATS_HEADERS.off]: "1" })
    await quiet.get("/health")
    expect(statsHeldOff()).toBe(true)
    expect(stats.pending()).toBe(0)
    stat("phone_used", { via: "run", agent: "none" })
    stats.flush()
    expect(bodies.length).toBe(before)
  } finally {
    holdStatsOff(false)
  }
})
