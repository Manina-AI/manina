import { expect, test } from "bun:test"
import { clock, endingText, planRows, stepParts } from "../src/faceplate.ts"

test("seconds are told as a clock", () => {
  expect([0, 31, 61.4, 600, 3723, -2].map(clock)).toEqual(["00:00", "00:31", "01:01", "10:00", "1:02:03", "00:00"])
})

test("a plan's lines become numbered rows, with the numbers it was written with or their place", () => {
  expect(planRows("1. Open Settings\n2) Tap Wi-Fi\n\n  12. Check it")).toEqual([
    { n: "01", text: "Open Settings" },
    { n: "02", text: "Tap Wi-Fi" },
    { n: "12", text: "Check it" },
  ])
  expect(planRows("Open Settings and go to Wi-Fi")).toEqual([{ n: "01", text: "Open Settings and go to Wi-Fi" }])
  expect(planRows("2、打开设置")).toEqual([{ n: "02", text: "打开设置" }])
  expect(planRows("")).toEqual([])
})

test("a step says first what was done on the phone, then the plan line it was for", () => {
  expect(stepParts({ n: 3, op: "TYPE", text: "the search field", value: "Lin", capture_ms: 200, act_ms: 700 })).toEqual({ n: "03", verb: 'typed "Lin"', target: "for: the search field", time: "0.9s" })
  // a swipe made for a line that taps is a swipe
  expect(stepParts({ n: 4, op: "SWIPE_UP", text: '点右侧"点赞"按钮', capture_ms: 1, act_ms: 1 })).toMatchObject({ verb: "swiped up", target: 'for: 点右侧"点赞"按钮' })
  // an app opened for a tap on a line that opens it, and text typed for a line that types it
  expect(stepParts({ n: 5, op: "TAP", text: "打开抖音", value: "抖音", capture_ms: 1, act_ms: 1 }).verb).toBe("opened 抖音")
  expect(stepParts({ n: 6, op: "TAP", text: '输入"林"', value: "林", capture_ms: 1, act_ms: 1 }).verb).toBe('typed "林"')
  expect(stepParts({ n: 12, op: "TAP", by: "you", capture_ms: 0, act_ms: 0 })).toEqual({ n: "12", verb: "you did it", target: "", time: "0.0s" })
})

test("structured action text is printable just like the transcript", () => {
  const parts = stepParts({ n: 1, op: "T\u0007AP", text: "打\r开", value: "设\u001b置", capture_ms: 0, act_ms: 10 })
  expect(parts.verb).toBe("opened 设置")
  expect(parts.target).toBe("for: 打开")
})

test("an error whose reason is only a code says in words what happened and where to look", () => {
  const ended = { id: "b3ff4f5a-0000", at: "", goal: "g", phone: "p", planner: "own", plan: "", status: "error", text: "invalid_answer", seconds: 9, steps: [] } as const
  expect(endingText({ ...ended, steps: [] })).toBe(
    "error · 0 steps · 9s · run b3ff4f5a\nThe model gave no usable answer for step 1, so nothing was done for it. Look at the phone; `manina history show b3ff4f5a` shows what the run did.\nNot what you expected? Tell the developers: manina feedback b3ff4f5a",
  )
})
