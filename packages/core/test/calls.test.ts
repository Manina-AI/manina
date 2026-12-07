// A run's record of its model calls and what they cost: counted in the run, once per call, for the model that made
// it, and kept also when the run ends early. The accounting only watches: whatever an answer says of its cost, the
// run goes as it did before it was kept, and only checked values are kept, each read once.
// Two loopback servers (127.0.0.1, not the network) stand in for a busy provider and for the Manina service, and a
// third for an OpenAI-compatible provider that pi-ai's own adapter talks to.

import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai"
import { chatActor, chatPlanner, Client, findModel, listRuns, maninaBrain, models, postJson, readAct, run as runTask, saveKey, saveRun, sayWith, Session, writeConfig, type Actor, type Device, type Planner, type RunEvent, type Say, type Spent } from "../src/index.ts"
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
const TAP = '{"op": "TAP", "op_prob": 0.9, "step": "step 1", "x": 500, "y": 500, "present_prob": 0.9}'
const DONE = '{"op": "DONE", "op_prob": 0.9, "step": "done"}'
/** A usage as pi-ai reports it, in its own names. */
const usage = (input: number, output: number, usd: number, fromProvider?: boolean, cacheRead = 0, cacheWrite = 0) => ({ tokens: { input, output, cacheRead, cacheWrite, usd, fromProvider } })
const none = { act: 0, locate: 0, plan: 0, replan: 0, check: 0, type: 0, open: 0, act_ids: [] }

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
    act: async ({ spent }) => (n++, spent?.({ actId: id(n), balanceMicroUsd: 5000 - 300 * n, freeCreditMicroUsd: Math.max(0, 600 - 300 * n) }), answer(script.shift()!)),
    locate: nowhere,
  }
  const asked: string[] = []
  const planner: Planner = {
    id: "manina",
    sees: true,
    plan: async ({ ask, spent }) => {
      asked.push(ask.kind)
      spent?.({ microUsd: 600 })
      return { plan: "1. Go to the app\n2. Fill in the name\n3. Go back", replan: "1. Go to the app\n2. Fill in the name\n3. Go back", type: "Ada", open: "Settings", check: "DONE" }[ask.kind]
    },
  }
  const result = await run({ actor, planner }, phone("iphone"), { goal: "g", mode: "always" })
  expect(result.status).toBe("done")
  expect(asked).toEqual(["plan", "replan", "open", "type", "check"])
  // The account's own models: their cost is in its fields, and no tokens are expected of them.
  expect(result.calls).toEqual({
    act: 5, locate: 0, plan: 1, replan: 1, check: 1, type: 1, open: 1,
    act_ids: [id(1), id(2), id(3), id(4), id(5)],
    balance_micro_usd: { first: 4700, last: 3500 },
    free_credit_micro_usd: { first: 300, last: 0 },
    planner_micro_usd: "3000",
  })
})

test("models of your own: each model's tokens and cost, by role, as pi-ai told them", async () => {
  const said = (spent: Spent) => (answer: string): Say => async (_system, _user, _image, _signal, told) => (told?.(spent), answer)
  const planner = chatPlanner("lab/planner", said(usage(100, 10, 0.0001, true, 5))("1. Tap OK"))
  const answers = [TAP, DONE]
  let billed = true
  const actor = chatActor("lab/actor", async (_s, _u, _i, _signal, told) => {
    told?.(usage(1000, 20, 0.0003, billed, 0, 50))
    billed = false
    return answers.shift()!
  })
  const result = await run({ actor, planner }, phone(), { goal: "g" })
  expect(result.status).toBe("done")
  expect(result.calls).toEqual({
    ...none, act: 2, plan: 1,
    planner_tokens: { "lab/planner": { calls: 1, without_usage: 0, input: 100, output: 10, cache_read: 5, cache_write: 0, usd: "0.0001", usd_from: "provider" } },
    actor_tokens: { "lab/actor": { calls: 2, without_usage: 0, input: 2000, output: 40, cache_read: 0, cache_write: 100, usd: "0.0006", usd_from: "mixed" } },
  })
})

