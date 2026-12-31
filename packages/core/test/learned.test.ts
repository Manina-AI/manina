import { expect, test } from "bun:test"
import { clean, compile, learnable, navigates, firstOpenApp, matches, prune, remember, Replay, risky, rowPoint, shortest, tapLabel, verified, type Learned } from "../src/learned.ts"
import { type Actor, type Device, type RunResult, readAct, run } from "../src/index.ts"
import { png } from "./png.ts"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { saveRun } from "../src/history.ts"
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
  expect(matches({ ...item, steps: [{ ...item.steps[0]!, self_check: { passed: false } }] }, item.goal, item.phone)).toBe(false)
  for (const rate of [0, .49]) expect(matches({ ...item, rate }, item.goal, item.phone)).toBe(false)
  for (const rate of [null, .5, .999]) expect(matches({ ...item, rate }, item.goal, item.phone)).toBe(true)
  for (const rate of [null, 0, .999]) {
    const named = { ...item, rate, intent: "saved" }
    expect(matches(named, item.goal, item.phone, "saved")).toBe(true)
    expect(matches(named, item.goal, item.phone, "other")).toBe(false)
    expect(matches(named, item.goal, item.phone)).toBe(false)
  }
})

test("a free-form repeat matches only its exact goal: never another contact, order or app", () => {
  const message: Learned = { ...item, goal: "Open WeChat and open the chat with Alex", app: "WeChat" }
  expect(matches(message, message.goal, item.phone)).toBe(true)
  for (const goal of ["Open WeChat and open the chat with Alexa", "Open WeChat and open the chat with Sam",
    "open WeChat and open the chat with Alex", "Open WeChat, open the chat with Alex"]) expect(matches(message, goal, item.phone)).toBe(false)
  const ordered: Learned = { ...item, goal: "Open Settings, then General, then About" }
  expect(matches(ordered, "Open Settings, then About, then General", item.phone)).toBe(false)
  // A goal that names no known app is matched by its exact words, with the app the learned run opened.
  const unnamed: Learned = { ...item, goal: "Show me the phone's software version", app: "" }
  expect(matches(unnamed, unnamed.goal, item.phone)).toBe(true)
  expect(matches({ ...item, app: "" }, item.goal, item.phone)).toBe(false)
  // Half the anchors checked and one step left to the model still match; a step left to the model alone does not.
  expect(matches({ ...item, rate: .5, steps: [...item.steps, { op: "TAP", kind: "dynamic_act" }] }, item.goal, item.phone)).toBe(true)
  expect(matches({ ...item, steps: [{ op: "TYPE", kind: "reflex_type", literal: "wifi" }] }, item.goal, item.phone)).toBe(true)
  for (const goal of ["Open Mail and send the draft to Alex", "Pay the bill in Wallet", "Delete the last photo", "发送消息给张三"]) {
    expect(risky(goal)).toBe(true)
    expect(matches({ ...item, goal }, goal, item.phone)).toBe(false)
  }
  expect(risky("Open Settings and view General")).toBe(false)
  expect(risky("Open Alipay")).toBe(false)
  expect(risky("打开支付宝")).toBe(false)
})

test("learned from more ops, and still only from a checked DONE without a pay, send, post or delete step", () => {
  const open = good.steps[0]!, done = good.steps[1]!
  const step = (op: string, more = {}) => ({ op, n: 2, act_ms: 0, capture_ms: 0, ...more })
  for (const op of ["SWIPE_DOWN", "SWIPE_LEFT", "SWIPE_RIGHT", "BACK"]) expect(verified({ ...good, steps: [open, step(op), done] })).toBe(true)
  expect(verified({ ...good, steps: [open, step("TYPE", { value: "wifi" }), done] })).toBe(true)
  expect(verified({ ...good, steps: [open, step("TYPE"), done] })).toBe(false)
  for (const op of ["KEY", "HOME", "DRAG", "PINCH_IN", "ASK_CONFIRM"]) expect(verified({ ...good, steps: [open, step(op), done] })).toBe(false)
  expect(verified({ ...good, steps: [open, step("TAP", { text: "Tap Send" }), done] })).toBe(false)
  expect(verified({ ...good, steps: [open, step("TAP", { text: "Tap Delete" }), done] })).toBe(false)
  expect(verified({ ...good, steps: [open, step("TAP", { text: "Tap Post" }), done] })).toBe(false)
  expect(verified({ ...good, steps: [open, step("TAP", { text: "Tap Pay" }), done] })).toBe(false)
  expect(verified({ ...good, goal: "Show the software version" })).toBe(true)
  // A calculator's keys pressed together on the keyboard leave no steps of their own: only its first taps would be learned.
  expect(verified({ ...good, steps: [open, step("TAP", { keyed: 6 }), done] })).toBe(false)
  expect(firstOpenApp(good)).toBe("Settings")
})

