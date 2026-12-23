// A run's record of its model calls: counted by the run, once per call, for every actor and planner, and kept also
// when the run ends early; and what the Manina account's act answers said of themselves (ids, balance readings), tied
// to the very answer object the run was given, never to when or where the work was done.
// A loopback server (127.0.0.1, not the network) stands in for the Manina service.

import { afterAll, afterEach, expect, test } from "bun:test"
import { Client, maninaBrain, meterOf, readAct, run as runTask, Session, type Actor, type Device, type Planner, type RunEvent, type RunOptions, type RunResult } from "../src/index.ts"
// Manina's own client keeps what an act answer says for that answer (`keep`); the fakes standing in for it here do the same.
import { keep, type Said } from "../src/calls.ts"
import { png } from "./png.ts"

// The settings folder this file was started with, put back after every test (one that fails too): a test that sets
// its own leaves neither it nor an unset one (the real folder) to the tests after it.
const configBefore = process.env.MANINA_CONFIG_DIR
afterEach(() => {
  if (configBefore === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = configBefore
})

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
/** An answer as Manina's client hands it over: with what it said of itself kept for it. */
const paid = (fields: object, said: Said) => {
  const result = answer(fields)
  keep(result, () => said)
  return result
}
const nowhere = async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 })
/** An act id as the service makes them: "act_" and 16 hex digits. */
const id = (n: number) => "act_" + n.toString(16).padStart(16, "0")
const tap = { step_text: "Tap OK", point: { x: 100, y: 100 }, present_prob: 0.9 }
const DONE = '{"op": "DONE", "op_prob": 0.9, "step": "done"}'
const none = { act: 0, locate: 0, plan: 0, replan: 0, check: 0, type: 0, open: 0, act_ids: [] }
/** A run with its notes. */
async function noted(brain: Parameters<typeof run>[0], device: Device, options: RunOptions) {
  const events: RunEvent[] = []
  const result = await run(brain, device, { ...options, onEvent: (e) => events.push(e) })
  return { result, notes: events.flatMap((e) => (e.type === "note" ? [e.text] : [])) }
}
/** The run as the base saw it: how it ended, what it said, its steps' operations, and its notes. */
const outcome = ({ result, notes }: { result: RunResult; notes: string[] }) => [result.status, result.text, result.steps.map((s) => s.op), notes]

test("the Manina account's calls: each kind counted, the act ids in order, the balance first and last", async () => {
  let n = 0
  const script = [
    { step: "other", step_text: null },
    { op: "OPEN", step: "step 1", step_text: "Go to the app" },
    { op: "TYPE", step: "step 2", step_text: "Fill in the name" },
    { op: "BACK", step: "step 3", step_text: "Go back" },
    { op: "DONE", step: "done" },
  ]
  // As the account answers: an id of its own, and the balance after it was paid for (the free credit first).
  const actor: Actor = { id: "manina", act: async () => (n++, paid(script.shift()!, { id: id(n), balanceMicroUsd: 5000 - 300 * n, freeCreditMicroUsd: Math.max(0, 600 - 300 * n) })), locate: nowhere }
  const asked: string[] = []
  const planner: Planner = {
    id: "manina",
    sees: true,
    plan: async ({ ask }) => (asked.push(ask.kind), { plan: "1. Go to the app\n2. Fill in the name\n3. Go back", replan: "1. Go to the app\n2. Fill in the name\n3. Go back", type: "Ada", open: "Settings", check: "DONE" }[ask.kind]),
  }
  const result = await run({ actor, planner }, phone("iphone"), { goal: "g", mode: "always" })
  expect(result.status).toBe("done")
  expect(asked).toEqual(["plan", "replan", "open", "type", "check"])
  expect(result.calls).toEqual({
    act: 5, locate: 0, plan: 1, replan: 1, check: 1, type: 1, open: 1,
    act_ids: [id(1), id(2), id(3), id(4), id(5)],
    balance_micro_usd: { first: 4700, last: 3500 },
    free_credit_micro_usd: { first: 300, last: 0 },
  })
})