test("a run that ends early keeps what it used: an error, a stop, a step left for the person", async () => {
  const planner: Planner = { id: "manina", plan: async ({ spent }) => (spent?.({ microUsd: 600 }), "1. Tap OK\n2. Tap Next") }
  const paid = (n: number, spent?: (spent: Spent) => void) => (spent?.({ actId: id(n), balanceMicroUsd: 1000 - n }), answer(tap))

  let calls = 0
  const failing: Actor = { id: "manina", act: async ({ spent }) => (++calls === 2 ? Promise.reject(new Error("the model went away")) : paid(calls, spent)), locate: nowhere }
  const error = await run({ actor: failing, planner }, phone(), { goal: "g" })
  expect(error.status).toBe("error")
  expect(error.calls).toEqual({ ...none, act: 2, plan: 1, act_ids: [id(1)], balance_micro_usd: { first: 999, last: 999 }, planner_micro_usd: "600" })

  const stop = new AbortController()
  let n = 0
  const stopping: Actor = { id: "manina", act: async ({ spent }) => (++n === 3 && stop.abort(), paid(n, spent)), locate: nowhere }
  const stopped = await run({ actor: stopping, planner }, phone(), { goal: "g", signal: stop.signal })
  expect(stopped.status).toBe("stopped")
  expect(stopped.calls).toMatchObject({ act: 3, plan: 1, act_ids: [id(1), id(2), id(3)], balance_micro_usd: { first: 999, last: 997 } })

  const unsure: Actor = { id: "manina", act: async ({ spent }) => (spent?.({ actId: id(9) }), answer({ ...tap, op_prob: 0.3 })), locate: nowhere }
  const needs = await run({ actor: unsure, planner }, phone(), { goal: "g", steps: "Tap OK" })
  expect(needs.status).toBe("needs")
  expect(needs.calls).toEqual({ ...none, act: 1, act_ids: [id(9)] })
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

// ---- A call that says no usage makes its model's total partial. ----

/** An OpenAI-compatible provider, through pi-ai's own adapter: each answer streamed, with a usage chunk or without. */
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

test("a provider that sends no usage for a call (pi-ai's all-zero placeholder) makes the total partial, through pi-ai's own adapter", async () => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
  writeConfig({ provider: { lab: { api: `http://127.0.0.1:${openai.port}`, models: { m: { vision: true } } } } })
  await saveKey("lab", "k")
  const actor = chatActor("lab/m", sayWith(models(), findModel("lab", "m")!, "k"))
  // BACK with no usage chunk, then DONE with one.
  streamed = [{ content: '{"op": "BACK", "op_prob": 0.9, "step": "step 1"}' }, { content: DONE, usage: { prompt_tokens: 11, completion_tokens: 3, total_tokens: 14 } }]
  const both = await run({ actor }, phone(), { goal: "g", steps: "Go back" })
  expect(both.status).toBe("done")
  expect(both.calls?.actor_tokens).toEqual({ "lab/m": { calls: 2, without_usage: 1, input: 11, output: 3, cache_read: 0, cache_write: 0, usd: "0", usd_from: "partial" } })
  // DONE alone, with no usage: nothing is known of it, and it says so; it is not a call that cost nothing.
  streamed = [{ content: DONE }]
  const one = await run({ actor }, phone(), { goal: "g" })
  expect(one.calls?.actor_tokens).toEqual({ "lab/m": { calls: 1, without_usage: 1, input: 0, output: 0, cache_read: 0, cache_write: 0, usd: "0", usd_from: "partial" } })
  delete process.env.MANINA_CONFIG_DIR
})

test("a call to a model that reports nothing (an adapter with no usage, a provider like TypeSafe's) counts as one without usage", async () => {
  const faux = fauxProvider()
  const message = fauxAssistantMessage(DONE)
  delete (message as { usage?: unknown }).usage
  const bare = { complete: async () => message } as unknown as ReturnType<typeof createModels>
  const chat = await run({ actor: chatActor("lab/bare", sayWith(bare, faux.getModel())) }, phone(), { goal: "g" })
  expect(chat.calls?.actor_tokens).toEqual({ "lab/bare": { calls: 1, without_usage: 1, input: 0, output: 0, cache_read: 0, cache_write: 0, usd: "0", usd_from: "partial" } })
  const silent: Actor = { id: "typesafe", act: async () => answer({ op: "DONE", step: "done" }), locate: nowhere }
  expect((await run({ actor: silent }, phone(), { goal: "g" })).calls?.actor_tokens).toEqual({ typesafe: { calls: 1, without_usage: 1, input: 0, output: 0, cache_read: 0, cache_write: 0, usd: "0", usd_from: "partial" } })
})

test("a total with a plan that said no usage and a billed check is partial, and says how many", async () => {
  const planner = chatPlanner("lab/both", async (_s, _u, image, _signal, told) => {
    if (image) told?.(usage(900, 5, 0.0002, true))
    return image ? "DONE" : "1. Tap OK"
  }, true)
  const actor: Actor = { id: "manina", act: async () => answer({ op: "DONE", step: "done" }), locate: nowhere }
  const result = await run({ actor, planner }, phone("iphone"), { goal: "g" })
  expect(result.calls?.planner_tokens).toEqual({ "lab/both": { calls: 2, without_usage: 1, input: 900, output: 5, cache_read: 0, cache_write: 0, usd: "0.0002", usd_from: "partial" } })
})

// ---- What an answer says of its cost never changes the run, and only checked values are kept. ----

/** A run with a pi-ai model as the actor whose answers carry `usage` as given (or none): it answers DONE. */
async function withUsage(given: unknown) {
  const faux = fauxProvider()
  const message = { ...fauxAssistantMessage(DONE), usage: given }
  const fake = { complete: async () => message } as unknown as ReturnType<typeof createModels>
  const events: RunEvent[] = []
  const result = await run({ actor: chatActor("lab/actor", sayWith(fake, faux.getModel())) }, phone(), { goal: "g", onEvent: (e) => events.push(e) })
  return { result, notes: events.flatMap((e) => (e.type === "note" ? [e.text] : [])) }
}

test("a usage with anything that is not data within bounds is left out whole, and the run ends as main's did: done", async () => {
  const pi = (fields: object, cost: object = {}) => ({ input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.001, ...cost }, ...fields })
  const bad = [
    pi({ output: "SCREEN-LABEL" }), pi({ input: { toString: null, valueOf: null } }), pi({ input: -5 }), pi({ input: 2.5 }), pi({}, { total: Number.NaN }),
    // Past the bounds: 1e308 tokens or dollars, more than a billion tokens, more than 1000 dollars a call.
    pi({ input: 1e308, output: 1e308 }), pi({}, { total: 1e308 }), pi({ input: 1_000_000_001 }), pi({}, { total: 1000.01 }),
    // A cost source that is neither of pi-ai's two.
    pi({}, { totalFromProvider: "bogus" }),
    "SCREEN-LABEL", null,
  ]
  for (const given of bad) {
    const { result, notes } = await withUsage(given)
    // Main's outcome, word for word: done, said as "done", one DONE step, no note.
    expect([result.status, result.text, result.steps.map((s) => s.op), notes]).toEqual(["done", "done", ["DONE"], []])
    expect(result.calls?.actor_tokens).toEqual({ "lab/actor": { calls: 1, without_usage: 1, input: 0, output: 0, cache_read: 0, cache_write: 0, usd: "0", usd_from: "partial" } })
    expect(JSON.stringify(result)).not.toContain("SCREEN-LABEL")
    expect(JSON.stringify(result.calls)).not.toContain("null")
  }
  // At the bounds, it is data.
  const edge = await withUsage(pi({ input: 1_000_000_000 }, { total: 1000, totalFromProvider: true }))
  expect(edge.result.calls?.actor_tokens?.["lab/actor"]).toMatchObject({ without_usage: 0, input: 1_000_000_000, usd: "1000", usd_from: "provider" })
})

