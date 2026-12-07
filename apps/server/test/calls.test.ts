// The calls and costs a run keeps go to its record on this computer only: the usage stats sent for the same run,
// and the record synced to the account's History, are what they were before the run kept them.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { listRuns, meterOf, readAct, run, setStatsSink, type Actor, type Brain, type Device, type Planner, type RunRecord, type RunResult } from "@manina/core"
import { runRecord } from "../src/index.ts"
import { locator } from "../src/phones.ts"
// Manina's own client keeps what an act answer says for that answer; the fakes standing in for it here do the same.
import { keep } from "../../../packages/core/src/calls.ts"
import { EndedError, Runs } from "../src/runs.ts"
import { png } from "../../../packages/core/test/png.ts"

// The settings folder this file was started with, put back after it (when a test fails too): this file's runs keep
// their records in a folder of its own, and leave neither it nor an unset one (the real folder) to the files after it.
const configBefore = process.env.MANINA_CONFIG_DIR
const sent: [string, Record<string, unknown>][] = []
beforeAll(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-calls-"))
  setStatsSink((event, props) => void sent.push([event, props]))
})
afterAll(() => {
  setStatsSink(undefined)
  if (configBefore === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = configBefore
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

/** The same run's models, saying what the account's answers say (`told`) or not, as main's fakes did; `fails` ends it at the third act. */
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
    act: async () => {
      n++
      if (fails && n === 3) throw new Error("the model went away")
      const answer = readAct({ op_prob: 0.95, latency_ms: 1, ...script.shift() })
      if (told) keep(answer, () => ({ id: id(n), balanceMicroUsd: 5000 - 300 * n, freeCreditMicroUsd: 0 }))
      return answer
    },
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const planner: Planner = {
    id: "manina",
    sees: true,
    plan: async ({ ask }) => {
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
    balance_micro_usd: { first: 4700, last: 3800 }, free_credit_micro_usd: { first: 0, last: 0 },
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
  expect(told.result.calls).toEqual({ act: 3, locate: 1, plan: 1, replan: 0, check: 0, type: 1, open: 1, act_ids: [id(1), id(2)], balance_micro_usd: { first: 4700, last: 4400 }, free_credit_micro_usd: { first: 0, last: 0 } })
}, 20_000)

const quick = { mode: "always" as const, pauses: { settle: 0, wait: 0 } }

test("trace 3: lookups by two models behind one shorthand are counted, and no model's name is kept", async () => {
  // The provider's first model changes between the two lookups; the actor's id is the shorthand both times.
  const models = ["alpha", "beta"]
  const asked: string[] = []
  const shorthand = (): Brain => ({
    actor: {
      id: "lab",
      act: async () => { throw new Error("not asked") },
      locate: async () => (asked.push(models.shift()!), { point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
    },
  })
  const notes: string[] = []
  const result = await run(brain(true), iphone(shorthand), { goal: "g", ...quick, onEvent: (e) => void (e.type === "note" && notes.push(e.text)) })
  expect([result.status, result.text, result.steps.map((s) => s.op), notes]).toEqual(["done", "done", ["OPEN", "TYPE", "BACK", "DONE"], ["checking the screen against the goal"]])
  expect(asked).toEqual(["alpha", "beta"])
  expect(result.calls).toEqual({ act: 4, locate: 2, plan: 1, replan: 0, check: 1, type: 1, open: 1, act_ids: [id(1), id(2), id(3), id(4)], balance_micro_usd: { first: 4700, last: 3800 }, free_credit_micro_usd: { first: 0, last: 0 } })
})

test("a finished run's record does not grow: a direct lookup and a second run on the same phone count for themselves", async () => {
  const used = iphone(() => brain(true))
  const first = await run(brain(true), used, { goal: "g", ...quick })
  expect(first.calls).toEqual({ act: 4, locate: 2, plan: 1, replan: 0, check: 1, type: 1, open: 1, act_ids: [id(1), id(2), id(3), id(4)], balance_micro_usd: { first: 4700, last: 3800 }, free_credit_micro_usd: { first: 0, last: 0 } })
  const kept = JSON.stringify(first.calls)
  expect(meterOf(used)).toBeUndefined()
  await used.back()
  const second = await run(brain(true), used, { goal: "g", ...quick })
  expect(second.calls).toEqual({ act: 4, locate: 2, plan: 1, replan: 0, check: 1, type: 1, open: 1, act_ids: [id(1), id(2), id(3), id(4)], balance_micro_usd: { first: 4700, last: 3800 }, free_credit_micro_usd: { first: 0, last: 0 } })
  expect(JSON.stringify(first.calls)).toBe(kept)
  expect(meterOf(used)).toBeUndefined()
})

test("an iPhone's lookup is counted only when a model is asked", async () => {
  // The screen could not be read for Open's and Back's lookups: no model was asked.
  const blind = iphone(() => brain(true, false, "lab/m"), async () => Promise.reject(new Error("no frame")))
  const failed = await run(brain(true, false, "lab/m"), blind, { goal: "g", ...quick })
  expect(failed.status).toBe("error")
  expect(failed.calls).toEqual({ act: 3, locate: 0, plan: 1, replan: 1, check: 0, type: 1, open: 1, act_ids: [id(1), id(2), id(3)], balance_micro_usd: { first: 4700, last: 4100 }, free_credit_micro_usd: { first: 0, last: 0 } })
  // Nor when the model to ask could not be had.
  const unresolved = iphone(() => { throw new Error("nothing is connected") })
  const none = await run(brain(true, false, "lab/m"), unresolved, { goal: "g", ...quick })
  expect(none.calls).toEqual({ act: 3, locate: 0, plan: 1, replan: 1, check: 0, type: 1, open: 1, act_ids: [id(1), id(2), id(3)], balance_micro_usd: { first: 4700, last: 4100 }, free_credit_micro_usd: { first: 0, last: 0 } })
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

test("a lookup belongs to the run that held the phone when it started: paused past that run's end, it counts for no run", async () => {
  const device = iphone(() => brain(false))
  let release!: () => void
  const paused = new Promise<void>((resolve) => (release = resolve))
  let asked = 0
  // The lookup's model is resolved slowly: it is asked only after the run that started it is over.
  const look = locator(device, async () => (await paused, { actor: { id: "lab", act: async () => { throw new Error("not asked") }, locate: async () => (asked++, { point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) } }))
  let pending: Promise<unknown> | undefined
  const done = () => readAct({ op: "DONE", op_prob: 0.9, step: "done" })
  const a = await run({ actor: { id: "manina", act: async () => ((pending = look(png(390, 844, () => 0), "the back arrow")), done()), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) } }, device, { goal: "g", ...quick })
  // B holds the phone when A's lookup reaches its model.
  const b = await run({ actor: { id: "manina", act: async () => (release(), await pending, done()), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) } }, device, { goal: "g", ...quick })
  expect([a.status, b.status, asked]).toEqual(["done", "done", 1])
  expect(a.calls).toEqual({ act: 1, locate: 0, plan: 0, replan: 0, check: 0, type: 0, open: 0, act_ids: [] })
  expect(b.calls).toEqual({ act: 1, locate: 0, plan: 0, replan: 0, check: 0, type: 0, open: 0, act_ids: [] })
})

test("the History record sent for a run is main's in every way a run ends: never with its calls", () => {
  const base: RunResult = { id: "r", at: "2026-12-07T10:00:00Z", goal: "g", phone: "p", planner: "auto", plan: "1. Tap OK", status: "done", text: "t", seconds: 3, steps: [{ n: 1, op: "TAP", text: "Tap OK", confidence: 0.9, capture_ms: 1, act_ms: 2 }] }
  const calls = { act: 1, locate: 0, plan: 1, replan: 0, check: 0, type: 0, open: 0, act_ids: [id(1)], balance_micro_usd: { first: 1, last: 1 } }
  for (const status of ["done", "error", "stopped", "needs", "max_steps"] as const) {
    const sent = JSON.stringify(runRecord({ ...base, status, calls }, "iphone", "intent-1"))
    expect(sent).toBe(JSON.stringify(runRecord({ ...base, status }, "iphone", "intent-1")))
    expect(Object.keys(JSON.parse(sent))).toHaveLength(13)
  }
})

test("a run ends when it ended on main: a follower's message n microtasks after the last step is taken or refused as on main", async () => {
  // Main's outcome for n = 1..8, measured on main at d730e42 and on this branch alike: taken and kept as late up to the
  // third, refused from the fourth on (the run has ended) and kept nowhere. b05b922's added promise link moved the fourth.
  const MAIN = ["taken:1", "taken:1", "taken:1", "refused:0", "refused:0", "refused:0", "refused:0", "refused:0"]
  const seen: string[] = []
  const device = (): Device => ({ name: "p", id: "p", source: "adb", frame: async () => png(390, 844, () => 0), tap: async () => {}, press: async () => {}, drag: async () => {}, swipe: async () => {}, back: async () => {}, home: async () => {}, type: async () => {}, open: async () => {} })
  for (let k = 1; k <= 8; k++) {
    const from = sent.length
    const done: Actor = { id: "manina", act: async () => readAct({ op: "DONE", op_prob: 0.9, step: "done" }), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
    const runs = new Runs({ pickDevice: async () => device(), resolveBrain: () => ({ actor: done }), pauses: { settle: 0, wait: 0 } })
    const live = await runs.start({ goal: "g" }, { way: "run", agent: "none" })
    // What the send did, once it has been tried: the run may be over before the n-th microtask comes.
    let tried!: (said: string) => void
    const said = new Promise<string>((resolve) => (tried = resolve))
    runs.follow(live, (event) => {
      if (event.type !== "step") return
      let n = 0
      const next = () => {
        if (++n < k) return void queueMicrotask(next)
        try {
          runs.message(live, "follow up")
          tried("taken")
        } catch (error) {
          tried(error instanceof EndedError ? "refused" : String(error))
        }
      }
      queueMicrotask(next)
    })
    const result = await live.finished
    seen.push(`${await said}:${result.late?.length ?? 0}`)
    if (k === 4) expect(sent.slice(from).find(([event]) => event === "run_ended")?.[1]).toMatchObject({ status: "done", late_messages: 0 })
  }
  expect(seen).toEqual(MAIN)
})

test("a lookup started with no run holding the phone counts for no run, also when a run holds it by the time the model is asked", async () => {
  const device = iphone(() => brain(false))
  let release!: () => void
  const paused = new Promise<void>((resolve) => (release = resolve))
  let asked = 0
  const look = locator(device, async () => (await paused, { actor: { id: "lab", act: async () => { throw new Error("not asked") }, locate: async () => (asked++, { point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) } }))
  // A direct lookup, as a command makes one: no run holds the phone when it starts.
  const pending = look(png(390, 844, () => 0), "the back arrow")
  const done = () => readAct({ op: "DONE", op_prob: 0.9, step: "done" })
  const b = await run({ actor: { id: "manina", act: async () => (release(), await pending, done()), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) } }, device, { goal: "g", ...quick })
  expect([b.status, asked]).toEqual(["done", 1])
  expect(b.calls).toEqual({ act: 1, locate: 0, plan: 0, replan: 0, check: 0, type: 0, open: 0, act_ids: [] })
})
