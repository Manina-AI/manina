import { expect, test } from "bun:test"
import { DRAG_DWELL_MS, DRAG_HOLD_MS, gestureOf, PRESS_MS, readAct, run as runTask, type Actor, type Device } from "../src/index.ts"
import { png } from "./png.ts"

/** A run without the real pauses for the screen to settle and for a WAIT. */
const run: typeof runTask = (brain, device, options) => runTask(brain, device, { pauses: { settle: 0, wait: 0 }, ...options })

/** A fake iPhone whose screen changes after each thing it is asked to do; it counts what it was asked. */
function phone() {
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
    pinch: async (x, y, scale) => act(`pinch ${x} ${y} ${scale}`),
    doubleTap: async (x, y) => act(`double ${x} ${y}`),
  }
  return { device, did }
}

const answer = (fields: object) => readAct({ op: "TAP", op_prob: 0.95, step: "step 1", latency_ms: 1, ...fields })

test("a plan line that long presses names what is pressed", () => {
  expect(gestureOf('Long press the "Telegram" icon')).toEqual({ kind: "press", target: 'the "Telegram" icon' })
  expect(gestureOf("2. Long-press on Messages.")).toEqual({ kind: "press", target: "Messages" })
  expect(gestureOf("Touch and hold an empty area of the Home Screen")).toEqual({ kind: "press", target: "an empty area of the Home Screen" })
  expect(gestureOf("Press and hold WhatsApp")).toEqual({ kind: "press", target: "WhatsApp" })
  expect(gestureOf("长按微信")).toEqual({ kind: "press", target: "微信" })
})

test("a plan line that drags names where from and where to", () => {
  expect(gestureOf('Drag "WhatsApp" onto "Messages"')).toEqual({ kind: "drag", from: '"WhatsApp"', to: '"Messages"' })
  expect(gestureOf("3) Drag Telegram into the Messaging folder.")).toEqual({ kind: "drag", from: "Telegram", to: "the Messaging folder" })
  expect(gestureOf("Move the Signal icon on top of WhatsApp")).toEqual({ kind: "drag", from: "the Signal icon", to: "WhatsApp" })
  expect(gestureOf("把微信拖到信息上")).toEqual({ kind: "drag", from: "微信", to: "信息上" })
})

test("a plan line that pinches says which way and around what", () => {
  expect(gestureOf("Pinch to zoom in")).toEqual({ kind: "pinch", scale: 2 })
  expect(gestureOf("2. Pinch out on the Statue of Liberty to zoom in")).toEqual({ kind: "pinch", target: "the Statue of Liberty", scale: 2 })
  expect(gestureOf("Pinch in on the map to zoom out.")).toEqual({ kind: "pinch", target: "the map", scale: 0.5 })
})

test("a plan line that only taps, swipes or moves on is no gesture", () => {
  expect(gestureOf('Tap "Telegram"')).toBeUndefined()
  expect(gestureOf("Swipe left to the next Home Screen page")).toBeUndefined()
  expect(gestureOf("Press Home")).toBeUndefined()
  expect(gestureOf("Move on to the next page")).toBeUndefined()
  expect(gestureOf("Move back to the Home Screen")).toBeUndefined()
})

test("a long press line is pressed where locate finds it, whatever the actor chose", async () => {
  const { device, did } = phone()
  const script = [answer({ step_text: 'Long press "Telegram"', point: { x: 100, y: 200 }, present_prob: 0.9 }), answer({ op: "DONE", step: "done" })]
  const located: string[] = []
  const actor: Actor = {
    id: "a",
    act: async () => script.shift()!,
    locate: async ({ text }) => (located.push(text), { point: { x: 270, y: 585 }, on_screen: true, present_prob: 0.9 }),
  }
  await run({ actor }, device, { goal: "g", steps: 'Long press "Telegram"', mode: "auto" })
  expect(located).toEqual(['Tap "Telegram"'])
  expect(did[0]).toBe(`press 270 585 ${PRESS_MS}`)
  expect(did.some((d) => d.startsWith("tap"))).toBe(false)
})

test("a drag line drags from one found place to the other, and stays over the end before it lets go", async () => {
  const { device, did } = phone()
  const script = [answer({ step_text: "Drag Telegram onto Messages", point: { x: 100, y: 200 }, present_prob: 0.9 }), answer({ op: "DONE", step: "done" })]
  const places: Record<string, { x: number; y: number }> = { "Tap Telegram": { x: 100, y: 300 }, "Tap Messages": { x: 400, y: 1000 } }
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async ({ text }) => ({ point: places[text]!, on_screen: true, present_prob: 0.9 }) }
  await run({ actor }, device, { goal: "g", steps: "Drag Telegram onto Messages", mode: "auto" })
  expect(did[0]).toBe(`drag 100 300 400 1000 ${DRAG_HOLD_MS} ${DRAG_DWELL_MS}`)
})

test("a gesture whose target is not on the screen is left to the actor's own choice", async () => {
  const { device, did } = phone()
  const script = [answer({ step_text: 'Long press "Telegram"', point: { x: 100, y: 200 }, present_prob: 0.9 }), answer({ op: "DONE", step: "done" })]
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0.1 }) }
  await run({ actor }, device, { goal: "g", steps: 'Long press "Telegram"', mode: "auto" })
  expect(did[0]).toMatch(/^tap /)
  expect(did.some((d) => d.startsWith("press"))).toBe(false)
})