test("sums are whole picodollars, added exactly and written once as a decimal", async () => {
  // Ten charges of $0.1 are $1, not 0.9999999999999999; four of $0.0000000004 are $0.0000000016.
  let n = 0
  const costs = [...Array(10).fill(0.1), ...Array(4).fill(0.0000000004)]
  const actor = chatActor("lab/actor", async (_s, _u, _i, _signal, told) => {
    told?.(usage(1, 1, costs[n]!, true))
    return ++n < costs.length ? TAP : DONE
  })
  const result = await run({ actor }, phone(), { goal: "g", steps: "Tap OK" })
  // Added as floats, ten $0.1 and four $0.0000000004 happen to be 1.0000000016; the picodollars are exact by construction.
  expect(result.calls?.actor_tokens?.["lab/actor"]).toMatchObject({ calls: 14, without_usage: 0, input: 14, usd: "1.0000000016" })
  // Prices of 999,999,999 µUSD (the bound) and ten of 0.1 µUSD are 1,000,000,000 µUSD; as floats, 1000000000.0000002.
  const prices = [999_999_999, ...Array(10).fill(0.1)]
  const planner: Planner = { id: "manina", plan: async ({ ask, spent }) => (spent?.({ microUsd: prices.shift() }), ask.kind === "type" ? "x" : "1. Fill in the name") }
  let typed = 0
  const typing: Actor = { id: "manina", act: async () => answer(++typed <= 10 ? { op: "TYPE", step_text: "Fill in the name" } : { op: "DONE", step: "done" }), locate: nowhere }
  const priced = await run({ actor: typing, planner }, phone(), { goal: "g" })
  expect(priced.calls).toMatchObject({ plan: 1, type: 10, planner_micro_usd: "1000000000" })
  expect(prices).toEqual([])
  // Past the bound, a price is not data.
  const dear: Planner = { id: "manina", plan: async ({ spent }) => (spent?.({ microUsd: 1e308 }), "1. Tap OK") }
  const done: Actor = { id: "manina", act: async () => answer({ op: "DONE", step: "done" }), locate: nowhere }
  expect((await run({ actor: done, planner: dear }, phone(), { goal: "g" })).calls).not.toHaveProperty("planner_micro_usd")
})

