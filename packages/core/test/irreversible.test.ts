import { expect, test } from "bun:test"
import { irreversibleTap } from "../src/irreversible.ts"
import { readAct, run, type Actor, type Device, type Planner } from "../src/index.ts"
import { png } from "./png.ts"

test("the buttons that place an order, pay or send are told apart from pages that name them", () => {
  expect(irreversibleTap('点"下单"')).toEqual({ key: "下单", money: true })
  expect(irreversibleTap("点击「确认支付」")).toEqual({ key: "确认支付", money: true })
  expect(irreversibleTap('Tap "Place order"')).toEqual({ key: "place order", money: true })
  expect(irreversibleTap("Tap Pay")).toMatchObject({ money: true })
  expect(irreversibleTap('点"发送"')).toEqual({ key: "发送", money: false })
  expect(irreversibleTap('点"支付宝"')).toBeUndefined()
  expect(irreversibleTap('点"购买记录"')).toBeUndefined()
  expect(irreversibleTap('Tap "Payment methods"')).toBeUndefined()
  expect(irreversibleTap('点"寄快递"')).toBeUndefined()
  expect(irreversibleTap("点击购买记录")).toBeUndefined()
  expect(irreversibleTap("点击立即购买按钮")).toMatchObject({ money: true })
  expect(irreversibleTap("Tap the Pay now button")).toMatchObject({ money: true })
})

/** A phone whose screen changes only when `moves` says so for the tap number given. */
function phone(moves: (taps: number) => boolean) {
  const did: string[] = []
  let screen = 0
  const device: Device = {
    name: "test phone",
    id: "test",
    source: "adb",
    frame: async () => png(540, 1170, (x, y) => (y > 100 && y < 100 + 40 * ((screen % 20) + 1) ? 255 : 0)),
    tap: async (x, y) => {
      did.push(`tap ${x} ${y}`)
      if (moves(did.length)) screen++
    },
    press: async () => {},
    drag: async () => {},
    swipe: async () => {},
    back: async () => {},
    home: async () => {},
    type: async () => {},
    open: async () => {},
  }
  return { device, did }
}

const tapping = (label: string): Actor => ({
  id: "a",
  act: async () => readAct({ op: "TAP", op_prob: 0.95, step: "step 1", step_text: `点"${label}"`, point: { x: 270, y: 585 }, present_prob: 0.9, latency_ms: 1 }),
  locate: async () => ({ point: { x: 0, y: 0 }, on_screen: false, present_prob: 0 }),
})
const planner = (label: string): Planner => ({ id: "p", plan: async ({ ask }) => (ask.kind === "check" ? "DONE" : `1. 点"${label}"`) })
const pauses = { settle: 0, wait: 0 }

test("with --mode always, an order button is tapped once a run, whatever the plan says", async () => {
  // The screen does not change after the first tap: the actor asks for the same button again.
  const still = phone(() => false)
  const result = await run({ actor: tapping("下单"), planner: planner("下单") }, still.device, { goal: "下单", mode: "always", maxSteps: 10, pauses })
  expect(still.did).toEqual(["tap 270 585"])
  expect(result).toMatchObject({ status: "needs", text: expect.stringContaining("下单") })
  // Even after the screen changed.
  const moving = phone(() => true)
  await run({ actor: tapping("下单"), planner: planner("下单") }, moving.device, { goal: "下单", mode: "always", maxSteps: 10, pauses })
  expect(moving.did).toEqual(["tap 270 585"])
})

test("a send button is tapped again only after the screen changed", async () => {
  const still = phone(() => false)
  await run({ actor: tapping("发送"), planner: planner("发送") }, still.device, { goal: "发送", mode: "always", maxSteps: 6, pauses })
  expect(still.did).toEqual(["tap 270 585"])
  const moving = phone(() => true)
  await run({ actor: tapping("发送"), planner: planner("发送") }, moving.device, { goal: "发送", mode: "always", maxSteps: 4, pauses })
  expect(moving.did.length).toBeGreaterThan(1)
})
