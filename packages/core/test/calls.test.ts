// A run's record of its model calls: counted in the run, once per call, for every actor and planner, and kept also
// when the run ends early; and what the Manina account's answers said of them (act ids, balance readings, the
// planner's price), each value read once and kept only when it passes a check. The accounting only watches.
// Loopback servers (127.0.0.1, not the network) stand in for a busy provider, for the Manina service, for an
// OpenAI-compatible provider that pi-ai's own adapter talks to, and for a TypeSafe System One endpoint.

import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chatActor, Client, findModel, listRuns, maninaBrain, meterOf, models, postJson, readAct, run as runTask, saveKey, saveRun, sayWith, Session, typesafeActor, writeConfig, type Actor, type Device, type Planner, type RunEvent, type RunResult } from "../src/index.ts"
// Manina's own client tells the run what its answers say (`tell`); the fakes standing in for it here do the same.
import { observing, tell, Tally, type Spent } from "../src/calls.ts"
import { png } from "./png.ts"

const run: typeof runTask = (brain, device, options) => runTask(brain, device, { pauses: { settle: 0, wait: 0 }, ...options })

/** A fake phone whose screen changes with each action. */
function phone(source = "adb"): Device {
  let screen = 0
  return {
    name: "test phone",
    id: "test",
    source,
    frame: async () => png(540, 1170, (_, y) => (y > 100 && y < 100 + 40 * ((screen % 20) + 1) ? 255 : 0)),
    tap: async () => void screen++,
    press: async () => void screen++,
    drag: async () => void screen++,
    swipe: async () => void screen++,
    back: async () => void screen++,
    home: async () => void screen++,
    type: async () => void screen++,
    open: async () => void screen++,
  }
}

const answer = (fields: object) => readAct({ op: "TAP", op_prob: 0.95, step: "step 1", latency_ms: 1, ...fields })
const nowhere = async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 })
/** An act id as the service makes them: "act_" and 16 hex digits. */
const id = (n: number) => "act_" + n.toString(16).padStart(16, "0")
const tap = { step_text: "Tap OK", point: { x: 100, y: 100 }, present_prob: 0.9 }
const DONE = '{"op": "DONE", "op_prob": 0.9, "step": "done"}'
const none = { act: 0, locate: 0, plan: 0, replan: 0, check: 0, type: 0, open: 0, act_ids: [] }
/** The run as the base saw it: how it ended, what it said, its steps' operations, and its notes. */
const outcome = (result: RunResult, notes: string[] = []) => [result.status, result.text, result.steps.map((s) => s.op), notes]

test("the Manina account's calls: each kind counted, the act ids in order, the balance first and last, the planner's price in all", async () => {
  let n = 0
  const script = [
    { step: "other", step_text: null },
    { op: "OPEN", step: "step 1", step_text: "Go to the app" },
    { op: "TYPE", step: "step 2", step_text: "Fill in the name" },
    { op: "BACK", step: "step 3", step_text: "Go back" },
    { op: "DONE", step: "done" },
  ]
  // As the account answers: an id of its own, and the balance after it was paid for (the free credit first).
  const actor: Actor = {
    id: "manina",
    act: async () => (n++, tell(() => ({ actId: id(n), balanceMicroUsd: 5000 - 300 * n, freeCreditMicroUsd: Math.max(0, 600 - 300 * n) })), answer(script.shift()!)),
    locate: nowhere,
  }
  const asked: string[] = []
  const planner: Planner = {
    id: "manina",
    sees: true,
    plan: async ({ ask }) => {
      asked.push(ask.kind)
      tell(() => ({ microUsd: 600 }))
      return { plan: "1. Go to the app\n2. Fill in the name\n3. Go back", replan: "1. Go to the app\n2. Fill in the name\n3. Go back", type: "Ada", open: "Settings", check: "DONE" }[ask.kind]
    },
  }
  const result = await run({ actor, planner }, phone("iphone"), { goal: "g", mode: "always" })
  expect(result.status).toBe("done")
  expect(asked).toEqual(["plan", "replan", "open", "type", "check"])
  expect(result.calls).toEqual({
    act: 5, locate: 0, plan: 1, replan: 1, check: 1, type: 1, open: 1,
    act_ids: [id(1), id(2), id(3), id(4), id(5)],
    balance_micro_usd: { first: 4700, last: 3500 },
    free_credit_micro_usd: { first: 300, last: 0 },
    planner_micro_usd: 3000,
  })
})