test("what an answer says of itself is read once: a value is checked and kept as that one read", async () => {
  const reads: string[] = []
  let n = 0
  const shifty = {
    get actId() {
      reads.push("actId")
      return ++n === 1 ? id(1) : "fixture label"
    },
  }
  const actor: Actor = { id: "manina", act: async ({ spent }) => (spent?.(shifty as Spent), answer({ op: "DONE", step: "done" })), locate: nowhere }
  const result = await run({ actor }, phone(), { goal: "g" })
  expect(reads).toEqual(["actId"])
  expect(result.calls?.act_ids).toEqual([id(1)])
})

test("only ids in the service's form and readings that are whole amounts are kept", async () => {
  const told: Spent[] = [
    { actId: "Text visible on the screen", balanceMicroUsd: -1, freeCreditMicroUsd: "300" },
    { actId: "act_0123456789ABCDEF", balanceMicroUsd: Number.POSITIVE_INFINITY, freeCreditMicroUsd: Number.NaN },
    { actId: "act_0123456789abcdef0", balanceMicroUsd: 1e308, freeCreditMicroUsd: 2.5 },
    { actId: id(7), balanceMicroUsd: 4000, freeCreditMicroUsd: 0 },
  ]
  const actor: Actor = { id: "manina", act: async ({ spent }) => (spent?.(told.shift()!), told.length ? answer(tap) : answer({ op: "DONE", step: "done" })), locate: nowhere }
  const planner: Planner = { id: "manina", plan: async ({ spent }) => (spent?.({ microUsd: "600" }), spent?.({ microUsd: -600 }), "1. Tap OK") }
  const result = await run({ actor, planner }, phone(), { goal: "g", mode: "always" })
  expect(result.status).toBe("done")
  expect(result.calls).toEqual({ ...none, act: 4, plan: 1, act_ids: [id(7)], balance_micro_usd: { first: 4000, last: 4000 }, free_credit_micro_usd: { first: 0, last: 0 } })
  expect(JSON.stringify(result)).not.toContain("Text visible")
})

