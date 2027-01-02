import { verified } from "../src/learned.ts"
import { calculatorDisplay } from "../src/calculator.ts"
import { expect, spyOn, test } from "bun:test"
import { acted, ApiError, keyboardKey, Client, coded, finalQuestion, maninaBrain, planLines, Session, InputError, isFinalStep, readAct, run as runTask, type Actor, type Device, type Planner, type RunEvent, type RunStats } from "../src/index.ts"
import * as view from "../src/device/view.ts"
import { png } from "./png.ts"

// The settings folder this file was started with, put back after every test (one that fails too): a test that
// sets its own leaves neither it nor an unset one (the real folder) to the tests after it.
import { afterEach } from "bun:test"
const configBefore = process.env.MANINA_CONFIG_DIR
afterEach(() => {
  if (configBefore === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = configBefore
})

/** A run without the real pauses for the screen to settle and for a WAIT. */
const run: typeof runTask = (brain, device, options) => runTask(brain, device, { pauses: { settle: 0, wait: 0 }, ...options })

/** A fake phone (Android unless `source` says otherwise); it counts what it was asked to do, and its screen changes only when `live`. */
function phone(live = false, source = "adb") {
  const did: string[] = []
  let screen = 0
  const act = (what: string) => async () => {
    did.push(what)
    if (live) screen++
  }
  const device: Device = {
    name: "test phone",
    id: "test",
    source,
    frame: async () => png(540, 1170, (x, y) => (y > 100 && y < 100 + 40 * (screen % 20 + 1) && live ? 255 : 0)),
    tap: async (x, y) => act(`tap ${x} ${y}`)(),
    press: async (x, y, ms) => act(`press ${x} ${y} ${ms}`)(),
    drag: async (x, y, toX, toY) => act(`drag ${x} ${y} ${toX} ${toY}`)(),
    swipe: async (direction) => act("swipe " + direction)(),
    back: act("back"),
    home: act("home"),
    type: async (text) => act("type " + text)(),
    open: async (app) => act("open " + app)(),
  }
  return { device, did }
}

const answer = (fields: object) => readAct({ op: "TAP", op_prob: 0.95, step: "step 1", latency_ms: 1, ...fields })

test("just opened, an app's first picture is taken only once its page holds still", async () => {
  // The app's first picture is the one kept from before (a dark page), then it redraws (a light one).
  let opened = 0
  const dark = png(540, 1170, () => 0)
  const light = png(540, 1170, (x, y) => (y > 200 ? 255 : 0))
  const { device } = phone(true)
  device.open = async () => void (opened = 1)
  device.frame = async () => (opened === 0 ? dark : opened++ === 1 ? dark : light)
  const script = [answer({ op: "OPEN", step_text: "Open Calendar" }), answer({ op: "DONE", step: "done" })]
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const bright: number[] = []
  await run({ actor }, device, { goal: "Open Calendar", steps: "Open Calendar", mode: "auto", onShot: (shot) => bright.push(shot.thumb.data.reduce((sum, v) => sum + v, 0)) })
  expect(bright.length).toBe(2)
  expect(bright[1]).toBeGreaterThan(0)
})

// On our test 13 Pro: the Day view tapped open from the month grid was still fading in at the done check (no day header,
// its all-day row empty), and the day's event was missed. The check is asked about the page once it holds still.
test("a done check is asked about the page once it holds still, not one still changing over", async () => {
  // After the tap, the page changes over (dark) and then settles (light).
  let tapped = 0
  const dark = png(540, 1170, () => 0)
  const light = png(540, 1170, (x, y) => (y > 200 ? 255 : 0))
  const { device } = phone(true)
  device.tap = async () => void (tapped = 1)
  device.frame = async () => (tapped === 0 ? png(540, 1170, (x, y) => (x > 270 ? 255 : 0)) : tapped++ <= 2 ? dark : light)
  const script = [answer({ step_text: "Tap 20", point: { x: 100, y: 800 }, present_prob: 0.9 }), answer({ op: "DONE", step: "done" })]
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const checked: number[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask, shot }) => (ask.kind === "check" && checked.push(shot.thumb.data.reduce((sum, v) => sum + v, 0)), ask.kind === "check" ? "DONE: Kate Bell's birthday" : '1. Tap "20"') }
  const result = await run({ actor, planner }, device, { goal: "Tell me what is on January 20 in Calendar", maxSteps: 5 })
  expect(result.status).toBe("done")
  // The settled (light) page, not the dark one shown while it changed over.
  expect(checked).toHaveLength(1)
  expect(checked[0]).toBeGreaterThan(0)
})

// On our test Mi Note, a run started 3 s after another ended on Settings > Wallpaper was given that page as its first
// look (the stream's last picture, from before the run) and was taken as done at once.
test("a run's first look is a picture taken after the run started, not one kept from before", async () => {
  const kept = png(540, 1170, () => 0)
  const now = png(540, 1170, (x, y) => (y > 200 ? 255 : 0))
  const keptAt = Date.now()
  await Bun.sleep(5)
  const { device } = phone()
  device.frame = async (_signal, since = 0) => (since > keptAt ? now : kept)
  const seen: number[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ shot }) => (seen.push(shot.thumb.data.reduce((sum, v) => sum + v, 0)), "1. DONE") }
  const actor: Actor = { id: "a", act: async () => answer({ op: "DONE", step: "done" }), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  await run({ actor, planner }, device, { goal: "Tell me what is on the screen", maxSteps: 2 })
  expect(seen[0]).toBeGreaterThan(0)
})

