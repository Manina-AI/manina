import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ApiError, coded, InputError, isFinalStep, ProviderError, listRuns, readAct, run, saveRun, type Actor, type Device, type Planner, type RunEvent, type RunStats } from "../src/index.ts"
import { png } from "./png.ts"

/** A fake phone; it counts what it was asked to do, and its screen changes only when `live`. */
function phone(live = false) {
  const did: string[] = []
  let screen = 0
  const act = (what: string) => async () => {
    did.push(what)
    if (live) screen++
  }
  const device: Device = {
    name: "test phone",
    id: "test",
    source: "adb",
    frame: async () => png(540, 1170, (x, y) => (y > 100 && y < 100 + 40 * (screen % 20 + 1) && live ? 255 : 0)),
    tap: async (x, y) => act(`tap ${x} ${y}`)(),
    press: async (x, y, ms) => act(`press ${x} ${y} ${ms}`)(),
    swipe: async (direction) => act("swipe " + direction)(),
    back: act("back"),
    home: act("home"),
    type: async (text) => act("type " + text)(),
    open: async (app) => act("open " + app)(),
  }
  return { device, did }
}

const answer = (fields: object) => readAct({ op: "TAP", op_prob: 0.95, step: "step 1", latency_ms: 1, ...fields })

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

test("a plan is followed to done: open by name, tap in device pixels, type the quoted text", async () => {
  const script = [
    answer({ step_text: "打开设置" }),
    answer({ step: "step 2", step_text: "Tap WLAN", point: { x: 270, y: 585 }, present_prob: 0.9 }),
    answer({ op: "TYPE", step: "step 3", step_text: 'Type "hello"' }),
    answer({ op: "DONE", step: "done" }),
  ]
  const asked: string[] = []
  const planner: Planner = {
    id: "p",
    plan: async ({ ask }) => (asked.push(ask.kind), ask.kind === "type" ? "hello" : '1. 打开设置\n2. Tap WLAN\n3. Type "hello"'),
  }
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const { device, did } = phone(true)
  const events: RunEvent[] = []
  const result = await run({ actor, planner }, device, { goal: "g", onEvent: (e) => events.push(e) })
  expect(result.status).toBe("done")
  expect(did).toEqual(["open 设置", "tap 270 585", "type hello"])
  expect(asked).toEqual(["plan", "type"])
  expect(result.steps.map((s) => s.op)).toEqual(["TAP", "TAP", "TYPE", "DONE"])
  // "planning" is said for the plan, not for the text one step types
  expect(events.map((e) => e.type)).toEqual(["planning", "plan", "step", "step", "step", "step", "end"])
}, 20_000)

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