test("whatever an answer's metadata throws when read, the run goes on as main's", async () => {
  const trap = new Proxy({}, { get: () => { throw new Error("boom") } })
  const actor: Actor = { id: "a", act: async ({ spent }) => (spent?.(trap as Spent), spent?.({ tokens: trap } as never), answer({ op: "DONE", step: "done" })), locate: nowhere }
  const planner: Planner = { id: "p", plan: async ({ spent }) => (spent?.(trap as Spent), "1. Tap OK") }
  const result = await run({ actor, planner }, phone(), { goal: "g" })
  expect([result.status, result.text]).toEqual(["done", "done"])
  expect(result.calls).toMatchObject({ act: 1, plan: 1, act_ids: [] })
})

// ---- Where the answers are read for the record: what is told there never reaches the call. ----

const throwing = () => {
  throw new Error("the observer broke")
}

test("sayWith: an observer that throws changes neither the answer nor the error", async () => {
  const faux = fauxProvider()
  const replies = [fauxAssistantMessage("1. Tap OK"), fauxAssistantMessage("", { stopReason: "error", errorMessage: "500 the provider broke" })]
  const fake = { complete: async () => replies.shift()! } as unknown as ReturnType<typeof createModels>
  const say = sayWith(fake, faux.getModel())
  expect(await say("system", "user", undefined, undefined, throwing)).toBe("1. Tap OK")
  await expect(say("system", "user", undefined, undefined, throwing)).rejects.toThrow(`${faux.getModel().provider}/${faux.getModel().id}: 500 the provider broke`)
})

// ---- The Manina account, through the client, against a fake of its service on this computer. ----

let reply: { plan: unknown; act: unknown; raw?: string } = { plan: null, act: null }
const service = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (req) => (new URL(req.url).pathname === "/api/playground/plan" ? Response.json(reply.plan) : reply.raw !== undefined ? new Response(reply.raw) : Response.json(reply.act)),
})
afterAll(() => {
  provider.stop(true)
  service.stop(true)
  openai.stop(true)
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
  expect(result.calls).toEqual({ ...none, act: 1, plan: 1, act_ids: ["act_1111111111111111"], balance_micro_usd: { first: 500, last: 500 }, free_credit_micro_usd: { first: 0, last: 0 }, planner_micro_usd: "600" })
})

test("text where the id goes is not kept, and the run is main's", async () => {
  const { result, notes } = await hosted({ plan: ["Tap OK"], priceMicroUsd: 600 }, { id: "Text visible on the screen", op: "DONE", op_prob: 0.9, step: "done", balanceMicroUsd: 400 })
  expect([result.status, result.text, notes]).toEqual(["done", "done", []])
  expect(result.calls).toMatchObject({ act: 1, act_ids: [], balance_micro_usd: { first: 400, last: 400 } })
  expect(JSON.stringify(result)).not.toContain("Text visible")
})

test("a planner answering null says what main said, and a price that is not a number is not kept", async () => {
  const empty = await hosted(null, { op: "DONE", op_prob: 0.9, step: "done" })
  expect([empty.result.status, empty.result.text, empty.notes]).toEqual(["done", "done", ["planner unavailable, carrying on: null is not an object (evaluating 'out.plan')"]])
  expect(empty.result.calls).toEqual({ ...none, act: 1, plan: 1 })
  const priced = await hosted({ plan: ["Tap OK"], priceMicroUsd: "600" }, { id: null, op: "DONE", op_prob: 0.9, step: "done" })
  expect([priced.result.status, priced.result.text, priced.notes]).toEqual(["done", "done", []])
  expect(priced.result.calls).toEqual({ ...none, act: 1, plan: 1 })
})