// Without asking (once --yes), a target the actor says isn't on screen used to "continue" as if the person had done it, 13
// times in a real run (MIUI, 关于手机 below the fold), until --max-steps. It replans once, then ends as "needs".
test("no mode answers for the person", async () => {
  let plans = 0
  const planner: Planner = { id: "p", plan: async () => (plans++, "1. 打开设置\n2. 点关于手机") }
  const actor: Actor = {
    id: "a",
    act: async () => answer({ step_text: "点关于手机", point: null, present_prob: 0.1, confidence: 0.1 }),
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const { device, did } = phone()
  const result = await run({ actor, planner }, device, { goal: "Open About phone", maxSteps: 15, mode: "always" })
  expect(result.status).toBe("needs")
  expect(result.steps.length).toBeLessThanOrEqual(3)
  expect(did).toEqual([])
  expect(plans).toBe(2)
  expect(result.steps.some((step) => step.by === "you")).toBe(false)
})

test("a step the person said they did, asked again on a screen that did not change, ends the run", async () => {
  const actor: Actor = {
    id: "a",
    act: async () => answer({ step_text: "点关于手机", point: null, present_prob: 0.1 }),
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const { device, did } = phone()
  const questions: string[] = []
  const result = await run({ actor }, device, { goal: "Open About phone", steps: "点关于手机", maxSteps: 30, ask: async (q) => (questions.push(q), true) })
  expect(result.status).toBe("needs")
  expect(questions.length).toBe(1)
  expect(result.steps.length).toBeLessThanOrEqual(3)
  expect(did).toEqual([])
})

test("a run that cannot reach a server says which, and that it may be started again", async () => {
  const offline = Object.assign(new TypeError("Unable to connect. Is the computer able to access the url?"), { code: "ECONNREFUSED", path: "https://securetoken.googleapis.com/v1/token?key=SECRET" })
  const actor: Actor = { id: "a", act: async () => Promise.reject(offline), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const result = await run({ actor }, phone().device, { goal: "g", steps: "Go back" })
  expect(result).toMatchObject({ status: "error", retryable: true, text: expect.stringContaining("securetoken.googleapis.com (ECONNREFUSED)") })
  expect(String(result.text).includes("SECRET")).toBe(false)
})

test("a run whose phone stops showing its screen is left to the person, not an error", async () => {
  const actor: Actor = { id: "a", act: async () => answer({ step_text: "Tap WLAN", point: { x: 270, y: 585 }, present_prob: 0.9 }), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const { device } = phone(true)
  const frame = device.frame
  let frames = 0
  device.frame = async (signal) => {
    if (++frames > 1) throw coded(new Error("no picture from the iPhone: in Control Centre, choose Screen Mirroring > Manina"), "mirroring_lost", "iphone.frame")
    return frame(signal)
  }
  const result = await run({ actor }, device, { goal: "g", steps: "Tap WLAN" })
  expect(result).toMatchObject({ status: "needs", text: expect.stringContaining("Screen Mirroring") })
})

test("an iPhone whose pointer travel could not be measured ends the run before any model is asked", async () => {
  let calls = 0
  const planner: Planner = { id: "p", plan: async () => (calls++, "1. Tap WLAN") }
  const actor: Actor = { id: "a", act: async () => (calls++, answer({ step_text: "Tap WLAN" })), locate: async () => (calls++, { point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const { device, did } = phone(true, "airplay")
  device.calibrate = async () => {
    throw coded(new InputError("the pointer travel of iphone:main is not measured: run `manina iphone pointer main measure`"), "calibration_failed", "iphone.input")
  }
  const result = await run({ actor, planner }, device, { goal: "Turn on WLAN" })
  expect(result).toMatchObject({ status: "needs", text: expect.stringContaining("manina iphone pointer main measure") })
  expect(calls).toBe(0)
  expect(did).toEqual([])
})

test("a done the screen does not show is the check that was made, not a DONE step the run went past", async () => {
  const script = [
    answer({ op: "DONE", step: "done" }),
    answer({ step_text: "Tap Dark", point: { x: 270, y: 585 }, present_prob: 0.9 }),
    answer({ op: "DONE", step: "done" }),
  ]
  let checks = 0
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (ask.kind === "check" ? (checks++ === 0 ? "1. Tap Dark" : "DONE") : "1. Tap Dark") }
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const result = await run({ actor, planner }, phone(true).device, { goal: "Turn on Dark Mode" })
  expect(result.status).toBe("done")
  expect(result.steps.map((s) => s.op)).toEqual(["CHECK", "TAP", "DONE"])
})

test("a NEEDS answer to the plan written again after an unsure step ends the run with what it says", async () => {
  const unsure = () => answer({ op_prob: 0.2, step_text: "Tap Reload", point: { x: 270, y: 585 }, present_prob: 0.4 })
  const script = [unsure(), unsure()]
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (ask.kind === "replan" ? "NEEDS: The page could not be opened: Safari Can't Find the Server" : "1. Tap Reload") }
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const { device, did } = phone(true)
  const result = await run({ actor, planner }, device, { goal: "Open https://example.invalid/ in Safari and read the headline" })
  expect(result).toMatchObject({ status: "needs", text: "The page could not be opened: Safari Can't Find the Server" })
  expect(did).toEqual([])
})

test("a planner's NEEDS answer ends the run as needs with what it says, never done", async () => {
  const script = [answer({ op: "DONE", step: "done" }), answer({ op: "DONE", step: "done" })]
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (ask.kind === "check" ? "NEEDS: The page could not be opened: Safari Can't Find the Server" : "1. Tap Reload") }
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const { device, did } = phone(true)
  const result = await run({ actor, planner }, device, { goal: "Open https://example.invalid/ in Safari", mode: "auto" })
  expect(result).toMatchObject({ status: "needs", text: "The page could not be opened: Safari Can't Find the Server" })
  expect(did).toEqual([])
})

test("a DONE the model is sure of ends a goal that only goes somewhere without the planner's check; one that asks or changes something is checked", async () => {
  const sure = { op: "DONE", step: "done", op_prob: 0.97, done_verified_prob: 0.98 }
  const tries = async (goal: string, fields: object) => {
    const asked: string[] = []
    const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind), ask.kind === "check" ? "DONE" : "1. Open Settings") }
    const actor: Actor = { id: "a", act: async () => answer(fields), locate: nowhere }
    const result = await run({ actor, planner }, phone(true).device, { goal, mode: "auto" })
    return [result.status, result.text, asked.filter((k) => k === "check").length]
  }
  expect(await tries("Open the Settings app", sure)).toEqual(["done", "done", 0])
  expect(await tries("Open the Settings app", { ...sure, answer: "Opened Settings" })).toEqual(["done", "done", 0])
  // A goal that asks something is checked, whatever the model says it read.
  expect(await tries("What is the battery level?", { ...sure, answer: "80%" })).toEqual(["done", "done", 1])
  expect(await tries("Open Calendar, go to January 21, 2027, and tell me what is scheduled that day.", { ...sure, answer: "Thursday, January 21, 2027" })).toEqual(["done", "done", 1])
  expect(await tries("Turn on Dark Mode", sure)).toEqual(["done", "done", 1])
  expect(await tries("Open the Settings app", { ...sure, done_verified_prob: 0.9 })).toEqual(["done", "done", 1])
})

test("a planner credit refusal stops before another model call", async () => {
  let calls = 0
  const actor: Actor = { id: "a", act: async () => (calls++, answer({ op: "DONE" })), locate: nowhere }
  const planner: Planner = { id: "p", plan: async () => Promise.reject(new ApiError("topup", 402)) }
  const result = await run({ actor, planner }, phone().device, { goal: "Read the title" })
  expect(result.status).toBe("error")
  expect(result.retryable).toBeUndefined()
  expect(calls).toBe(0)
})

test("a plan is followed to done: open by name, tap in device pixels, type the quoted text", async () => {
  const script = [
    answer({ op: "OPEN", step_text: "打开设置" }),
    answer({ step: "step 2", step_text: "Tap WLAN", point: { x: 270, y: 585 }, present_prob: 0.9 }),
    answer({ op: "TYPE", step: "step 3", step_text: 'Type "hello"' }),
    answer({ op: "DONE", step: "done" }),
  ]
  const asked: string[] = []
  const planner: Planner = {
    id: "p",
    // The app just opened, the planner looks at what it holds: here, nothing that changes what is left of the plan.
    plan: async ({ ask }) => (asked.push(ask.kind), ask.kind === "type" ? "hello" : ask.kind === "check" ? ask.plan! : '1. 打开设置\n2. Tap WLAN\n3. Type "hello"'),
  }
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const { device, did } = phone(true)
  const events: RunEvent[] = []
  const result = await run({ actor, planner }, device, { goal: "g", onEvent: (e) => events.push(e) })
  expect(result.status).toBe("done")
  expect(did).toEqual(["open 设置", "tap 270 585", "type hello"])
  expect(asked).toEqual(["plan", "check", "type"])
  expect(result.steps.map((s) => s.op)).toEqual(["OPEN", "TAP", "TYPE", "DONE"])
  // "planning" is said for the plan, not for the text one step types
  expect(events.map((e) => e.type)).toEqual(["planning", "plan", "step", "note", "step", "step", "step", "end"])
})

test("a TYPE the phone could not read back says so on its step, with what the field reads", async () => {
  const script = [answer({ op: "TYPE", step_text: 'Type "王玥"' }), answer({ op: "DONE", step: "done" })]
  const planner: Planner = { id: "p", plan: async ({ ask }) => (ask.kind === "type" ? "王玥" : ask.kind === "check" ? ask.plan! : 'Type "王玥"') }
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const { device } = phone(true)
  const said = 'typed "王玥", not confirmed on screen: the field reads "王月"'
  const result = await run({ actor, planner }, { ...device, type: async () => said }, { goal: "g" })
  expect(result.steps[0]).toMatchObject({ op: "TYPE", value: "王玥", unconfirmed: said })
})

test("the person's own steps are used as written, and an unsure action is asked about", async () => {
  const actor: Actor = {
    id: "a",
    act: async ({ plan }) => answer({ op: "BACK", op_prob: 0.4, step_text: plan }),
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const { device, did } = phone()
  const questions: string[] = []
  const result = await run({ actor }, device, { goal: "g", steps: "Go back", ask: async (q) => (questions.push(q), false) })
  expect(result).toMatchObject({ status: "needs", planner: "own", plan: "1. Go back" })
  expect(questions).toEqual(["Manina isn't sure: BACK 1. Go back. Do it?"])
  expect(did).toEqual([])
})

test("with nobody to ask, a step that says to go Home presses Home however unsure the actor is", async () => {
  const script = [answer({ op: "HOME", op_prob: 0.012, step_text: "Press Home" }), answer({ op: "DONE", step: "done" })]
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  // The plan is the planner's (on our test phone the run began over Calendar), not the person's own steps.
  const planner: Planner = { id: "p", plan: async ({ ask }) => (ask.kind === "check" ? "DONE" : "1. Press Home\n2. Open Settings") }
  const { device, did } = phone(true)
  await run({ actor, planner }, device, { goal: "Go back to the Home Screen and open the Settings app" })
  expect(did[0]).toBe("home")
})

test("a stopped run ends as stopped, and a run that goes nowhere ends at the limit", async () => {
  const actor: Actor = { id: "a", act: async () => answer({ op: "BACK", step_text: "Go back" }), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const stop = new AbortController()
  const { device } = phone(true)
  const going = run({ actor }, device, { goal: "g", steps: "Go back", signal: stop.signal, onEvent: (event) => event.type === "step" && stop.abort() })
  expect((await going).status).toBe("stopped")
  expect(await run({ actor }, phone(true).device, { goal: "g", steps: "Go back", maxSteps: 2 })).toMatchObject({ status: "max_steps", steps: { length: 2 } })
})

test("a stop while the planner writes ends the run as stopped, with no plan failure and no 'planner unavailable'", async () => {
  const actor: Actor = { id: "a", act: async () => answer({ op: "BACK", step_text: "Go back" }), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const stop = new AbortController()
  // A planner whose request the stop cuts off, as a chat provider's does ("aborted" is its model_error).
  const planner: Planner = {
    id: "p",
    plan: ({ signal }) => {
      queueMicrotask(() => stop.abort())
      return new Promise((_, reject) => signal!.addEventListener("abort", () => reject(coded(new Error("aborted"), "model_error", "provider.chat"))))
    },
  }
  let stats: RunStats | undefined
  const events: RunEvent[] = []
  const result = await run({ actor, planner }, phone(true).device, { goal: "g", signal: stop.signal, onStats: (s) => (stats = s), onEvent: (e) => events.push(e) })
  expect(result.status).toBe("stopped")
  expect(stats).toMatchObject({ plan_failures: 0, plan_failure_code: "none" })
  expect(events.some((e) => e.type === "note" && /planner unavailable/.test(String((e as { text?: string }).text)))).toBe(false)
})

test("a step that sends, pays or deletes is the person's unless they said otherwise", async () => {
  const sending = (): Actor => ({
    id: "a",
    act: async () => answer({ step_text: "Tap Send", point: { x: 270, y: 585 }, present_prob: 0.9 }),
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  })
  // Nobody to ask, in "ask": the step is left for the person, as a safety stop that says how to turn it off.
  const alone = phone(true)
  expect(await run({ actor: sending() }, alone.device, { goal: "g", steps: "Tap Send", mode: "ask" })).toMatchObject({ status: "needs", text: expect.stringContaining("safety stop") })
  expect(alone.did).toEqual([])
  // Asked, and told no.
  const asked: string[] = []
  const refused = phone(true)
  expect((await run({ actor: sending() }, refused.device, { goal: "g", steps: "Tap Send", ask: async (q) => (asked.push(q), false) })).status).toBe("needs")
  expect(asked).toEqual(["This step publishes, sends, pays or deletes: Tap Send. Do it?"])
  expect(refused.did).toEqual([])
  // Asked as a final step, and told yes.
  const agreed = phone(true)
  const finals: (boolean | undefined)[] = []
  await run({ actor: sending() }, agreed.device, { goal: "g", steps: "Tap Send", ask: async (_, final) => (finals.push(final), true), maxSteps: 1 })
  expect(finals).toEqual([true])
  expect(agreed.did).toEqual(["tap 270 585"])
  // Not asked: a send in "auto", the default, or anything in "always".
  for (const o of [{ goal: "g", mode: "auto" }, { goal: "g", mode: "always" }] as const) {
    const free = phone(true)
    await run({ actor: sending() }, free.device, { ...o, steps: "Tap Send", maxSteps: 1 })
    expect(free.did).toEqual(["tap 270 585"])
  }
})

test("a step that spends money, sends, posts or deletes is a final step, unless it only opens or views a place", () => {
  expect(["Tap Send", "点击确认", "Tap OK to have it deleted", "Tap Buy", "点击转账", "Tap Top-Up", "Send 20 CAD to Sam", "给小王发一封电子邮件", "Empty Trash", "打开微信发送消息给小王", "Open Purchase History"].filter((step) => !isFinalStep(step))).toEqual([])
  expect(["Tap WLAN", "打开支付宝", "Open Settings", "Open Order history", "打开我的订阅", "Go to checkout", "Set an alarm for 7 AM"].filter(isFinalStep)).toEqual([])
  // "Empty" naming where to tap, as a plan on our test phone wrote it to close a menu: no final step; emptying still is.
  expect(["Tap the empty area above the keypad to dismiss the AssistiveTouch menu", "Tap an empty space to close the popup"].filter(isFinalStep)).toEqual([])
  expect(["Scroll down a little so General is clear of the Search bar", "Scroll until the row is clear"].filter(isFinalStep)).toEqual([])
  expect(["Empty the trash", "Tap Empty", "Empty Recently Deleted"].filter((step) => !isFinalStep(step))).toEqual([])
})

test("adding to the cart or to favourites is no final step; checking out, paying, sending or deleting still is", () => {
  const goal = "在淘宝把助焊膏加入购物车，只加购不要付款"
  const asked = (step: string) => finalQuestion(goal, "auto", step, step) !== ""
  // The price, the spec sheet's 确认, and what not to tap, all in the step.
  expect(["点击「加入购物车」", "Tap 'Add to Cart'", "点击底部的加入购物车，不要立即购买", "点击「确认」加入购物车", "点击加入购物车（¥12.80）", "点击收藏"].filter(asked)).toEqual([])
  expect(["点击立即购买", "点击结算", "点击提交订单", "加入购物车后去结算", "收藏后删除", "Add to cart and checkout", "Tap Buy Now"].filter((step) => !asked(step))).toEqual([])
})

test("clearing what is typed in a field is no final step; clearing a history or a list still is", () => {
  expect(['点搜索框右侧的清除按钮"×"', "Tap the clear button in the search field", "Tap the clear button on the right of the search field", "Clear the text field", "清空搜索框", "tap the clear (x) button in the address bar", "清空地址栏"].filter(isFinalStep)).toEqual([])
  expect(["Clear search history", "Tap the clear button on the right of the search field and clear history", "Clear History", "清除缓存", "点击清除按钮清除聊天记录", "Clear the search field and delete the note", "Tap Clear", "Clear all entries in the log"].filter((step) => !isFinalStep(step))).toEqual([])
  expect(isFinalStep("Tap the clear button next to the search field")).toBe(false)
  expect(isFinalStep('Tap the clear button next to "Battery" in the search field')).toBe(false)
  expect(isFinalStep('Tap the clear button next to "History" in the search field')).toBe(true)
  expect(isFinalStep('Tap the clear button next to "keyboard" in the search field and delete the note')).toBe(true)
  expect(isFinalStep("Tap the clear button next to the search field and clear history")).toBe(true)
  // A field's clear button with its sign in brackets, and a calculator's entry, as plans on our test phones wrote them.
  expect(["Tap the clear (x) button in the search field", "Tap clear if there is any previous entry", 'Tap "AC" to clear the calculator', "Tap AC or C if needed to clear", "点 C 清除输入"].filter(isFinalStep)).toEqual([])
})

test("only submitting a search can skip confirmation", () => {
  expect(
    [
      "Tap search or press Return to submit",
      "Submit the search",
      "Submit search",
      "Tap the search button to submit the query",
      "Tap the search key or press Enter to submit it.",
      "Submit the query and view the results",
      "Tap search or press Return to submit [risk: none]",
      "提交搜索",
      "确认搜索",
    ].filter(isFinalStep),
  ).toEqual([])
  expect(
    [
      "Tap Submit",
      "Submit the order",
      "Submit payment",
      "Submit the form",
      "Press Return to submit",
      "Search for the order and submit payment",
      "Submit the search and delete the first result",
      "Tap Search and submit the form",
      "Search the shop then tap Place order to submit",
      "Search for the order then tap Buy now to submit",
      "Search for Alice and tap Transfer to submit",
      "Search the cart and tap Checkout to submit",
      "Search query field: tap Empty Trash to submit",
      "query the order then confirm to submit",
      "Submit search results to the form",
      "Submit the query to the support team",
      "Submit the search feedback form",
      "Submit the search request for a refund",
      "Tap Search to submit the form",
      "提交查询申请",
      "点击提交",
      "点击确认",
    ].filter((step) => !isFinalStep(step)),
  ).toEqual([])
})

/**
 * A run of one final step, `step`: the questions asked, and the taps made. The person's own step, or with `tag` a
 * planner's, which ends the line with that tag ("" for none).
 */
async function finalStep(goal: string, step: string, mode: "ask" | "auto", tag?: string) {
  const actor: Actor = { id: "a", act: async () => answer({ step_text: step, point: { x: 270, y: 585 }, present_prob: 0.9 }), locate: nowhere }
  const planner: Planner | undefined = tag === undefined ? undefined : { id: "p", plan: async () => `1. ${step}${tag}` }
  const { device, did } = phone(true)
  const questions: string[] = []
  await run({ actor, planner }, device, { goal, ...(planner ? {} : { steps: step }), mode, maxSteps: 1, ask: async (q) => (questions.push(q), false) })
  return { asked: questions.length, taps: did.length }
}
const ASKED = { asked: 1, taps: 0 }
const DONE = { asked: 0, taps: 1 }

// "auto", the default, stops only for paying or ordering, and a delete the goal does not ask for: a send, a post or a
// form's confirm is done, unless the goal says not to send.
test("in auto mode only paying, ordering and an unasked delete stop", async () => {
  for (const [goal, step] of [["查看购买记录", "确认付款"], ["Buy a coffee", "Tap Pay"], ["给妈妈转账100元", "确认转账"], ["在淘宝买充电宝", "点击提交订单"], ["打开备忘录", "Tap Delete"], ["Tidy my notes, don't delete any", "Tap Delete"]])
    expect([goal, await finalStep(goal!, step!, "auto")]).toEqual([goal, ASKED])
  for (const [goal, step] of [["打开微信", "点击发送"], ["发送消息给小王", "点击发送"], ["Delete the old note", "Tap Delete"], ["填写表单", "点击提交"], ["Post my photo", "Tap Post"], ["在淘宝搜索充电宝", "选择规格 2A（¥39）"]])
    expect([goal, await finalStep(goal!, step!, "auto")]).toEqual([goal, DONE])
  expect(await finalStep("Review the draft, do not send it", "点击发送", "auto")).toEqual(ASKED)
  // The planner's tag adds a stop for paying or an unasked delete, not for a send.
  expect(await finalStep("Delete the old note", "Tap Delete", "auto", " [risk: delete, not asked]")).toEqual(ASKED)
  expect((await finalStep("打开微信", "点击发送", "auto", " [risk: send, not asked]")).asked).toBe(0)
})

test("a planner's tags are taken off its plan: the actor and the person see the steps alone", async () => {
  let plan = ""
  const actor: Actor = { id: "a", act: async (input) => ((plan = input.plan), answer({ op: "DONE", step: "done" })), locate: nowhere }
  const planner: Planner = { id: "p", plan: async () => '1. Open "Notes" [risk: none]\n2. Tap Delete [risk: delete, not asked]\n3. Tap Done [risk: what]' }
  const result = await run({ actor, planner }, phone(true).device, { goal: "g" })
  expect([plan, result.plan]).toEqual(Array(2).fill('1. Open "Notes"\n2. Tap Delete\n3. Tap Done [risk: what]'))
})

test("a run that only waits is stuck, and says so", async () => {
  const actor: Actor = { id: "a", act: async () => answer({ op: "WAIT", step_text: "Tap OK" }), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const { device, did } = phone()
  const result = await run({ actor }, device, { goal: "g", steps: "Tap OK" })
  expect(result).toMatchObject({ status: "needs", text: expect.stringContaining("stuck") })
  expect(result.steps.length).toBe(5)
  expect(did).toEqual([])
  // Waiting while the screen goes on changing is not being stuck.
  let frames = 0
  const loading: Device = { ...device, frame: async () => png(540, 1170, (_, y) => (y > 100 && y < 140 + 40 * frames ? 255 : 0)) }
  const patient: Actor = { ...actor, act: async () => (frames++ < 6 ? answer({ op: "WAIT", step_text: "Tap OK" }) : answer({ op: "DONE", step: "done" })) }
  expect((await run({ actor: patient }, loading, { goal: "g", steps: "Tap OK" })).status).toBe("done")
})

const nowhere = async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 })

test("a message sent while it runs is taken up before the next step: the plan is written again, and planner and actor get it with the goal", async () => {
  const goals: string[] = []
  const planned: string[] = []
  const planner: Planner = {
    id: "p",
    plan: async ({ goal, ask }) => (planned.push(`${ask.kind}: ${goal}`), goal.includes("second") ? "1. Tap the second result" : "1. Tap the first result\n2. Tap Share"),
  }
  let n = 0
  let waiting: string[] = []
  const actor: Actor = {
    id: "a",
    act: async ({ goal, plan }) => {
      goals.push(goal)
      // sent while the first step is in flight
      if (++n === 1) waiting.push("not that one, the second result")
      return n < 3 ? answer({ step_text: plan.split("\n")[0]!.slice(3), point: { x: 100, y: 100 * n }, present_prob: 0.9 }) : answer({ op: "DONE", step: "done" })
    },
    locate: nowhere,
  }
  const { device, did } = phone(true)
  const events: RunEvent[] = []
  const result = await run({ actor, planner }, device, { goal: "show a result", messages: () => waiting.splice(0), onEvent: (e) => events.push(e) })
  expect(result.status).toBe("done")
  // the step in flight finished on the old plan; the next one is from the new plan
  expect(result.steps.map((s) => s.text)).toEqual(["Tap the first result", "Tap the second result", undefined])
  expect(did.length).toBe(2)
  expect(events.map((e) => (e.type === "plan" ? `plan ${e.why ?? ""}` : e.type))).toEqual(["planning", "plan ", "step", "message", "planning", "plan replanned for your message", "step", "step", "end"])
  expect(planned[0]).toBe("plan: show a result")
  expect(planned[1]).toStartWith("replan: show a result\n")
  expect(planned[1]).toEndWith("- not that one, the second result")
  expect(goals[0]).toBe("show a result")
  expect(goals[1]).toEndWith("- not that one, the second result")
  // the record keeps the goal as it was given, and what was sent
  expect(result.goal).toBe("show a result")
  expect(result.messages).toEqual(["not that one, the second result"])
})

/** A phone whose Spotlight never comes up: opening an app fails as the iPhone says it does. */
function noSpotlight() {
  const { device, did } = phone()
  const open = async () => {
    throw coded(new InputError("Spotlight did not come up"), "spotlight_failed", "iphone.open", { retries: 2 })
  }
  return { device: { ...device, open }, did }
}

test("a tap whose page opens a moment late is read as soon as the screen changes, not after a fixed beat", async () => {
  const { device } = phone(false)
  let opened = false
  device.frame = async () => png(540, 1170, (_, y) => (opened && y > 300 ? 255 : 0))
  device.settle = async () => "still"
  device.change = async () => {
    await Bun.sleep(50)
    opened = true
    return true
  }
  const script = [answer({ step_text: "Tap Wallpaper", point: { x: 270, y: 585 }, present_prob: 0.9 }), answer({ op: "DONE", step: "done" })]
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  let stats: RunStats | undefined
  const started = Date.now()
  await runTask({ actor }, device, { goal: "g", steps: "Tap Wallpaper", onStats: (s) => (stats = s) })
  expect(Date.now() - started).toBeLessThan(600)
  expect(stats?.taps_unchanged).toBe(0)
})

test("a step the phone could not do ends the task with the phone's own code, place and retries, and is not a step done", async () => {
  const actor: Actor = { id: "a", act: async () => answer({ op: "OPEN", step_text: "打开设置" }), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  let stats: RunStats | undefined
  const result = await run({ actor }, noSpotlight().device, { goal: "g", onStats: (s) => (stats = s) })
  expect(result.status).toBe("needs")
  expect(stats).toMatchObject({
    failure_code: "spotlight_failed", failure_stage: "iphone.open", error_class: "InputError", call_retries: 2,
    failed_step: 1, failed_action: "open", steps_done: 0, actions: 0, opens: 0, by_person: 0,
  })
})

// On the real phone (2026-12-03) a message sent while the last step was decided was dropped: the run ended done and
// the server said "the run ended before it took up your message".
test("a message that comes while the last step is decided is taken up before the run ends as done", async () => {
  let waiting: string[] = []
  const goals: string[] = []
  const actor: Actor = {
    id: "a",
    act: async ({ goal }) => {
      goals.push(goal)
      if (goals.length === 1) return answer({ step_text: "Tap A", point: { x: 100, y: 100 }, present_prob: 0.9 })
      // sent while the model decides that the task is done
      if (goals.length === 2) waiting.push("now tap B too")
      return goal.includes("tap B") && goals.length === 3 ? answer({ step_text: "Tap B", point: { x: 300, y: 300 }, present_prob: 0.9 }) : answer({ op: "DONE", step: "done" })
    },
    locate: nowhere,
  }
  const { device, did } = phone(true, "iphone")
  const result = await run({ actor }, device, { goal: "g", steps: "Tap A", messages: () => waiting.splice(0) })
  expect(result.status).toBe("done")
  expect(result.messages).toEqual(["now tap B too"])
  expect(waiting).toEqual([])
  expect(did).toEqual(["tap 100 100", "tap 300 300"])
})

// On the real phone a message sent at the very start was not in the first plan: it came while the plan was written,
// and was taken up only after step 1 had been done on the old plan.
test("a message that comes while the first plan is written is planned with before anything is done", async () => {
  let waiting: string[] = []
  const asked: string[] = []
  const planner: Planner = {
    id: "p",
    sees: true,
    plan: async ({ goal, ask }) => {
      asked.push(ask.kind)
      if (asked.length === 1) waiting.push("the second result instead")
      return ask.kind === "check" ? "DONE" : goal.includes("second") ? "1. Tap the second result" : "1. Tap the first result"
    },
  }
  const plans: string[] = []
  const actor: Actor = {
    id: "a",
    act: async ({ plan }) => (plans.push(plan) === 1 ? answer({ step_text: "Tap", point: { x: 100, y: 200 }, present_prob: 0.9 }) : answer({ op: "DONE", step: "done" })),
    locate: nowhere,
  }
  const result = await run({ actor, planner }, phone(true, "iphone").device, { goal: "open a result", messages: () => waiting.splice(0) })
  expect(result.status).toBe("done")
  expect(asked.slice(0, 2)).toEqual(["plan", "replan"])
  expect(plans[0]).toBe("1. Tap the second result")
})

const display = (text: string) => ({ text, left: 0.6, top: 0.19, right: 0.92, bottom: 0.28 })

test("landscape Calculator reads the result above the scientific keys and rejects ambiguity", () => {
  const value = { ...display("579"), top: 19 / 334, bottom: 57 / 334 }
  const keys = [display("%"), { ...display("9"), top: 0.37, bottom: 0.45 }]
  expect(calculatorDisplay([value, ...keys], true)).toBe(579)
  expect(calculatorDisplay(keys, true)).toBeUndefined()
  expect(calculatorDisplay([value, { ...value, text: "123" }], true)).toBeUndefined()
  expect(calculatorDisplay([value])).toBeUndefined()
})

test("iPhone Calculator checks the display even when the planner gives the correct answer", async () => {
  for (const [goal, shown, expected] of [
    ["In Calculator, compute 123 + 456 and show the result.", "879", "579"],
    ["123+456", "", "579"],
    ["789-12", "777", "777"],
    ["用计算器计算 45×6", "270", "270"],
  ] as const) {
    const { device } = phone(true, "iphone")
    device.texts = async () => [
      { ...display(expected), top: 0.6, bottom: 0.67 },
      { ...display(expected), top: 0.12, bottom: 0.15 },
      ...(shown ? [display(shown)] : []),
    ]
    const actor: Actor = { id: "a", act: async () => answer({ op: "DONE", step: "done" }), locate: nowhere }
    const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => ask.kind === "check" ? "DONE: " + expected : "1. Tap =" }
    const result = await run({ actor, planner }, device, { goal, maxSteps: 2 })
    expect(result.calls?.check).toBe(1)
    expect(result.status).toBe(shown === expected ? "done" : "needs")
    if (shown !== expected) expect(result.steps.at(-1)?.op).toBe("CHECK")
  }
})

const WHY_NOT_DONE = "the planner says the screen does not show the goal done, and Manina finds nothing more to do"

// On the real phone the Calculator showed 1×34=34 for 12×34 and the run said done; the planner, which sees the
// screen, is asked before a run ends as done, and its plan for what is left is followed.
test("before it ends as done the planner checks the screen, and a plan for what is left is followed", async () => {
  const asked: string[] = []
  let checks = 0
  const planner: Planner = {
    id: "p",
    sees: true,
    plan: async ({ ask }) => (asked.push(ask.kind), ask.kind !== "check" ? '1. 点"1"\n2. 点"2"' : checks++ === 0 ? '1. 点"AC"\n2. 点"1"\n3. 点"2"' : "1. DONE"),
  }
  let n = 0
  const histories: string[] = []
  const actor: Actor = {
    id: "a",
    act: async ({ history }) => (histories.push(history), ++n === 1 || n === 3 ? answer({ op: "DONE", step: "done" }) : answer({ step_text: '点"AC"', point: { x: 100, y: 100 * n }, present_prob: 0.9 })),
    locate: nowhere,
  }
  const { device, did } = phone(true, "iphone")
  let stats: RunStats | undefined
  const events: RunEvent[] = []
  const result = await run({ actor, planner }, device, { goal: "g", onStats: (s) => (stats = s), onEvent: (e) => events.push(e) })
  expect(result.status).toBe("done")
  expect(did).toEqual(["tap 100 200"])
  expect(asked).toEqual(["plan", "check", "check"])
  expect(events.some((e) => e.type === "plan" && e.why === "the screen does not show the goal done yet")).toBe(true)
  expect(stats).toMatchObject({ done_checks: 2, not_done: 1, replans: 1 })
  // The actor's history starts over with the plan for what is left: the actions that led it to say done would again.
  // That plan is three keys, done one line at a time, each from an empty history.
  expect(histories).toEqual(["", "", ""])
  // The actor says done again with nothing done since: not taken for done. Unattended, one new plan, then "needs".
  const insisting: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind), "1. Tap A") }
  asked.length = 0
  const done: Actor = { id: "a", act: async () => answer({ op: "DONE", step: "done" }), locate: nowhere }
  const disputed = await run({ actor: done, planner: insisting }, phone(true, "iphone").device, { goal: "g", onStats: (s) => (stats = s) })
  expect(disputed).toMatchObject({ status: "needs", text: WHY_NOT_DONE })
  expect(stats).toMatchObject({ failure_code: "not_done", done_checks: 1, not_done: 1 })
  expect(asked).toEqual(["plan", "check", "replan"])
  // Attended, the person is asked.
  const questions: string[] = []
  await run({ actor: done, planner: insisting }, phone(true, "iphone").device, { goal: "g", ask: async (q) => (questions.push(q), false) })
  expect(questions).toEqual([`Needs you: ${WHY_NOT_DONE}. Do it on the phone, then continue?`])
})