test("a run that ends early keeps what it used: an error, a stop, a step left for the person", async () => {
  const planner: Planner = { id: "manina", plan: async () => "1. Tap OK\n2. Tap Next" }
  const tapped = (n: number) => paid(tap, { id: id(n), balanceMicroUsd: 1000 - n })

  let calls = 0
  const failing: Actor = { id: "manina", act: async () => (++calls === 2 ? Promise.reject(new Error("the model went away")) : tapped(calls)), locate: nowhere }
  const error = await run({ actor: failing, planner }, phone(), { goal: "g" })
  expect(error.status).toBe("error")
  expect(error.calls).toEqual({ ...none, act: 2, locate: 1, plan: 1, act_ids: [id(1)], balance_micro_usd: { first: 999, last: 999 } })

  const stop = new AbortController()
  let n = 0
  const stopping: Actor = { id: "manina", act: async () => (++n === 3 && stop.abort(), tapped(n)), locate: nowhere }
  const stopped = await run({ actor: stopping, planner }, phone(), { goal: "g", signal: stop.signal })
  expect(stopped.status).toBe("stopped")
  expect(stopped.calls).toEqual({ ...none, act: 3, locate: 1, plan: 1, act_ids: [id(1), id(2), id(3)], balance_micro_usd: { first: 999, last: 997 } })

  const unsure: Actor = { id: "manina", act: async () => paid({ ...tap, op_prob: 0.3 }, { id: id(9) }), locate: nowhere }
  const needs = await run({ actor: unsure, planner }, phone(), { goal: "g", steps: "Tap OK" })
  expect(needs.status).toBe("needs")
  expect(needs.calls).toEqual({ ...none, act: 1, act_ids: [id(9)] })
})

test("a finished run's meter is let go, however it ended", async () => {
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

/** The service's answers: as given, or made from the request (its run_id). */
type Reply = unknown | ((body: { run_id?: string; history?: string | null }) => unknown)
let reply: { plan: Reply; act: Reply; raw?: string } = { plan: null, act: null }
const service = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: async (req) => {
    const body = (await req.json().catch(() => ({}))) as object
    const made = (r: Reply) => (typeof r === "function" ? (r as (b: object) => unknown)(body) : r)
    if (new URL(req.url).pathname === "/api/playground/plan") return Response.json(made(reply.plan))
    return reply.raw !== undefined ? new Response(reply.raw) : Response.json(made(reply.act))
  },
})
afterAll(() => service.stop(true))
const client = () => new Client(Session.fake(`http://127.0.0.1:${service.port}`))

async function hosted(plan: Reply, act: Reply, options: Partial<RunOptions> = {}) {
  reply = { plan, act }
  const brain = maninaBrain(client())
  return noted({ actor: brain, planner: brain }, phone(), { goal: "g", ...options })
}

const byRun = (body: { run_id?: string }) => {
  const n = body.run_id === "run-a" ? 0xa : body.run_id === "run-b" ? 0xb : 0xf
  return { id: id(n), op: "DONE", op_prob: 0.9, step: "done", balanceMicroUsd: n * 10, freeCreditMicroUsd: n }
}

test("two hosted runs at once each keep their own ids and readings", () =>
  // The planner writes the plan here: the fake model writes none when asked.
  withoutModelPlans(async () => {
    // Before a run ends as done its planner checks the screen against the goal: here it says done.
    reply = { plan: (body: { history?: string | null }) => ({ plan: [body.history?.includes("Check the screen against the goal") ? "DONE" : "Tap OK"] }), act: byRun }
    const [a, b] = await Promise.all(["run-a", "run-b"].map((runId) => {
      const brain = maninaBrain(client())
      return run({ actor: brain, planner: brain }, phone(), { id: runId, goal: "g" })
    }))
    expect(a!.calls).toEqual({ ...none, act: 1, plan: 1, check: 1, act_ids: [id(0xa)], balance_micro_usd: { first: 100, last: 100 }, free_credit_micro_usd: { first: 10, last: 10 } })
    expect(b!.calls).toEqual({ ...none, act: 1, plan: 1, check: 1, act_ids: [id(0xb)], balance_micro_usd: { first: 110, last: 110 }, free_credit_micro_usd: { first: 11, last: 11 } })
  }))

/** `f` with every plan left to the planner (MANINA_ACT_PLAN=0), put back after it. */
async function withoutModelPlans(f: () => Promise<void>) {
  process.env.MANINA_ACT_PLAN = "0"
  try {
    await f()
  } finally {
    delete process.env.MANINA_ACT_PLAN
  }
}