test("the client tells each kind of planner answer's price, and an act answer's id and balance, without changing what it returns", async () => {
  reply = { plan: { plan: ["1) Open Settings", "Tap WLAN"], text: "hi", app: "Settings", priceMicroUsd: 612 }, act: { id: id(3), op: "BACK", op_prob: 0.9, step: "step 1", latency_ms: 5, balanceMicroUsd: 3700, freeCreditMicroUsd: 0 } }
  const told: Spent[] = []
  const answers: string[] = []
  for (const kind of ["plan", "replan", "check", "type", "open"] as const) answers.push(await client().plan("goal", "img", "run1", { kind, plan: "1. x" }, undefined, (spent) => told.push(spent)))
  expect(answers).toEqual(["1. Open Settings\n2. Tap WLAN", "1. Open Settings\n2. Tap WLAN", "1. Open Settings\n2. Tap WLAN", "hi", "Settings"])
  const act = await client().act("goal", "img", "", "", "run1", undefined, (spent) => told.push(spent))
  expect(act).toEqual(readAct(reply.act as object))
  expect(told).toEqual([...Array(5).fill({ microUsd: 612 }), { actId: id(3), balanceMicroUsd: 3700, freeCreditMicroUsd: 0 }])
})

test("the client: an observer that throws changes no answer and no error", async () => {
  reply = { plan: { plan: ["Tap OK"], text: "hi", priceMicroUsd: 612 }, act: { id: id(4), op: "DONE", op_prob: 0.9, step: "done", balanceMicroUsd: 1 } }
  expect(await client().plan("goal", "img", "run1", { kind: "plan" }, undefined, throwing)).toBe("1. Tap OK")
  expect(await client().plan("goal", "img", "run1", { kind: "type", step: "Type hi" }, undefined, throwing)).toBe("hi")
  expect(await client().act("goal", "img", "", "", "run1", undefined, throwing)).toEqual(readAct(reply.act as object))
  // Errors stay main's: no plan, an answer that is not an action.
  reply = { plan: { plan: [], priceMicroUsd: 612 }, act: { id: id(5), op: "DANCE", op_prob: 0.9, step: "step 1" } }
  await expect(client().plan("goal", "img", "run1", { kind: "plan" }, undefined, throwing)).rejects.toThrow("Manina is unavailable right now")
  await expect(client().act("goal", "img", "", "", "run1", undefined, throwing)).rejects.toThrow("invalid_answer")
})

test("the client parses an act answer once, as main did, and reads a string or broken JSON as main did: invalid", async () => {
  reply = { plan: null, act: { id: id(6), op: "DONE", op_prob: 0.9, step: "done", big: Array(1000).fill(0) } }
  const parse = JSON.parse
  let parses = 0
  JSON.parse = ((...args: Parameters<typeof JSON.parse>) => (parses++, parse(...args))) as typeof JSON.parse
  try {
    const told: Spent[] = []
    await client().act("goal", "img", "", "", "run1", undefined, (spent) => told.push(spent))
    expect(parses).toBe(1)
    expect(told).toEqual([{ actId: id(6), balanceMicroUsd: undefined, freeCreditMicroUsd: undefined }])
  } finally {
    JSON.parse = parse
  }
  // A JSON string holding an action is no answer, on main and here; nor is a body that is not JSON.
  for (const raw of [JSON.stringify(JSON.stringify({ op: "DONE", op_prob: 0.9, step: "done" })), "not json"]) {
    reply = { plan: null, act: null, raw }
    await expect(client().act("goal", "img", "", "", "run1")).rejects.toThrow("invalid_answer")
  }
})
