import { expect, test } from "bun:test"
import { compile, matches, Replay, verified, type Learned } from "../src/learned.ts"
import { type Actor, type Device, type RunResult, readAct, run } from "../src/index.ts"
import { png } from "./png.ts"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const item: Learned = { goal: "Open Settings and view General", app: "Settings", phone: "test", rate: 1, id: "fixture",
  steps: [{ kind: "reflex_locate", op: "TAP", what: "General", self_check: { passed: true } }] }
const good: RunResult = { at: "", goal: item.goal, phone: item.phone, planner: "auto", seconds: 1, status: "done", id: "a1", plan: "",
  steps: [{ op: "OPEN", n: 1, value: "Settings", act_ms: 0, capture_ms: 0 }, { op: "DONE", n: 2, checked: true, capture_ms: 0, act_ms: 0 }] }
const anchor = async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 })

test("an exact app, goal, phone and plan are required, and every automatic anchor must have passed", () => {
  expect(matches(item, "  " + item.goal, item.phone)).toBe(true)
  for (const goal of ["Open Settings", item.goal + " now", item.goal.toLowerCase(), item.goal + " and pay"]) {
    expect(matches(item, goal, item.phone)).toBe(false)
  }
  expect(matches({ ...item, app: "Maps" }, item.goal, item.phone)).toBe(false)
  expect(matches(item, item.goal, "different")).toBe(false)
  expect(matches(item, item.goal, item.phone, undefined, "Tap General")).toBe(false)
  expect(matches({ ...item, steps: [{ op: "TAP", kind: "dynamic_act" }] }, item.goal, item.phone)).toBe(false)
  for (const rate of [null, 0, .999]) {
    expect(matches({ ...item, rate }, item.goal, item.phone)).toBe(false)
    const named = { ...item, rate, intent: "saved" }
    expect(matches(named, item.goal, item.phone, "saved")).toBe(true)
    expect(matches(named, item.goal, item.phone, "other")).toBe(false)
    expect(matches(named, item.goal, item.phone)).toBe(false)
  }
})

test("compile cannot send a stopped, incomplete, unverified or edited task", async () => {
  let sent = 0
  const service = { anchor, flow: async () => {
    sent++
    return { id: "fixture", flow: { schema: "CompiledReflexFlow.v1", steps: item.steps }, stats: { self_check_pass_rate: 1 } }
  } }
  for (const patch of [{ status: "needs" }, { status: "max_steps" }, { status: "stopped" }, { status: "error" },
    { messages: ["changed"] }, { steps: [good.steps[0], { ...good.steps[1], checked: false }] },
    { steps: [{ ...good.steps[0], failed: true }, good.steps[1]] }, { steps: [{ ...good.steps[0], op: "TYPE" }, good.steps[1]] }]) {
    const bad = { ...good, ...patch } as RunResult
    expect(verified(bad)).toBe(false)
    await expect(compile(service, bad)).rejects.toThrow()
  }
  expect(sent).toBe(0)
  const folder = join(process.env.MANINA_CONFIG_DIR!, "replay", good.id)
  mkdirSync(folder, { recursive: true })
  for (const n of [1, 2]) writeFileSync(join(folder, `${n}.jpg`), "")
  expect((await compile(service, good)).rate).toBe(1)
  expect(sent).toBe(1)
  // A screen read again before acting leaves one picture more than steps: their numbers no longer match.
  writeFileSync(join(folder, "3.jpg"), "")
  await expect(compile(service, good)).rejects.toThrow()
  expect(sent).toBe(1)
  rmSync(folder, { recursive: true, force: true })
})

test("a sensitive saved step asks the person before any request, even with the service down", async () => {
  for (const flag of [{ final: true }, { requires_approval: true }]) {
    let sent = 0
    const replay = new Replay({ ...item, steps: [{ ...item.steps[0]!, ...flag }] }, { anchor, flow: async () => {
      sent++
      throw new Error("unavailable")
    } })
    const choice = await replay.next({ width: 540, height: 960, base64: "" } as never, "", true)
    expect(choice).toEqual({ ask: "General" })
    expect(sent).toBe(0)
    expect(replay.approvals).toBe(1)
  }
})

async function exercise(reply: object, ask?: () => Promise<boolean>) {
  const events: string[] = []
  const replay = new Replay(item, { anchor, flow: async (method, body) => {
    expect(body).not.toHaveProperty("approved")
    events.push(method)
    return reply
  } })
  const actor: Actor = { id: "test", locate: anchor, act: async () => {
    events.push("act")
    return readAct({ op: "DONE", step: "done", op_prob: 1 })
  } }
  const planner = { id: "test", sees: true, plan: async ({ ask }: { ask: { kind: string } }) => {
    events.push(ask.kind)
    return ask.kind === "check" ? "DONE" : "1. Tap General"
  } }
  const device = { source: "adb", name: "test", home: async () => {},
    frame: async () => png(540, 960, () => events.includes("tap") ? 255 : 0),
    tap: async () => { events.push("tap") } } as unknown as Device
  const result = await run({ actor, planner }, device, { goal: item.goal, replay, mode: "always", ask, maxSteps: 4, pauses: { settle: 0, wait: 0 } })
  return { events, result }
}

