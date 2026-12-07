// A run's record of its model calls and what they cost: counted in the run, once per call, whatever the actor and
// the planner are, and kept also when the run ends early.

import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chatActor, chatPlanner, listRuns, postJson, readAct, run as runTask, saveRun, type Actor, type Device, type Planner, type Say, type Spent } from "../src/index.ts"
import { png } from "./png.ts"

const run: typeof runTask = (brain, device, options) => runTask(brain, device, { pauses: { settle: 0, wait: 0 }, ...options })

/** A fake phone whose screen changes with each action; as an iPhone, it asks to find the back arrow and the app's icon, as IPhone does. */
function phone(source = "adb") {
  let screen = 0
  const device = {
    name: "test phone",
    id: "test",
    source,
    locates: 0,
    frame: async () => png(540, 1170, (_, y) => (y > 100 && y < 100 + 40 * ((screen % 20) + 1) ? 255 : 0)),
    tap: async () => void screen++,
    press: async () => void screen++,
    drag: async () => void screen++,
    swipe: async () => void screen++,
    back: async () => void (screen++, source === "iphone" && device.locates++),
    home: async () => void screen++,
    type: async () => void screen++,
    open: async () => void (screen++, source === "iphone" && device.locates++),
  } satisfies Device & { locates: number }
  return device
}

const answer = (fields: object) => readAct({ op: "TAP", op_prob: 0.95, step: "step 1", latency_ms: 1, ...fields })
const nowhere = async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 })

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
    act: async () => (n++, answer({ ...script.shift()!, id: `act_${n}`, balanceMicroUsd: 5000 - 300 * n, freeCreditMicroUsd: Math.max(0, 600 - 300 * n) })),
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
    act: 5, locate: 2, plan: 1, replan: 1, check: 1, type: 1, open: 1,
    act_ids: ["act_1", "act_2", "act_3", "act_4", "act_5"],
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
    planner_tokens: { input: 100, output: 10, cache_read: 5, cache_write: 0, usd: 0.0001, usd_from: "provider" },
    actor_tokens: { input: 2000, output: 40, cache_read: 0, cache_write: 100, usd: 0.0006, usd_from: "mixed" },
  })
})

test("a run that ends early keeps what it used: an error, a stop, a step left for the person", async () => {
  const planner: Planner = { id: "p", plan: async ({ spent }) => (spent?.({ microUsd: 600 }), "1. Tap OK\n2. Tap Next") }
  const tap = (n: number) => answer({ id: `act_${n}`, step_text: "Tap OK", point: { x: 100, y: 100 }, present_prob: 0.9, balanceMicroUsd: 1000 - n })

  let calls = 0
  const failing: Actor = { id: "a", act: async () => (++calls === 2 ? Promise.reject(new Error("the model went away")) : tap(calls)), locate: nowhere }
  const error = await run({ actor: failing, planner }, phone(), { goal: "g" })
  expect(error.status).toBe("error")
  expect(error.calls).toEqual({ act: 2, locate: 0, plan: 1, replan: 0, check: 0, type: 0, open: 0, act_ids: ["act_1"], balance_micro_usd: { first: 999, last: 999 }, planner_micro_usd: 600 })

  const stop = new AbortController()
  let n = 0
  const stopping: Actor = { id: "a", act: async () => (++n === 3 && stop.abort(), tap(n)), locate: nowhere }
  const stopped = await run({ actor: stopping, planner }, phone(), { goal: "g", signal: stop.signal })
  expect(stopped.status).toBe("stopped")
  expect(stopped.calls).toMatchObject({ act: 3, plan: 1, act_ids: ["act_1", "act_2", "act_3"], balance_micro_usd: { first: 999, last: 997 } })

  const unsure: Actor = { id: "a", act: async () => answer({ id: "act_9", op_prob: 0.3, step_text: "Tap OK", point: { x: 1, y: 1 }, present_prob: 0.9 }), locate: nowhere }
  const needs = await run({ actor: unsure, planner }, phone(), { goal: "g", steps: "Tap OK" })
  expect(needs.status).toBe("needs")
  expect(needs.calls).toEqual({ act: 1, locate: 0, plan: 0, replan: 0, check: 0, type: 0, open: 0, act_ids: ["act_9"] })
})

// The same call sent again (the provider was busy) is still one call of the run's.
const busy = { n: 0 }
const provider = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => (busy.n++ === 0 ? new Response("busy", { status: 503 }) : Response.json({ ok: true })) })
afterAll(() => provider.stop(true))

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
  saveRun({ ...old, id: "new", planner: "auto", status: "done", calls: { act: 1, locate: 0, plan: 1, replan: 0, check: 0, type: 0, open: 0, act_ids: ["act_1"] } })
  const [now, before] = listRuns()
  expect(before).toEqual(old as never)
  expect(before!.calls).toBeUndefined()
  expect(now!.calls?.act_ids).toEqual(["act_1"])
  delete process.env.MANINA_CONFIG_DIR
})
