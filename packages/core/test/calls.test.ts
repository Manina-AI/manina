// A run's record of its model calls and what they cost: counted in the run, once per call, whatever the actor and
// the planner are, and kept also when the run ends early. The accounting only watches: whatever an answer says of
// its cost, the run goes as it did before it was kept, and only amounts and ids in the service's form are kept.

import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createModels, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai"
import { chatActor, chatPlanner, Client, listRuns, maninaBrain, postJson, readAct, run as runTask, saveRun, sayWith, Session, type Actor, type Device, type Planner, type RunEvent, type Say, type Spent } from "../src/index.ts"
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
  expect(result.calls).toEqual({
    act: 5, locate: 0, plan: 1, replan: 1, check: 1, type: 1, open: 1,
    act_ids: [id(1), id(2), id(3), id(4), id(5)],
    balance_micro_usd: { first: 4700, last: 3500 },
    free_credit_micro_usd: { first: 300, last: 0 },
    planner_micro_usd: 3000,
  })
})

test("models of your own: the planner's and the actor's tokens and cost, apart, as pi-ai told them", async () => {
  const said = (spent: Spent) => (answer: string): Say => async (_system, _user, _image, _signal, told) => (told?.(spent), answer)
  const planner = chatPlanner("lab/planner", said({ tokens: { input: 100, output: 10, cacheRead: 5, cacheWrite: 0, usd: 0.0001, fromProvider: true } })("1. Tap OK"))
  const answers = ['{"op": "TAP", "op_prob": 0.9, "step": "step 1", "x": 500, "y": 500, "present_prob": 0.9}', '{"op": "DONE", "op_prob": 0.9, "step": "done"}']
  let billed = true
  const actor = chatActor("lab/actor", async (system, user, image, signal, told) => {
    told?.({ tokens: { input: 1000, output: 20, cacheRead: 0, cacheWrite: 50, usd: 0.0003, fromProvider: billed } })
    billed = false
    return answers.shift()!
  })
  const result = await run({ actor, planner }, phone(), { goal: "g" })
  expect(result.status).toBe("done")
  expect(result.calls).toEqual({
    act: 2, locate: 0, plan: 1, replan: 0, check: 0, type: 0, open: 0, act_ids: [],
    planner_tokens: { input: 100, output: 10, cache_read: 5, cache_write: 0, usd: 0.0001, usd_from: "provider", without_usage: 0 },
    actor_tokens: { input: 2000, output: 40, cache_read: 0, cache_write: 100, usd: 0.0006, usd_from: "mixed", without_usage: 0 },
  })
})

test("a run that ends early keeps what it used: an error, a stop, a step left for the person", async () => {
  const planner: Planner = { id: "p", plan: async ({ spent }) => (spent?.({ microUsd: 600 }), "1. Tap OK\n2. Tap Next") }
  const paid = (n: number, spent?: (spent: Spent) => void) => (spent?.({ actId: id(n), balanceMicroUsd: 1000 - n }), answer(tap))

  let calls = 0
  const failing: Actor = { id: "a", act: async ({ spent }) => (++calls === 2 ? Promise.reject(new Error("the model went away")) : paid(calls, spent)), locate: nowhere }
  const error = await run({ actor: failing, planner }, phone(), { goal: "g" })
  expect(error.status).toBe("error")
  expect(error.calls).toEqual({ act: 2, locate: 0, plan: 1, replan: 0, check: 0, type: 0, open: 0, act_ids: [id(1)], balance_micro_usd: { first: 999, last: 999 }, planner_micro_usd: 600 })

  const stop = new AbortController()
  let n = 0
  const stopping: Actor = { id: "a", act: async ({ spent }) => (++n === 3 && stop.abort(), paid(n, spent)), locate: nowhere }
  const stopped = await run({ actor: stopping, planner }, phone(), { goal: "g", signal: stop.signal })
  expect(stopped.status).toBe("stopped")
  expect(stopped.calls).toMatchObject({ act: 3, plan: 1, act_ids: [id(1), id(2), id(3)], balance_micro_usd: { first: 999, last: 997 } })

  const unsure: Actor = { id: "a", act: async ({ spent }) => (spent?.({ actId: id(9) }), answer({ ...tap, op_prob: 0.3 })), locate: nowhere }
  const needs = await run({ actor: unsure, planner }, phone(), { goal: "g", steps: "Tap OK" })
  expect(needs.status).toBe("needs")
  expect(needs.calls).toEqual({ act: 1, locate: 0, plan: 0, replan: 0, check: 0, type: 0, open: 0, act_ids: [id(9)] })
})