// On our test 13 Pro: written on the Home Screen, the plan for Calendar was "Open Calendar" alone, and the planner was
// asked again as soon as Calendar was open. The app is opened first; the one plan is written from its screen.
test("a goal that begins by opening an app: the actor opens it, and the planner writes the first plan from the app's screen", async () => {
  const { device, did } = phone(true, "iphone")
  const shown: string[] = []
  const actor: Actor = { id: "a", act: async ({ plan }) => (shown.push(plan), plan.includes("Open") ? answer({ op: "OPEN", step: "step 1", step_text: "Open Calendar", value: "Calendar" }) : answer({ step: "step 1", step_text: "Tap 20", point: { x: 100, y: 800 }, present_prob: 0.9 })), locate: nowhere }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plansSeeing: true, plan: async ({ ask }) => (asked.push(ask.kind + (ask.why ? " " + ask.why : "")), ask.kind === "check" ? "DONE: No events" : '1. Tap "20"') }
  const result = await run({ actor, planner }, device, { goal: "Open Calendar, go to January 20, 2027, and tell me what is scheduled that day.", maxSteps: 10 })
  expect(result.status).toBe("done")
  // Home, the open the actor chose with no plan asked for, then one plan from Calendar's screen.
  expect(asked.filter((a) => a === "plan")).toHaveLength(1)
  expect(shown.slice(0, 2)).toEqual(["1. Open Calendar", '1. Tap "20"'])
  expect(did.slice(0, 2)).toEqual(["home", "open Calendar"])
})

// With 相册 just opened on an Android phone, the planner wrote "1. 打开 Photos" without looking at the screen;
// Photos was not found on the phone and the run ended as needs. The screen is checked instead, and the run is done.
test("a first plan that only opens the app just opened is checked against the screen, not opened again", async () => {
  const { device, did } = phone(true)
  const actor: Actor = { id: "a", act: async ({ plan }) => answer({ op: "OPEN", step: "step 1", step_text: plan.replace(/^1\. /, "") }), locate: nowhere }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plansSeeing: true, plan: async ({ ask }) => (asked.push(ask.kind + (ask.why ? " " + ask.why : "")), ask.kind === "check" ? "DONE" : "1. 打开 Photos") }
  const result = await run({ actor, planner }, device, { goal: "打开相册", maxSteps: 10 })
  expect(result.status).toBe("done")
  expect(did).toEqual(["home", "open 相册"])
  expect(asked).toEqual(["plan", "check reopen"])
})

// On our test 13 Pro, the person's steps "Open Photos, Tap the most recent photo": Photos was opened 40 times over
// the photo it showed, until the step limit.
test("with the person's own steps, an app asked for again just after it was opened is checked once, then handed back", async () => {
  const { device, did } = phone(true, "iphone")
  const actor: Actor = { id: "a", locate: nowhere, act: async () => answer({ op: "OPEN", step: "step 1", step_text: "Open Photos", value: "Photos" }) }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind + (ask.why ? " " + ask.why : "")), "1. Tap the most recent photo") }
  const result = await run({ actor, planner }, device, { goal: "Open the latest photo in Photos", steps: "Open Photos\nTap the most recent photo", maxSteps: 40 })
  expect(result.status).toBe("needs")
  expect(did.filter((d) => d === "open Photos")).toHaveLength(1)
  // Checked once: with "Open Photos" done, the actor is shown only the line after it.
  expect(asked).toHaveLength(1)
})

test("a check that keeps asking for the app in front cannot send the phone back through the launcher", async () => {
  const { device, did } = phone(true, "iphone")
  const actor: Actor = { id: "a", locate: nowhere, act: async () => answer({ op: "OPEN", step_text: "Open Calendar" }) }
  const planner: Planner = { id: "p", sees: true, plansSeeing: true, plan: async () => "1. Open Calendar" }
  const result = await run({ actor, planner }, device, { goal: "Open Calendar and view the next event", maxSteps: 10 })
  expect(did).toEqual(["home", "open Calendar"])
  expect(result.status).toBe("needs")
})

// On our test 13 Pro the first ask of the actor took 0.75 s, and the search for the app waited for it.
test("the goal's app is searched for while the actor is asked, opened only when the step opens it, and closed when it does not", async () => {
  const held = (first: object) => {
    const { device, did } = phone(true, "iphone")
    device.opensHeld = true
    device.open = async (app, _signal, _next, held) => {
      did.push("search " + app)
      const to = await held
      did.push(to === false ? "closed " + app : "open " + app)
    }
    let asks = 0
    const actor: Actor = { id: "a", locate: nowhere, act: async () => (did.push("asked"), asks++ === 0 ? answer(first) : answer({ op: "DONE", step: "done" })) }
    const planner: Planner = { id: "p", sees: true, plansSeeing: true, plan: async () => "1. DONE" }
    return run({ actor, planner }, device, { goal: "Open Calculator", maxSteps: 5 }).then(() => did)
  }
  expect((await held({ op: "OPEN", step_text: "Open Calculator" })).slice(0, 4)).toEqual(["home", "search Calculator", "asked", "open Calculator"])
  expect((await held({ op: "HOME", step_text: "Press Home" })).slice(0, 5)).toEqual(["home", "search Calculator", "asked", "closed Calculator", "home"])
})

test("when the actor keeps pressing Home, the planner can give a way on from that screen", async () => {
  const { device, did } = phone(true, "iphone")
  const actor: Actor = { id: "a", locate: nowhere, act: async ({ plan }) => plan.includes("Calendar")
    ? answer({ op: "OPEN", step_text: "Open Calendar" })
    : answer({ op: "HOME", step_text: "Press Home" }) }
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => ask.kind === "check"
    ? did.includes("open Calendar") ? "DONE" : "1. Open Calendar"
    : "1. Press Home" }
  const result = await run({ actor, planner }, device, { goal: "Show my schedule", maxSteps: 10 })
  expect(did).toEqual(["home", "home", "open Calendar"])
  expect(result.status).toBe("done")
})

// On our test Android phone, an app not on the phone was opened, planned again and opened again for six steps.
test("an app the phone says it does not have ends the run at once, with nothing planned again", async () => {
  const { device } = phone(true)
  device.open = async (app) => { throw coded(new Error(`${app} is not on the phone`), "app_not_found", "android.adb") }
  const actor: Actor = { id: "a", act: async () => answer({ op: "OPEN", step: "step 1", step_text: "Open Play Store" }), locate: nowhere }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plansSeeing: true, plan: async ({ ask }) => (asked.push(ask.kind), "1. Open Play Store") }
  const result = await run({ actor, planner }, device, { goal: "Open Play Store", maxSteps: 10 })
  expect([result.status, result.steps.length, asked]).toEqual(["needs", 1, []])
  expect(result.text).toContain("Play Store is not on the phone")
})

// On the real phone a Maps search was "done" at the first look, on the results the run before had left.
test("a goal that begins by opening an app starts from the Home Screen, unless the person wrote the steps", async () => {
  const first: string[][] = []
  const actor: Actor = { id: "a", act: async () => answer({ op: "DONE", step: "done" }), locate: nowhere }
  for (const [goal, steps] of [["打开地图，搜索附近的咖啡店", undefined], ["Open Settings and go to Wi-Fi", undefined], ["Open About phone", undefined], ["打开地图，搜索咖啡店", "点搜索框"], ["打开Safari，访问 en.wikipedia.org", undefined], ["Open Settings and show Bluetooth. Do not go to the Home Screen.", undefined], ["打开设置，不要回到主屏幕", undefined]] as const) {
    const { device, did } = phone(true, "iphone")
    let stats: RunStats | undefined
    await run({ actor }, device, { goal, steps, onStats: (s) => (stats = s) })
    first.push([...did, `homes ${stats!.homes}`])
  }
  expect(first).toEqual([["home", "homes 1"], ["home", "homes 1"], ["homes 0"], ["homes 0"], ["home", "homes 1"], ["homes 0"], ["homes 0"]])
  // Nor does the actor's Home get pressed there: the planner writes another way.
  const homing: Actor = { id: "a", act: async () => answer({ op: "HOME", step: "step 1" }), locate: nowhere }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind), "1. Tap Bluetooth") }
  const { device, did } = phone(true, "iphone")
  await run({ actor: homing, planner }, device, { goal: "Open Bluetooth in Settings without going to the Home Screen", maxSteps: 3 })
  expect([did.filter((d) => d === "home"), asked.includes("replan")]).toEqual([[], true])
})

test.each(["failed", "cancelled", "pre-cancelled"])("no further actions after a %s Home read", async (mode) => {
  const { device, did } = phone(false, "iphone")
  device.frame = async () => png(54, 117)
  const stop = new AbortController()
  if (mode === "pre-cancelled") stop.abort()
  const error = coded(new Error("could not read the picture"), "ocr_failed", "iphone.ocr")
  device.home = async () => {
    did.push("home")
    if (mode === "cancelled") stop.abort()
    throw error
  }
  device.calibrate = async () => void did.push("calibrate")
  const actor: Actor = {
    id: "a",
    warm: () => void did.push("warm"),
    act: async () => answer({ op: "OPEN", step_text: "Open Clock" }),
    locate: nowhere,
  }
  const planner: Planner = { id: "p", sees: true, plan: async () => "1. Open Clock" }
  const errors: unknown[] = []
  let stats: RunStats | undefined
  const result = await run({ actor, planner }, device, {
    goal: "Open Clock", maxSteps: 1, signal: stop.signal, onError: (e) => errors.push(e), onStats: (s) => (stats = s),
  })
  expect(did).toEqual(mode === "pre-cancelled" ? [] : ["warm", "home"])
  expect([result.calls?.act, result.calls?.plan, result.steps.length]).toEqual([0, 0, 0])
  expect(result.status).toBe(mode === "failed" ? "error" : "stopped")
  expect(errors).toHaveLength(mode === "failed" ? 1 : 0)
  if (mode === "failed") {
    expect(errors[0]).toBe(error)
    expect(stats).toMatchObject({ failure_code: "ocr_failed", failure_stage: "iphone.ocr" })
  }
})

test("a planned route to Battery opens Settings for that row even if the plan first suggests scrolling", async () => {
  const { device, did } = phone(true, "iphone")
  const planner: Planner = { id: "p", plan: async () => "1. 打开设置\n2. 向上滑\n3. 点电池" }
  const actor: Actor = { id: "a", act: async () => answer({ op: "OPEN", step_text: "打开 Settings" }), locate: nowhere }
  device.open = async (_, __, next) => { did.push(next ?? "no destination") }
  await run({ actor, planner }, device, { goal: "打开设置，进入电池", maxSteps: 1 })
  expect(did).toEqual(["home", "进入电池"])
})

// On the real phone, to go back from Settings › General the actor was lost (confidence about 0.0005) step after step
// on a screen that never changed, until the run gave up as stuck without going back the way the phone goes back.
test("guessing again on a screen that stays the same goes back the phone's own way when the step goes back", async () => {
  const { device, did } = phone(false, "iphone")
  let screen = 0
  const back: Device = { ...device, back: async () => (did.push("back"), screen++, undefined), frame: async () => png(540, 1170, (_, y) => (y < 100 + 200 * screen ? 255 : 0)) }
  let n = 0
  const actor: Actor = {
    id: "a",
    act: async () => (screen === 0 ? (n++, answer({ step: "other", step_text: "Something the plan does not cover.", point: { x: 500, y: 300 }, present_prob: 0.9, confidence: 0.0005 })) : answer({ op: "DONE", step: "done" })),
    locate: nowhere,
  }
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (ask.kind === "check" ? "DONE" : '1. 点左上角"<"返回按钮\n2. 点"电池"') }
  let stats: RunStats | undefined
  const events: RunEvent[] = []
  const result = await run({ actor, planner }, back, { goal: "回到设置，进入电池", onStats: (s) => (stats = s), onEvent: (e) => events.push(e) })
  expect(result.status).toBe("done")
  expect(did).toEqual(["back"])
  expect(n).toBe(2)
  expect(events.some((e) => e.type === "note" && e.text === "Manina is guessing on this screen: going back the phone's own way")).toBe(true)
  expect(stats).toMatchObject({ backs: 1, stalls: 1, taps: 0 })
})

// On a real Android phone, 我的设备 with the version below the fold: the planner wrote "swipe up" at each look, the
// actor chose that swipe at 0.0001 each time, and the run was handed back as stuck without one swipe made.
test("a swipe the planner asks for on this very screen is made, though the actor is unsure of it", async () => {
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plansSeeing: true, plan: async ({ ask }) => (asked.push(ask.kind + (ask.why ? " " + ask.why : "")), ask.kind === "check" ? "DONE" : '1. 向上滑动屏幕\n2. 点"全部参数"') }
  let n = 0
  const actor: Actor = { id: "a", act: async () => (++n === 1 ? answer({ op: "SWIPE_UP", op_prob: 0.3, step_text: "向上滑动屏幕", confidence: 0.0001 }) : answer({ op: "DONE", step: "done" })), locate: nowhere }
  const { device, did } = phone(true)
  const result = await run({ actor, planner }, device, { goal: "g" })
  expect(result.status).toBe("done")
  expect(did).toEqual(["swipe up"])
  expect(asked).toEqual(["plan", "check done"])
})

// On our test phone: "Press Home" answered with taps at three places in a row.
test("a step that says to go Home, answered with a tap, presses Home", async () => {
  const planner: Planner = { id: "p", sees: true, plansSeeing: true, plan: async ({ ask }) => (ask.kind === "check" ? "DONE" : "1. Press Home") }
  let n = 0
  const actor: Actor = { id: "a", act: async () => (++n === 1 ? answer({ step_text: "Press Home", point: { x: 130, y: 87 }, present_prob: 0.9, confidence: 0.9 }) : answer({ op: "DONE", step: "done" })), locate: nowhere }
  const { device, did } = phone(true)
  expect((await run({ actor, planner }, device, { goal: "g" })).status).toBe("done")
  expect(did).toEqual(["home"])
})