test("a stopped run ends as stopped, and a run that goes nowhere ends at the limit", async () => {
  const actor: Actor = { id: "a", act: async () => answer({ op: "BACK", step_text: "Go back" }), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  const stop = new AbortController()
  const { device } = phone(true)
  const going = run({ actor }, device, { goal: "g", steps: "Go back", signal: stop.signal })
  setTimeout(() => stop.abort(), 200)
  expect((await going).status).toBe("stopped")
  expect(await run({ actor }, phone(true).device, { goal: "g", steps: "Go back", maxSteps: 2 })).toMatchObject({ status: "max_steps", steps: { length: 2 } })
})

test("a step that sends, pays or deletes is the person's unless they said otherwise", async () => {
  expect(["Tap Send", "点击 发送", "Tap 支付", "Delete the note", "点击确认", "Tap the button that sends the draft", "Tap OK to have it deleted"].every(isFinalStep)).toBe(true)
  expect(["Tap WLAN", "Open Settings", "打开支付宝", "Type \"send me the file\" later"].map(isFinalStep)).toEqual([false, false, false, true])
  const sending = (): Actor => ({
    id: "a",
    act: async () => answer({ step_text: "Tap Send", point: { x: 270, y: 585 }, present_prob: 0.9 }),
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  })
  // Nobody to ask, and the goal does not ask for it: the step is left for the person.
  const alone = phone(true)
  expect(await run({ actor: sending() }, alone.device, { goal: "g", steps: "Tap Send", mode: "auto" })).toMatchObject({ status: "needs", text: expect.stringContaining("Tap Send") })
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
  // The plan's own words count when the actor leaves the step's text out, and before a guess at an unsure step.
  for (const reply of [{ point: { x: 270, y: 585 }, present_prob: 0.9 }, { op_prob: 0.3, step_text: 'Type "DELETE"' }]) {
    const quiet = phone(true)
    const actor: Actor = { ...sending(), act: async () => answer(reply) }
    expect((await run({ actor }, quiet.device, { goal: "g", steps: 'Type "DELETE" to confirm' })).status).toBe("needs")
    expect(quiet.did).toEqual([])
  }
  // Not asked: the goal itself asks for it ("auto"), or nothing is asked ("always").
  for (const o of [{ goal: "Send the draft", mode: "auto" }, { goal: "g", mode: "always" }] as const) {
    const free = phone(true)
    await run({ actor: sending() }, free.device, { ...o, steps: "Tap Send", maxSteps: 1 })
    expect(free.did).toEqual(["tap 270 585"])
  }
  // "auto" still leaves it when the goal asks for something else, or says not to; so does a mode nobody knows.
  for (const o of [{ goal: "Delete the draft", mode: "auto" }, { goal: "Review the draft, do not send it", mode: "auto" }, { goal: "Send the draft", mode: "aks" as "ask" }] as const) {
    const kept = phone(true)
    expect((await run({ actor: sending() }, kept.device, { ...o, steps: "Tap Send" })).status).toBe("needs")
    expect(kept.did).toEqual([])
  }
  // A step number past the plan's end is its last step.
  const past = phone(true)
  const actor: Actor = { ...sending(), act: async () => ({ ...answer({ point: { x: 270, y: 585 }, present_prob: 0.9 }), step: "step 2" }) }
  expect((await run({ actor }, past.device, { goal: "g", steps: "Tap Delete" })).status).toBe("needs")
  expect(past.did).toEqual([])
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
}, 30_000)

test("runs are kept newest first", () => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
  const one = { id: "1", at: "", goal: "a", phone: "p", planner: "auto" as const, plan: "", status: "done" as const, seconds: 1, steps: [] }
  saveRun(one)
  saveRun({ ...one, id: "2" })
  expect(listRuns().map((r) => r.id)).toEqual(["2", "1"])
  delete process.env.MANINA_CONFIG_DIR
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
  const result = await run({ actor, planner }, device, { goal: "open a result", messages: () => waiting.splice(0), onEvent: (e) => events.push(e) })
  expect(result.status).toBe("done")
  // the step in flight finished on the old plan; the next one is from the new plan
  expect(result.steps.map((s) => s.text)).toEqual(["Tap the first result", "Tap the second result", undefined])
  expect(did.length).toBe(2)
  expect(events.map((e) => (e.type === "plan" ? `plan ${e.why ?? ""}` : e.type))).toEqual(["planning", "plan ", "step", "message", "planning", "plan replanned for your message", "step", "step", "end"])
  expect(planned[0]).toBe("plan: open a result")
  expect(planned[1]).toStartWith("replan: open a result\n")
  expect(planned[1]).toEndWith("- not that one, the second result")
  expect(goals[0]).toBe("open a result")
  expect(goals[1]).toEndWith("- not that one, the second result")
  // the record keeps the goal as it was given, and what was sent
  expect(result.goal).toBe("open a result")
  expect(result.messages).toEqual(["not that one, the second result"])
}, 20_000)

test("with no planner, or with the person's own steps, the plan stays and the run says so: the message goes to the actor with the goal, and not into the plan", async () => {
  for (const steps of [undefined, "Tap the first result"]) {
    const seen: { goal: string; plan: string }[] = []
    let waiting: string[] = []
    const actor: Actor = {
      id: "a",
      act: async ({ goal, plan }) => {
        seen.push({ goal, plan })
        if (seen.length === 1) waiting.push("the second one, booking ref 12345")
        return seen.length < 2 ? answer({ step_text: "Tap", point: { x: 100, y: 100 }, present_prob: 0.9 }) : answer({ op: "DONE", step: "done" })
      },
      locate: nowhere,
    }
    const events: RunEvent[] = []
    // a goal of two lines is two steps, as it was before messages
    const result = await run({ actor }, phone(true).device, { goal: "Tap Settings\nTap Wi-Fi", steps, messages: () => waiting.splice(0), onEvent: (e) => events.push(e) })
    expect(result.status).toBe("done")
    expect(seen[1]!.goal).toEndWith("- the second one, booking ref 12345")
    const plan = steps ? "1. Tap the first result" : "1. Tap Settings\nTap Wi-Fi"
    expect(seen.map((s) => s.plan)).toEqual([plan, plan])
    // the plan is what the account's History is sent: nothing of the message is in it
    expect(result.plan).toBe(plan)
    const said = steps ? "your own steps are kept as you wrote them: they stay, and the message goes to each step with the goal" : "there is no planner to write the plan again: it stays, and the message goes to each step with the goal"
    expect(events.filter((e) => e.type === "note").map((e) => e.type === "note" && e.text)).toEqual([said])
  }
}, 20_000)