test("even an affirmative human response never submits an approval or a tap", async () => {
  let asked = 0
  for (const ask of [undefined, async () => { asked++; return true }]) {
    const { events, result } = await exercise({ status: "approval_required", action: { op: "TAP" } }, ask)
    expect(events).toEqual(["step"])
    expect(result.status).toBe("needs")
    expect(result.calls?.flow).toEqual({ calls: 1, approvals: 1 })
  }
  expect(asked).toBe(1)
})

test("a single unproductive inline recovery goes directly to plan and act", async () => {
  const { events } = await exercise({ status: "reflex_miss_recovered", advance_step: false, action: { op: "WAIT" } })
  expect(events).toEqual(["step", "plan", "act", "check"])
})

test("a reversible hit goes through the phone loop and an independent completion check", async () => {
  const { events, result } = await exercise({ status: "reflex_hit", advance_step: true, action: { op: "TAP", point: { x: 120, y: 400 } }, present_prob: .99 })
  expect(events).toEqual(["step", "tap", "check"])
  expect(result.steps.at(-1)?.checked).toBe(true)
})

test("calculator and scrolling need separate flags, a strong anchor and local evidence", async () => {
  const { Controls } = await import("../src/flow-controls.ts")
  const old = [process.env.MANINA_FLOW_KEYPAD, process.env.MANINA_FLOW_SCROLL]
  const shot = { width: 500, height: 1000 } as import("../src/shot.ts").Shot
  const digits = ["7", "8", "9"].map(what => ({ ...item.steps[0]!, what }))
  const words = async () => [
    { text: "7", left: .08, right: .12, top: .48, bottom: .52 },
    { text: "=", left: .8, right: .84, top: .84, bottom: .88 },
    { text: "Settings", left: .3, right: .7, top: .07, bottom: .12 },
  ]
  let calls = 0
  let presence = .5
  const locate = async (label: string) => {
    calls++
    const point = label === "Settings" ? { x: 250, y: 100 } : label.includes("7") ? { x: 50, y: 500 } : { x: 410, y: 860 }
    return { point, on_screen: true, present_prob: presence }
  }
  const swipe = { op: "SWIPE_UP", kind: "deterministic_op" }
  const calc = () => new Controls().next("Calculator", digits, 0, shot, words, locate)
  const scroll = () => new Controls().next("Settings", [swipe, swipe, item.steps[0]!], 0, shot, words, locate)
  try {
    delete process.env.MANINA_FLOW_KEYPAD
    delete process.env.MANINA_FLOW_SCROLL
    expect(await calc()).toBeUndefined()
    expect(await scroll()).toBeUndefined()
    expect(calls).toBe(0)
    process.env.MANINA_FLOW_KEYPAD = "1"
    expect(await calc()).toBeUndefined()
    expect(await scroll()).toBeUndefined()
    expect(calls).toBe(1)
    process.env.MANINA_FLOW_SCROLL = "1"
    expect(await scroll()).toBeUndefined()
    presence = 1
    expect((await calc())?.point).toEqual({ x: 50, y: 500 })
    expect((await scroll())?.op).toBe("SWIPE_UP")
    expect(await new Controls().next("Calculator", digits, 0, shot, async () => [], locate)).toBeUndefined()
  } finally {
    for (const [i, name] of ["MANINA_FLOW_KEYPAD", "MANINA_FLOW_SCROLL"].entries()) {
      if (old[i] === undefined) delete process.env[name]
      else process.env[name] = old[i]
    }
  }
})

test("a saved step the screen moved under is asked again, and a recovery is never retried", async () => {
  const two: Learned = { ...item, steps: [item.steps[0]!, { ...item.steps[0]!, what: "About" }] }
  const shot = { width: 540, height: 960, base64: "" } as never
  const asked: string[] = []
  let reply: object = { status: "reflex_hit", advance_step: true, present_prob: 1, action: { op: "TAP", point: { x: 100, y: 100 } } }
  const replay = new Replay(two, { anchor, flow: async (_, body) => {
    asked.push((body as { step: { what: string } }).step.what)
    return reply
  } })
  expect(await replay.next(shot, "", true)).toHaveProperty("answer")
  expect(replay.undo()).toBe(true)
  expect(replay.undo()).toBe(false)
  expect(await replay.next(shot, "", true)).toHaveProperty("answer")
  expect(asked).toEqual(["General", "General"])
  reply = { status: "reflex_miss_recovered", action: { op: "TAP", step_text: "Dismiss", point: { x: 100, y: 100 }, present_prob: 1, op_prob: 1 } }
  expect(await replay.next(shot, "", true)).toHaveProperty("answer")
  expect(replay.undo()).toBe(false)
  expect(await replay.next(shot, "", true)).toBeUndefined()
  expect(asked).toEqual(["General", "General", "About"])
})
