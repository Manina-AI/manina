import { expect, test } from "bun:test"
import { readAct, run as runTask, type Actor, type Device, type Planner } from "../src/index.ts"
import { png } from "./png.ts"

const run: typeof runTask = (brain, device, options) => runTask(brain, device, { pauses: { settle: 0, wait: 0 }, ...options })

/** A keypad screen whose display grows a band per key, or another page altogether. */
const keypad = (keys: number) => png(540, 1170, (x, y) => (y < 48 ? 160 : y >= 210 && y < 210 + keys * 12 && x >= 60 && x <= 480 ? 40 : 176))
const otherPage = () => png(540, 1170, (x, y) => ((x >> 4) + (y >> 4)) % 2 === 0 ? 230 : 60)
/** Settings with its search bar, focused with a keyboard under it. */
const search = (focused: boolean) =>
  png(540, 1170, (x, y) => {
    if (x >= 28 && x <= 512 && y >= 130 && y <= 186) return focused ? (x < 34 || x > 506 || y < 136 || y > 180 ? 30 : 252) : 230
    if (focused && y >= 700) return ((x >> 5) + (y >> 5)) % 2 === 0 ? 245 : 75
    return y < 48 ? 160 : 176
  })

const device = (over: Partial<Device>): Device => ({
  name: "test phone",
  id: "test",
  source: "iphone",
  frame: async () => keypad(0),
  settle: async () => "still",
  tap: async () => {},
  press: async () => {},
  swipe: async () => {},
  back: async () => {},
  home: async () => {},
  type: async () => {},
  open: async () => {},
  ...over,
})

const chunkAnswer = (now: object) =>
  readAct({
    now,
    predict_eligible: true,
    predict_type: "SAME_SCREEN_CHUNK",
    chunk_actions: [
      { op: "TAP", point: { x: 150, y: 900 }, target: "5", confidence: 0.97 },
      { op: "TAP", point: { x: 400, y: 800 }, target: "×", confidence: 0.97 },
    ],
    commit_guard: { blocked: false },
  })