test("a plan that cannot be written again for a message stays, and the run says so before it acts", async () => {
  let plans = 0
  const planner: Planner = {
    id: "p",
    plan: async () => {
      if (plans++ > 0) throw new Error("down")
      return "1. Tap the first result"
    },
  }
  const plansSeen: string[] = []
  let waiting: string[] = []
  const actor: Actor = {
    id: "a",
    act: async ({ plan }) => (plansSeen.push(plan) === 1 ? (waiting.push("the second one"), answer({ step_text: "Tap", point: { x: 100, y: 100 }, present_prob: 0.9 })) : answer({ op: "DONE", step: "done" })),
    locate: nowhere,
  }
  const events: RunEvent[] = []
  await run({ actor, planner }, phone(true).device, { goal: "g", messages: () => waiting.splice(0), onEvent: (e) => events.push(e) })
  expect(plansSeen).toEqual(["1. Tap the first result", "1. Tap the first result"])
  const texts = events.map((e) => (e.type === "note" ? e.text : e.type))
  expect(texts.indexOf("message")).toBeLessThan(texts.findIndex((t) => t.startsWith("the plan could not be written again")))
  expect(texts.findIndex((t) => t.startsWith("the plan could not be written again"))).toBeLessThan(texts.lastIndexOf("step"))
}, 20_000)

test("once a message was sent, a step that sends something is asked about in auto mode, whatever the goal and the message say", async () => {
  // the goal asked for it and the message took it back; the goal did not and the message names it; and one that asks for it outright
  for (const [goal, message] of [["Send the reply", "Actually, keep it as a draft instead"], ["Prepare a draft", "Where is the Send button?"], ["Write the reply", "and send it"]]) {
    const asked: string[] = []
    const { device, did } = phone(true)
    let waiting = [message!]
    const actor: Actor = { id: "a", act: async () => answer({ step_text: "Tap Send", point: { x: 100, y: 100 }, present_prob: 0.9 }), locate: nowhere }
    const result = await run({ actor }, device, { goal: goal!, steps: "Tap Send", mode: "auto", messages: () => waiting.splice(0), ask: async (question) => (asked.push(question), false) })
    expect(result.status).toBe("needs")
    expect(asked).toEqual(["This step publishes, sends, pays or deletes: Tap Send. Do it?"])
    expect(did).toEqual([])
  }
  // with no message, the goal's own asking stands, as before
  const { device, did } = phone(true)
  let n = 0
  const actor: Actor = { id: "a", act: async () => (n++ ? answer({ op: "DONE", step: "done" }) : answer({ step_text: "Tap Send", point: { x: 100, y: 100 }, present_prob: 0.9 })), locate: nowhere }
  expect((await run({ actor }, device, { goal: "Send the reply", steps: "Tap Send", mode: "auto", messages: () => [] })).status).toBe("done")
  expect(did.length).toBe(1)
}, 20_000)

test("a message starts the count of idle steps over: the changed task is not stuck because the one before it was", async () => {
  let n = 0
  let waiting: string[] = []
  const actor: Actor = {
    id: "a",
    act: async () => {
      // four waits on a screen that stays the same, a message, one more wait, then the tap
      if (++n === 4) waiting.push("tap the other one")
      return n <= 5 ? answer({ op: "WAIT", step_text: "Wait" }) : n === 6 ? answer({ step_text: "Tap", point: { x: 100, y: 100 }, present_prob: 0.9 }) : answer({ op: "DONE", step: "done" })
    },
    locate: nowhere,
  }
  const { device, did } = phone()
  const result = await run({ actor }, device, { goal: "g", steps: "Wait\nTap", messages: () => waiting.splice(0) })
  expect(did.length).toBe(1)
  expect(result.status).toBe("done")
}, 40_000)