test("a run that ends early keeps what it used: an error, a stop, a step left for the person", async () => {
  const planner: Planner = { id: "manina", plan: async () => (tell(() => ({ microUsd: 600 })), "1. Tap OK\n2. Tap Next") }
  const paid = (n: number) => (tell(() => ({ actId: id(n), balanceMicroUsd: 1000 - n })), answer(tap))

  let calls = 0
  const failing: Actor = { id: "manina", act: async () => (++calls === 2 ? Promise.reject(new Error("the model went away")) : paid(calls)), locate: nowhere }
  const error = await run({ actor: failing, planner }, phone(), { goal: "g" })
  expect(error.status).toBe("error")
  expect(error.calls).toEqual({ ...none, act: 2, plan: 1, act_ids: [id(1)], balance_micro_usd: { first: 999, last: 999 }, planner_micro_usd: 600 })

  const stop = new AbortController()
  let n = 0
  const stopping: Actor = { id: "manina", act: async () => (++n === 3 && stop.abort(), paid(n)), locate: nowhere }
  const stopped = await run({ actor: stopping, planner }, phone(), { goal: "g", signal: stop.signal })
  expect(stopped.status).toBe("stopped")
  expect(stopped.calls).toMatchObject({ act: 3, plan: 1, act_ids: [id(1), id(2), id(3)], balance_micro_usd: { first: 999, last: 997 } })

  const unsure: Actor = { id: "manina", act: async () => (tell(() => ({ actId: id(9) })), answer({ ...tap, op_prob: 0.3 })), locate: nowhere }
  const needs = await run({ actor: unsure, planner }, phone(), { goal: "g", steps: "Tap OK" })
  expect(needs.status).toBe("needs")
  expect(needs.calls).toEqual({ ...none, act: 1, act_ids: [id(9)] })
})

test("a finished run's meter is let go, however it ended: a later lookup on that phone counts for nobody", async () => {
  const device = phone("iphone")
  const planner: Planner = { id: "manina", plan: async () => "1. Tap OK" }
  const ends: [string, Actor, object][] = [
    ["done", { id: "manina", act: async () => answer({ op: "DONE", step: "done" }), locate: nowhere }, {}],
    ["error", { id: "manina", act: async () => Promise.reject(new Error("gone")), locate: nowhere }, {}],
    ["needs", { id: "manina", act: async () => answer({ ...tap, op_prob: 0.3 }), locate: nowhere }, { steps: "Tap OK", mode: "ask" }],
    ["max_steps", { id: "manina", act: async () => answer(tap), locate: nowhere }, { maxSteps: 1 }],
  ]
  for (const [status, actor, options] of ends) {
    const result = await run({ actor, planner }, device, { goal: "g", mode: "always", ...options })
    expect(result.status).toBe(status as never)
    expect(meterOf(device)).toBeUndefined()
  }
  const stop = new AbortController()
  const stopped = await run({ actor: { id: "manina", act: async () => (stop.abort(), answer(tap)), locate: nowhere }, planner }, device, { goal: "g", signal: stop.signal })
  expect(stopped.status).toBe("stopped")
  expect(meterOf(device)).toBeUndefined()
})

// The same call sent again (the provider was busy) is still one call of the run's.
const busy = { n: 0 }
const provider = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => (busy.n++ === 0 ? new Response("busy", { status: 503 }) : Response.json({ ok: true })) })