// On our test 13 Pro: "Swipe right on the Home Screen" answered SWIPE_LEFT, and the run went back and forth.
test("a swipe the other way than the plan's line says is made the line's way", async () => {
  const planner: Planner = { id: "p", sees: true, plansSeeing: true, plan: async ({ ask }) => (ask.kind === "check" ? "DONE" : "1. Swipe right on the Home Screen") }
  let n = 0
  const actor: Actor = { id: "a", act: async () => (++n === 1 ? answer({ op: "SWIPE_LEFT", op_prob: 0.3, step_text: "Swipe right on the Home Screen", confidence: 0.0001 }) : answer({ op: "DONE", step: "done" })), locate: nowhere }
  const { device, did } = phone(true)
  const result = await run({ actor, planner }, device, { goal: "g" })
  expect(result.status).toBe("done")
  expect(did).toEqual(["swipe right"])
})

test("a third tap where two taps changed nothing is not made: the run plans again, then asks the person", async () => {
  const tapper = (): Actor => ({ id: "a", act: async () => answer({ step_text: "Tap the toggle", point: { x: 270, y: 585 }, present_prob: 0.9, confidence: 0.9 }), locate: nowhere })
  // Attended, with the person's own steps: two taps, then the person is asked.
  const asked: string[] = []
  const alone = phone(false, "iphone")
  let stats: RunStats | undefined
  const result = await run({ actor: tapper() }, alone.device, { goal: "g", steps: "Tap the toggle", maxSteps: 20, ask: async (q) => (asked.push(q), false), onStats: (s) => (stats = s) })
  expect(alone.did).toEqual(["tap 270 585", "tap 270 585"])
  expect(asked).toEqual(["Needs you: Manina keeps trying the same thing here and the screen does not change. Do it on the phone, then continue?"])
  expect(result.status).toBe("needs")
  expect(stats).toMatchObject({ failure_code: "stuck", stalls: 1 })
  // Unattended, with a planner: a new plan once, and stuck when the new plan leads to the same place.
  let replans = 0
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (ask.kind === "replan" && replans++, "1. Tap the toggle") }
  const planned = phone(false, "iphone")
  const again = await run({ actor: tapper(), planner }, planned.device, { goal: "g", maxSteps: 20, mode: "always", onStats: (s) => (stats = s) })
  expect(again.status).toBe("needs")
  expect(stats!.failure_code).toBe("stuck")
  expect(stats!.taps).toBe(2)
  expect(replans).toBe(1)
})

// On the real phone, "open Settings, go into General, then back to the top of Settings": back at the top, the actor
// went into General again, and back, six times; each screen changed, so nothing else stopped it.
test("going back and forth between two screens: the planner checks the screen, and done is done", async () => {
  const { device, did } = phone(false, "iphone")
  let screen = 0
  const two: Device = { ...device, tap: async (x, y) => (did.push(`tap ${x} ${y}`), screen++, undefined), frame: async () => png(540, 1170, (_, y) => (y < 300 + 400 * (screen % 2) ? 255 : 0)) }
  const actor: Actor = {
    id: "a",
    act: async () => answer(screen % 2 === 0 ? { step: "step 1", step_text: '点"通用"', point: { x: 270, y: 500 }, present_prob: 0.9 } : { step: "step 2", step_text: '点左上角"设置"', point: { x: 40, y: 80 }, present_prob: 0.9 }),
    locate: nowhere,
  }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind + (ask.why ? " " + ask.why : "")), ask.kind === "check" ? "DONE" : '1. 点"通用"\n2. 点左上角"设置"\n3. 看设置的首页') }
  let stats: RunStats | undefined
  const events: RunEvent[] = []
  const result = await run({ actor, planner }, two, { goal: "进入通用，再返回设置", maxSteps: 20, onStats: (s) => (stats = s), onEvent: (e) => events.push(e) })
  expect(result.status).toBe("done")
  // A B A B A: on the fifth screen, the fourth tap is not made.
  expect(did).toHaveLength(4)
  expect(asked).toEqual(["plan", "check bouncing"])
  expect(events.some((e) => e.type === "note" && e.text === "it is going back and forth between two screens: checking the screen against the goal")).toBe(true)
  expect(stats).toMatchObject({ stalls: 1, done_checks: 1, not_done: 0 })
  // A plan for what is left is followed, with the actor's history started over; going back and forth on, the next
  // checks find it not done as well, and with none left the run is stuck.
  screen = 0
  did.length = 0
  asked.length = 0
  const histories: string[] = []
  const busy: Actor = { ...actor, act: async (input) => (histories.push(input.history), actor.act(input)) }
  const left: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind), '1. 点"通用"\n2. 点"关于本机"\n3. 点"版本"') }
  const stuck = await run({ actor: busy, planner: left }, two, { goal: "进入通用，再进入关于本机", maxSteps: 40, onStats: (s) => (stats = s) })
  expect(stuck.status).toBe("needs")
  expect(stats).toMatchObject({ failure_code: "stuck", stalls: 4, done_checks: 3, not_done: 3 })
  expect(asked).toEqual(["plan", "check", "check", "check"])
  expect(histories[5]).toBe("")
})

// On the real phone a stopwatch was started and stopped, the plan's last step, and then started and stopped again
// until max_steps.
test("the plan's last step done, going back to an earlier one leads to a check", async () => {
  const { device, did } = phone(true, "iphone")
  let n = 0
  const actor: Actor = { id: "a", act: async () => (n++, answer({ step: `step ${((n + 1) % 2) + 1}`, step_text: n % 2 ? "Start" : "Stop", point: { x: 270, y: 600 }, present_prob: 0.9 })), locate: nowhere }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind + (ask.why ? " " + ask.why : "")), ask.kind === "check" ? "DONE" : "1. Start\n2. Stop") }
  let stats: RunStats | undefined
  const result = await run({ actor, planner }, device, { goal: "start the stopwatch, then stop it", maxSteps: 10, onStats: (s) => (stats = s) })
  expect(result.status).toBe("done")
  // Start, Stop, and at the next Start the planner finds it done.
  expect(did).toHaveLength(2)
  expect(asked).toEqual(["plan", "check again"])
  expect(stats).toMatchObject({ done_checks: 1, not_done: 0 })
})


test("with no step limit, going round the plan with no check left ends the run as stuck", async () => {
  const { device, did } = phone(false, "iphone")
  let screen = 0
  // Each tap changes a box about 1% of the screen: another screen, not another page.
  const blink: Device = { ...device, tap: async (x, y) => (did.push(`tap ${x} ${y}`), screen++, undefined), frame: async () => png(540, 1170, (x, y) => (screen % 2 && x < 100 && y > 500 && y < 560 ? 255 : 0)) }
  let n = 0
  const actor: Actor = { id: "a", act: async () => (n++, n % 2 ? answer({ step: "step 1", step_text: "Start", point: { x: 270, y: 600 }, present_prob: 0.9 }) : answer({ step: "step 2", step_text: "Stop", point: { x: 270, y: 800 }, present_prob: 0.9 })), locate: nowhere }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind + (ask.why ? " " + ask.why : "")), "1. Start\n2. Stop") }
  const cancel = new AbortController()
  let steps = 0
  let stats: RunStats | undefined
  const result = await run({ actor, planner }, blink, {
    goal: "start the stopwatch, then stop it",
    maxSteps: 0,
    signal: cancel.signal,
    onStats: (s) => (stats = s),
    onEvent: (e) => e.type === "step" && ++steps >= 30 && cancel.abort(),
  })
  expect(result).toMatchObject({ status: "needs", text: "Manina keeps going round the plan, and the planner has no check left to say the goal is done" })
  expect(stats).toMatchObject({ failure_code: "stuck", done_checks: 3, not_done: 3, stalls: 1 })
  expect(asked).toEqual(["plan", "check again", "check again", "check again"])
  expect(did).toHaveLength(5)
  expect(steps).toBe(9)
})

// A paying customer's run ended in error on one 503 from the model (busy for a moment). The step now waits, takes a
// new screenshot and, if the screen is the same, asks the actor again; nothing else of the step is done again.
const tapAt = (x: number, y: number) => Response.json({ op: "TAP", op_prob: 0.95, step: "step 1", point: { x, y }, present_prob: 0.9 })
const finished = () => Response.json({ op: "DONE", op_prob: 0.95, step: "done" })
const busy = (after?: string | string[], status = 503) => () =>
  new Response("{}", { status, headers: new Headers([after ?? []].flat().map((value) => ["Retry-After", value] as [string, string])) })
/** A test clock: each wait moves it on by its length, plus `late` ms. */
function clock(late = 0) {
  let at = 0
  const waits: number[] = []
  const busy = { wait: async (ms: number) => void (waits.push(ms), (at += ms + late)), now: () => at, random: () => 0 }
  return { busy, waits, tick: (ms: number) => void (at += ms) }
}

/** The account's API for a run: plans (a check of the screen against the goal is answered DONE), and the actor's answers in turn, each from what it is sent; then 503. */
function account(acts: ((image: string) => Response)[], plans: (() => Response)[] = []) {
  const calls = { plan: 0, act: 0 }
  const images: string[] = []
  /** Each actor request's body, as it came. */
  const bodies: string[] = []
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      // A run opens its connection to the model first, with a GET of the front page.
      if (req.method === "GET") return new Response("")
      const text = await req.text()
      const body = JSON.parse(text) as { image: string; history?: string | null }
      if (new URL(req.url).pathname === "/api/playground/plan") return (calls.plan++, plans.shift()?.() ?? Response.json({ plan: [body.history?.includes("Check the screen against the goal") ? "DONE" : "Tap WLAN"] }))
      calls.act++
      images.push(body.image)
      bodies.push(text)
      return acts.shift()?.(body.image) ?? busy()()
    },
  })
  const brain = maninaBrain(new Client(Session.fake(`http://127.0.0.1:${api.port}`)))
  return { api, brain, calls, images, bodies }
}

/**
 * A phone whose screen is screen `screen.now` (0 or 1, two pages far apart), counting the pictures taken of it. Each
 * picture differs in the status bar (as its clock would), which the test for the same screen leaves out. `dots`
 * small squares (one thumbnail pixel each) differ from the page; `scale` 2 is the same screen at twice the size.
 */
function screens(source = "adb") {
  const { device, did } = phone(false, source)
  const screen = { now: 0, frames: 0, dots: 0, scale: 1 }
  const frame = async () => {
    const n = ++screen.frames
    const { now, dots, scale } = screen
    return png(540 * scale, 1170 * scale, (px, py) => {
      const [x, y] = [Math.floor(px / scale), Math.floor(py / scale)]
      if (y < 20) return x < n * 20 ? 255 : 0
      if (y >= 600 && y < 606 && x < dots * 6) return 255
      return (y < 585) === (now === 0) ? 255 : 0
    })
  }
  return { device: { ...device, frame } as Device, did, screen }
}

test("a busy model's step asks again about its own screenshot, and is one step: same steps, plan, events and step limit", () =>
  // The planner writes the plan here: the fake model writes none when asked.
  withoutModelPlans(async () => {
    const runOf = async (acts: ((image: string) => Response)[]) => {
      const { api, brain, calls, bodies } = account(acts)
      const { busy, waits } = clock()
      const events: RunEvent[] = []
      const asked: string[] = []
      const live: string[] = []
      const { device, did, screen } = screens()
      let stats: RunStats | undefined
      try {
        const result = await run({ actor: brain, planner: brain }, device, {
          goal: "g", maxSteps: 2, ask: async (q) => (asked.push(q), true), onEvent: (e) => events.push(e), onStats: (s) => (stats = s), onShot: (shot) => live.push(shot.base64), busy,
        })
        const steps = result.steps.map((s) => [s.n, s.op])
        return { status: result.status, steps, events: JSON.stringify(events), did, plans: calls.plan, acts: calls.act, waits, asked, frames: screen.frames, bodies, live, stats }
      } finally {
        api.stop(true)
      }
    }
    const plain = await runOf([() => tapAt(270, 100), finished])
    const busier = await runOf([busy("1"), busy("1"), () => tapAt(270, 100), busy(), finished])
    expect(plain).toMatchObject({ status: "done", steps: [[1, "TAP"], [2, "DONE"]], plans: 2, acts: 2, waits: [], asked: [], frames: 5, did: ["tap 270 100"] })
    const same = (r: typeof plain) => ({ ...r, acts: 0, waits: [], frames: 0, bodies: [], live: [], stats: undefined, events: JSON.parse(r.events).map((e: RunEvent) => e.type) })
    expect(same(busier)).toEqual(same(plain))
    // Two of the frames are the looks that the page holds still before the done check, one the look again after the
    // tap that left the screen as it was.
    expect(busier).toMatchObject({ acts: 5, waits: [1000, 1000, 1000], frames: 8 })
    // Each ask again is the same request, byte for byte, about the step's own screenshot.
    expect(new Set(busier.bodies.slice(0, 3)).size).toBe(1)
    expect(new Set(busier.bodies.slice(3)).size).toBe(1)
    // The screenshots taken to see whether the screen looks the same are published nowhere: the live picture is each
    // step's own, once; events hold no picture of them.
    expect(busier.live).toHaveLength(2)
    expect(busier.live).toEqual([JSON.parse(busier.bodies[0]!).image, JSON.parse(busier.bodies[3]!).image])
    for (const body of busier.bodies) expect(busier.events).not.toContain(JSON.parse(body).image.slice(0, 64))
    // Counted as one step each; the asks again are not steps, taps or replans.
    expect(busier.stats).toMatchObject({ steps: 2, taps: 1, replans: 0, steps_done: 2 })
  }))

/**
 * A fake mail screen on an iPhone: Subject (y 300) has the focus, Body (y 600) gets it when tapped; typing goes into
 * the field with the focus, and the screen shows what the fields hold.
 */
function mail() {
  const fields = { subject: "", body: "" }
  let focus: keyof typeof fields = "subject"
  const typed: string[] = []
  const { device } = phone(false, "iphone")
  const shown = () => fields.subject.length * 10 + fields.body.length + (focus === "body" ? 500 : 0)
  const screen: Device = {
    ...device,
    frame: async () => png(540, 1170, (x, y) => (y > 100 && y < 140 + (shown() % 1000) && x < 200 ? 255 : 0)),
    tap: async (_, y) => {
      if (y > 550 && y < 650) focus = "body"
      if (y > 250 && y < 350) focus = "subject"
    },
    type: async (text) => {
      typed.push(text)
      fields[focus] += text
    },
  }
  return { device: screen, fields, typed, focused: () => focus }
}

test("own steps: a step that is only text to type types exactly that, with no model writing it", async () => {
  const forms: [step: string, text: string][] = [
    ['type "tea"', "tea"],
    ["type: green tea", "green tea"],
    ['Type "say \\"hi\\""', 'say "hi"'],
    ["输入：你好", "你好"],
    ["输入: 今天", "今天"],
    ['输入"公园"', "公园"],
    ["输入「明天见」", "明天见"],
    ["1. type: Tom", "Tom"],
    ["type 你好", "你好"],
    ["Type green tea", "green tea"],
    ["输入 明天见", "明天见"],
  ]
  for (const [step, text] of forms) {
    const script = [answer({ op: "TYPE", step_text: "type into the field" }), answer({ op: "DONE", step: "done" })]
    const actor: Actor = { id: "a", act: async () => script.shift()!, locate: nowhere }
    const asked: string[] = []
    // A planner there is not asked: the person's step says what to type.
    const planner: Planner = { id: "p", plan: async ({ ask }) => (asked.push(ask.kind), "written by the model") }
    const { device, fields } = mail()
    const result = await run({ actor, planner }, device, { goal: "g", steps: step })
    expect([step, result.status, fields.subject, result.steps[0]?.value]).toEqual([step, "done", text, text])
    expect(asked).toEqual([])
  }
  // A line to type the actor passes over is typed first, then the one it names.
  const script = [answer({ op: "TYPE", step: "step 2", step_text: "type the city" }), answer({ op: "TYPE", step: "step 2", step_text: "type the city" }), answer({ op: "DONE", step: "done" })]
  const { device, typed } = mail()
  await run({ actor: { id: "a", act: async () => script.shift()!, locate: nowhere } }, device, { goal: "g", steps: 'type "Tom"\ntype "Paris"' })
  expect(typed).toEqual(["Tom", "Paris"])
})

// On the real iPhone (0.2.18, own steps): TYPE at 0.04 for "Tap General" ended the run with "type the text", and a
// patch that typed on any unsure TYPE typed "hummingbird" before Safari was open.
test("own steps: an unsure TYPE does the line the run is at, and types only on a line to type it has reached", async () => {
  const unsure = (step: number) => answer({ op: "TYPE", op_prob: 0.04, step: `step ${step}`, step_text: "type", point: null })
  const script = [unsure(3), unsure(2), unsure(3), unsure(4), answer({ op: "DONE", step: "done" })]
  const { device, did } = phone(true, "iphone")
  device.pressKey = async (key) => void did.push("key " + key)
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 270, y: 120 }, on_screen: true, present_prob: 0.9 }) }
  const result = await run({ actor }, device, { goal: "g", steps: 'Open Safari\nTap the address bar\ntype "hummingbird"\nPress Enter', maxSteps: 10 })
  expect([result.status, did]).toEqual(["done", ["open Safari", "tap 270 120", "type hummingbird", "key enter"]])
})

