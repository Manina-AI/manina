// The model's Action Space V2 ops (sent to a client that says "act-v2"): each made as the model gave it, where the
// phone can make it, and given to the planner where it cannot.

import { afterAll, beforeAll, expect, test } from "bun:test"
import { CARRY_DWELL_MS, decide, DRAG_DWELL_MS, dragKind, iosSystemPermissionAlert, SLIDE_DWELL_MS, SLIDE_HOLD_MS, fromBeta, simpleGoal, DRAG_HOLD_MS, readAct, run as runTask, scrollPath, type Actor, type Device, type Planner } from "../src/index.ts"
import { makeShot, screenMoved } from "../src/shot.ts"
import { png } from "./png.ts"

// The model's own first plan is asked for only with MANINA_ACT_PLAN=1: these tests are of it.
beforeAll(() => void (process.env.MANINA_ACT_PLAN = "1"))
afterAll(() => void delete process.env.MANINA_ACT_PLAN)

const run: typeof runTask = (brain, device, options) => runTask(brain, device, { pauses: { settle: 0, wait: 0 }, ...options })

/** A fake iPhone whose screen changes after each thing it does; `extra` adds what this phone can do beyond the basics. */
function phone(extra: Partial<Device> = {}) {
  const did: string[] = []
  let screen = 0
  const act = (what: string) => {
    did.push(what)
    screen++
  }
  const device: Device = {
    name: "test phone",
    id: "test",
    source: "iphone",
    frame: async () => png(540, 1170, (x, y) => (y > 100 && y < 100 + 40 * ((screen % 20) + 1) ? 255 : 0)),
    tap: async (x, y) => act(`tap ${x} ${y}`),
    press: async (x, y, ms) => act(`press ${x} ${y} ${ms}`),
    drag: async (x, y, toX, toY, hold, _signal, dwell) => act(`drag ${x} ${y} ${toX} ${toY} ${hold} ${dwell}`),
    swipe: async (direction) => act("swipe " + direction),
    back: async () => act("back"),
    home: async () => act("home"),
    type: async (text) => act("type " + text),
    open: async (app) => act("open " + app),
    ...extra,
  }
  return { device, did, act }
}