test("a call sent again after the provider was busy counts once", async () => {
  const actor: Actor = { id: "manina", act: async () => (await postJson(`http://127.0.0.1:${provider.port}/`, "", {}), answer({ op: "DONE", step: "done" })), locate: nowhere }
  const result = await run({ actor }, phone(), { goal: "g" })
  expect(busy.n).toBe(2)
  expect(result.calls).toMatchObject({ act: 1 })
}, 10_000)

test("a record from before calls were kept is read as it was, next to one with them", () => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
  const old = { id: "old", at: "2026-12-01T10:00:00Z", goal: "a", phone: "p", planner: "auto", plan: "1. Tap OK", status: "done", text: "done", seconds: 3, steps: [{ n: 1, op: "DONE", capture_ms: 1, act_ms: 2 }] }
  writeFileSync(join(process.env.MANINA_CONFIG_DIR, "runs.jsonl"), JSON.stringify(old) + "\n")
  saveRun({ ...old, id: "new", planner: "auto", status: "done", calls: { ...none, act: 1, plan: 1, act_ids: [id(1)] } })
  const [now, before] = listRuns()
  expect(before).toEqual(old as never)
  expect(before!.calls).toBeUndefined()
  expect(now!.calls?.act_ids).toEqual([id(1)])
  delete process.env.MANINA_CONFIG_DIR
})

// ---- Only checked values are kept, each read once; the run is never changed by them. ----

test("what an answer says of itself is read once: a value is checked and kept as that one read", async () => {
  const reads: string[] = []
  let n = 0
  const shifty = {
    get actId() {
      reads.push("actId")
      return ++n === 1 ? id(1) : "fixture label"
    },
  }
  const actor: Actor = { id: "manina", act: async () => (tell(() => shifty as Spent), answer({ op: "DONE", step: "done" })), locate: nowhere }
  const result = await run({ actor }, phone(), { goal: "g" })
  expect(reads).toEqual(["actId"])
  expect(result.calls?.act_ids).toEqual([id(1)])
})

test("only ids in the service's form and whole readings from 0 to 2^53 - 1 are kept", async () => {
  const told: Spent[] = [
    { actId: "Text visible on the screen", balanceMicroUsd: -1, freeCreditMicroUsd: "300" },
    { actId: "act_0123456789ABCDEF", balanceMicroUsd: Number.POSITIVE_INFINITY, freeCreditMicroUsd: Number.NaN },
    // 2^53 is past the bound; 2^53 - 1 is the last reading kept.
    { actId: "act_0123456789abcdef0", balanceMicroUsd: 2 ** 53, freeCreditMicroUsd: 2 ** 53 - 1 },
    { actId: id(7), balanceMicroUsd: 4000, freeCreditMicroUsd: 2.5 },
  ]
  const actor: Actor = { id: "manina", act: async () => (tell(() => told.shift()!), told.length ? answer(tap) : answer({ op: "DONE", step: "done" })), locate: nowhere }
  const result = await run({ actor }, phone(), { goal: "g", mode: "always" })
  expect(outcome(result)).toEqual(["done", "done", ["TAP", "TAP", "TAP", "DONE"], []])
  expect(result.calls).toEqual({ ...none, act: 4, plan: 0, act_ids: [id(7)], balance_micro_usd: { first: 4000, last: 4000 }, free_credit_micro_usd: { first: 2 ** 53 - 1, last: 2 ** 53 - 1 } })
  expect(JSON.stringify(result)).not.toContain("Text visible")
})