// The same call sent again (the provider was busy) is still one call of the run's. (A loopback server, not the network.)
const busy = { n: 0 }
const provider = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => (busy.n++ === 0 ? new Response("busy", { status: 503 }) : Response.json({ ok: true })) })

test("a call sent again after the provider was busy counts once", async () => {
  const actor: Actor = {
    id: "a",
    act: async () => (await postJson(`http://127.0.0.1:${provider.port}/`, "", {}), answer({ op: "DONE", step: "done" })),
    locate: nowhere,
  }
  const result = await run({ actor }, phone(), { goal: "g" })
  expect(busy.n).toBe(2)
  expect(result.calls).toMatchObject({ act: 1 })
}, 10_000)

test("a record from before calls were kept is read as it was, next to one with them", () => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
  const old = { id: "old", at: "2026-12-01T10:00:00Z", goal: "a", phone: "p", planner: "auto", plan: "1. Tap OK", status: "done", text: "done", seconds: 3, steps: [{ n: 1, op: "DONE", capture_ms: 1, act_ms: 2 }] }
  writeFileSync(join(process.env.MANINA_CONFIG_DIR, "runs.jsonl"), JSON.stringify(old) + "\n")
  saveRun({ ...old, id: "new", planner: "auto", status: "done", calls: { act: 1, locate: 0, plan: 1, replan: 0, check: 0, type: 0, open: 0, act_ids: [id(1)] } })
  const [now, before] = listRuns()
  expect(before).toEqual(old as never)
  expect(before!.calls).toBeUndefined()
  expect(now!.calls?.act_ids).toEqual([id(1)])
  delete process.env.MANINA_CONFIG_DIR
})

// ---- What an answer says of its cost never changes the run, and only checked values are kept. ----

/** A run with a pi-ai model as the actor whose answers carry `usage` as given (or none): it answers DONE. */
async function withUsage(usage: unknown) {
  const faux = fauxProvider()
  const message = { ...fauxAssistantMessage('{"op": "DONE", "op_prob": 0.9, "step": "done"}'), ...(usage === undefined ? {} : { usage }) }
  if (usage === undefined) delete (message as { usage?: unknown }).usage
  const models = { complete: async () => message } as unknown as ReturnType<typeof createModels>
  const events: RunEvent[] = []
  const result = await run({ actor: chatActor("lab/actor", sayWith(models, faux.getModel())) }, phone(), { goal: "g", onEvent: (e) => events.push(e) })
  return { result, notes: events.flatMap((e) => (e.type === "note" ? [e.text] : [])) }
}

test("usage that is not all amounts is left out, and the run ends as main's did: done", async () => {
  const usage = (fields: object) => ({ input: 10, output: 2, cacheRead: 0, cacheWrite: 0, totalTokens: 12, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.001 }, ...fields })
  const none = await withUsage(undefined)
  for (const bad of [usage({ output: "SCREEN-LABEL" }), usage({ input: { toString: null, valueOf: null } }), usage({ input: -5 }), usage({ cost: { total: Number.NaN } }), "SCREEN-LABEL"]) {
    const { result, notes } = await withUsage(bad)
    // Main's outcome, word for word: done, said as "done", one DONE step, no note.
    expect([result.status, result.text, result.steps.map((s) => s.op), notes]).toEqual(["done", "done", ["DONE"], []])
    expect([result.status, result.text, notes]).toEqual([none.result.status, none.result.text, none.notes])
    expect(result.calls).toEqual({ act: 1, locate: 0, plan: 0, replan: 0, check: 0, type: 0, open: 0, act_ids: [] })
    expect(JSON.stringify(result)).not.toContain("SCREEN-LABEL")
  }
})