test("SAME_SCREEN_CHUNK: the `now` tap is made first, then chunk_actions in order", async () => {
  let keys = 0
  const did: string[] = []
  let calls = 0
  const actor: Actor = {
    id: "manina",
    act: async () =>
      ++calls === 1
        ? chunkAnswer({ op: "TAP", op_prob: 0.98, step: "step 1", step_text: 'Tap "C"', point: { x: 60, y: 540 }, present_prob: 0.99, target: "C" })
        : readAct({ op: "DONE", op_prob: 0.99, step: "done" }),
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const res = await run({ actor }, device({ frame: async () => keypad(keys), tap: async (x, y) => void (did.push(`${x},${y}`), keys++) }), {
    goal: "5 times",
    steps: '1. Tap "C"\n2. Tap "5"\n3. Tap "×"',
    mode: "auto",
    maxSteps: 8,
  })
  expect(res.status).toBe("done")
  expect(did).toEqual(["60,540", "150,900", "400,800"])
  expect(res.steps.slice(0, 3).map((s) => s.text)).toEqual(['Tap "C"', 'Tap "5"', 'Tap "×"'])
  // One model call for all three keys (the plan done in order needs no second ask).
  expect(calls).toBe(1)
})

test("SAME_SCREEN_CHUNK: an answer the run made otherwise (Home for \"Press Home\") arms no chunk, so chunk_actions[0] is never tapped in place of `now`", async () => {
  const did: string[] = []
  let calls = 0
  const actor: Actor = {
    id: "manina",
    act: async () => {
      calls++
      if (calls === 1) return chunkAnswer({ op: "TAP", op_prob: 0.98, step: "step 1", step_text: "Press Home", point: { x: 270, y: 1100 }, present_prob: 0.99 })
      return readAct({ op: "DONE", op_prob: 0.99, step: "done" })
    },
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const res = await run({ actor }, device({ tap: async (x, y) => void did.push(`tap ${x},${y}`), home: async () => void did.push("home") }), {
    goal: "Go home",
    steps: "1. Press Home\n2. Tap Settings",
    mode: "auto",
    maxSteps: 4,
  })
  expect(did[0]).toBe("home")
  // The chunk was for the screen a tap at (270, 1100) would leave: nothing of it is tapped, the actor is asked again.
  expect(did).not.toContain("tap 150,900")
  expect(calls).toBeGreaterThanOrEqual(2)
  expect(res.steps[1]?.op).not.toBe("TAP")
})

test("SAME_SCREEN_CHUNK: no chunk tap once `now` led to another page", async () => {
  let page = false
  const did: string[] = []
  let calls = 0
  const actor: Actor = {
    id: "manina",
    act: async () =>
      ++calls === 1
        ? chunkAnswer({ op: "TAP", op_prob: 0.98, step: "step 1", step_text: "Tap 1", point: { x: 60, y: 820 }, present_prob: 0.99, target: "1" })
        : readAct({ op: "DONE", op_prob: 0.99, step: "done" }),
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  await run({ actor }, device({ frame: async () => (page ? otherPage() : keypad(0)), tap: async (x, y) => void (did.push(`${x},${y}`), (page = true)) }), {
    goal: "keys",
    steps: "1. Tap 1\n2. Tap 5\n3. Tap ×",
    mode: "auto",
    maxSteps: 4,
  })
  expect(did[0]).toBe("60,820")
  expect(did).not.toContain("150,900")
  expect(calls).toBe(2)
})

test("FOCUS_THEN_TYPE: the screen changing after the focus and before the type drops the prediction (nothing typed into the new page)", async () => {
  // Tap the search bar: the first picture after it shows the bar focused with its keyboard (the prediction verifies
  // on it), then another page comes over it before the type is made.
  let after = -1
  const did: string[] = []
  const notes: string[] = []
  let calls = 0
  const actor: Actor = {
    id: "manina",
    act: async () => {
      calls++
      if (calls === 1)
        return readAct({
          now: { op: "TAP", op_prob: 0.97, step: "step 1", step_text: "Tap the search bar", box: [28, 130, 512, 186], point: { x: 270, y: 158 }, present_prob: 0.99 },
          predict_eligible: true,
          predict_type: "FOCUS_THEN_TYPE",
          predict_next: { op: "TYPE", kind: "FOCUS_THEN_TYPE", text: "WLAN", guard: { prev_box: [28, 130, 512, 186], forbid_center_alert: true } },
        })
      return readAct({ op: "DONE", op_prob: 0.99, step: "done" })
    },
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const planner: Planner = { id: "manina", sees: true, plan: async ({ ask }) => (ask.kind === "check" ? "DONE" : '1. Tap the search bar\n2. Type "WLAN"') }
  const res = await run({ actor, planner }, device({
    source: "adb",
    frame: async () => (after < 0 ? search(false) : after++ === 0 ? search(true) : otherPage()),
    tap: async (x, y) => void (did.push(`tap ${x} ${y}`), (after = 0)),
    type: async (text) => void did.push(`type ${text}`),
  }), { goal: "Search for WLAN", mode: "auto", maxSteps: 6, onEvent: (e) => void (e.type === "note" && notes.push(e.text)) })
  expect(did).toEqual(["tap 270 158"])
  expect(notes.some((n) => /moved after the prediction was verified, before TYPE/.test(n))).toBe(true)
  expect(res.steps.some((s) => s.op === "TYPE")).toBe(false)
  // The actor was asked about the new page.
  expect(calls).toBe(2)
})

test("FOCUS_THEN_TYPE: a screen that stays focused still types the prediction with no second actor call", async () => {
  let focused = false
  const did: string[] = []
  let calls = 0
  const actor: Actor = {
    id: "manina",
    act: async () =>
      ++calls === 1
        ? readAct({
            now: { op: "TAP", op_prob: 0.97, step: "step 1", step_text: "Tap the search bar", box: [28, 130, 512, 186], point: { x: 270, y: 158 }, present_prob: 0.99 },
            predict_eligible: true,
            predict_type: "FOCUS_THEN_TYPE",
            predict_next: { op: "TYPE", kind: "FOCUS_THEN_TYPE", text: "WLAN", guard: { prev_box: [28, 130, 512, 186], forbid_center_alert: true } },
          })
        : readAct({ op: "DONE", op_prob: 0.99, step: "done" }),
    locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
  }
  const planner: Planner = { id: "manina", sees: true, plan: async ({ ask }) => (ask.kind === "check" ? "DONE" : '1. Tap the search bar\n2. Type "WLAN"') }
  const res = await run({ actor, planner }, device({
    source: "adb",
    frame: async () => search(focused),
    tap: async (x, y) => void (did.push(`tap ${x} ${y}`), (focused = true)),
    type: async (text) => void did.push(`type ${text}`),
  }), { goal: "Search for WLAN", mode: "auto", maxSteps: 6 })
  expect(res.status).toBe("done")
  expect(did).toEqual(["tap 270 158", "type WLAN"])
  expect(calls).toBe(2)
})