test("the planner's prices are whole millionths of a dollar up to $1000, added exactly; anything else is left out", async () => {
  // Trace 5: fractions of a millionth are not prices the account charges, and are not rounded into the total.
  const prices: unknown[] = [600, 1e-7, 0.5, "600", -600, 1_000_000_001, 1e308, 1_000_000_000, 999_999_999]
  const planner: Planner = { id: "manina", plan: async () => (tell(() => ({ microUsd: prices.shift() })), "x") }
  // One plan, then eight steps that each ask the planner for the text to type.
  let typed = 0
  const typing: Actor = { id: "manina", act: async () => answer(++typed <= 8 ? { op: "TYPE", step_text: "Fill in the name" } : { op: "DONE", step: "done" }), locate: nowhere }
  const events: RunEvent[] = []
  const result = await run({ actor: typing, planner }, phone(), { goal: "g", onEvent: (e) => events.push(e) })
  expect(outcome(result, events.flatMap((e) => (e.type === "note" ? [e.text] : [])))).toEqual(["done", "done", [...Array(8).fill("TYPE"), "DONE"], []])
  expect(prices).toEqual([])
  expect(result.calls).toMatchObject({ plan: 1, type: 8, planner_micro_usd: 600 + 1_000_000_000 + 999_999_999 })
})

test("whatever an answer's metadata throws when read, the run goes on as main's", async () => {
  const trap = new Proxy({}, { get: () => { throw new Error("boom") } })
  const actor: Actor = { id: "manina", act: async () => (tell(() => trap as Spent), answer({ op: "DONE", step: "done" })), locate: nowhere }
  const planner: Planner = { id: "manina", plan: async () => (tell(() => trap as Spent), "1. Tap OK") }
  const result = await run({ actor, planner }, phone(), { goal: "g" })
  expect(outcome(result)).toEqual(["done", "done", ["DONE"], []])
  expect(result.calls).toEqual({ ...none, act: 1, plan: 1 })
})

// ---- Models of your own: their calls are counted; nothing of their usage, and no name, is kept. ----

/** An OpenAI-compatible provider, through pi-ai's own adapter: each answer streamed, with the usage chunk given. */
let streamed: { content: string; usage?: object }[] = []
const openai = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: () => {
    const { content, usage } = streamed.shift()!
    const base = { id: "c1", object: "chat.completion.chunk", created: 1, model: "m" }
    const chunks = [
      { ...base, choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }] },
      { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      ...(usage ? [{ ...base, choices: [], usage }] : []),
    ]
    return new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
  },
})

async function viaPiAi(model: string, usage?: object) {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
  try {
    writeConfig({ provider: { lab: { api: `http://127.0.0.1:${openai.port}/v1`, models: { [model]: { vision: true } } } } })
    await saveKey("lab", "k")
    streamed = [{ content: DONE, usage }]
    const events: RunEvent[] = []
    const result = await run({ actor: chatActor(`lab/${model}`, sayWith(models(), findModel("lab", model)!, "k")) }, phone(), { goal: "g", onEvent: (e) => events.push(e) })
    return { result, notes: events.flatMap((e) => (e.type === "note" ? [e.text] : [])) }
  } finally {
    delete process.env.MANINA_CONFIG_DIR
  }
}

test("traces 2 and 4: through pi-ai's adapter, usage with no prompt tokens, or with no price, is not kept; the call is counted, the run is the base's", async () => {
  for (const usage of [
    { prompt_tokens: 0, completion_tokens: 5, total_tokens: 5, cost: 0.003, is_byok: false },
    { prompt_tokens: 0, completion_tokens: 346, total_tokens: 346 },
    { prompt_tokens: 30, completion_tokens: 2, total_tokens: 32 },
    undefined,
  ]) {
    const { result, notes } = await viaPiAi("org/deploy?key=EXAMPLE-ONLY", usage)
    expect(outcome(result, notes)).toEqual(["done", "done", ["DONE"], []])
    expect(result.calls).toEqual({ ...none, act: 1 })
    // No model's or provider's name, no address, no number the provider said.
    for (const text of ["EXAMPLE-ONLY", "org/deploy", "lab", "127.0.0.1", "346", "0.003"]) expect(JSON.stringify(result.calls)).not.toContain(text)
  }
})