const answer = (fields: object) => readAct({ op: "TAP", op_prob: 0.95, step: "step 1", latency_ms: 1, ...fields })
const done = () => answer({ op: "DONE", step: "done" })
/** An actor that gives `script` in turn, and finds nothing with locate (counted in `located`). */
function scripted(script: ReturnType<typeof answer>[]) {
  const located: string[] = []
  const actor: Actor = { id: "a", act: async () => script.shift() ?? done(), locate: async ({ text }) => (located.push(text), { point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  return { actor, located }
}

test("each V2 op is read with its own fields, and an old answer reads as before", () => {
  const drag = answer({ op: "HOLD_DRAG", point: { x: 190, y: 310 }, present_prob: 0.98, to_point: { x: 490, y: 310 }, to_present_prob: 0.97, duration_ms: 600 })
  expect(drag).toMatchObject({ op: "TAP", gesture: "drag", to: { x: 490, y: 310 }, toPresentProb: 0.97, durationMs: 600 })
  expect(decide(answer({ op: "SCROLL", point: { x: 620, y: 1150 }, present_prob: 0.96, direction: "down", amount: 4 }))).toEqual({ kind: "scroll", x: 620, y: 1150, direction: "down", amount: 4 })
  expect(decide(answer({ op: "HOTKEY", combo: "Cmd+Space" }))).toEqual({ kind: "hotkey", combo: "cmd+space" })
  // A HOTKEY of Return is the phone's own Return; a KEY goes as before, whatever key it names.
  expect(decide(answer({ op: "HOTKEY", combo: "return" }))).toEqual({ kind: "key" })
  expect(decide(answer({ op: "KEY", key: "cmd+space" }))).toEqual({ kind: "key" })
  // However unsure: a stop before paying is never an unsure step guessed again.
  expect(decide(answer({ op: "ASK_CONFIRM", op_prob: 0.1, step: "", confirm_kind: "payment", confirm_reason: "Confirm payment $12.00" }))).toEqual({ kind: "confirm", confirmKind: "payment", reason: "Confirm payment $12.00" })
  expect(decide(answer({ op: "DOUBLE_TAP", point: { x: 5, y: 6 }, present_prob: 0.9 }))).toEqual({ kind: "double", x: 5, y: 6 })
  expect(answer({ point: { x: 1, y: 2 }, present_prob: 0.9 })).not.toHaveProperty("to")
})

test("a drag with both of its ends on the screen is made from one to the other, with no locate", async () => {
  const { device, did } = phone()
  const { actor, located } = scripted([answer({ op: "HOLD_DRAG", step_text: 'Drag "Maps" onto "Health"', point: { x: 100, y: 200 }, present_prob: 0.99, to_point: { x: 400, y: 600 }, to_present_prob: 0.99, duration_ms: 600 })])
  await run({ actor }, device, { goal: "g", steps: 'Drag "Maps" onto "Health"', mode: "auto", maxSteps: 2 })
  expect(did[0]).toBe(`drag 100 200 400 600 ${DRAG_HOLD_MS} ${DRAG_DWELL_MS}`)
  expect(located).toEqual([])
})

test("a DRAG to a time or a percent, which has no name to locate, is a short slide to the model's end", async () => {
  const slides: boolean[] = []
  const { device, did, act } = phone({ drag: async (x, y, toX, toY, hold, _s, dwell, slider) => (slides.push(Boolean(slider)), act(`drag ${x} ${y} ${toX} ${toY} ${hold} ${dwell}`)) })
  const { actor, located } = scripted([answer({ op: "DRAG", step_text: "Drag the progress bar to 1:17", point: { x: 100, y: 700 }, present_prob: 0.97, to_point: { x: 420, y: 700 }, to_present_prob: 0.9 })])
  await run({ actor }, device, { goal: "g", steps: "Drag the progress bar to 1:17", mode: "auto", maxSteps: 2 })
  expect(did[0]).toBe(`drag 100 700 420 700 ${SLIDE_HOLD_MS} ${SLIDE_DWELL_MS}`)
  expect(slides[0]).toBe(true)
  expect(located).toEqual([])
})

test("a HOLD_DRAG that moves a row among the others is held to pick it up, and let go soon over its place", async () => {
  const { device, did } = phone()
  const { actor } = scripted([answer({ op: "HOLD_DRAG", step_text: 'Move "B" after "D"', point: { x: 500, y: 300 }, present_prob: 0.97, to_point: { x: 500, y: 520 }, to_present_prob: 0.9, duration_ms: 600 })])
  await run({ actor }, device, { goal: "g", steps: 'Move "B" after "D"', mode: "auto", maxSteps: 2 })
  expect(did[0]).toBe(`drag 500 300 500 520 ${DRAG_HOLD_MS} ${CARRY_DWELL_MS}`)
  expect(dragKind("Drag the slider to 37%", true)).toBe("drop")
})

test("a drag whose end the model is unsure of finds its ends with locate, as before", async () => {
  const { device } = phone()
  const { actor, located } = scripted([answer({ op: "HOLD_DRAG", step_text: 'Drag "Maps" onto "Health"', point: { x: 100, y: 200 }, present_prob: 0.99, to_point: { x: 400, y: 600 }, to_present_prob: 0.2 })])
  await run({ actor }, device, { goal: "g", steps: 'Drag "Maps" onto "Health"', mode: "auto", maxSteps: 2 })
  expect(located.length).toBeGreaterThan(0)
})

test("a scroll is a slow stroke from the model's place, not a swipe of the whole screen", async () => {
  const strokes: string[] = []
  const { device, did, act } = phone({ stroke: async (path, hold, ms, _s, carry) => (strokes.push(JSON.stringify({ path, hold, ms, carry })), act("stroke")) })
  const { actor } = scripted([answer({ op: "SCROLL", step_text: "Scroll the hours wheel", point: { x: 200, y: 600 }, present_prob: 0.95, direction: "down", amount: 2 })])
  await run({ actor }, device, { goal: "g", steps: "Scroll the hours wheel", mode: "auto", maxSteps: 2 })
  expect(did[0]).toBe("stroke")
  // "down" brings what is below: the finger goes up, two notches.
  expect(JSON.parse(strokes[0]!)).toMatchObject({ path: [[200, 600], [200, 506]], carry: true })
  expect(scrollPath(200, 60, "up", 20, 540, 1170)).toEqual([[200, 60], [200, 59]])
})

test("a key combination is pressed as one, and on a phone with none the planner writes the step another way", async () => {
  const { device, did, act } = phone({ chord: async (combo) => act("chord " + combo) })
  await run({ actor: scripted([answer({ op: "HOTKEY", step_text: "Open Spotlight", combo: "cmd+space" })]).actor }, device, { goal: "g", steps: "Open Spotlight", mode: "auto", maxSteps: 2 })
  expect(did[0]).toBe("chord cmd+space")

  const android = phone()
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind), ask.kind === "plan" ? "1. Open Spotlight" : "1. Swipe down on the Home Screen") }
  await run({ actor: scripted([answer({ op: "HOTKEY", step_text: "Open Spotlight", combo: "cmd+space" })]).actor, planner }, android.device, { goal: "Open Spotlight", mode: "auto", maxSteps: 2 })
  expect(asked).toContain("replan")
  expect(android.did.some((d) => d.startsWith("chord") || d.startsWith("tap"))).toBe(false)
})

