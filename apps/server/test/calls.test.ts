// The calls and costs a run keeps go to its record on this computer only: the usage stats sent for the same run,
// and the record synced to the account's History, are what they were before the run kept them.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { listRuns, readAct, run, setStatsSink, type Actor, type Brain, type Device, type Planner, type RunRecord, type RunResult } from "@manina/core"
import { runRecord } from "../src/index.ts"
import { locator } from "../src/phones.ts"
import { Runs } from "../src/runs.ts"
import { png } from "../../../packages/core/test/png.ts"

let config = ""
const sent: [string, Record<string, unknown>][] = []
beforeAll(() => {
  config = mkdtempSync(join(tmpdir(), "manina-calls-"))
  process.env.MANINA_CONFIG_DIR = config
  setStatsSink((event, props) => void sent.push([event, props]))
})
afterAll(() => {
  setStatsSink(undefined)
  delete process.env.MANINA_CONFIG_DIR
})

/**
 * An iPhone whose screen changes with each action. Back and Open find the back arrow and the app's icon as an
 * IPhone does: with the locator the server hands it (phones.ts), which asks the actor `resolve` gives.
 */
function iphone(resolve: () => Brain, frame = async () => png(390, 844, () => 0)): Device {
  let screen = 0
  const device: Device = {
    name: "test iPhone",
    id: "iphone",
    source: "iphone",
    frame: async () => png(390, 844, (_, y) => (y > 100 && y < 100 + 30 * ((screen % 20) + 1) ? 255 : 0)),
    tap: async () => void screen++,
    press: async () => void screen++,
    drag: async () => void screen++,
    swipe: async () => void screen++,
    back: async () => void (screen++, await look(await frame(), "the back arrow")),
    home: async () => void screen++,
    type: async () => void screen++,
    open: async () => void (screen++, await look(await frame(), "the app icon")),
  }
  const look = locator(device, resolve)
  return device
}

const id = (n: number) => "act_" + n.toString(16).padStart(16, "0")

/**
 * The same run's models, saying what they cost (`told`) or not, as main's fakes did; `fails` ends it at the third act.
 * The actor is `actor` ("manina", the account's, by default); its lookups say tokens when told, kept only for a model
 * other than the account's.
 */
function brain(told: boolean, fails = false, actorId = "manina"): Brain {
  const script = [
    { op: "OPEN", step: "step 1", step_text: "Go to the app" },
    { op: "TYPE", step: "step 2", step_text: "Fill in the name" },
    { op: "BACK", step: "step 3", step_text: "Go back" },
    { op: "DONE", step: "done" },
  ]
  let n = 0
  const actor: Actor = {
    id: actorId,
    act: async ({ spent }) => {
      n++
      if (fails && n === 3) throw new Error("the model went away")
      if (told) spent?.(actorId === "manina" ? { actId: id(n), balanceMicroUsd: 5000 - 300 * n, freeCreditMicroUsd: 0 } : { tokens: { input: 900, output: 30, cacheRead: 0, cacheWrite: 0, usd: 0.0002, fromProvider: true } })
      return readAct({ op_prob: 0.95, latency_ms: 1, ...script.shift() })
    },
    locate: async ({ spent }) => {
      if (told) spent?.({ tokens: { input: 50, output: 5, cacheRead: 10, cacheWrite: 0, usd: 0.0005, fromProvider: true } })
      return { point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }
    },
  }
  const planner: Planner = {
    id: "manina",
    sees: true,
    plan: async ({ ask, spent }) => {
      if (told) spent?.({ microUsd: 600 })
      return { plan: "1. Go to the app\n2. Fill in the name\n3. Go back", replan: "1. Go back", type: "Ada", open: "Settings", check: "DONE" }[ask.kind]
    },
  }
  return { actor, planner }
}