/** A TypeSafe System One endpoint: Jev answers DONE, and says its usage as TypeSafe's results do. */
const systemOne = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: () => Response.json({ answers: { step: { choice: "done", probabilities: { done: 0.9 } }, operation: { choice: "DONE", probabilities: { DONE: 0.9 } } }, usage: { input_tokens: 97, output_tokens: 6 } }),
})

test("trace 1: TypeSafe's Jev says its usage; the call is counted, nothing of it is kept, and the run is the base's", async () => {
  const actor = typesafeActor("key", `http://127.0.0.1:${systemOne.port}/systemone`, "jev-latest", "typesafe")
  const events: RunEvent[] = []
  const result = await run({ actor }, phone(), { goal: "g", onEvent: (e) => events.push(e) })
  expect(outcome(result, events.flatMap((e) => (e.type === "note" ? [e.text] : [])))).toEqual(["done", "done", ["DONE"], []])
  expect(result.calls).toEqual({ ...none, act: 1 })
})

// ---- The Manina account, through the client, against a fake of its service on this computer. ----

let reply: { plan: unknown; act: unknown; raw?: string } = { plan: null, act: null }
const service = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (req) => (new URL(req.url).pathname === "/api/playground/plan" ? Response.json(reply.plan) : reply.raw !== undefined ? new Response(reply.raw) : Response.json(reply.act)),
})
afterAll(() => {
  multipart.stop(true)
  provider.stop(true)
  service.stop(true)
  openai.stop(true)
  systemOne.stop(true)
})
const client = () => new Client(Session.fake(`http://127.0.0.1:${service.port}`))

async function hosted(plan: unknown, act: unknown) {
  reply = { plan, act }
  const brain = maninaBrain(client())
  const events: RunEvent[] = []
  const result = await run({ actor: brain, planner: brain }, phone(), { goal: "g", onEvent: (e) => events.push(e) })
  return { result, notes: events.flatMap((e) => (e.type === "note" ? [e.text] : [])) }
}

test("an answer judged invalid keeps its id and the balance after it, and fails the run as main's did", async () => {
  const { result, notes } = await hosted({ plan: ["Tap OK"], priceMicroUsd: 600 }, { id: "act_1111111111111111", op: "DANCE", op_prob: 0.9, step: "step 1", balanceMicroUsd: 500, freeCreditMicroUsd: 0 })
  expect([result.status, result.text, result.steps, notes]).toEqual(["error", "invalid_answer", [], []])
  expect(result.calls).toEqual({ ...none, act: 1, plan: 1, act_ids: ["act_1111111111111111"], balance_micro_usd: { first: 500, last: 500 }, free_credit_micro_usd: { first: 0, last: 0 }, planner_micro_usd: 600 })
})

test("text where the id goes is not kept, and the run is main's", async () => {
  const { result, notes } = await hosted({ plan: ["Tap OK"], priceMicroUsd: 600 }, { id: "Text visible on the screen", op: "DONE", op_prob: 0.9, step: "done", balanceMicroUsd: 400 })
  expect(outcome(result, notes)).toEqual(["done", "done", ["DONE"], []])
  expect(result.calls).toMatchObject({ act: 1, act_ids: [], balance_micro_usd: { first: 400, last: 400 } })
  expect(JSON.stringify(result)).not.toContain("Text visible")
})

test("trace 6: a balance of 2^53 is left out and free credit of 2^53 - 1 kept, from the service, and the run is the base's", async () => {
  const { result, notes } = await hosted({ plan: ["Tap OK"] }, { id: id(1), op: "DONE", op_prob: 0.9, step: "done", balanceMicroUsd: 9007199254740992, freeCreditMicroUsd: 9007199254740991 })
  expect(outcome(result, notes)).toEqual(["done", "done", ["DONE"], []])
  expect(result.calls).toEqual({ ...none, act: 1, plan: 1, act_ids: [id(1)], free_credit_micro_usd: { first: 9007199254740991, last: 9007199254740991 } })
})