test("a stop before paying is the person's: nothing is tapped, even when the goal asks to pay", async () => {
  const { device, did } = phone()
  const stop = answer({ op: "ASK_CONFIRM", op_prob: 0.96, step_text: 'Tap "Pay"', confirm_kind: "payment", confirm_reason: "Confirm payment $12.00" })
  const result = await run({ actor: scripted([stop]).actor }, device, { goal: "Pay for my order", steps: 'Tap "Pay"', mode: "auto" })
  expect(result.status).toBe("needs")
  expect(result.text).toContain("Confirm payment $12.00")
  expect(did).toEqual([])
})

test("a stop before sending is tapped through in auto, and in ask only when the goal asks to send", async () => {
  const send = () => answer({ op: "ASK_CONFIRM", op_prob: 0.96, step_text: 'Tap "Send"', confirm_kind: "send", confirm_reason: "Send the message to Bob" })
  const actor = (script: ReturnType<typeof answer>[]): Actor => ({ id: "a", act: async () => script.shift() ?? done(), locate: async () => ({ point: { x: 480, y: 1100 }, on_screen: true, present_prob: 0.9 }) })
  const asked = phone()
  await run({ actor: actor([send()]) }, asked.device, { goal: 'Send "hi" to Bob', steps: 'Tap "Send"', mode: "auto", maxSteps: 2 })
  expect(asked.did[0]).toBe("tap 480 1100")

  const safe = phone()
  await run({ actor: actor([send()]) }, safe.device, { goal: "Reply to Bob", steps: 'Tap "Send"', mode: "auto", maxSteps: 2 })
  expect(safe.did[0]).toBe("tap 480 1100")

  const other = phone()
  const result = await run({ actor: actor([send()]) }, other.device, { goal: "Read Bob's last message", steps: 'Tap "Send"', mode: "ask" })
  expect(result.status).toBe("needs")
  expect(other.did).toEqual([])
})

