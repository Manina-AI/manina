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

test("a step is its plan line, and says what was done only when the line does not", () => {
  expect(stepParts({ n: 2, op: "TAP", text: "Tap Wi-Fi", capture_ms: 200, act_ms: 500 })).toEqual({ n: "02", text: "Tap Wi-Fi", aside: "", time: "0.7s" })
  // what was typed or opened is in the line: said once
  expect(stepParts({ n: 3, op: "TYPE", text: 'Type "Lin" in the search field', value: "Lin", capture_ms: 1, act_ms: 1 }).aside).toBe("")
  expect(stepParts({ n: 5, op: "TAP", text: "打开抖音", value: "抖音", capture_ms: 1, act_ms: 1 }).aside).toBe("")
  // a swipe made for a line that taps is a swipe, and says so
  expect(stepParts({ n: 4, op: "SWIPE_UP", text: '点右侧"点赞"按钮', capture_ms: 1, act_ms: 1 })).toMatchObject({ text: '点右侧"点赞"按钮', aside: "swiped up" })
  expect(stepParts({ n: 6, op: "TYPE", text: "the search field", value: "Lin", capture_ms: 1, act_ms: 1 }).aside).toBe('typed "Lin"')
  expect(stepParts({ n: 12, op: "TAP", by: "you", capture_ms: 0, act_ms: 0 })).toEqual({ n: "12", text: "you did it", aside: "", time: "0.0s" })
})

test("structured action text is printable just like the transcript", () => {
  const parts = stepParts({ n: 1, op: "T\u0007AP", text: "打\r开", value: "设\u001b置", capture_ms: 0, act_ms: 10 })
  expect(parts.text).toBe("打开")
  expect(parts.aside).toBe("opened 设置")
})

test("an error whose reason is only a code says in words what happened and where to look", () => {
  const ended = { id: "b3ff4f5a-0000", at: "", goal: "g", phone: "p", planner: "own", plan: "", status: "error", text: "invalid_answer", seconds: 9, steps: [] } as const
  expect(endingText({ ...ended, steps: [] })).toBe(
    "error · 0 steps · 9s · run b3ff4f5a\nThe model gave no usable answer for step 1, so nothing was done for it. Look at the phone; `manina history show b3ff4f5a` shows what the run did.\nNot what you expected? Tell the developers: manina feedback b3ff4f5a",
  )
})

test("what a run left to the person is followed by one full stop, also when it ends with its own", () => {
  const ended = { id: "acb86c4d-0000", at: "", goal: "g", phone: "p", planner: "own", plan: "", status: "needs", seconds: 31, steps: [] } as const
  const said = (text: string, flags = false) => endingText({ ...ended, steps: [], text }, flags).split("\n")[1]
  expect(said("The page could not be opened: Safari can't open the page because the server can't be found.")).toBe(
    "The page could not be opened: Safari can't open the page because the server can't be found. Do that part on the phone yourself, or run the task again.",
  )
  expect(said("Manina isn't sure about this step")).toBe("Manina isn't sure about this step. Do that part on the phone yourself, or run the task again.")
  // At the command line, the command says what to do next (apps/cli/src/tasks.ts).
  expect(said("Manina isn't sure about this step", true)).toBe("Manina isn't sure about this step.")
})