test("a planner answering null says what main said, and a price that is not a number is not kept", async () => {
  const empty = await hosted(null, { op: "DONE", op_prob: 0.9, step: "done" })
  expect(outcome(empty.result, empty.notes)).toEqual(["done", "done", ["DONE"], ["planner unavailable, carrying on: null is not an object (evaluating 'out.plan')"]])
  expect(empty.result.calls).toEqual({ ...none, act: 1, plan: 1 })
  const priced = await hosted({ plan: ["Tap OK"], priceMicroUsd: "600" }, { id: null, op: "DONE", op_prob: 0.9, step: "done" })
  expect(outcome(priced.result, priced.notes)).toEqual(["done", "done", ["DONE"], []])
  expect(priced.result.calls).toEqual({ ...none, act: 1, plan: 1 })
})

test("the client tells each kind of planner answer's price, and an act answer's id and balance, without changing what it returns", async () => {
  reply = { plan: { plan: ["1) Open Settings", "Tap WLAN"], text: "hi", app: "Settings", priceMicroUsd: 612 }, act: { id: id(3), op: "BACK", op_prob: 0.9, step: "step 1", latency_ms: 5, balanceMicroUsd: 3700, freeCreditMicroUsd: 0 } }
  const told: Spent[] = []
  const answers: string[] = []
  for (const kind of ["plan", "replan", "check", "type", "open"] as const) answers.push(await observing((spent) => told.push(spent), () => client().plan("goal", "img", "run1", { kind, plan: "1. x" })))
  expect(answers).toEqual(["1. Open Settings\n2. Tap WLAN", "1. Open Settings\n2. Tap WLAN", "1. Open Settings\n2. Tap WLAN", "hi", "Settings"])
  const act = await observing((spent) => told.push(spent), () => client().act("goal", "img", "", "", "run1"))
  expect(act).toEqual(readAct(reply.act as object))
  expect(told).toEqual([...Array(5).fill({ microUsd: 612 }), { actId: id(3), balanceMicroUsd: 3700, freeCreditMicroUsd: 0 }])
})

const throwing = () => {
  throw new Error("the observer broke")
}

const rejecting = async () => {
  await Promise.resolve()
  throw new Error("fixture receipt write failed")
}

test("the client: an observer that throws, or whose promise rejects, changes no answer and no error", async () => {
  for (const observer of [throwing, rejecting]) {
    reply = { plan: { plan: ["Tap OK"], text: "hi", priceMicroUsd: 612 }, act: { id: id(4), op: "DONE", op_prob: 0.9, step: "done", balanceMicroUsd: 1 } }
    expect(await observing(observer, () => client().plan("goal", "img", "run1", { kind: "plan" }))).toBe("1. Tap OK")
    expect(await observing(observer, () => client().plan("goal", "img", "run1", { kind: "type", step: "Type hi" }))).toBe("hi")
    expect(await observing(observer, () => client().act("goal", "img", "", "", "run1"))).toEqual(readAct(reply.act as object))
    reply = { plan: { plan: [], priceMicroUsd: 612 }, act: { id: id(5), op: "DANCE", op_prob: 0.9, step: "step 1" } }
    await expect(observing(observer, () => client().plan("goal", "img", "run1", { kind: "plan" }))).rejects.toThrow("Manina is unavailable right now")
    await expect(observing(observer, () => client().act("goal", "img", "", "", "run1"))).rejects.toThrow("invalid_answer")
  }
})