async function once(told: boolean, fails = false): Promise<{ result: RunResult; stats: Record<string, unknown> }> {
  const from = sent.length
  const runs = new Runs({ pickDevice: async () => iphone(() => brain(told, fails)), resolveBrain: () => brain(told, fails), pauses: { settle: 0, wait: 0 } })
  const live = await runs.start({ goal: "g", mode: "always" }, { way: "run", agent: "none" })
  const result = await live.finished
  const ended = sent.slice(from).filter(([event]) => event === "run_ended")
  expect(ended).toHaveLength(1)
  return { result, stats: ended[0]![1] }
}

/** The times, which depend on how fast this computer is: the same keys, numbers either way (the last step's only for a run not done). */
const TIMES = ["seconds", "screen_ms", "plan_ms", "model_ms", "phone_ms", "last_step_ms"]
const timeless = (stats: Record<string, unknown>) => Object.fromEntries(Object.entries(stats).filter(([key]) => !TIMES.includes(key)))

// What main sent for these runs, word for word (checked by running this file on main at c3a12f5).
const DONE = {
  via: "run", agent: "none", phone: "iphone", status: "done", failure_code: "none", failure_stage: "none", steps_done: 4, plan_failures: 0,
  plan_failure_code: "none", planner: "auto", model: "manina", actor: "manina", plan_model: "manina", mode: "always", attended: false, steps: 4,
  actions: 3, taps: 0, swipes: 0, types: 1, opens: 1, backs: 1, homes: 0, waits: 0, by_person: 0, done_by_person: false, unsure: 0, unchanged: 0,
  taps_unchanged: 0, taps_corrected: 0, pointer_corrections: 0, pointer_not_found: 0, pointer_gave_up: 0, replans: 0, done_checks: 1, not_done: 0,
  stalls: 0, messages: 0, late_messages: 0,
}
const ERROR = {
  ...DONE, status: "error", failure_code: "model_error", failure_stage: "run.model", error_class: "Error", http_status: 0, failed_step: 3,
  failed_action: "none", call_retries: 0, step_attempts: 0, steps_done: 2, steps: 2, actions: 2, backs: 0, done_checks: 0,
}

test("the usage stats for a run are the same whether or not its models say what they cost, and the same as main's", async () => {
  const quiet = await once(false)
  const told = await once(true)
  expect(told.result.status).toBe("done")
  expect(Object.keys(told.stats)).toEqual(Object.keys(quiet.stats))
  for (const key of TIMES.slice(0, 5)) expect(typeof told.stats[key]).toBe("number")
  expect(timeless(told.stats)).toEqual(timeless(quiet.stats))
  expect(timeless(told.stats)).toEqual(DONE)
  // The record here has them all.
  expect(told.result.calls).toEqual({
    act: 4, locate: 2, plan: 1, replan: 0, check: 1, type: 1, open: 1, act_ids: [id(1), id(2), id(3), id(4)],
    balance_micro_usd: { first: 4700, last: 3800 }, free_credit_micro_usd: { first: 0, last: 0 }, planner_micro_usd: "2400",
  })
  expect(listRuns()[0]!.calls).toEqual(told.result.calls)
  // The account's History gets what it got before: no calls, no costs.
  const record = runRecord(told.result, "iphone")
  expect(record).not.toHaveProperty("calls")
  const untimed = (r: RunRecord) => ({ ...r, id: "", at: "", seconds: 0, steps: r.steps.map((step) => ({ ...step, ms: 0 })) })
  expect(untimed(record)).toEqual(untimed(runRecord(quiet.result, "iphone")))
}, 20_000)

test("a run that ends in an error sends the same stats too, and keeps the calls it made", async () => {
  const quiet = await once(false, true)
  const told = await once(true, true)
  expect(told.result.status).toBe("error")
  expect(Object.keys(told.stats)).toEqual(Object.keys(quiet.stats))
  for (const key of TIMES) expect(typeof told.stats[key]).toBe("number")
  expect(timeless(told.stats)).toEqual(timeless(quiet.stats))
  expect(timeless(told.stats)).toEqual(ERROR)
  expect(told.result.calls).toMatchObject({ act: 3, locate: 1, plan: 1, type: 1, open: 1, act_ids: [id(1), id(2)], balance_micro_usd: { first: 4700, last: 4400 } })
}, 20_000)