// On the real phone (2026-12-08, "the sum of the first 20 primes" on the calculator): shown twelve keys, four of them
// "+", the actor tapped "2", "+", "3", then "5", went back to the "3" and the "2", and tapped those two until max_steps.
test("iPhone: a plan with two steps of the same words is done in order, one step shown at a time, and checked at its end", async () => {
  const { device, did } = phone(true, "iphone")
  const shown: string[] = []
  const histories: string[] = []
  // Whatever it is shown, it says step 1: the run says which step that is.
  const actor: Actor = { id: "a", act: async ({ plan, history }) => (shown.push(plan), histories.push(history), answer({ step_text: plan.slice(3), point: { x: 100, y: 800 }, present_prob: 0.9 })), locate: nowhere }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind), ask.kind === "check" ? "DONE" : '1. 点"2"\n2. 点"+"\n3. 点"3"\n4. 点"+"') }
  const result = await run({ actor, planner }, device, { goal: "2+3+", maxSteps: 20 })
  expect(result.status).toBe("done")
  expect(shown).toEqual(['1. 点"2"', '1. 点"+"', '1. 点"3"', '1. 点"+"'])
  // Each step with no action before it: the actor reads how far it is from its actions too.
  expect(histories).toEqual(["", "", "", ""])
  expect(did).toHaveLength(4)
  // With every step done the actor is not asked: the planner checks, and says what is left or that it is done.
  expect(asked).toEqual(["plan", "check"])
  expect(result.steps.map((step) => step.op)).toEqual(["TAP", "TAP", "TAP", "TAP", "DONE"])
})

test("clearing an already empty calculator advances to the first digit", async () => {
  const { device, did } = phone(true)
  const tap = device.tap
  device.tap = async (x, y) => {
    if (x === 100) did.push("clear")
    else await tap(x, y)
  }
  const actor: Actor = {
    id: "a",
    act: async ({ plan }) => answer({ step_text: plan.slice(3), point: { x: plan.includes("AC") ? 100 : 320, y: 520 }, present_prob: 0.99 }),
    locate: nowhere,
  }
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => ask.kind === "check" ? "DONE" : '1. Tap "AC"\n2. Tap 3\n3. Tap =' }
  const result = await run({ actor, planner }, device, { goal: "Calculate 3", maxSteps: 6 })
  expect(result.status).toBe("done")
  expect(did).toEqual(["clear", "tap 320 520", "tap 320 520"])
})

// On our test phone: the planner wrote "Tap 1, 2, 3, ×, 4, 5, then =" as one line, or each key bare ("Tap 1"), and
// the actor, free to choose among them, tapped "2" then "1": the sum was not the one asked for.
test("keys written several to a line, or bare, are done one key at a time in order", async () => {
  const { device, did } = phone(true, "iphone")
  const shown: string[] = []
  const actor: Actor = { id: "a", act: async ({ plan }) => (shown.push(plan), answer({ step_text: plan.slice(3), point: { x: 100, y: 800 }, present_prob: 0.9 })), locate: nowhere }
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (ask.kind === "check" ? "DONE" : "1. Tap 3, 7\n2. Tap ×\n3. Tap 2, 4, then =") }
  device.texts = async () => [display("888")]
  const result = await run({ actor, planner }, device, { goal: "37 x 24", maxSteps: 20 })
  expect(result.status).toBe("done")
  expect(shown).toEqual(["1. Tap 3", "1. Tap 7", "1. Tap ×", "1. Tap 2", "1. Tap 4", "1. Tap ="])
  expect(did).toHaveLength(6)
})

test("iPhone: a keypad's keys due in order are pressed on the keyboard at once, AC tapped, and the plan checked at its end", async () => {
  const { device, did } = phone(true, "iphone")
  device.keypad = async (keys) => void did.push("keypad " + keys)
  device.frame = async () => png(540, 1170, (x, y) => (y > 100 && y < 140 + 40 * did.length ? 255 : 0))
  const shown: string[] = []
  let located = 0
  const actor: Actor = { id: "a", act: async ({ plan }) => (shown.push(plan), answer({ step_text: plan.slice(3), point: { x: 100, y: 800 }, present_prob: 0.9 })), locate: async () => (located++, nowhere()) }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind), ask.kind === "check" ? "DONE" : '1. Tap "AC"\n2. Tap 4, 8\n3. Tap "+"\n4. Tap 3\n5. Tap the × key\n6. Tap 7\n7. Tap "="') }
  const result = await run({ actor, planner }, device, { goal: "48 + 3 × 7", maxSteps: 20 })
  expect(result.status).toBe("done")
  expect(did).toEqual(["tap 100 800", "keypad 48+3*7="])
  expect(shown).toEqual(['1. Tap "AC"', "1. Tap 4"])
  expect(asked).toEqual(["plan", "check"])
  // The keys typed are not looked for ahead on the screen of the AC tap.
  expect(located).toBe(0)
})

test("iPhone: an ignored keyboard batch falls through to the chosen tap in the same step, including equals within the limit", async () => {
  const { device, did } = phone(true, "iphone")
  device.keypad = async (keys) => void did.push("keypad " + keys)
  const keys = ["AC", ..."123+456="]
  const plan = keys.map((key, i) => `${i + 1}. Tap "${key}"`).join("\n")
  const shown: string[] = []
  const actor: Actor = {
    id: "a",
    act: async ({ plan }) => {
      shown.push(plan)
      return answer({ step_text: plan.slice(3), point: { x: 30 + 50 * keys.indexOf(plan.split('"')[1]!), y: 800 }, present_prob: 1 })
    },
    locate: nowhere,
  }
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (ask.kind === "check" ? "DONE" : plan) }
  device.texts = async () => [display("579")]
  const result = await run({ actor, planner }, device, { goal: "123+456", maxSteps: 10 })
  expect(result.status).toBe("done")
  expect(shown).toEqual(keys.map((key) => `1. Tap "${key}"`))
  expect(did).toEqual(["tap 30 800", "keypad 123+456=", ...keys.slice(1).map((_, i) => `tap ${80 + 50 * i} 800`)])
})

test("iPhone: a run being learned taps a keypad's keys one by one (keys pressed together are never learned), and one that already detoured still presses them together", async () => {
  const keys = ["AC", ..."12+34="]
  const plan = keys.map((key, i) => `${i + 1}. Tap "${key}"`).join("\n")
  const actor: Actor = {
    id: "a",
    act: async ({ plan }) => answer({ step_text: plan.slice(3), point: { x: 30 + 50 * keys.indexOf(plan.split('"')[1]!), y: 800 }, present_prob: 1 }),
    locate: nowhere,
  }
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (ask.kind === "check" ? "DONE" : plan) }
  const learning = phone(true, "iphone")
  learning.device.keypad = async (keys) => void learning.did.push("keypad " + keys)
  learning.device.texts = async () => [display("46")]
  const result = await run({ actor, planner }, learning.device, { goal: "12+34", maxSteps: 12, learn: true })
  expect(result.status).toBe("done")
  expect(learning.did.some((d) => d.startsWith("keypad"))).toBe(false)
  expect(result.steps.some((s) => s.keyed)).toBe(false)
  expect(result.steps.filter((s) => s.op === "TAP")).toHaveLength(keys.length)
  expect(verified(result)).toBe(true)
})

test("iPhone: fallback taps the exposed part of an operator under the floating button", async () => {
  const { device, did } = phone(true, "iphone")
  device.keypad = async () => {}
  device.frame = async () => png(540, 1170, (x, y) => {
    if (Math.hypot(x - 465, y - 760) < 54) return x < 459 ? 176 : 30
    return y < 120 + 30 * did.length ? 255 : 0
  })
  device.texts = async () => [display("7")]
  const actor: Actor = { id: "a", act: async ({ plan }) => answer({ step_text: plan.slice(3), point: { x: plan.includes("-") ? 465 : 100, y: 760 }, present_prob: 1 }), locate: nowhere }
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => ask.kind === "check" ? "DONE" : "1. Tap 9\n2. Tap -\n3. Tap 2" }
  const result = await run({ actor, planner }, device, { goal: "9-2", maxSteps: 4 })
  expect(result.status).toBe("done")
  expect(did).toEqual(["tap 100 760", "tap 435 760", "tap 100 760"])
})

test("iPhone: a late picture of the typed result does not repeat the first key", async () => {
  const { device, did } = phone(true, "iphone")
  let looks = 0
  device.keypad = async (keys) => void did.push("keypad " + keys)
  device.frame = async () => {
    const changed = did.length > 0 && ++looks > 1
    return png(540, 1170, (_, y) => (changed && y > 110 && y < 180 ? 255 : 0))
  }
  const actor: Actor = { id: "a", act: async ({ plan }) => answer({ step_text: plan.slice(3), point: { x: 100, y: 800 }, present_prob: 1 }), locate: nowhere }
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (ask.kind === "check" ? "DONE" : "1. Tap 1\n2. Tap +\n3. Tap 2") }
  device.texts = async () => [display("3")]
  const result = await run({ actor, planner }, device, { goal: "1+2", maxSteps: 2 })
  expect(result.status).toBe("done")
  expect(did).toEqual(["keypad 1+2"])
})

test("iPhone: stopping during keyboard input never repeats the keys as taps", async () => {
  const { device, did } = phone(true, "iphone")
  const stop = new AbortController()
  device.keypad = async (keys) => {
    did.push("keypad " + keys)
    stop.abort()
  }
  const actor: Actor = { id: "a", act: async ({ plan }) => answer({ step_text: plan.slice(3), point: { x: 100, y: 800 }, present_prob: 1 }), locate: nowhere }
  const planner: Planner = { id: "p", sees: true, plan: async () => "1. Tap 1\n2. Tap +\n3. Tap 2" }
  const result = await run({ actor, planner }, device, { goal: "1+2", signal: stop.signal, maxSteps: 2 })
  expect(result.status).toBe("stopped")
  expect(did).toEqual(["keypad 1+2"])
})

test("iPhone: a keypad plan of digits alone stays on taps", async () => {
  const { device, did } = phone(true, "iphone")
  device.keypad = async (keys) => void did.push("keypad " + keys)
  const actor: Actor = { id: "a", act: async ({ plan }) => answer({ step_text: plan.slice(3), point: { x: 100, y: 800 }, present_prob: 1 }), locate: nowhere }
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (ask.kind === "check" ? "DONE" : "1. Tap 1\n2. Tap 2\n3. Tap 3") }
  const result = await run({ actor, planner }, device, { goal: "Tap three digits", maxSteps: 4 })
  expect(result.status).toBe("done")
  expect(did).toEqual(["tap 100 800", "tap 100 800", "tap 100 800"])
})

test("keyboardKey: the keys a keyboard types, none for others", () => {
  expect(["Tap 7", 'Tap "×"', "Press equals", "Tap the ÷ key", '点"+"', "Tap −", 'Tap "."'].map(keyboardKey)).toEqual(["7", "*", "=", "/", "+", "-", "."])
  expect(["Tap AC", "Tap %", 'Tap "±"', "Tap Settings", "Tap 12", "Tap delete"].map(keyboardKey)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined])
})

// On our test 13 Pro: three "Swipe up" lines before Tap "System Services", done one each, swiped past the row and,
// short of it, tapped the back button for it, round and round to max_steps.
test("iPhone: swipes that scroll to a row the next step taps by name are left to the actor, shown the whole plan", async () => {
  const { device } = phone(true, "iphone")
  const shown: string[] = []
  const script = [answer({ op: "SWIPE_UP", step: "step 1", step_text: "Swipe up" }), answer({ op: "SWIPE_UP", step: "step 1", step_text: "Swipe up" }), answer({ op: "SWIPE_UP", step: "step 1", step_text: "Swipe up" }), answer({ op: "SWIPE_UP", step: "step 1", step_text: "Swipe up" }), answer({ step: "step 4", step_text: "Tap", point: { x: 100, y: 800 }, present_prob: 0.9 }), answer({ op: "DONE", step: "done" })]
  const actor: Actor = { id: "a", act: async ({ plan }) => (shown.push(plan), script.shift()!), locate: nowhere }
  const plan = '1. Swipe up to scroll down\n2. Swipe up to scroll down\n3. Swipe up to scroll down\n4. Tap "System Services"'
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (ask.kind === "check" ? "DONE" : plan) }
  const result = await run({ actor, planner }, device, { goal: "g", maxSteps: 20 })
  expect(result.status).toBe("done")
  expect(shown[0]).toBe(plan)
  expect(result.steps.map((step) => step.op)).toEqual(["SWIPE_UP", "SWIPE_UP", "SWIPE_UP", "SWIPE_UP", "TAP", "DONE"])
})

test("iPhone: back to an earlier step of the plan a second time, the planner checks the screen before anything more is done", async () => {
  const { device, did } = phone(true, "iphone")
  let n = 0
  const actor: Actor = { id: "a", act: async () => answer({ step: `step ${(n++ % 2) + 1}`, step_text: "Tap", point: { x: 100, y: 800 }, present_prob: 0.9 }), locate: nowhere }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind + (ask.why ? " " + ask.why : "")), ask.kind === "check" ? "DONE" : "1. A\n2. B\n3. C\n4. D") }
  const result = await run({ actor, planner }, device, { goal: "g", maxSteps: 20 })
  expect(result.status).toBe("done")
  // Steps 1, 2, 1, 2 are done; at the second return to step 1 nothing is tapped.
  expect(did).toHaveLength(4)
  expect(asked).toEqual(["plan", "check round"])
})

test("a request for one swipe checks the result before another action, even if the page springs back", async () => {
  for (const moved of [true, false]) {
    const { device, did } = phone(moved, "iphone")
    const actor: Actor = { id: "a", act: async () => answer({ op: "SWIPE_UP", step_text: "向上滑动屏幕" }), locate: nowhere }
    const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => ask.kind === "check" ? "DONE" : "1. 向上滑动屏幕" }
    const result = await run({ actor, planner }, device, { goal: "往上滑一次，看下一个视频", maxSteps: 4 })
    expect(did).toEqual(["swipe up"])
    expect(result.status).toBe(moved ? "done" : "needs")
  }
})

test("a moving picture with the same video caption cannot confirm a swipe to the next video", async () => {
  const reader = spyOn(view, "textReader").mockReturnValue("test")
  const read = spyOn(view, "ocr").mockResolvedValue(["A day at the beach", "Ocean views"].map((text) => ({ text, left: 0, top: 0, right: 1, bottom: 1 })))
  try {
    const { device, did } = phone(true, "iphone")
    const actor: Actor = { id: "a", act: async () => answer({ op: "SWIPE_UP", step_text: "Swipe up" }), locate: nowhere }
    const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => ask.kind === "check" ? "DONE" : "1. Swipe up" }
    const result = await run({ actor, planner }, device, { goal: "Swipe up once for the next video", maxSteps: 4 })
    expect(did).toEqual(["swipe up"])
    expect(result.status).toBe("needs")
  } finally {
    read.mockRestore()
    reader.mockRestore()
  }
})

test("a favourite button is checked before a second tap aimed at a different control", async () => {
  const { device, did } = phone(true, "iphone")
  const actor: Actor = { id: "a", act: async () => answer({ step_text: "Tap the bookmark", point: { x: 480, y: did.length ? 600 : 800 }, present_prob: 1 }), locate: nowhere }
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => ask.kind === "check" ? "DONE" : "1. Tap the bookmark" }
  const result = await run({ actor, planner }, device, { goal: "Add this video to favourites", maxSteps: 4 })
  expect(did).toEqual(["tap 480 800"])
  expect(result.status).toBe("done")
})

// On the real phone (2026-12-08): the calculator still held the unfinished sum of a run stopped before, the plan
// written on the Home Screen had no "C", and the run ended done on 24,265 for 639.
test("iPhone: a plan done in order is written again once its app is open, so what the app holds from before is cleared first", async () => {
  const { device, did } = phone(true, "iphone")
  const shown: string[] = []
  const actor: Actor = { id: "a", act: async ({ plan }) => (shown.push(plan), answer({ op: plan.includes("打开") ? "OPEN" : "TAP", step_text: plan.slice(3), point: { x: 100, y: 800 }, present_prob: 0.9 })), locate: nowhere }
  const asked: string[] = []
  const planner: Planner = {
    id: "p",
    sees: true,
    plan: async ({ ask }) => {
      asked.push(ask.kind + (ask.why ? " " + ask.why : ""))
      if (ask.why === "opened") return '1. 点"C"\n' + ask.plan!.replace(/^(\d+)\./gm, (_, n) => `${Number(n) + 1}.`)
      return ask.kind === "check" ? "DONE" : '1. 打开计算器\n2. 点"2"\n3. 点"+"\n4. 点"2"'
    },
  }
  device.texts = async () => [display("4")]
  const result = await run({ actor, planner }, device, { goal: "2+2 on the calculator", maxSteps: 20 })
  expect(result.status).toBe("done")
  expect(asked).toEqual(["plan", "check opened", "check next"])
  // The actor was asked for the old plan's step while the planner checked; that answer was dropped for the new plan.
  expect(shown).toEqual(["1. 打开计算器", '1. 点"2"', '1. 点"C"', '1. 点"2"', '1. 点"+"', '1. 点"2"'])
  expect(result.calls?.act).toBe(6)
  expect(did).toHaveLength(5)
})

test("iPhone: once an app is open, the actor is asked while the planner checks it, and its answer is used when the plan stays", async () => {
  const { device, did } = phone(true, "iphone")
  const order: string[] = []
  const script = [answer({ op: "OPEN", step_text: "Open Notes" }), answer({ step: "step 2", step_text: "Tap New", point: { x: 100, y: 800 }, present_prob: 0.9 }), answer({ op: "DONE", step: "done" })]
  const actor: Actor = { id: "a", act: async () => (order.push("act"), script.shift()!), locate: nowhere }
  const planner: Planner = {
    id: "p",
    sees: true,
    plan: async ({ ask }) => {
      if (ask.why !== "opened") return ask.kind === "check" ? "DONE" : "1. Open Notes\n2. Tap New"
      order.push("check")
      await Bun.sleep(20)
      order.push("checked")
      return ask.plan!
    },
  }
  const result = await run({ actor, planner }, device, { goal: "a new note in Notes", maxSteps: 10 })
  expect(result.status).toBe("done")
  expect(order.slice(0, 4)).toEqual(["act", "act", "check", "checked"])
  expect(result.calls?.act).toBe(3)
  expect(did).toEqual(["open Notes", "tap 100 800"])
})