test("an observer's rejected promise leaves the process as main's: it exits 0, with nothing said of it", async () => {
  // In a process of its own, as a caller of the hosted client would be: a rejection nobody handled would end it with 1.
  const dir = mkdtempSync(join(tmpdir(), "manina-reject-"))
  const script = join(dir, "reject.ts")
  const src = join(import.meta.dir, "../src")
  writeFileSync(script, `
    import { Client, Session } from ${JSON.stringify(join(src, "index.ts"))}
    import { observing } from ${JSON.stringify(join(src, "calls.ts"))}
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => Response.json(new URL(req.url).pathname.endsWith("/plan")
      ? { plan: ["Tap OK"], priceMicroUsd: 600 } : { id: "act_0000000000000001", op: "DONE", op_prob: 0.9, step: "done", balanceMicroUsd: 450 }) })
    const client = new Client(Session.fake("http://127.0.0.1:" + server.port))
    const rejecting = async () => { await Promise.resolve(); throw new Error("fixture receipt write failed") }
    const act = await observing(rejecting, () => client.act("goal", "img", "", "", "run1"))
    const plan = await observing(rejecting, () => client.plan("goal", "img", "run1", { kind: "plan" }))
    await Bun.sleep(50)
    server.stop(true)
    console.log(act.op, plan)
  `)
  const child = Bun.spawnSync(["bun", script], { env: { ...process.env, MANINA_CONFIG_DIR: dir, HOME: dir } })
  expect([child.exitCode, child.stdout.toString().trim()]).toEqual([0, "DONE 1. Tap OK"])
  expect(child.stderr.toString()).not.toContain("fixture receipt")
}, 20_000)

test("the client parses an act answer once, as main did, and reads a string or broken JSON as main did: invalid", async () => {
  reply = { plan: null, act: { id: id(6), op: "DONE", op_prob: 0.9, step: "done", big: Array(1000).fill(0) } }
  const parse = JSON.parse
  let parses = 0
  JSON.parse = ((...args: Parameters<typeof JSON.parse>) => (parses++, parse(...args))) as typeof JSON.parse
  try {
    const told: Spent[] = []
    await observing((spent) => told.push(spent), () => client().act("goal", "img", "", "", "run1"))
    expect(parses).toBe(1)
    expect(told).toEqual([{ actId: id(6), balanceMicroUsd: undefined, freeCreditMicroUsd: undefined }])
  } finally {
    JSON.parse = parse
  }
  for (const raw of [JSON.stringify(JSON.stringify({ op: "DONE", op_prob: 0.9, step: "done" })), "not json"]) {
    reply = { plan: null, act: null, raw }
    await expect(client().act("goal", "img", "", "", "run1")).rejects.toThrow("invalid_answer")
  }
})

// ---- What actors and planners are given is main's, key for key: nothing for the record goes through it. ----

/** The keys main gave an actor and a planner. */
const ACT_KEYS = ["goal", "shot", "plan", "history", "runId", "signal"]
const PLAN_KEYS = ["goal", "shot", "runId", "ask", "signal"]
const strict = (keys: string[], input: object) => {
  if (Object.keys(input).join() !== keys.join()) throw new Error("unexpected keys: " + Object.keys(input).join())
  structuredClone({ ...input, shot: null, signal: null })
}

test("a strict actor and a strict planner, which refuse any key main did not give them, run as on main", async () => {
  const given: string[][] = []
  const planner: Planner = { id: "lab/strict-planner", plan: async (input) => (given.push(Object.keys(input)), strict(PLAN_KEYS, input), "1. Tap OK") }
  const actor: Actor = { id: "lab/strict-actor", act: async (input) => (given.push(Object.keys(input)), strict(ACT_KEYS, input), answer({ op: "DONE", step: "done" })), locate: nowhere }
  const events: RunEvent[] = []
  const result = await run({ actor, planner }, phone(), { goal: "g", onEvent: (e) => events.push(e) })
  // Main's run: the planner's plan, not the goal as the plan; done; no note.
  expect(outcome(result, events.flatMap((e) => (e.type === "note" ? [e.text] : [])))).toEqual(["done", "done", ["DONE"], []])
  expect(result.plan).toBe("1. Tap OK")
  expect(given).toEqual([PLAN_KEYS, ACT_KEYS])
  expect(result.calls).toEqual({ ...none, act: 1, plan: 1 })
})