test("a run's stats are counts, totals and codes: the actions by kind, the screen that stayed, the pointer's corrections, the planner's failures", async () => {
  const script = [
    answer({ step_text: "Tap A", point: { x: 100, y: 100 }, present_prob: 0.9, confidence: 0.9 }),
    answer({ step_text: "Tap A", point: { x: 100, y: 100 }, present_prob: 0.9 }),
    answer({ op: "SWIPE_UP", step: "step 2", step_text: "Scroll" }),
    answer({ op: "DONE", step: "done" }),
  ]
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  let plans = 0
  const planner: Planner = {
    id: "p",
    plan: async () => {
      if (plans++ === 0) throw new ApiError("unavailable", 503)
      return "1. Tap A\n2. Scroll"
    },
  }
  const { device } = phone()
  const aim = { corrections: 0, notFound: 0, gaveUp: 0 }
  const iphoneLike: Device = {
    ...device,
    aim,
    tap: async (x, y) => {
      await device.tap(x, y)
      aim.corrections += 2
      aim.gaveUp++
    },
  }
  let stats: RunStats | undefined
  const result = await run({ actor, planner }, iphoneLike, { goal: "g", onStats: (s) => (stats = s) })
  expect(result.status).toBe("done")
  expect(stats).toMatchObject({
    failure_code: "none", failure_stage: "none", error_class: "none", steps: 4, actions: 3, taps: 2, swipes: 1, unchanged: 3, taps_unchanged: 2,
    taps_corrected: 2, pointer_corrections: 4, pointer_gave_up: 2, plan_failures: 1, plan_failure_code: "account_unavailable", steps_done: 4,
  })
}, 20_000)

test("a run that needs the person says why as a code, at which step and action", async () => {
  const actor: Actor = {
    id: "a",
    act: async () => answer({ step_text: "点关于手机", point: null, present_prob: 0.1, confidence: 0.1 }),
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  let stats: RunStats | undefined
  await run({ actor }, phone().device, { goal: "g", mode: "always", onStats: (s) => (stats = s) })
  // The step that ended it is not one done.
  expect(stats).toMatchObject({ failure_code: "offscreen", failure_stage: "run.decide", failed_step: 1, failed_action: "handback", failed_confidence: 0.1, steps_done: 0 })
})

/** A phone whose Spotlight never comes up: opening an app fails as the iPhone says it does. */
function noSpotlight() {
  const { device, did } = phone()
  const open = async () => {
    throw coded(new InputError("Spotlight did not come up"), "spotlight_failed", "iphone.open", { retries: 2 })
  }
  return { device: { ...device, open }, did }
}

test("a step the phone could not do ends the task with the phone's own code, place and retries, and is not a step done", async () => {
  const actor: Actor = { id: "a", act: async () => answer({ step_text: "打开设置" }), locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  let stats: RunStats | undefined
  const result = await run({ actor }, noSpotlight().device, { goal: "g", onStats: (s) => (stats = s) })
  expect(result.status).toBe("needs")
  expect(stats).toMatchObject({
    failure_code: "spotlight_failed", failure_stage: "iphone.open", error_class: "InputError", call_retries: 2,
    failed_step: 1, failed_action: "open", steps_done: 0, actions: 0, opens: 0, by_person: 0,
  })
})

test("a step the person did when the phone could not is theirs, not counted as the phone's too", async () => {
  const script = [answer({ step_text: "打开设置" }), answer({ op: "DONE", step: "done" })]
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  let stats: RunStats | undefined
  const result = await run({ actor }, noSpotlight().device, { goal: "g", ask: async () => true, onStats: (s) => (stats = s) })
  expect(result.status).toBe("done")
  expect(result.steps[0]!.by).toBe("you")
  expect(stats).toMatchObject({ by_person: 1, actions: 0, opens: 0, steps_done: 2, failure_code: "none" })
}, 10_000)

test("a model that fails is timed, and a step that fails before the model answers has made no attempt", async () => {
  let calls = 0
  const actor: Actor = {
    id: "a",
    act: async () => {
      // The same plan step twice, then a model that refuses after a while.
      if (calls++ < 2) return answer({ step_text: "Tap A", point: { x: 100, y: 100 }, present_prob: 0.9 })
      await Bun.sleep(225)
      throw coded(new ProviderError("refused"), "model_refused", "provider.http", { status: 400 })
    },
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  let stats: RunStats | undefined
  const result = await run({ actor }, phone(true).device, { goal: "g", onStats: (s) => (stats = s) })
  expect(result.status).toBe("error")
  expect(stats).toMatchObject({ failure_code: "model_refused", http_status: 400, failed_step: 3, failed_action: "none", step_attempts: 0, steps_done: 2 })
  expect(stats!.model_ms).toBeGreaterThanOrEqual(200)
}, 10_000)