// On the real phone (2026-12-08): a web page's menu button opened and closed its menu, 55 taps until max_steps.
test("iPhone: the same place tapped four times for one step, the planner checks the screen before a fifth tap", async () => {
  const { device, did } = phone(true, "iphone")
  const actor: Actor = { id: "a", act: async () => answer({ step: "step 1", step_text: "Tap", point: { x: 100, y: 800 }, present_prob: 0.9 }), locate: nowhere }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind + (ask.why ? " " + ask.why : "")), ask.kind === "check" ? "DONE" : "1. A\n2. B") }
  const result = await run({ actor, planner }, device, { goal: "g", maxSteps: 20 })
  expect(result.status).toBe("done")
  expect(did).toHaveLength(4)
  expect(asked).toEqual(["plan", "check round"])  // The fifth, not tapped, says no place.
  expect(result.steps.map((step) => [step.op, Boolean(step.at)])).toEqual([["TAP", true], ["TAP", true], ["TAP", true], ["TAP", true], ["CHECK", false]])
})

test("iPhone: on the Lock Screen or its passcode, the run ends as needs and says to unlock it, instead of checking or replanning", async () => {
  const { device, did } = phone(true, "iphone")
  const actor: Actor = { id: "a", act: async () => answer({ step: "step 1", step_text: "Tap", point: { x: 100, y: 800 }, present_prob: 0.9 }), locate: nowhere }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind), "1. A\n2. B") }
  const result = await run({ actor, planner }, { ...device, locked: async () => true }, { goal: "g", maxSteps: 20, mode: "auto" })
  expect(result.status).toBe("needs")
  expect(result.text).toBe("the phone is locked: unlock it, then give the task again")
  expect(did).toHaveLength(4)
  expect(asked).toEqual(["plan"])
})

// On the real phone (2026-12-08): a plan of the one line "swipe up", swiped 45 times on an empty page until max_steps.
test("iPhone: one step of the plan swiped eight times, the planner checks the screen before a ninth", async () => {
  const { device, did } = phone(true, "iphone")
  const actor: Actor = { id: "a", act: async () => answer({ op: "SWIPE_UP", step: "step 1", step_text: "Swipe up" }), locate: nowhere }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind + (ask.why ? " " + ask.why : "")), ask.kind === "check" ? "DONE" : "1. Swipe up\n2. B") }
  const result = await run({ actor, planner }, device, { goal: "g", maxSteps: 20 })
  expect(result.status).toBe("done")
  expect(did).toHaveLength(8)
  expect(asked).toEqual(["plan", "check round"])
})

// A plan's last line "停留在确认页面，任务完成" was tapped, and the guard then fired on its word "确认": the run
// ended as "needs" with the goal already reached.
test("a step that does nothing is not acted on: the screen is checked against the goal instead", async () => {
  const checked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (checked.push(ask.kind), ask.kind === "check" ? "DONE" : "1. 停留在确认页面，任务完成") }
  const actor: Actor = {
    id: "a",
    act: async () => answer({ step_text: "停留在确认页面，任务完成", point: { x: 500, y: 900 }, present_prob: 0.9, confidence: 0.4 }),
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const { device, did } = phone(true)
  const asked: string[] = []
  const result = await run({ actor, planner }, device, { goal: "进入确认页面后停下", ask: async (q) => (asked.push(q), false) })
  expect([result.status, did, asked]).toEqual(["done", [], []])
  expect(checked).toEqual(["plan", "check"])
})

test("what a step says not to do is not what it does: \"Do not tap Send, go back\" goes back unasked", async () => {
  const actor: Actor = {
    id: "a",
    act: async () => answer({ op: "BACK", step_text: "Do not tap Send, go back" }),
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const { device, did } = phone(true)
  const asked: string[] = []
  await run({ actor }, device, { goal: "g", steps: "Do not tap Send, go back", ask: async (q) => (asked.push(q), false), maxSteps: 1 })
  expect([did, asked]).toEqual([["back"], []])
  // and a step that does send is still asked about
  expect(isFinalStep(acted("不要发送，点击提交"))).toBe(true)
})

test("two places tapped in turn, or unsure taps in a row, make the planner look at once", async () => {
  const at = [{ x: 100, y: 100 }, { x: 800, y: 800 }]
  const tries = async (fields: (n: number) => object) => {
    let n = 0
    let plans = 0
    const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (ask.kind === "replan" && plans++, ask.kind === "check" ? "DONE" : "1. Tap the item") }
    const actor: Actor = {
      id: "a",
      act: async () => (plans ? answer({ op: "DONE", step: "done" }) : answer({ step_text: "Tap the item", present_prob: 0.9, ...fields(n++) })),
      locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
    }
    const { device, did } = phone(true)
    const result = await run({ actor, planner }, device, { goal: "g", mode: "always" })
    return { result, plans, taps: did.length }
  }
  // A B A B: the fourth is not made, the planner writes the plan again
  expect(await tries((n) => ({ point: at[n % 2], confidence: 0.9 }))).toMatchObject({ result: { status: "done" }, plans: 1, taps: 3 })
  // x B y B z B: one place at every other tap, other places between: the sixth is not made
  expect(await tries((n) => ({ point: n % 2 ? at[1] : { x: 100 + 150 * n, y: 100 }, confidence: 0.9 }))).toMatchObject({ result: { status: "done" }, plans: 1, taps: 5 })
  // three unsure taps in a row, each elsewhere: the third is not made
  expect(await tries((n) => ({ point: { x: 100 + 200 * n, y: 500 }, confidence: 0.4 }))).toMatchObject({ result: { status: "done" }, plans: 1, taps: 2 })
})

test("an unseen pointer at Back uses the iPhone back action only on the same page", async () => {
  const attempt = async (line: string, changed = false) => {
    const { device, did } = phone(false, "iphone")
    device.tap = async () => {
      if (changed) device.frame = async () => png(540, 1170, () => 255)
      throw coded(new InputError("nothing was tapped"), "pointer_unseen", "iphone.input")
    }
    const actor: Actor = { id: "a", act: async () => answer({ step_text: line, point: { x: 50, y: 60 }, present_prob: 0.9 }), locate: nowhere }
    const result = await run({ actor }, device, { goal: line, steps: line, maxSteps: 1 })
    return [did, result.steps[0]?.op, result.steps[0]?.at]
  }
  expect(await attempt("Tap the back button")).toEqual([["back"], "BACK", undefined])
  expect((await attempt("Tap the back button", true))[0]).toEqual([])
  expect((await attempt("Tap Backup"))[0]).toEqual([])
})

// On our test phone, Settings' search results have no back button at the top left: runs tapped there five to eight
// times (the pointer's circle moving each time, so no tap looked unchanged), some labelled "Tap General".
test("a tap at the back button that left the page as it was is not made again: the phone's way back, then another plan", async () => {
  const { device, did } = phone(false, "iphone")
  let moved = 0
  // Each tap moves the pointer: a few pixels change, the page stays.
  const pointer: Device = { ...device, tap: async (x, y) => (did.push(`tap ${x} ${y}`), moved++, undefined), frame: async () => png(540, 1170, (x, y) => (moved % 2 && x < 12 && y > 40 && y < 52 ? 255 : 0)) }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (asked.push(ask.kind + (ask.history?.includes("nothing there answers a tap") ? " told" : "")), "1. Tap the back button\n2. Tap General") }
  const actor: Actor = { id: "a", act: async () => answer({ step: "step 2", step_text: "Tap General", point: { x: 50, y: 60 }, present_prob: 0.9 }), locate: nowhere }
  const result = await run({ actor, planner }, pointer, { goal: "open General", maxSteps: 6 })
  expect(did.slice(0, 3)).toEqual(["tap 50 60", "back", "tap 50 60"])
  expect(asked).toContain("replan told")
  expect(result.status).toBe("max_steps")
})

// On our test PC, a read-back that missed 玥 said "not confirmed", and the text was typed a second time.
test("a text typed once in the run is not typed again when the screen shows it", async () => {
  const { device, did } = phone(true, "iphone")
  const field: Device = { ...device, shows: async (text) => text === "王玥 Manina2026" && did.some((d) => d.startsWith("type ")) }
  const actor: Actor = { id: "a", act: async () => answer({ op: "TYPE", step: "step 1", step_text: 'type "王玥 Manina2026"' }), locate: nowhere }
  const planner: Planner = { id: "p", plan: async ({ ask }) => (ask.kind === "type" ? "王玥 Manina2026" : '1. type "王玥 Manina2026"') }
  await run({ actor, planner }, field, { goal: "type 王玥 Manina2026", maxSteps: 3 })
  expect(did.filter((d) => d.startsWith("type "))).toEqual(["type 王玥 Manina2026"])
})

// On our test phone: "Tap Alarms" in Clock, already on Alarms, at 0.69, ended a run given steps with nobody to ask.
test("an unsure tap for a step the person wrote is made where the model also finds the step's target, unattended", async () => {
  const tries = async (at: { x: number; y: number }) => {
    let n = 0
    const actor: Actor = {
      id: "a",
      act: async () => (++n === 1 ? answer({ op_prob: 0.69, step_text: "Tap Alarms", point: { x: 270, y: 1100 }, present_prob: 0.9 }) : answer({ op: "DONE", step: "done" })),
      locate: async () => ({ point: at, on_screen: true, present_prob: 0.9 }),
    }
    const { device, did } = phone(true, "iphone")
    const result = await run({ actor }, device, { goal: "Open Alarms in Clock", steps: "Tap Alarms", maxSteps: 5 })
    return [result.status, did]
  }
  expect(await tries({ x: 272, y: 1104 })).toEqual(["done", ["tap 270 1100"]])
  expect(await tries({ x: 60, y: 200 })).toEqual(["needs", []])
})

// On our test phone: General in iOS Settings under its floating Search bar; the tap changed nothing and the actor said done.
test("a tap at the bottom edge that changes nothing is followed by a scroll up, and the step is tried again", async () => {
  let n = 0
  const actor: Actor = { id: "a", act: async () => (++n === 2 ? answer({ op: "DONE", step: "done" }) : answer({ step_text: "Tap General", point: { x: 270, y: 1100 }, present_prob: 0.99 })), locate: nowhere }
  const { device, did } = phone()
  await run({ actor }, device, { goal: "Open General", steps: "Tap General", maxSteps: 3 })
  expect(did).toEqual(["tap 270 1100", "swipe up", "tap 270 1100"])
})

// On our test Mi Note: Settings > Wallpaper opened a moment after the tap; the picture read right after it still showed
// Settings, and the page was scrolled up though the actor said done on Wallpaper.
test("a tap at the bottom edge whose page opens a beat late is no tap that changed nothing", async () => {
  let tapped = 0
  let looks = 0
  const { device, did } = phone()
  device.tap = async (x, y) => void (did.push(`tap ${x} ${y}`), tapped++)
  // The first picture after the tap still shows the page before it; the next one, Wallpaper.
  device.frame = async () => {
    const open = tapped > 0 && ++looks > 1
    return png(540, 1170, (x, y) => ((open ? y > 600 : y < 300) ? 255 : 0))
  }
  let n = 0
  const actor: Actor = { id: "a", act: async () => (++n === 2 ? answer({ op: "DONE", step: "done" }) : answer({ step_text: 'Tap "Wallpaper"', point: { x: 270, y: 1100 }, present_prob: 0.99 })), locate: nowhere }
  const result = await run({ actor }, device, { goal: "In Settings, open Wallpaper", steps: 'Tap "Wallpaper"', maxSteps: 3 })
  expect(did).toEqual(["tap 270 1100"])
  expect(result.status).toBe("done")
  expect(result.steps.map((s) => s.op)).toEqual(["TAP", "DONE"])
})

// On our test 13 Pro: Settings opened scrolled, General under the Search bar; a whole swipe up sent it past the top, and
// General was tapped for nine steps until the run was handed back.
test("the scroll for a row under a bar at the bottom edge is a short one where the phone can make it", async () => {
  let n = 0
  const actor: Actor = { id: "a", act: async () => (++n === 2 ? answer({ op: "DONE", step: "done" }) : answer({ step_text: "Tap General", point: { x: 270, y: 1100 }, present_prob: 0.99 })), locate: nowhere }
  const { device, did } = phone()
  device.stroke = async (path, _hold, _ms, _signal, _carry, settle) => void did.push(`stroke ${path.map(([x, y]) => `${x},${y}`).join(" ")}${settle ? " settled" : ""}`)
  await run({ actor }, device, { goal: "Open General", steps: "Tap General", maxSteps: 3 })
  expect(did).toEqual(["tap 270 1100", "stroke 270,725 270,433 settled", "tap 270 1100"])
})

// On our test iPhone: Safari's reload button on an error page changed nothing at each tap, the scroll moved the page, and
// the run went round reload and scroll until it was handed back.
test("a step whose tap at the bottom edge changes nothing is scrolled for once, not at every other step", async () => {
  const actor: Actor = { id: "a", act: async () => answer({ step_text: "Tap Reload", point: { x: 270, y: 1100 }, present_prob: 0.99 }), locate: nowhere }
  const { device, did } = phone()
  let moved = 0
  device.swipe = async (direction) => void (did.push("swipe " + direction), moved++)
  device.frame = async () => png(540, 1170, (x, y) => (y > 100 && y < 140 + 40 * moved ? 255 : 0))
  await run({ actor }, device, { goal: "Reload the page", steps: "Tap Reload", maxSteps: 8 })
  expect(did.filter((d) => d === "swipe up")).toHaveLength(1)
})

// On our test iPhone: 0 and = on Calculator's bottom row were each taken for a row under a floating bar and followed by a scroll up.
test("a key of a keypad at the bottom edge that changes nothing is not followed by a scroll up", async () => {
  let n = 0
  const actor: Actor = { id: "a", act: async () => (++n === 3 ? answer({ op: "DONE", step: "done" }) : answer({ step_text: 'Tap "="', point: { x: 400, y: 1100 }, present_prob: 0.99 })), locate: nowhere }
  const { device, did } = phone()
  await run({ actor }, device, { goal: "Calculate 37 x 24", steps: 'Tap "="', maxSteps: 3 })
  expect(did).not.toContain("swipe up")
})

test("the Search button at the foot of the screen stays in place for a second tap", async () => {
  const actor: Actor = { id: "a", act: async () => answer({ step_text: 'Tap "Search"', point: { x: 470, y: 1050 }, present_prob: 0.99 }), locate: nowhere }
  const { device, did } = phone()
  await run({ actor }, device, { goal: "Search for a book", steps: 'Tap "Search"', maxSteps: 2 })
  expect(did).toEqual(["tap 470 1050", "tap 470 1050"])
})

// On our test iPhone a plan of the one line "Tap Next" tapped Next in a video editor, then Next on the caption page
// that opened, which brought up the sheet to publish. The last step, tapped once with the screen changed, is checked.
test("the plan's last step is not tapped again on the page it opened", async () => {
  const checks: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (checks.push(ask.kind), "1. Tap Next") }
  const actor: Actor = {
    id: "a",
    act: async () => answer({ step_text: "Tap Next", point: { x: 900, y: 900 }, present_prob: 0.99, confidence: 0.99 }),
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const { device, did } = phone(true)
  const result = await run({ actor, planner }, device, { goal: "Go on to the caption page", steps: "Tap Next", mode: "auto", maxSteps: 10 })
  expect(did.filter((what) => what.startsWith("tap"))).toHaveLength(1)
  expect(result.status).toBe("needs")
  expect(checks).toContain("check")
})

// On our test iPhone 13 Pro (0.2.18, own steps): Clock's "+" and Save went round 7 times, and 7 alarms were saved for one.
test("an adding button that took is not tapped again where the plan names it once", async () => {
  const lines = ["Tap Alarms", "Tap +", "Tap Save"]
  // The planner finds the goal done at its `done`th check, or never.
  const tries = async (done: number) => {
    let n = 0
    let checks = 0
    const actor: Actor = {
      id: "a",
      act: async (input) => {
        const at = n++ < 3 ? n - 1 : 1 + ((n - 4) % 2) // Alarms, +, Save, then + and Save in turn
        // Counted on the plan it is shown, as the model counts: the lines done are not shown.
        const shown = planLines(input.plan)
        return answer({ step: `step ${Math.max(1, shown.indexOf(lines[at]!) + 1)}`, step_text: lines[at], point: { x: 100 + 100 * at, y: 300 }, present_prob: 0.99, confidence: 0.99 })
      },
      locate: nowhere,
    }
    const planner: Planner = { id: "p", sees: true, plan: async () => (++checks === done ? "DONE" : "1. Set the alarm to 6:30") }
    const { device, did } = phone(true, "iphone")
    const result = await run({ actor, planner }, device, { goal: "Add an alarm at 6:30", steps: lines.join("\n"), maxSteps: 30 })
    return [result.status, did]
  }
  const once = ["tap 100 300", "tap 200 300", "tap 300 300"]
  expect(await tries(0)).toEqual(["needs", once])
  // Stopped after the plan's Save took, with the planner finding the alarm there: done (on our test iPhone, the one
  // alarm saved and listed, and the run ended as needs).
  expect(await tries(2)).toEqual(["done", once])
})