/** An actor's own endpoint, which takes each thing it is given as a field of a multipart form. */
const fields: string[][] = []
const multipart = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (req) => (fields.push([...(await req.formData()).keys()]), Response.json({ op: "DONE", op_prob: 0.9, step: "done" })),
})

test("an actor that sends everything it is given to its endpoint sends what it sent on main: five fields, no function's source", async () => {
  const actor: Actor = {
    id: "lab/multipart",
    act: async (input) => {
      const form = new FormData()
      for (const [key, value] of Object.entries(input)) {
        if (value === undefined) continue
        form.append(key === "shot" ? "image" : key, key === "shot" ? (value as { base64: string }).base64 : String(value))
      }
      const res = await fetch(`http://127.0.0.1:${multipart.port}/act`, { method: "POST", body: form })
      return readAct((await res.json()) as object)
    },
    locate: nowhere,
  }
  const result = await run({ actor }, phone(), { goal: "g", steps: "Tap OK" })
  expect(outcome(result)).toEqual(["done", "done", ["DONE"], []])
  expect(fields).toEqual([["goal", "image", "plan", "history", "runId"]])
})

test("a planner of your own has no way into the record: one hosted act's id and readings are all it holds", async () => {
  // Whatever it is given, it calls; there is nothing in it to call.
  const planner: Planner = {
    id: "lab/nonhosted",
    plan: async (input) => {
      for (const value of Object.values(input)) if (typeof value === "function") (value as (told: object) => void)({ microUsd: 700, actId: "act_aaaaaaaaaaaaaaaa", balanceMicroUsd: 55, freeCreditMicroUsd: 9 })
      expect(Object.values(input).some((value) => typeof value === "function")).toBe(false)
      return "1. Tap OK"
    },
  }
  reply = { plan: null, act: { id: id(1), op: "DONE", op_prob: 0.9, step: "done", balanceMicroUsd: 450, freeCreditMicroUsd: 5 } }
  const result = await run({ actor: maninaBrain(client()), planner }, phone(), { goal: "g" })
  expect(outcome(result)).toEqual(["done", "done", ["DONE"], []])
  expect(result.calls).toEqual({ ...none, act: 1, plan: 1, act_ids: [id(1)], balance_micro_usd: { first: 450, last: 450 }, free_credit_micro_usd: { first: 5, last: 5 } })
})

test("act ids are kept in order, a repeated one too", async () => {
  const ids = [id(10), id(11), id(10)]
  const actor: Actor = { id: "manina", act: async () => (tell(() => ({ actId: ids.shift() })), ids.length ? answer(tap) : answer({ op: "DONE", step: "done" })), locate: nowhere }
  const result = await run({ actor }, phone(), { goal: "g", mode: "always" })
  expect(result.calls?.act_ids).toEqual([id(10), id(11), id(10)])
})

test("the planner's total is written while it is exact: at 2^53 - 1 it is, one more and only it is left out", () => {
  const tally = new Tally()
  // As if most of the total were already there, from answers before.
  ;(tally as unknown as { price: number }).price = Number.MAX_SAFE_INTEGER - 600
  tally.call("plan", () => tell(() => ({ microUsd: 600 })))
  tally.call("act", () => tell(() => ({ actId: id(1) })))
  expect(tally.written()).toEqual({ ...none, act: 1, plan: 1, act_ids: [id(1)], planner_micro_usd: Number.MAX_SAFE_INTEGER })
  tally.call("replan", () => tell(() => ({ microUsd: 1 })))
  expect(tally.written()).toEqual({ ...none, act: 1, plan: 1, replan: 1, act_ids: [id(1)] })
})