test("whatever an answer's metadata throws when read, the run goes on as main's", async () => {
  const trap = new Proxy({}, { get: () => { throw new Error("boom") } })
  const actor: Actor = { id: "a", act: async ({ spent }) => (spent?.(trap as Spent), spent?.({ tokens: trap } as never), answer({ op: "DONE", step: "done" })), locate: nowhere }
  const planner: Planner = { id: "p", plan: async ({ spent }) => (spent?.(trap as Spent), "1. Tap OK") }
  const result = await run({ actor, planner }, phone(), { goal: "g" })
  expect([result.status, result.text]).toEqual(["done", "done"])
  expect(result.calls).toEqual({ act: 1, locate: 0, plan: 1, replan: 0, check: 0, type: 0, open: 0, act_ids: [] })
})

test("only ids in the service's form and amounts are kept: no text from the screen, no negative or non-finite numbers", async () => {
  const told: Spent[] = [
    { actId: "Text visible on the screen", balanceMicroUsd: -1, freeCreditMicroUsd: "300" },
    { actId: "act_0123456789ABCDEF", balanceMicroUsd: Number.POSITIVE_INFINITY, freeCreditMicroUsd: Number.NaN },
    { actId: "act_0123456789abcdef0", balanceMicroUsd: "4000" },
    { actId: id(7), balanceMicroUsd: 4000, freeCreditMicroUsd: 0 },
  ]
  const actor: Actor = { id: "a", act: async ({ spent }) => (spent?.(told.shift()!), told.length ? answer(tap) : answer({ op: "DONE", step: "done" })), locate: nowhere }
  const planner: Planner = { id: "p", plan: async ({ spent }) => (spent?.({ microUsd: "600" }), spent?.({ microUsd: -600 }), "1. Tap OK") }
  const result = await run({ actor, planner }, phone(), { goal: "g", mode: "always" })
  expect(result.status).toBe("done")
  expect(result.calls).toEqual({ act: 4, locate: 0, plan: 1, replan: 0, check: 0, type: 0, open: 0, act_ids: [id(7)], balance_micro_usd: { first: 4000, last: 4000 }, free_credit_micro_usd: { first: 0, last: 0 } })
  expect(JSON.stringify(result)).not.toContain("Text visible")
})

test("costs are added exactly and rounded once, when written: four charges of $0.0000000004 are $0.0000000016", async () => {
  let n = 0
  const actor = chatActor("lab/actor", async (_s, _u, _i, _signal, told) => {
    told?.({ tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, usd: 0.0000000004, fromProvider: true } })
    return ++n < 4 ? '{"op": "TAP", "op_prob": 0.9, "step": "step 1", "x": 500, "y": 500, "present_prob": 0.9}' : '{"op": "DONE", "op_prob": 0.9, "step": "done"}'
  })
  const result = await run({ actor }, phone(), { goal: "g", steps: "Tap OK" })
  expect(result.calls?.actor_tokens).toEqual({ input: 4, output: 4, cache_read: 0, cache_write: 0, usd: 0.0000000016, usd_from: "provider", without_usage: 0 })
})

test("a total with calls that said no usage is partial, and says how many", async () => {
  // The plan says nothing of its usage; the check before done says a cost the provider billed.
  const planner = chatPlanner("lab/both", async (_s, _u, image, _signal, told) => {
    if (image) told?.({ tokens: { input: 900, output: 5, cacheRead: 0, cacheWrite: 0, usd: 0.0002, fromProvider: true } })
    return image ? "DONE" : "1. Tap OK"
  }, true)
  const actor: Actor = { id: "a", act: async () => answer({ op: "DONE", step: "done" }), locate: nowhere }
  const result = await run({ actor, planner }, phone("iphone"), { goal: "g" })
  expect(result.status).toBe("done")
  expect(result.calls).toMatchObject({ plan: 1, check: 1, planner_tokens: { input: 900, output: 5, usd: 0.0002, usd_from: "partial", without_usage: 1 } })
})

// ---- The Manina account, through the client, against a fake of its service on this computer. ----

let reply: { plan: unknown; act: unknown } = { plan: null, act: null }
const service = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (req) => Response.json(new URL(req.url).pathname === "/api/playground/plan" ? reply.plan : reply.act),
})
afterAll(() => {
  provider.stop(true)
  service.stop(true)
})
const account = () => maninaBrain(new Client(Session.fake(`http://127.0.0.1:${service.port}`)))