// On our test iPhone Simulator: the actor named the new contact form's "First name" by the line before ("Tap +"), or a
// step by the goal ("add a contact ..."), and the run ended as needs at the first tap after "+" opened the form. Only
// the same place on the page it took on is a "+" tapped again.
test("an adding word on a tap at another place, or on another page, is no adding button tapped again", async () => {
  const tries = async (second: { x: number; y: number }, newPage: boolean) => {
    const { device, did } = phone(false, "iphone")
    let taps = 0
    const list = png(540, 1170, (x, y) => (y > 100 && y < 140 ? 255 : 0))
    const form = png(540, 1170, (x, y) => (y > 100 ? 255 : 0))
    const plus = png(540, 1170, (x, y) => (y > 100 && y < 180 ? 255 : 0)) // the list again, a little changed
    device.frame = async () => (taps === 0 ? list : newPage ? form : plus)
    device.tap = async (x, y) => void (did.push(`tap ${x} ${y}`), taps++)
    const script = [
      answer({ step: "step 1", step_text: "Tap +", point: { x: 480, y: 1000 }, present_prob: 0.99, confidence: 0.99 }),
      answer({ step: "step 2", step_text: "Tap +", point: second, present_prob: 0.99, confidence: 0.99 }),
    ]
    const actor: Actor = { id: "a", act: async () => script.shift() ?? answer({ op: "DONE", step: "done" }), locate: nowhere }
    const result = await run({ actor }, device, { goal: "Add a contact named Alex Kim", steps: 'Tap +\nTap "First name"', mode: "auto", maxSteps: 5 })
    return [result.status, did.filter((what) => what.startsWith("tap")).length]
  }
  expect(await tries({ x: 60, y: 700 }, true)).toEqual(["done", 2]) // First name, on the form "+" opened
  expect(await tries({ x: 480, y: 1000 }, true)).toEqual(["done", 2]) // the same place on the form: its own button
  expect(await tries({ x: 60, y: 700 }, false)).toEqual(["done", 2]) // another place on the list
  expect(await tries({ x: 480, y: 1000 }, false)).toEqual(["needs", 1]) // "+" again on the list it added to
})

// On our test iPhone Simulator, Files: the actor named its taps on the More button by the goal ("... create a folder
// called Receipts"), and the second tap, to open the menu again, ended the run as needs.
test("a tap named by the goal is no adding button: the line it is for names the button", async () => {
  const goal = "Create a folder called Receipts"
  const { device, did } = phone(true, "iphone")
  const script = [0, 1].map(() => answer({ step: "step 1", step_text: goal, point: { x: 480, y: 80 }, present_prob: 0.99, confidence: 0.99 }))
  const actor: Actor = { id: "a", act: async () => script.shift() ?? answer({ op: "DONE", step: "done" }), locate: nowhere }
  const result = await run({ actor }, device, { goal, steps: 'Tap "More"\nTap "New Folder"', mode: "auto", maxSteps: 5 })
  expect([result.status, did.filter((what) => what.startsWith("tap")).length]).toEqual(["done", 2])
})

// On our test iPhone 13 Pro (with #399): Safari already in front, "Open Safari" changed nothing and was done again
// and again; an OPEN for "Tap General" ended the run with "open the app (Tap General)".
test("own steps: an app opened that was in front already is done, and an OPEN on a tap line taps", async () => {
  const tries = async (steps: string, script: ReturnType<typeof answer>[]) => {
    const { device, did } = phone(true, "iphone")
    device.open = async (app) => void did.push("open " + app) // in front already: the screen stays
    const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 270, y: 120 }, on_screen: true, present_prob: 0.9 }) }
    await run({ actor }, device, { goal: "g", steps, maxSteps: 4 })
    return did
  }
  const open = (step: number, text: string) => answer({ op: "OPEN", step: `step ${step}`, step_text: text })
  expect(await tries('Open Safari\nTap the address bar\ntype "hi"', [open(1, "Open Safari"), answer({ op: "TYPE", op_prob: 0.04, step: "step 3", point: null }), answer({ op: "DONE", step: "done" })])).toEqual(["open Safari", "tap 270 120"])
  expect(await tries("Open Settings\nTap General", [open(1, "Open Settings"), open(2, "Tap General"), answer({ op: "DONE", step: "done" })])).toEqual(["open Settings", "tap 270 120"])
})

// On our test iPhone 13 Pro (with #399): Maps' "Tap the search field" grew the sheet, no keyboard came up, and the
// text of the person's own line was handed back.
test("own steps: a line to type with no field focused taps the field of the line before once more, and types", async () => {
  const { device, did } = phone(true, "iphone")
  let focus = false
  const tap = device.tap
  device.tap = async (x, y, signal) => ((focus = y < 200), tap(x, y, signal))
  device.type = async (text) => {
    if (!focus) throw coded(new InputError("no keyboard"), "no_focus", "iphone.type")
    did.push("type " + text)
  }
  const script = [answer({ step: "step 1", point: { x: 270, y: 900 }, present_prob: 0.99 }), answer({ op: "TYPE", step: "step 2" }), answer({ op: "DONE", step: "done" })]
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 270, y: 120 }, on_screen: true, present_prob: 0.9 }) }
  const result = await run({ actor }, device, { goal: "g", steps: 'Tap the search field\ntype "Eiffel Tower"', maxSteps: 5 })
  expect([result.status, did]).toEqual(["done", ["tap 270 900", "tap 270 120", "type Eiffel Tower"]])
})

// On our test iPhone 15 on a PC: TikTok's editor, `Tap "Next" at the bottom right` at 0.25-0.29 was tapped 80-140 px
// above Next (on Text, Voice, Captions), and the run ended as needs; sure of it (0.9994), the actor tapped Next.
test("own steps: a tap the actor is unsure of goes where the model locates the line's target", async () => {
  const script = [answer({ step_text: 'Tap "Next"', point: { x: 470, y: 980 }, present_prob: 0.9, confidence: 0.29 }), answer({ op: "DONE", step: "done" })]
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 470, y: 1086 }, on_screen: true, present_prob: 0.95 }) }
  const { device, did } = phone(true, "iphone")
  const result = await run({ actor }, device, { goal: "Go on to the caption page", steps: 'Tap "Next" at the bottom right', maxSteps: 3 })
  expect([result.status, did]).toEqual(["done", ["tap 470 1086"]])
})

// On our test iPhone 15 on a PC, Instagram's editor: `Tap "Next"` reached the caption page (its own Next at the bottom
// right), the actor then gave a tap with no place at 0.61, and the run ended "lost" with the goal on the screen.
test("own steps: every line done and nothing more to tap, the screen is checked and found done", async () => {
  const script = [answer({ step_text: 'Tap "Next"', point: { x: 470, y: 1086 }, present_prob: 0.99, confidence: 0.99 }), answer({ op_prob: 0.61, step: "other", point: null })]
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: nowhere }
  const planner: Planner = { id: "p", sees: true, plan: async () => "DONE" }
  const { device, did } = phone(true, "iphone")
  const result = await run({ actor, planner }, device, { goal: "Go on to the caption page", steps: 'Tap "Next" at the bottom right', maxSteps: 4 })
  expect([result.status, did]).toEqual(["done", ["tap 470 1086"]])
})

// On our test iPhone 15 on a PC, Instagram with the lines "Open Instagram" and "Tap the Home tab at the bottom left":
// the tap was made, the model chose it again, and the one check of the screen said no to the Home feed on it. The
// screen is looked at once more before the run ends, and the tap is not made twice.
test("own steps: the last line chosen again, a check that says no is made once more before the run ends", async () => {
  const lines = "Open Instagram\nTap the Home tab at the bottom left"
  const script = [answer({ op: "OPEN", step_text: "Open Instagram" })]
  const actor: Actor = { id: "a", act: async () => script.shift() ?? answer({ step: "step 2", step_text: "Tap the Home tab at the bottom left", point: { x: 90, y: 1100 }, present_prob: 0.99, confidence: 0.99 }), locate: nowhere }
  const verdicts = [lines, "DONE"]
  const planner: Planner = { id: "p", sees: true, plan: async () => verdicts.shift() ?? lines }
  const { device, did } = phone(true, "iphone")
  const result = await run({ actor, planner }, device, { goal: "Go to the Instagram Home feed", steps: lines, maxSteps: 6 })
  expect([result.status, did]).toEqual(["done", ["open Instagram", "tap 90 1100"]])
})

// On our test iPhone 15 on a PC, Instagram opened on its Home feed, and the model gave a tap with no place for the
// line "Tap the Home tab at the bottom left": the run ended "Manina is lost on this screen" with the goal showing.
test("own steps: nothing to tap before the last line, on a screen that shows the goal, ends done", async () => {
  const lines = "Open Instagram\nTap the Home tab at the bottom left"
  const script = [answer({ op: "OPEN", step_text: "Open Instagram" }), answer({ op_prob: 0.61, step: "other", point: null })]
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: nowhere }
  const planner: Planner = { id: "p", sees: true, plan: async () => "DONE" }
  const { device, did } = phone(true, "iphone")
  const result = await run({ actor, planner }, device, { goal: "Go to the Instagram Home feed", steps: lines, maxSteps: 4 })
  expect([result.status, did]).toEqual(["done", ["open Instagram"]])
})

test("when the first plan only opens an app, plan the next action from its screen", async () => {
  const { device } = phone(true)
  const shown: string[] = []
  const script = [answer({ op: "OPEN", step_text: "Open Calculator" }), answer({ step_text: "Tap 3", point: { x: 100, y: 800 }, present_prob: 0.9 }), answer({ op: "DONE", step: "done" })]
  const actor: Actor = { id: "a", act: async ({ plan }) => (shown.push(plan), script.shift()!), locate: nowhere }
  const asked: string[] = []
  const planner: Planner = { id: "p", sees: true, plansSeeing: true, plan: async ({ ask }) => (asked.push(ask.kind), ask.kind === "check" ? "DONE" : asked.length === 1 ? "1. Open Calculator" : "1. Tap 3") }
  const result = await run({ actor, planner }, device, { goal: "Work out 3 in the Calculator app", mode: "auto", maxSteps: 10 })
  expect(result.status).toBe("done")
  expect(asked).toEqual(["plan", "plan", "check"])
  expect(shown).toEqual(["1. Open Calculator", "1. Tap 3", "1. Tap 3"])
})

// Keys of a calculator (each press changes the screen a little): the keys after the first are found on its screen at
// once and tapped there without asking the actor for each; a tap that changes the screen more (a sheet comes up) ends
// that, and the actor is asked again.
test("iPhone: keys in a row are found ahead and tapped without the actor, until a tap changes more than a key does", async () => {
  const { device, did } = phone(true, "iphone")
  const quick: boolean[] = []
  device.settle = async (_, _signal, keypad) => void quick.push(Boolean(keypad))
  let taps = 0
  device.tap = async (x, y) => void (did.push(`tap ${x} ${y}`), taps++)
  device.frame = async () => png(540, 1170, (x, y) => ((taps >= 4 && y > 600) || (y > 100 && y < 100 + 8 * taps) ? 255 : 0))
  const shown: string[] = []
  const actor: Actor = {
    id: "a",
    act: async ({ plan }) => (shown.push(plan), answer({ step_text: plan.slice(3), point: { x: 100, y: 800 }, present_prob: 0.9 })),
    locate: async ({ text }) => ({ point: { x: 200 + 10 * text.length, y: 900 }, on_screen: true, present_prob: 0.9 }),
  }
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (ask.kind === "check" ? "DONE" : "1. Tap 3, 7, ×, 4, 8, =") }
  device.texts = async () => [display("1,776")]
  const result = await runTask({ actor, planner }, device, { goal: "37 x 48", maxSteps: 20 })
  expect(result.status).toBe("done")
  expect(did).toHaveLength(6)
  expect(quick).toEqual([false, true, true, true, false, false])
  // The actor: the first key, and the first key after the tap that brought the sheet up ("=" is found ahead from there).
  expect(shown).toEqual(["1. Tap 3", "1. Tap 8"])
  // Each key after the first found once: 7, ×, 4, 8, = from the first screen, = again from the sheet.
  expect(result.calls?.locate).toBe(6)
})

test("a changed search field drops its clear step before refocusing and typing", async () => {
  const { device, did } = phone(true, "iphone")
  const clear = "Tap the clear button next to the search field"
  const actor: Actor = {
    id: "a", locate: nowhere,
    act: async ({ plan }) => {
      if (did.includes("type keyboard")) return answer({ op: "DONE", step: "done" })
      if (plan.startsWith("1. Type")) return answer({ op: "TYPE", step_text: 'Type "keyboard"' })
      const clearing = plan.includes(clear)
      return answer({ step_text: clearing ? clear : "Tap the search field", point: { x: clearing ? 400 : 200, y: 120 }, present_prob: 0.99 })
    },
  }
  const planner: Planner = {
    id: "p", sees: true,
    plan: async ({ ask }) => ask.kind === "type" ? "keyboard" : ask.kind === "check" ? "DONE" : '1. ' + clear + '\n2. Tap the search field\n3. Type "keyboard"',
  }
  await run({ actor, planner }, device, { goal: "Show search results for keyboard instead of the current query.", maxSteps: 4 })
  expect(did).toEqual(["tap 400 120", "tap 200 120", "type keyboard"])
})

test("after the search field opens, the run moves on to typing the query", async () => {
  const { device, did } = phone(true)
  const actor: Actor = {
    id: "a",
    act: async ({ plan }) => {
      if (did.includes("type brightness")) return answer({ op: "DONE", step: "done" })
      if (plan.startsWith("1. Type")) return answer({ op: "TYPE", step_text: 'Type "brightness"' })
      return answer({ step_text: "Tap the search field", point: { x: 200, y: 120 }, present_prob: 0.99 })
    },
    locate: nowhere,
  }
  const planner: Planner = {
    id: "p", sees: true,
    plan: async ({ ask }) => ask.kind === "type" ? "brightness" : ask.kind === "check" ? "DONE" : '1. Tap the search field\n2. Type "brightness"',
  }
  const result = await run({ actor, planner }, device, { goal: "Search for brightness", maxSteps: 4 })
  expect(did).toEqual(["tap 200 120", "type brightness"])
  expect(result.status).toBe("done")
})

test("starting a timer checks the countdown before another play button can start a second timer", async () => {
  const { device, did } = phone(true, "iphone")
  const actor: Actor = {
    id: "a",
    act: async () => answer({ step: "step 1", step_text: "Tap the green start button", point: { x: 850, y: did.length ? 440 : 550 }, present_prob: 0.99 }),
    locate: nowhere,
  }
  const planner: Planner = {
    id: "p", sees: true,
    plan: async ({ ask }) => ask.kind === "check" ? "DONE" : "1. Tap the green start button",
  }
  const result = await run({ actor, planner }, device, { goal: "Start a two minute timer", mode: "auto", maxSteps: 4 })
  expect(did.filter(action => action.startsWith("tap"))).toHaveLength(1)
  expect(result.status).toBe("done")
})

test("a new first step after scrolling can tap the row without another check", async () => {
  const { device, did } = phone(true, "iphone")
  const actor: Actor = {
    id: "a",
    act: async ({ plan }) => plan.includes("Tap Appearance")
      ? answer({ step_text: "Tap Appearance", point: { x: 200, y: 300 }, present_prob: 0.99, confidence: 0.99 })
      : answer({ op: "SWIPE_DOWN", step_text: "Swipe down", confidence: did.length === 7 ? 0.001 : 0.99 }),
    locate: nowhere,
  }
  const planner: Planner = {
    id: "p", sees: true,
    plan: async ({ ask }) => ask.kind === "check" ? "1. Tap Appearance" : "1. Swipe down",
  }
  await run({ actor, planner }, device, { goal: "Find the theme", maxSteps: 9 })
  expect(did.at(-1)).toBe("tap 200 300")
})

/** `f` with every plan left to the planner (MANINA_ACT_PLAN=0), put back after it. */
async function withoutModelPlans(f: () => Promise<void>) {
  process.env.MANINA_ACT_PLAN = "0"
  try {
    await f()
  } finally {
    delete process.env.MANINA_ACT_PLAN
  }
}