test("Manina's model writes the first plan with its first action: no planner call, one ask of the model", async () => {
  const { device, did } = phone()
  const acts: boolean[] = []
  const script = [answer({ op: "TAP", step_text: "Tap Wi-Fi", point: { x: 100, y: 200 }, present_prob: 0.9, planned: "1. Tap Wi-Fi", plan: "1. Tap Wi-Fi" }), done()]
  const actor: Actor = { id: "manina", plans: true, act: async ({ wantPlan }) => (acts.push(Boolean(wantPlan)), script.shift() ?? done()), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const asked: string[] = []
  const planner: Planner = { id: "manina", sees: true, plansSeeing: true, plan: async ({ ask }) => (asked.push(ask.kind), "DONE") }
  await run({ actor, planner }, device, { goal: "Turn on Wi-Fi", maxSteps: 3 })
  expect(did[0]).toBe("tap 100 200")
  expect(acts[0]).toBe(true)
  expect(asked).not.toContain("plan")
  // One ask for the plan and its first tap, then the next step's.
  expect(acts.slice(0, 2)).toEqual([true, false])
})

test("a goal that only opens an app is not given to the model to plan: it plans two steps or more", () => {
  expect(simpleGoal("Open Clock")).toBe(false)
  expect(simpleGoal("Open Settings")).toBe(false)
  expect(simpleGoal("Open the Settings app (any page of Settings counts)")).toBe(false)
  expect(simpleGoal("Open the 设置 app (any page of 设置 counts)")).toBe(false)
  expect(simpleGoal("打开设置")).toBe(false)
  expect(simpleGoal("打开设置（任意页面均可）")).toBe(false)
  expect(simpleGoal("Open the menu")).toBe(true)
  expect(simpleGoal("Open Settings (tap Bluetooth)")).toBe(true)
  expect(simpleGoal("Open the Settings app (any page of Settings counts) then tap Wi-Fi")).toBe(true)
  expect(simpleGoal("Open Settings (any page of Photos counts)")).toBe(true)
  expect(simpleGoal("打开设置（点击蓝牙）")).toBe(true)
  expect(simpleGoal("打开设置然后点击蓝牙")).toBe(true)
  expect(simpleGoal("打开设置，点击蓝牙")).toBe(true)
  expect(simpleGoal("打开设置（任意页面均可）再点击蓝牙")).toBe(true)
  expect(simpleGoal("Open Settings and scroll down to Privacy")).toBe(true)
})

test("a goal the model takes for too hard to plan (no `planned`, its plan only the goal) is planned by the planner, and the next run asks the model again", async () => {
  const wanted: boolean[] = []
  const asked: string[] = []
  const actor: Actor = { id: "manina", plans: true, act: async ({ wantPlan }) => (wanted.push(Boolean(wantPlan)), wantPlan ? answer({ op: "TAP", point: { x: 1, y: 2 }, present_prob: 0.9, plan: "1. Turn on Wi-Fi" }) : done()), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const planner: Planner = { id: "manina", sees: true, plansSeeing: true, plan: async ({ ask }) => (asked.push(ask.kind), ask.kind === "plan" ? "1. Tap Wi-Fi" : "DONE") }
  const { device, did } = phone()
  for (let i = 0; i < 2; i++) await run({ actor, planner }, device, { goal: "Turn on Wi-Fi", maxSteps: 2 })
  expect(asked.filter((kind) => kind === "plan")).toHaveLength(2)
  expect(wanted.filter(Boolean)).toHaveLength(2)
  // Nothing was done for the answer given with the goal as its plan.
  expect(did).not.toContain("tap 1 2")
})

test("an app opened from the model's first plan is not opened again when the model's plan from its screen only opens it", async () => {
  const { device, did } = phone()
  const goal = "Work out 37 × 48 in the Calculator app and tell me the result."
  const script = [
    answer({ op: "OPEN", step_text: "Open the Calculator app", planned: "1. Open the Calculator app\n2. Calculate 37 × 48\n3. Report the result", plan: "1. Open the Calculator app\n2. Calculate 37 × 48\n3. Report the result" }),
    answer({ op: "OPEN", step_text: "Open Calculator", planned: "1. Open Calculator", plan: "1. Open Calculator" }),
  ]
  const actor: Actor = { id: "manina", plans: true, act: async () => script.shift() ?? done(), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const asked: string[] = []
  const planner: Planner = { id: "manina", sees: true, plansSeeing: true, plan: async ({ ask }) => (asked.push(ask.kind), ask.kind === "check" && ask.why === "opened" ? '1. Tap "AC"' : "DONE") }
  await run({ actor, planner }, device, { goal, mode: "auto", maxSteps: 6 })
  expect(did.filter((what) => what.startsWith("open"))).toEqual(["open Calculator"])
  expect(asked).toContain("check")
})

test("a short goal is planned by the planner unless MANINA_ACT_PLAN=1 asks Manina's model for it", () => {
  process.env.MANINA_ACT_PLAN = ""
  try {
    expect(simpleGoal("Turn on dark mode.")).toBe(false)
  } finally {
    process.env.MANINA_ACT_PLAN = "1"
  }
  expect(simpleGoal("Turn on dark mode.")).toBe(true)
})

test("the beta model's answer with an op this client cannot make hands back instead of failing", () => {
  const note = readAct(fromBeta({ op: "NOTE", op_prob: 0.9, step: "step 2", note: "price is 4.99", think: "Step 2/3" }))
  expect(decide(note)).toEqual({ kind: "handback", reason: "unsure" })
  expect(note.think).toBe("Step 2/3")
  expect(readAct(fromBeta({ op: "FLICK_UP", op_prob: 0.9, step: "step 1" })).op).toBe("SWIPE_UP")
})

test("a slide the model asks for again on its line is made again from where it says, not taken for a drag it cannot place", async () => {
  const { device, did } = phone()
  const slide = (x: number, to: number) => answer({ op: "DRAG", step_text: "Drag the slider to 37%", point: { x, y: 400 }, present_prob: 0.97, to_point: { x: to, y: 400 }, to_present_prob: 0.9 })
  const { actor } = scripted([slide(100, 250), slide(240, 262), slide(260, 263), slide(262, 264), slide(263, 265)])
  await run({ actor }, device, { goal: "Set the slider to 37%", steps: "Drag the slider to 37%", mode: "auto", maxSteps: 5 })
  expect(did.slice(0, 2)).toEqual([`drag 100 400 250 400 ${SLIDE_HOLD_MS} ${SLIDE_DWELL_MS}`, `drag 240 400 262 400 ${SLIDE_HOLD_MS} ${SLIDE_DWELL_MS}`])
  // Not on and on, a percent at a time: after three, the next is the planner's.
  expect(did.filter((d) => d.startsWith("drag"))).toHaveLength(3)
})

test("a run that hands back as needs refreshes keep-awake so the phone does not lock while waiting on the person", async () => {
  let usedCalls = 0
  const { device, did } = phone({ used: () => void usedCalls++ })
  const { actor } = scripted([
    answer({ op: "ASK_CONFIRM", step: "", confirm_kind: "payment", confirm_reason: "Confirm payment $12.00" }),
  ])
  const res = await run({ actor }, device, { goal: "Pay $12.00", steps: "Tap Pay", mode: "auto" })
  expect(res.status).toBe("needs")
  expect(did).toEqual([])
  expect(usedCalls).toBeGreaterThanOrEqual(1)
})

test("iOS system permission alert: first tap runs automatically when a prompt opens and completes if dismissed", async () => {
  const tok = (text: string) => ({ text, left: 0.2, top: 0.4, right: 0.8, bottom: 0.45 })
  expect(iosSystemPermissionAlert([tok("App Would Like to Access Your Photos"), tok("Don't Allow"), tok("Allow Full Access")])).toContain("Would Like to Access Your Photos")
  expect(iosSystemPermissionAlert([tok("应用想访问您的相机"), tok("不允许"), tok("允许")])).toContain("想访问您的相机")
  expect(iosSystemPermissionAlert([tok("Enable notifications for updates?"), tok("Don't Allow"), tok("Allow")])).toBeUndefined()
  expect(iosSystemPermissionAlert([tok("App Would Like to Access Your Camera"), tok("Continue")])).toBeUndefined()

  const darkFrames = [
    await png(540, 1170, () => 0),
    await png(540, 1170, (x, y) => (x >= 240 && x < 288 && y >= 540 && y < 600 ? 255 : 0)),
    await png(540, 1170, (_x, y) => (y > 100 && y < 400 ? 255 : 0)),
  ]
  const delta = screenMoved(await makeShot(darkFrames[0]!), await makeShot(darkFrames[1]!))
  expect(delta).toBeGreaterThan(0.001)
  expect(delta).toBeLessThanOrEqual(0.02)

  for (const mode of ["auto", "ask"] as const) {
    let stepScreen = 0
    let replans = 0
    const screens = [
      [tok("Upload photo")],
      [tok("App Would Like to Access Your Photos"), tok("Don't Allow"), tok("Allow Full Access")],
      [tok("Recents"), tok("Albums")],
    ]
    const did: string[] = []
    const device: Device = {
      name: "test phone",
      id: "test",
      source: "iphone",
      blocked: async () => undefined,
      texts: async () => screens[Math.min(stepScreen, screens.length - 1)]!,
      frame: async () => darkFrames[Math.min(stepScreen, darkFrames.length - 1)]!,
      tap: async (x, y) => {
        did.push(`tap ${x} ${y}`)
        stepScreen++
      },
      press: async () => {},
      swipe: async () => {},
      back: async () => {},
      home: async () => {},
      type: async () => {},
      open: async () => {},
    }
    const { actor } = scripted([
      answer({ op: "TAP", step: "step 1", step_text: "Tap Upload photo", point: { x: 200, y: 500 }, present_prob: 0.99 }),
      answer({ op: "TAP", step: "step 2", step_text: "Tap Allow Full Access", point: { x: 270, y: 620 }, present_prob: 0.99 }),
      done(),
    ])
    const planner: Planner = { id: "manina", sees: true, plansSeeing: true, plan: async ({ ask }) => (ask.kind === "check" && ask.why !== "done" && replans++, "DONE") }
    const res = await run({ actor, planner }, device, { goal: "Upload avatar", steps: "1. Tap Upload photo\n2. Tap Allow Full Access", mode })
    expect(res.status).toBe("done")
    expect(did).toEqual(["tap 200 500", "tap 270 620"])
    expect(replans).toBe(0)
  }
})

test("iOS system permission alert: pauses as needs_person only after a tap leaves the alert unchanged", async () => {
  const tok = (text: string) => ({ text, left: 0.2, top: 0.4, right: 0.8, bottom: 0.45 })
  const staticFrame = await png(540, 1170, (_x, y) => (y > 200 && y < 500 ? 255 : 0))
  for (const mode of ["auto", "ask"] as const) {
    let usedCalls = 0
    let replans = 0
    let stats: Record<string, unknown> | undefined
    const did: string[] = []
    const device: Device = {
      name: "test phone",
      id: "test",
      source: "iphone",
      used: () => void usedCalls++,
      blocked: async () => undefined,
      texts: async () => [tok("App Would Like to Access Your Microphone"), tok("Don't Allow"), tok("Allow")],
      frame: async () => staticFrame,
      tap: async (x, y) => void did.push(`tap ${x} ${y}`),
      press: async () => {},
      swipe: async () => {},
      back: async () => {},
      home: async () => {},
      type: async () => {},
      open: async () => {},
    }
    const { actor } = scripted([
      answer({ op: "TAP", step: "step 1", step_text: "Tap Allow", point: { x: 270, y: 620 }, present_prob: 0.99 }),
      answer({ op: "TAP", step: "step 1", step_text: "Tap Allow", point: { x: 270, y: 620 }, present_prob: 0.99 }),
    ])
    const planner: Planner = { id: "manina", sees: true, plansSeeing: true, plan: async () => (replans++, "1. Tap Allow") }
    const res = await run({ actor, planner }, device, { goal: "Record a voice note", steps: "1. Tap Allow", mode, onStats: (s) => void (stats = s as unknown as Record<string, unknown>) })
    expect(res.status).toBe("needs")
    expect(stats).toMatchObject({ failure_code: "needs_person", unsure: 0 })
    expect(replans).toBe(0)
    expect(did).toEqual(["tap 270 620"])
    expect(usedCalls).toBeGreaterThanOrEqual(1)
  }
})

test("save/done taps allow a longer settle window while frames keep changing, whereas normal taps keep the 700 ms ceiling", async () => {
  const settles: number[] = []
  const { device } = phone({
    settle: async (most) => {
      settles.push(most)
      return "still"
    },
  })
  const { actor } = scripted([
    answer({ op: "TAP", step: "step 1", step_text: "Tap Title", point: { x: 200, y: 300 }, present_prob: 0.99 }),
    answer({ op: "TAP", step: "step 2", step_text: "Tap Save", point: { x: 480, y: 80 }, present_prob: 0.99 }),
    done(),
  ])
  await runTask({ actor }, device, { goal: "Save note", steps: "1. Tap Title\n2. Tap Save", mode: "auto", maxSteps: 4 })
  expect(settles).toEqual([700, 2200])
})

test("a tap on a percentage slider drags its thumb and an unchanged value cannot pass as done", async () => {
  const frame = png(540, 960, (x, y) => {
    if (Math.abs(y - 400) > 4 || x < 90 || x > 450 || Math.abs(x - 330) < 23) return 255
    return x < 330 ? 110 : 240
  })
  const { device, did } = phone({ frame: async () => frame })
  const goal = "Set the slider to 40%"
  const { actor } = scripted([answer({ point: { x: 205, y: 400 }, step_text: goal, present_prob: 0.99 }), done()])
  const result = await run({ actor }, device, { goal, steps: goal, mode: "auto", maxSteps: 3 })
  expect(did[0]).toMatch(/^drag 33\d /)
  expect(result.status).toBe("needs")
})