async function hosted(plan: unknown, act: unknown) {
  reply = { plan, act }
  const brain = account()
  const events: RunEvent[] = []
  const result = await run({ actor: brain, planner: brain }, phone(), { goal: "g", onEvent: (e) => events.push(e) })
  return { result, notes: events.flatMap((e) => (e.type === "note" ? [e.text] : [])) }
}

test("an answer judged invalid keeps its id and the balance after it, and fails the run as main's did", async () => {
  const { result, notes } = await hosted({ plan: ["Tap OK"], priceMicroUsd: 600 }, { id: "act_1111111111111111", op: "DANCE", op_prob: 0.9, step: "step 1", balanceMicroUsd: 500, freeCreditMicroUsd: 0 })
  // Main's outcome, word for word.
  expect([result.status, result.text, result.steps, notes]).toEqual(["error", "invalid_answer", [], []])
  expect(result.calls).toEqual({ act: 1, locate: 0, plan: 1, replan: 0, check: 0, type: 0, open: 0, act_ids: ["act_1111111111111111"], balance_micro_usd: { first: 500, last: 500 }, free_credit_micro_usd: { first: 0, last: 0 }, planner_micro_usd: 600 })
})

test("text where the id goes is not kept, and the run is main's", async () => {
  const { result, notes } = await hosted({ plan: ["Tap OK"], priceMicroUsd: 600 }, { id: "Text visible on the screen", op: "DONE", op_prob: 0.9, step: "done", balanceMicroUsd: 400 })
  expect([result.status, result.text, notes]).toEqual(["done", "done", []])
  expect(result.calls).toMatchObject({ act: 1, act_ids: [], balance_micro_usd: { first: 400, last: 400 } })
  expect(JSON.stringify(result)).not.toContain("Text visible")
})

test("a planner answering null says what main said, and a price that is not a number is not kept", async () => {
  const empty = await hosted(null, { op: "DONE", op_prob: 0.9, step: "done" })
  // Main's note, word for word (Bun's message for reading a property of null).
  expect([empty.result.status, empty.result.text, empty.notes]).toEqual(["done", "done", ["planner unavailable, carrying on: null is not an object (evaluating 'out.plan')"]])
  expect(empty.result.calls).toEqual({ act: 1, locate: 0, plan: 1, replan: 0, check: 0, type: 0, open: 0, act_ids: [] })
  const priced = await hosted({ plan: ["Tap OK"], priceMicroUsd: "600" }, { id: null, op: "DONE", op_prob: 0.9, step: "done" })
  expect([priced.result.status, priced.result.text, priced.notes]).toEqual(["done", "done", []])
  expect(priced.result.calls).toEqual({ act: 1, locate: 0, plan: 1, replan: 0, check: 0, type: 0, open: 0, act_ids: [] })
})

test("the client tells each kind of planner answer's price, and an act answer's id and balance, without changing what it returns", async () => {
  const client = new Client(Session.fake(`http://127.0.0.1:${service.port}`))
  reply = { plan: { plan: ["1) Open Settings", "Tap WLAN"], text: "hi", app: "Settings", priceMicroUsd: 612 }, act: { id: id(3), op: "BACK", op_prob: 0.9, step: "step 1", latency_ms: 5, balanceMicroUsd: 3700, freeCreditMicroUsd: 0 } }
  const told: Spent[] = []
  const answers: string[] = []
  for (const kind of ["plan", "replan", "check", "type", "open"] as const) answers.push(await client.plan("goal", "img", "run1", { kind, plan: "1. x" }, undefined, (spent) => told.push(spent)))
  expect(answers).toEqual(["1. Open Settings\n2. Tap WLAN", "1. Open Settings\n2. Tap WLAN", "1. Open Settings\n2. Tap WLAN", "hi", "Settings"])
  const act = await client.act("goal", "img", "", "", "run1", undefined, (spent) => told.push(spent))
  expect(act).toEqual(readAct(reply.act as object))
  expect(told).toEqual([...Array(5).fill({ microUsd: 612 }), { actId: id(3), balanceMicroUsd: 3700, freeCreditMicroUsd: 0 }])
})