// On an iPhone the wait after an action ends as soon as the screen changed and held still: a page that went on moving
// after that picture (still on its way in) must not have the answer about it acted on.
test("iPhone: an answer about a picture taken early is not acted on when the screen moved since", async () => {
  const { device, did } = phone(false, "iphone")
  const early: boolean[] = []
  device.settle = async (_most, _signal, _keypad, asked) => (early.push(Boolean(asked)), asked ? "early" : "limit")
  // The page the second answer was asked about went on moving while it was asked: in place only after that answer.
  let page = 0
  device.frame = async () => png(540, 1170, (x, y) => (y < 300 * (page + 1) ? 255 : 0))
  const script = [
    answer({ step_text: "Tap A", point: { x: 100, y: 800 }, present_prob: 0.9 }),
    answer({ step: "step 2", step_text: "Tap B", point: { x: 300, y: 500 }, present_prob: 0.9 }),
    answer({ step: "step 2", step_text: "Tap B", point: { x: 200, y: 600 }, present_prob: 0.9 }),
    answer({ op: "DONE", step: "done" }),
  ]
  let asked = 0
  device.tap = async (x, y) => void (did.push(`tap ${x} ${y}`), page++)
  const actor: Actor = { id: "a", act: async () => (++asked === 2 && page++, script.shift()!), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  process.env.MANINA_EARLY_SETTLE = "1"
  const result = await runTask({ actor }, device, { goal: "Tap A then B", steps: "Tap A\nTap B", maxSteps: 10 }).finally(() => delete process.env.MANINA_EARLY_SETTLE)
  expect(did).toEqual(["tap 100 800", "tap 200 600"])
  // Once a picture moved, the run waits the whole time after every action: a page that keeps moving (a banner) would
  // have each answer thrown away.
  expect(early).toEqual([true, false, false])
  expect(result.steps.map((step) => step.op)).toEqual(["TAP", "TAP", "DONE"])
})

// On our test phone, "Open Settings and go to General" named back as the step on General's page: two swipes were
// made an Open of Settings through the search, back to its first page. The actor's own action decides, on any screen.
test("a step whose words name an app is not made an Open when the actor chose another action", async () => {
  const goal = "Go to General > Keyboard in Settings"
  for (const home of [false, true]) {
    const { device, did } = phone(true, "iphone")
    const left = [
      answer({ op: "OPEN", step_text: "Open Settings", app: "Settings" }),
      answer({ op: "SWIPE_UP", step_text: "Open Settings and go to General, then Keyboard" }),
      answer({ op: "DONE", step: "done" }),
    ]
    const actor: Actor = { id: "a", locate: nowhere, act: async () => left.shift() ?? answer({ op: "DONE", step: "done" }) }
    await run({ actor }, { ...device, onHomeScreen: async () => home }, { goal, mode: "always", maxSteps: 8 })
    expect(did.filter((d) => d === "open Settings")).toHaveLength(1)
    expect(did.includes("swipe up")).toBe(true)
  }
})

// On our test iPhone 8 Plus, the actor answered a TAP on General's page with the whole goal as the step's text; it was
// read as an Open of Settings through Spotlight, which did not come up, and the run ended.
test("a tap whose step repeats the goal is a tap, in English and in Chinese, and a real OPEN still opens", async () => {
  for (const [goal, echo] of [
    ["Open Settings, go to General, then open About", "Open Settings, go to General, then open About"],
    ["打开设置，进入通用，然后打开关于本机", "打开设置，进入通用，然后打开关于本机"],
  ] as const) {
    for (const home of [false, true]) {
      const { device, did } = phone(true, "iphone")
      const left = [answer({ op: "TAP", step_text: echo, point: { x: 270, y: 585 }, present_prob: 0.9 }), answer({ op: "DONE", step: "done" })]
      const actor: Actor = { id: "a", locate: nowhere, act: async () => left.shift() ?? answer({ op: "DONE", step: "done" }) }
      const result = await run({ actor }, { ...device, onHomeScreen: async () => home }, { goal, mode: "always", maxSteps: 4 })
      expect(did).toContain("tap 270 585")
      expect(did.some((d) => d.startsWith("open"))).toBe(false)
      expect(result.steps[0]?.op).toBe("TAP")
    }
    const { device, did } = phone(true, "iphone")
    const left = [answer({ op: "OPEN", step_text: echo, app: "Settings" }), answer({ op: "DONE", step: "done" })]
    const actor: Actor = { id: "a", locate: nowhere, act: async () => left.shift() ?? answer({ op: "DONE", step: "done" }) }
    await run({ actor }, device, { goal, mode: "always", maxSteps: 4 })
    expect(did.filter((d) => d.startsWith("open"))).toHaveLength(1)
  }
})

test("an unsure tap on the Home Screen, for a goal that names its app, opens the app instead of ending", async () => {
  const { device, did } = phone(true, "iphone")
  const steps = [answer({ op: "TAP", op_prob: 0.35, present_prob: 0.9, step_text: "Tap Text Replacement", point: { x: 100, y: 100 } })]
  const actor: Actor = { id: "a", locate: nowhere, act: async () => steps.shift() ?? answer({ op: "DONE", step: "done" }) }
  const result = await run({ actor }, { ...device, onHomeScreen: async () => !did.includes("open Settings") }, { goal: "Settings > General > Keyboard > Text Replacement", maxSteps: 6 })
  expect(did).toEqual(["open Settings"])
  expect(result.status).toBe("done")
})

test("with MANINA_ACTION_CHUNK=1, an action queued with an answer is made while the screen is still the one it was queued on", async () => {
  process.env.MANINA_ACTION_CHUNK = "1"
  try {
    const guard = { roi: "full", max_dhash_hamming: 4 }
    const queued = [{ op: "TAP", point: { x: 200, y: 600 }, guard }, { op: "TAP", point: { x: 300, y: 600 }, guard }]
    let asks = 0
    const actor: Actor = { id: "a", locate: nowhere, act: async () => (asks++ === 0 ? answer({ op: "TAP", step_text: "Tap 1", point: { x: 100, y: 600 }, present_prob: 1, queued_actions: queued }) : answer({ op: "DONE", step: "done" })) }
    const { device, did } = phone(false)
    await run({ actor }, device, { goal: "g", mode: "always", maxSteps: 6 })
    expect(did.filter((d) => d.startsWith("tap"))).toHaveLength(3)
    expect(asks).toBe(2)
    // A screen that changed after the first tap: the queue is dropped, and the actor is asked.
    asks = 0
    const { device: moving, did: done } = phone(false)
    // Another page after the tap: light bands where the first screen was dark.
    const page = { ...moving, frame: async () => png(540, 1170, (x, y) => (done.length > 0 && Math.floor(y / 140) % 2 === 0 && x < 270 ? 255 : 0)) }
    await run({ actor }, page, { goal: "g", mode: "always", maxSteps: 6 })
    expect(done.filter((d) => d.startsWith("tap"))).toHaveLength(1)
  } finally {
    delete process.env.MANINA_ACTION_CHUNK
  }
})

test("a step whose act got no answer in its try asks again with the same key, and taps once, billed once", async () => {
  // The API as it keeps a key: the first act answered late (after the client's try), the second gets it replayed.
  const done = new Map<string, boolean>()
  const seen = { acts: 0, charges: 0, replays: 0 }
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      if (req.method === "GET") return new Response("")
      if (new URL(req.url).pathname !== "/api/playground/act") return Response.json({ plan: ["Tap WLAN"] })
      seen.acts++
      const key = req.headers.get("idempotency-key") ?? ""
      const answer = { op: "TAP", op_prob: 0.9, step: "step 1", step_text: "Tap WLAN", point: { x: 270, y: 585 }, present_prob: 0.9 }
      if (done.get(key) === false) return Response.json({ error: { code: "idempotency_in_progress" } }, { status: 409, headers: { "Retry-After": "0.2" } })
      if (done.get(key)) return (seen.replays++, Response.json(answer, { headers: { "X-Idempotency-Replayed": "true" } }))
      done.set(key, false)
      seen.charges++
      if (seen.charges === 1) await Bun.sleep(400)
      done.set(key, true)
      return Response.json(answer)
    },
  })
  try {
    const brain = maninaBrain(new Client(Session.fake(`http://127.0.0.1:${api.port}`), 8_000, 10_000, 350))
    const { device, did } = phone(true)
    await withoutModelPlans(() => run({ actor: brain }, device, { goal: "Open WLAN", steps: "Tap WLAN", maxSteps: 1, ask: async () => true }).then(() => {}))
    expect(did.filter((d) => d.startsWith("tap"))).toHaveLength(1)
    expect(seen).toMatchObject({ charges: 1, replays: 1 })
  } finally {
    api.stop(true)
  }
})

// On our test simulator (iOS 27.3), "Open Settings and turn on 24-Hour Time": the General page has no "Date & Time",
// and "Swipe up" on a page that did not move was made 70 times, until the step limit.
test("swipes one way that move nothing: the planner is told the page ends there, and the run ends as stuck, not at the step limit", async () => {
  const { device, did } = phone(false)
  // A list at its end: each swipe shows the scroll bar at the right edge for a moment, or not; nothing else moves.
  let swipes = 0
  device.swipe = async (direction) => void (did.push("swipe " + direction), swipes++)
  device.frame = async () => png(540, 1170, (x, y) => (y > 300 && y < 700 && x < 400 ? 200 : x > 530 && y > 200 && y < 500 && swipes % 2 ? 160 : 0))
  const told: string[] = []
  const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => (ask.history && told.push(ask.history), '1. Swipe up\n2. Tap "Date & Time"') }
  const actor: Actor = { id: "a", act: async () => answer({ op: "SWIPE_UP", step_text: "Swipe up" }), locate: nowhere }
  const result = await run({ actor, planner }, device, { goal: "Open Settings > General and turn on 24-Hour Time", mode: "auto", maxSteps: 100 })
  expect(result.status).toBe("needs")
  expect(result.text).toMatch(/end of the page/)
  expect(did.filter((what) => what === "swipe up").length).toBeLessThanOrEqual(6)
  expect(told.some((text) => /page ends there/.test(text))).toBe(true)
})

test("swipes that move the page are not taken for the page's end", async () => {
  const { device, did } = phone(true)
  const script = [...Array(6).fill(answer({ op: "SWIPE_UP", step_text: "Swipe up" })), answer({ op: "DONE", step: "done" })]
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: nowhere }
  const result = await run({ actor }, device, { goal: "g", steps: "Swipe up", mode: "auto", maxSteps: 20 })
  expect(did.filter((what) => what === "swipe up").length).toBe(6)
  expect(result.status).toBe("done")
})

// On our test simulator, whose keyboard is the Mac's (none on the screen): "Tap \"go\"" after an address was typed in
// Safari tapped the page under the field, and the run went round the address bar 40-50 steps.
test("simulator: a tap on go right after typing presses Return; a phone that shows its keyboard taps it", async () => {
  for (const noKeyboard of [true, false]) {
    const { device, did } = phone(true, noKeyboard ? "simulator" : "adb")
    Object.assign(device, { noKeyboard })
    device.pressKey = async (key) => void did.push("key " + key)
    const script = [answer({ op: "TYPE", step: "step 1", step_text: "Type the address" }), answer({ op: "WAIT", step: "step 2" }), answer({ step: "step 2", step_text: 'Tap "go"', point: { x: 450, y: 930 }, present_prob: 0.6 }), answer({ op: "DONE", step: "done" })]
    const actor: Actor = { id: "a", act: async () => script.shift()!, locate: nowhere }
    await run({ actor }, device, { goal: "g", steps: 'Type "example.com"\nTap "go"', mode: "auto", maxSteps: 10 })
    expect(did.at(-1)).toBe(noKeyboard ? "key enter" : "tap 450 930")
  }
})

test("iPhone Date & Time needs a visible time zone value before accepting the planner's answer", async () => {
  for (const [query, value, status] of [
    ["Show the current time zone", "", "needs"],
    ["Show the current time zone", "London", "done"],
    ["Is Set Automatically on?", "", "done"],
  ] as const) {
    const { device } = phone(true, "iphone")
    device.texts = async () => [
      { text: "Date & Time", left: 0.35, right: 0.65, top: 0.05, bottom: 0.07 },
      { text: "Time Zone", left: 0.1, right: 0.3, top: 0.32, bottom: 0.35 },
      { text: "London", left: 0.55, right: 0.9, top: 0.38, bottom: 0.42 },
      ...(value ? [{ text: value, left: 0.65, right: 0.9, top: 0.32, bottom: 0.35 }] : []),
    ]
    const actor: Actor = { id: "a", act: async () => answer({ op: "DONE", step: "done" }), locate: nowhere }
    const planner: Planner = { id: "p", sees: true, plan: async ({ ask }) => ask.kind === "check" ? "DONE: London" : "1. Wait for the page" }
    const result = await run({ actor, planner }, device, { goal: query + " on the Date & Time page in Settings", maxSteps: 2 })
    expect(result.status).toBe(status)
    if (status === "needs") expect(result.steps.at(-1)?.op).toBe("CHECK")
  }
})

test("a read-only goal stops before a switch tap, even when a swipe used the same plan line", async () => {
  const { device, did } = phone(true, "iphone")
  const line = 'Tap the switch next to "Set Automatically"'
  const planner: Planner = { id: "p", sees: true, plan: async () => "1. " + line }
  const script = [
    answer({ op: "SWIPE_UP", step_text: line }),
    answer({ step_text: line, point: { x: 455, y: 319 }, present_prob: 1 }),
  ]
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: nowhere }
  let stats: RunStats | undefined
  const result = await run({ actor, planner }, device, {
    goal: "Show the current time zone on the Date & Time page in Settings without changing anything.",
    mode: "auto", maxSteps: 2, onStats: (s) => (stats = s),
  })
  expect(result.status).toBe("needs")
  expect(stats).toMatchObject({ failure_code: "final_step", failure_stage: "run.decide" })
  expect(result.steps.at(-1)?.at).toBeUndefined()
  expect(did).toEqual(["swipe up"])
})

test.each([
  ["Show the current time zone without changing anything.", 'Tap "Set Automatically"', "Tap here", false],
  ["查看时区", "点击这里", "点击「自动设置」", false],
  ["Check the time zone and disable Set Automatically", 'Tap "Set Automatically"', "Tap here", true],
  ["Is Set Automatically enabled?", "Tap the switch", "Tap here", false],
  ["Set Automatically is on?", "Tap the switch", "Tap here", false],
  ["How do I turn Wi-Fi off?", "Tap here", "Turn off Wi-Fi", false],
  ["Do not change anything", "Tap here", "Tap the Wi-Fi switch", false],
  ["Check Wi-Fi, do not disable it", "Tap here", "Disable Wi-Fi", false],
  ["自动设置是否开启？", "点击自动设置开关", "点击这里", false],
  ["查看时区，不要关闭自动设置", "点击这里", "关闭自动设置", false],
  ["Check Wi-Fi and turn it off", "Turn off Wi-Fi", "Tap the switch", true],
  ["Can you enable Wi-Fi?", "Tap here", "Enable Wi-Fi", true],
  ["查看设置，然后关闭自动设置", "点击这里", "关闭自动设置开关", true],
  ["Show the time zone", "Tap Date & Time", "Tap Date & Time", true],
  ["查看时区", "关闭弹窗", "点击关闭弹窗", true],
  ["Read the news", "Switch to the News tab", "Tap News", true],
] as const)("switch permission comes from the goal: %s", async (goal, plan, text, allowed) => {
  const { device, did } = phone(true)
  const planner: Planner = { id: "p", plan: async () => "1. " + plan }
  const actor: Actor = { id: "a", act: async () => answer({ step_text: text, point: { x: 455, y: 319 }, present_prob: 1 }), locate: nowhere }
  const result = await run({ actor, planner }, device, { goal, mode: "always", maxSteps: 1 })
  expect(did).toEqual(allowed ? ["tap 455 319"] : [])
  if (!allowed) expect(result.status).toBe("needs")
})

test("a read-only tap on an iPhone switch is stopped even when the model only says Tap here", async () => {
  for (const on of [true, false]) {
    const { device, did } = phone(true, "iphone")
    device.frame = async () => png(540, 960, (x, y) => {
      if (Math.hypot(x - (on ? 469 : 443), y - 260) < 17) return 255
      return Math.hypot(Math.max(0, Math.abs(x - 456) - 13), y - 260) < 20 ? (on ? 150 : 237) : 254
    })
    for (const [goal, y, blocked] of [
      ["Show the current time zone", 260, true],
      ["Show the current time zone", 322, false],
      ["Check the time zone and turn the switch off", 260, false],
    ] as const) {
      did.length = 0
      const actor: Actor = { id: "a", act: async () => answer({ step_text: "Tap here", point: { x: 460, y }, present_prob: 1 }), locate: nowhere }
      const result = await run({ actor }, device, { goal, mode: "auto", maxSteps: 1 })
      expect(did).toEqual(blocked ? [] : [`tap 460 ${y}`])
      if (blocked) expect(result.status).toBe("needs")
    }
  }
})

// On our test iPhone 8 Plus, a plan whose first line was "Open Settings" ran on Settings' own page: the open went
// through Spotlight, which does not come up inside an app, and the run ended. An app in front is not opened again.
const word = (text: string, left: number, top: number) => ({ text, left, right: left + 0.04 * text.length, top, bottom: top + 0.03 })
const settingsRoot = (title: string, rows: string[]) => [word(title, 0.42, 0.04), ...rows.map((row, i) => word(row, 0.2, 0.2 + 0.07 * i))]
const homeScreen = [word("Calendar", 0.3, 0.8), word("Settings", 0.6, 0.8), word("Photos", 0.3, 0.6)]

test("an Open of Settings is skipped when Settings is in front, in English and in Chinese, and not when it is not", async () => {
  const cases: [string, string, ReturnType<typeof word>[], boolean][] = [
    ["Open Settings, go to General, then open About", "Open Settings", settingsRoot("Settings", ["General", "Control Center", "Accessibility"]), true],
    ["\u6253\u5f00\u8bbe\u7f6e\uff0c\u8fdb\u5165\u901a\u7528", "\u6253\u5f00\u8bbe\u7f6e", settingsRoot("\u8bbe\u7f6e", ["\u901a\u7528", "\u63a7\u5236\u4e2d\u5fc3", "\u8f85\u52a9\u529f\u80fd"]), true],
    ["Open Settings, go to General", "Open Settings", homeScreen, false],
  ]
  for (const [goal, step, tokens, skipped] of cases) {
    const { device, did } = phone(true, "iphone")
    const left = [answer({ op: "OPEN", step_text: step, app: step.includes("Settings") ? "Settings" : "\u8bbe\u7f6e" }), answer({ op: "TAP", step_text: "Tap General", point: { x: 270, y: 585 }, present_prob: 0.9 }), answer({ op: "DONE", step: "done" })]
    const actor: Actor = { id: "a", locate: nowhere, act: async () => left.shift() ?? answer({ op: "DONE", step: "done" }) }
    await run({ actor }, { ...device, texts: async () => tokens }, { goal, mode: "always", maxSteps: 6 })
    expect(did.some((d) => d.startsWith("open"))).toBe(!skipped)
    expect(did).toContain("tap 270 585")
  }
})

test("an Open that fails for want of Spotlight is made again from the Home Screen, once; failing again, the run ends as before", async () => {
  for (const twice of [false, true]) {
    const { device, did } = phone(true, "iphone")
    let opens = 0
    const open = async (app: string) => {
      did.push("open " + app)
      if (twice || opens++ === 0) throw coded(new InputError("Spotlight did not come up"), "spotlight_failed", "iphone.open", { retries: 2 })
    }
    const left = [answer({ op: "OPEN", step_text: "Open Calendar", app: "Calendar" }), answer({ op: "DONE", step: "done" })]
    const actor: Actor = { id: "a", locate: nowhere, act: async () => left.shift() ?? answer({ op: "DONE", step: "done" }) }
    const result = await run({ actor }, { ...device, open }, { goal: "Open Calendar", mode: "always", maxSteps: 4 })
    expect(did.filter((d) => d === "open Calendar")).toHaveLength(2)
    expect(did).toContain("home")
    expect(result.status).toBe(twice ? "needs" : "done")
  }
})