test("a found row is tapped across where the learned run tapped, or on a wide row's label", () => {
  const shot = { width: 1000, height: 2000 } as never
  const box = [0, 500, 1000, 600]
  expect(rowPoint({ x: 500, y: 550 }, box, .2, shot)).toEqual({ x: 200, y: 550 })
  expect(rowPoint({ x: 500, y: 550 }, box, .9, shot)).toEqual({ x: 880, y: 550 })
  expect(rowPoint({ x: 500, y: 550 }, box, .02, shot)).toEqual({ x: 140, y: 550 })
  expect(rowPoint({ x: 500, y: 550 }, box, undefined, shot)).toEqual({ x: 220, y: 550 })
  expect(rowPoint({ x: 500, y: 550 }, [400, 500, 600, 600], undefined, shot)).toEqual({ x: 500, y: 550 })
  expect(rowPoint({ x: 500, y: 550 }, [400, 500, 600, 600], .45, shot)).toEqual({ x: 450, y: 550 })
  expect(rowPoint({ x: 500, y: 550 }, undefined, .2, shot)).toEqual({ x: 500, y: 550 })
  expect(rowPoint({ x: 500, y: 700 }, box, .2, shot)).toEqual({ x: 500, y: 700 })
})

test("compile cannot send a stopped, incomplete, unverified or edited task", async () => {
  let sent = 0
  const service = { anchor, flow: async () => {
    sent++
    return { id: "fixture", flow: { schema: "CompiledReflexFlow.v1", steps: item.steps }, stats: { self_check_pass_rate: 1 } }
  } }
  for (const patch of [{ status: "needs" }, { status: "max_steps" }, { status: "stopped" }, { status: "error" },
    { messages: ["changed"] }, { steps: [good.steps[0], { ...good.steps[1], checked: false }] },
    { steps: [{ ...good.steps[0], failed: true }, good.steps[1]] }, { steps: [{ ...good.steps[0], op: "TYPE", value: undefined }, good.steps[1]] },
    { steps: [{ ...good.steps[0], op: "KEY" }, good.steps[1]] }, { goal: "Open Messages and send hello to Alex" }]) {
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

test("a saved step the screen moved under is asked again, and a second recovered miss in a row leaves the saved steps", async () => {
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
  // A recovery that cleared the way leaves the step due; a second in a row ends the saved steps.
  reply = { status: "reflex_miss_recovered", action: { op: "TAP", step_text: "Dismiss", point: { x: 100, y: 100 }, present_prob: 1, op_prob: 1 } }
  expect(await replay.next(shot, "", true)).toHaveProperty("answer")
  expect(await replay.next(shot, "", true)).toHaveProperty("answer")
  expect(await replay.next(shot, "", true)).toBeUndefined()
  expect(asked).toEqual(["General", "General", "About", "About"])
})

test("one recovered miss goes on with the saved steps, and a hit or a skip ahead clears the count", async () => {
  const three: Learned = { ...item, steps: ["General", "About", "Version"].map(what => ({ ...item.steps[0]!, what })) }
  const shot = { width: 540, height: 960, base64: "" } as never
  const asked: string[] = []
  const replies: object[] = [
    { status: "reflex_miss_recovered", action: { op: "TAP", step_text: "Tap General", point: { x: 100, y: 100 }, present_prob: 1, op_prob: 1 } },
    { status: "reflex_hit", advance_step: true, present_prob: .8, action: { op: "TAP", point: { x: 100, y: 100 } } },
    { status: "reflex_miss_recovered", action: { op: "TAP", step_text: "Close", point: { x: 100, y: 100 }, present_prob: 1, op_prob: 1 } },
    { status: "reflex_hit", advance_step: true, present_prob: .76, action: { op: "TAP", point: { x: 100, y: 100 } } },
  ]
  const replay = new Replay(three, { anchor, flow: async (_, body) => {
    asked.push((body as { step: { what: string } }).step.what)
    return replies.shift()!
  } })
  for (let i = 0; i < 4; i++) expect(await replay.next(shot, "", true)).toHaveProperty("answer")
  expect(asked).toEqual(["General", "About", "Version", "Version"])
  expect((await replay.next(shot, "", true)) as unknown).toEqual({ answer: expect.objectContaining({ op: "DONE" }) })
})

test("a hit below the service's gate, a mismatched op and an unknown op leave the saved steps", async () => {
  const shot = { width: 540, height: 960, base64: "" } as never
  for (const reply of [
    { status: "reflex_hit", advance_step: true, present_prob: .74, action: { op: "TAP", point: { x: 100, y: 100 } } },
    { status: "reflex_hit", advance_step: true, present_prob: 1, action: { op: "SWIPE_UP" } },
    { status: "dynamic_act_executed", advance_step: true, action: { op: "TAP", point: { x: 100, y: 100 }, step_text: "Tap General", present_prob: 1, op_prob: 1 } },
  ]) expect(await new Replay(item, { anchor, flow: async () => reply }).next(shot, "", true)).toBeUndefined()
})

test("a step left to the model takes its answer; a typed step only its learned literal", async () => {
  const shot = { width: 540, height: 960, base64: "" } as never
  const dynamic: Learned = { ...item, steps: [{ op: "TAP", kind: "dynamic_act" }] }
  const swipe = { status: "dynamic_act_executed", advance_step: true, action: { op: "SWIPE_DOWN", step_text: "Swipe down", op_prob: .9 } }
  expect(await new Replay(dynamic, { anchor, flow: async () => swipe }).next(shot, "", true)).toHaveProperty("answer.op", "SWIPE_DOWN")
  const typed = { status: "dynamic_act_executed", advance_step: true, action: { op: "TYPE", text: "wifi", step_text: "Type wifi", op_prob: 1 } }
  expect(await new Replay(dynamic, { anchor, flow: async () => typed }).next(shot, "", true)).toBeUndefined()
  const type: Learned = { ...item, steps: [{ op: "TYPE", kind: "reflex_type", literal: "wifi" }] }
  let sent: object = {}
  const reply = (text: string) => async (_: string, body: object) => {
    sent = body
    return { status: "reflex_hit", advance_step: true, action: { op: "TYPE", text } }
  }
  expect(await new Replay(type, { anchor, flow: reply("wifi") }).next(shot, "", true)).toHaveProperty("answer.text", "wifi")
  expect((sent as { step: object }).step).not.toHaveProperty("literal")
  expect(await new Replay(type, { anchor, flow: reply("bluetooth") }).next(shot, "", true)).toBeUndefined()
  expect(await new Replay({ ...type, steps: [{ op: "TYPE", kind: "reflex_type" }] }, { anchor, flow: reply("wifi") }).next(shot, "", true)).toBeUndefined()
  for (const op of ["BACK", "SWIPE_LEFT"]) {
    const fixed: Learned = { ...item, steps: [{ op, kind: "deterministic_op" }] }
    expect(await new Replay(fixed, { anchor, flow: async () => ({ status: "reflex_hit", advance_step: true, action: { op } }) }).next(shot, "", true)).toHaveProperty("answer.op", op)
  }
})

test("a pay, send, post or delete step stops for the person, whatever the service says", async () => {
  const shot = { width: 540, height: 960, base64: "" } as never
  for (const what of ["Send", "Pay now", "Post", "Delete", "删除"]) {
    let sent = 0
    const replay = new Replay({ ...item, steps: [{ ...item.steps[0]!, what }] }, { anchor, flow: async () => {
      sent++
      return { status: "reflex_hit", advance_step: true, present_prob: 1, action: { op: "TAP", point: { x: 100, y: 100 } } }
    } })
    expect(await replay.next(shot, "", true)).toEqual({ ask: what })
    expect(sent).toBe(0)
  }
  const dynamic: Learned = { ...item, steps: [{ op: "TAP", kind: "dynamic_act" }] }
  const send = { status: "dynamic_act_executed", advance_step: true, action: { op: "TAP", step_text: "Tap Send", point: { x: 100, y: 100 }, present_prob: 1, op_prob: 1 } }
  expect(await new Replay(dynamic, { anchor, flow: async () => send }).next(shot, "", true)).toEqual({ ask: "Tap Send" })
})

test("after a saved OPEN, the next saved step waits for the app on the screen, not the screen it was opened from", async () => {
  const two: Learned = { ...item, steps: [{ op: "OPEN", kind: "deterministic_op", app: "Settings" }, item.steps[0]!] }
  const images: string[] = []
  let opened = -1, frames = 0
  const replay = new Replay(two, { anchor, flow: async (_, body) => {
    const { step, image } = body as { step: Learned["steps"][number]; image: string }
    images.push(image)
    if (step.op === "OPEN") return { status: "reflex_hit", advance_step: true, action: { op: "OPEN", app: "Settings" } }
    return { status: "reflex_hit", advance_step: true, present_prob: 1, action: { op: "TAP", point: { x: 120, y: 400 } } }
  } })
  const actor: Actor = { id: "test", locate: anchor, act: async () => readAct({ op: "DONE", step: "done", op_prob: 1 }) }
  const planner = { id: "test", sees: true, plan: async ({ ask }: { ask: { kind: string } }) => ask.kind === "check" ? "DONE" : "1. Tap General" }
  // The app draws only on the fifth picture after it was opened.
  const device = { source: "adb", name: "test", home: async () => {},
    frame: async () => {
      const drawn = opened >= 0 && ++frames - opened > 4
      return png(540, 960, () => drawn ? 255 : 0)
    },
    open: async () => { opened = frames },
    tap: async () => {} } as unknown as Device
  await run({ actor, planner }, device, { goal: item.goal, replay, mode: "always", maxSteps: 4, pauses: { settle: 0, wait: 0 } })
  expect(images.length).toBeGreaterThanOrEqual(2)
  expect(images[1]).not.toBe(images[0])
})

test("a run that may be learned has its DONE checked by the planner, even when the model is sure", async () => {
  const kinds: string[] = []
  const sure = readAct({ op: "DONE", step: "done", op_prob: 1, done_verified_prob: 1 })
  const actor: Actor = { id: "test", locate: anchor, act: async () => sure }
  const planner = { id: "test", sees: true, plan: async ({ ask }: { ask: { kind: string } }) => {
    kinds.push(ask.kind)
    return ask.kind === "check" ? "DONE" : "1. Look at General"
  } }
  const device = { source: "adb", name: "test", home: async () => {}, frame: async () => png(540, 960, () => 0) } as unknown as Device
  for (const learn of [false, true]) {
    kinds.length = 0
    const result = await run({ actor, planner }, device, { goal: "Open Settings and view General", learn, mode: "always", maxSteps: 3, pauses: { settle: 0, wait: 0 } })
    expect(result.status).toBe("done")
    expect(kinds.includes("check")).toBe(learn)
    expect(result.steps.at(-1)?.checked === true).toBe(learn)
  }
})

test("a learned tap is sent with its own label, and a tap that only repeats the goal is left to the model", () => {
  const goal = "Open Settings, go to General, then open About"
  expect(tapLabel('点"我的设备"', "打开设置，进入我的设备")).toBe("我的设备")
  expect(tapLabel('Tap "General"', goal)).toBe("General")
  expect(tapLabel("Tap About", goal)).toBe("About")
  expect(tapLabel("点击全部参数与信息", "打开设置")).toBe("全部参数与信息")
  expect(tapLabel(goal, goal)).toBeUndefined()
  expect(tapLabel("Open Settings, go to General, then open About.", goal)).toBeUndefined()
  expect(tapLabel("Settings, go to General, then open About", goal)).toBeUndefined()
})

test("flows are on by default on Android only; MANINA_FLOWS=1 adds other phones, MANINA_FLOWS=0 turns them all off", async () => {
  const { flowsOn, exactOn } = await import("../src/learned.ts")
  const old = [process.env.MANINA_FLOWS, process.env.MANINA_FLOW_EXACT]
  try {
    delete process.env.MANINA_FLOWS
    delete process.env.MANINA_FLOW_EXACT
    expect([flowsOn("adb"), flowsOn("iphone"), flowsOn("simulator"), exactOn("adb"), exactOn("iphone")]).toEqual([true, false, false, true, false])
    process.env.MANINA_FLOWS = "1"
    expect([flowsOn("iphone"), exactOn("iphone")]).toEqual([true, true])
    process.env.MANINA_FLOW_EXACT = "0"
    expect([flowsOn("adb"), exactOn("adb")]).toEqual([true, false])
    process.env.MANINA_FLOWS = "0"
    expect([flowsOn("adb"), flowsOn(), exactOn("adb")]).toEqual([false, false, false])
  } finally {
    for (const [i, name] of ["MANINA_FLOWS", "MANINA_FLOW_EXACT"].entries()) {
      if (old[i] === undefined) delete process.env[name]
      else process.env[name] = old[i]
    }
  }
})

// Learning only from clean runs: a way in and out again, a second launch or a much longer path than the shortest known is never learned.
const mv = (op: string, n: number, more = {}) => ({ op, n, act_ms: 0, capture_ms: 0, ...(op === "TAP" && { text: `Tap "Row ${n}"`, at: { x: 500, y: 400 } }), ...more })
const open = (n = 1) => mv("OPEN", n, { value: "Settings" })
const done = (n: number) => ({ op: "DONE", n, checked: true, capture_ms: 0, act_ms: 0 })
const path = (...ops: string[]): RunResult["steps"] => [open(), ...ops.map((op, i) => mv(op, i + 2)), done(ops.length + 2)]
const task = (steps: RunResult["steps"], id = "b1"): RunResult => ({ ...good, id, steps })

test("prune cuts a way in and out again: a tap, what was done on its page, then BACK", () => {
  const ops = (...list: string[]) => prune(list.map(op => ({ op }))).map(s => s.op)
  expect(ops("OPEN", "TAP", "BACK", "TAP", "TAP")).toEqual(["OPEN", "TAP", "TAP"])
  expect(ops("OPEN", "TAP", "SWIPE_UP", "BACK", "TAP")).toEqual(["OPEN", "TAP"])
  expect(ops("OPEN", "TAP", "TAP", "BACK", "BACK", "TAP")).toEqual(["OPEN", "TAP"])
  // Swipes up and down again inside a page (reproduced on our test iPhone 15) are a wander, one swipe on is not.
  expect(ops("OPEN", "TAP", "SWIPE_UP", "SWIPE_UP", "SWIPE_DOWN", "SWIPE_DOWN", "TAP")).toEqual(["OPEN", "TAP", "TAP"])
  expect(ops("OPEN", "TAP", "SWIPE_UP", "SWIPE_UP", "TAP")).toHaveLength(5)
  expect(clean(task(path("TAP", "SWIPE_UP", "SWIPE_DOWN", "TAP")))).toBe(false)
  // Nothing to leave: kept. Repeated keys (a calculator's 7 + 7, a tab bar) are not a loop.
  expect(ops("OPEN", "BACK", "TAP")).toEqual(["OPEN", "BACK", "TAP"])
  expect(ops("OPEN", "TAP", "TAP", "TAP", "TAP", "TAP")).toHaveLength(6)
  expect(prune(path("TAP", "TAP"))).toHaveLength(4)
})

test("clean: a direct run is learned, a detour is not", () => {
  expect(clean(task(path("TAP", "TAP")))).toBe(true)
  expect(clean(task(path("TAP", "BACK", "TAP", "TAP")))).toBe(false)
  expect(clean(task([open(), mv("TAP", 2), mv("TAP", 3), open(4), mv("TAP", 5), done(6)]))).toBe(false)
  expect(clean(task(path("TAP", "TAP")), 3)).toBe(true)
  expect(clean(task(path("TAP", "TAP", "TAP")), 3)).toBe(true) // one more than the shortest is noise
  expect(clean(task(path("TAP", "TAP", "TAP", "TAP", "TAP", "TAP", "TAP", "TAP")), 4)).toBe(false) // our test phone's 9 against 4
  expect(clean(task(path("TAP", "TAP", "TAP", "TAP", "TAP", "TAP", "TAP", "TAP")), 20)).toBe(true)
  expect(clean({ ...task(path("TAP", "TAP")), status: "needs" })).toBe(false)
  // A calculator pressed in a row is not a detour.
  expect(clean(task(path("TAP", "TAP", "TAP", "TAP", "TAP", "TAP")))).toBe(true)
})

test("the shortest known run comes from the history and the saved flows, never from the run itself", () => {
  expect(shortest(good.goal, good.phone)).toBeUndefined()
  saveRun(task(path("TAP", "TAP", "TAP", "TAP"), "c1"))
  saveRun(task(path("TAP", "TAP"), "c2"))
  saveRun(task(path("TAP", "BACK", "TAP"), "c3")) // a detour is never the reference
  saveRun({ ...task(path("TAP"), "c4"), status: "needs" })
  expect(shortest(good.goal, good.phone)).toBe(3)
  expect(shortest(good.goal, good.phone, "c2")).toBe(5)
  expect(shortest(good.goal, "other phone")).toBeUndefined()
})

test("a run that only opened the app is neither learned nor the shortest known: the app showed the goal already", () => {
  const onlyOpen = [open(), done(2)]
  expect(navigates(onlyOpen)).toBe(false)
  expect(navigates(path("TAP"))).toBe(true)
  expect(navigates([open(), mv("SWIPE_UP", 2), done(3)])).toBe(true)
  expect(clean(task(onlyOpen))).toBe(false)
  expect(clean(task(path("TAP", "TAP")))).toBe(true)
  // Kept as a run, and put in the saved flows by hand, it is no bar for the real runs after it.
  const goal = "only opened"
  saveRun({ ...task(onlyOpen, "o1"), goal })
  writeFileSync(join(process.env.MANINA_CONFIG_DIR!, "learned-intents.json"), JSON.stringify([{ ...item, goal, phone: good.phone, id: "o2", steps: [{ kind: "deterministic_op", op: "OPEN", app: "Settings" }] }]))
  expect(shortest(goal, good.phone)).toBeUndefined()
  saveRun({ ...task(path("TAP", "TAP"), "o3"), goal })
  expect(shortest(goal, good.phone)).toBe(3)
  // It is not saved either, and does not stand in the way of a flow that goes somewhere.
  remember({ ...item, goal, phone: good.phone, id: "o4", steps: [{ kind: "deterministic_op", op: "OPEN", app: "Settings" }] })
  remember({ ...item, goal, phone: good.phone, id: "o5", steps: [...item.steps, ...item.steps] })
  expect((JSON.parse(readFileSync(join(process.env.MANINA_CONFIG_DIR!, "learned-intents.json"), "utf8")) as Learned[]).map(l => l.id)).toEqual(["o5"])
  rmSync(join(process.env.MANINA_CONFIG_DIR!, "learned-intents.json"), { force: true })
})

test("a run is learnable until it detours, launches twice, fails a step or takes a person's step", () => {
  const steps = (...ops: string[]) => ops.map((op) => ({ op }))
  expect(learnable(steps("OPEN", "TAP", "SWIPE_UP", "TAP"))).toBe(true)
  expect(learnable(steps("OPEN", "TAP", "SWIPE_UP", "SWIPE_DOWN"))).toBe(false)
  expect(learnable(steps("OPEN", "TAP", "BACK"))).toBe(false)
  expect(learnable(steps("OPEN", "TAP", "OPEN"))).toBe(false)
  expect(learnable([{ op: "TAP", failed: true }])).toBe(false)
  expect(learnable([{ op: "TAP", by: "you" }])).toBe(false)
})

test("a shorter flow replaces a longer one, a longer one never replaces a shorter, unless the person asks", () => {
  const long = { ...item, goal: "remember me", id: "long", steps: [...item.steps, ...item.steps, ...item.steps] }
  const short = { ...long, id: "short", steps: item.steps }
  const learnedIds = () => (JSON.parse(readFileSync(join(process.env.MANINA_CONFIG_DIR!, "learned-intents.json"), "utf8")) as Learned[]).map(l => l.id)
  remember(long)
  expect(learnedIds()).toEqual(["long"])
  remember(short)
  expect(learnedIds()).toEqual(["short"])
  remember(long)
  expect(learnedIds()).toEqual(["short"])
  remember(long, true)
  expect(learnedIds()).toEqual(["long"])
})

test("compile learns without a way in and out again", async () => {
  const folder = join(process.env.MANINA_CONFIG_DIR!, "replay", "d1")
  mkdirSync(folder, { recursive: true })
  const run = task([open(), mv("TAP", 2), mv("BACK", 3), mv("TAP", 4), done(5)], "d1")
  for (const n of [1, 2, 3, 4, 5]) writeFileSync(join(folder, `${n}.jpg`), png(100, 100))
  let sent: { n: number }[] = []
  const service = { anchor, flow: async (_: string, body: { steps: { n: number }[] }) => {
    sent = body.steps
    return { id: "fixture", flow: { schema: "CompiledReflexFlow.v1", steps: body.steps.map(s => ({ kind: "reflex_locate", op: "TAP", source_step_n: s.n })) }, stats: { self_check_pass_rate: 1 } }
  } }
  await compile(service as never, run)
  expect(sent.map(s => s.n)).toEqual([1, 4])
  rmSync(folder, { recursive: true, force: true })
})