const quick = { mode: "always" as const, pauses: { settle: 0, wait: 0 } }

test("an iPhone's lookups are counted where the model is asked, and their usage kept with the model that made them", async () => {
  // A model of your own as the actor: four acts and two lookups (Open's icon, Back's arrow), asked by the server's locator.
  const own = await run(brain(true, false, "lab/m"), iphone(() => brain(true, false, "lab/m")), { goal: "g", ...quick })
  expect(own.calls).toMatchObject({ act: 4, locate: 2 })
  expect(own.calls?.actor_tokens).toEqual({ "lab/m": { calls: 6, without_usage: 0, input: 3700, output: 130, cache_read: 20, cache_write: 0, usd: "0.0018", usd_from: "provider" } })
})

test("tokens and cost belong to the model that made the call, as it was when the call was made", async () => {
  // The account's actor runs; the actor configured is changed before the lookups, which ask a model of your own.
  const hosted = await run(brain(true), iphone(() => brain(true, false, "lab/m")), { goal: "g", ...quick })
  expect(hosted.calls).toMatchObject({ act: 4, locate: 2, act_ids: [id(1), id(2), id(3), id(4)] })
  expect(hosted.calls?.actor_tokens).toEqual({ "lab/m": { calls: 2, without_usage: 0, input: 100, output: 10, cache_read: 20, cache_write: 0, usd: "0.001", usd_from: "provider" } })
  // The other way round: a model of your own runs, and the account's model makes the lookups (its cost is in its own fields).
  const own = await run(brain(true, false, "lab/m"), iphone(() => brain(true)), { goal: "g", ...quick })
  expect(own.calls).toMatchObject({ act: 4, locate: 2 })
  expect(own.calls?.actor_tokens).toEqual({ "lab/m": { calls: 4, without_usage: 0, input: 3600, output: 120, cache_read: 0, cache_write: 0, usd: "0.0008", usd_from: "provider" } })
})

test("an iPhone's lookup is counted only when a model is asked", async () => {
  // The screen could not be read for Open's and Back's lookups: no model was asked.
  const blind = iphone(() => brain(true, false, "lab/m"), async () => Promise.reject(new Error("no frame")))
  const failed = await run(brain(true, false, "lab/m"), blind, { goal: "g", ...quick })
  expect(failed.status).toBe("error")
  expect(failed.calls).toMatchObject({ act: 3, open: 1, locate: 0 })
  expect(failed.calls?.actor_tokens?.["lab/m"]).toMatchObject({ calls: 3, without_usage: 0 })
  // Nor when the model to ask could not be had.
  const unresolved = iphone(() => { throw new Error("nothing is connected") })
  const none = await run(brain(true, false, "lab/m"), unresolved, { goal: "g", ...quick })
  expect(none.calls).toMatchObject({ act: 3, open: 1, locate: 0 })
  expect(none.calls?.actor_tokens?.["lab/m"]).toMatchObject({ calls: 3, without_usage: 0 })
})

test("with no run holding the phone, a lookup asks the model exactly as main did: the shot and the text, nothing more", async () => {
  const keys: string[][] = []
  const strict: Brain = {
    actor: {
      id: "lab/strict",
      act: async () => { throw new Error("not asked") },
      // Main's lookup gave the actor these two keys and no other; this actor refuses anything else.
      locate: async (input) => {
        keys.push(Object.keys(input))
        if (Object.keys(input).join() !== "shot,text") throw new Error("unexpected keys: " + Object.keys(input).join())
        return { point: { x: input.shot.width * 0.083, y: input.shot.height * 0.067 }, on_screen: true, present_prob: 0.9 }
      },
    },
  }
  const device = iphone(() => strict)
  const look = locator(device, () => strict)
  expect(await look(png(390, 844, () => 0), "the back arrow")).toEqual([83, 67])
  expect(keys).toEqual([["shot", "text"]])
})