test("a drag on a phone that cannot drag is left to the actor's own choice", async () => {
  const { device, did } = phone()
  delete device.drag
  const script = [answer({ step_text: "Drag Telegram onto Messages", point: { x: 100, y: 200 }, present_prob: 0.9 }), answer({ op: "DONE", step: "done" })]
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 300, y: 300 }, on_screen: true, present_prob: 0.9 }) }
  await run({ actor }, device, { goal: "g", steps: "Drag Telegram onto Messages", mode: "auto" })
  expect(did[0]).toMatch(/^tap /)
})

test("a long press is made once for its line: chosen again, the actor's own action is made", async () => {
  const { device, did } = phone()
  const script = [
    answer({ step_text: 'Long press "Telegram"', point: { x: 100, y: 200 }, present_prob: 0.9 }),
    answer({ step_text: 'Long press "Telegram"', point: { x: 120, y: 260 }, present_prob: 0.9 }),
    answer({ op: "DONE", step: "done" }),
  ]
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 270, y: 585 }, on_screen: true, present_prob: 0.9 }) }
  await run({ actor }, device, { goal: "g", steps: 'Long press "Telegram"\nTap "Edit Home Screen"', mode: "auto" })
  expect(did[0]).toBe(`press 270 585 ${PRESS_MS}`)
  expect(did[1]).toMatch(/^tap /)
  expect(did.filter((d) => d.startsWith("press"))).toHaveLength(1)
})

test("a model's DRAG or LONG_PRESS op is read as a tap marked as that gesture", () => {
  const drag = readAct({ op: "DRAG", op_prob: 0.9, step: "step 2", step_text: 'Drag "Discord" onto "Messages"', point: { x: 1, y: 2 } })
  expect(drag.op).toBe("TAP")
  expect(drag.gesture).toBe("drag")
  expect(readAct({ op: "LONG_PRESS", op_prob: 0.9, step: "step 1" }).gesture).toBe("press")
  expect(readAct({ op: "TAP", op_prob: 0.9, step: "step 1" }).gesture).toBeUndefined()
})

test("the model's own DRAG on a line that names no drag is made from its step text", async () => {
  const { device, did } = phone()
  const script = [answer({ op: "DRAG", step_text: "Drag Discord onto Messages", point: { x: 100, y: 200 }, present_prob: 0.9 }), answer({ op: "DONE", step: "done" })]
  const places: Record<string, { x: number; y: number }> = { "Tap Discord": { x: 100, y: 300 }, "Tap Messages": { x: 400, y: 1000 } }
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async ({ text }) => ({ point: places[text]!, on_screen: true, present_prob: 0.9 }) }
  await run({ actor }, device, { goal: "g", steps: "Put Discord with Messages", mode: "auto" })
  expect(did[0]).toBe(`drag 100 300 400 1000 ${DRAG_HOLD_MS} ${DRAG_DWELL_MS}`)
})

test("the model's own LONG_PRESS with only a place is pressed there, not tapped", async () => {
  const { device, did } = phone()
  const script = [answer({ op: "LONG_PRESS", step_text: "Open the menu", point: { x: 100, y: 200 }, present_prob: 0.9 }), answer({ op: "DONE", step: "done" })]
  const actor: Actor = { id: "a", act: async () => script.shift()!, locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }) }
  await run({ actor }, device, { goal: "g", steps: "Open the menu", mode: "auto" })
  expect(did[0]).toMatch(new RegExp(`^press \\d+ \\d+ ${PRESS_MS}$`))
  expect(did.some((d) => d.startsWith("tap"))).toBe(false)
})

test("after a long press the actor is shown only the plan's lines after it", async () => {
  const { device } = phone()
  const shown: string[] = []
  const script = [answer({ step_text: 'Long press "Messages"', point: { x: 100, y: 200 }, present_prob: 0.9 }), answer({ op: "DONE", step: "done" })]
  const actor: Actor = { id: "a", act: async ({ plan }) => (shown.push(plan), script.shift()!), locate: async () => ({ point: { x: 270, y: 585 }, on_screen: true, present_prob: 0.9 }) }
  const planner = { id: "p", sees: true, plan: async ({ ask }: { ask: { kind: string } }) => (ask.kind === "plan" ? '1. Long press "Messages"\n2. Tap "Edit Home Screen"' : "DONE") }
  await run({ actor, planner }, device, { goal: "Group my messaging apps", maxSteps: 4 })
  expect(shown[0]).toContain("Long press")
  expect(shown[1]).toBe('1. Tap "Edit Home Screen"')
})

test("each pinch line is pinched once around what it names, and the model's double tap after it is not made", async () => {
  const { device, did } = phone()
  const double = () => answer({ op: "DOUBLE_TAP", step_text: "Pinch out on the duck to zoom in", point: { x: 100, y: 200 }, present_prob: 0.9 })
  const script = [double(), double(), { ...double(), step: "other" }]
  const actor: Actor = { id: "a", act: async () => script.shift() ?? answer({ op: "DONE", step: "done" }), locate: async () => ({ point: { x: 270, y: 585 }, on_screen: true, present_prob: 0.9 }) }
  await run({ actor }, device, { goal: "Zoom in on the duck", steps: "Pinch out on the duck to zoom in\nPinch out on the duck to zoom in", mode: "auto" })
  expect(did).toEqual(["pinch 270 585 2", "pinch 270 585 2"])
})
