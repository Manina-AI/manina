import { expect, test } from "bun:test"
import { clock, planRows, stepParts } from "../src/faceplate.ts"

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

test("an action is set in columns: number, verb, what it was done to, and the time it took", () => {
  expect(stepParts({ n: 3, op: "TYPE", text: "the search field", value: "Lin", capture_ms: 200, act_ms: 700 })).toEqual({ n: "03", verb: "type", target: 'the search field "Lin"', time: "0.9s" })
  // a value the text already names is not said twice
  expect(stepParts({ n: 1, op: "OPEN", text: 'Open "Settings"', value: "Settings", capture_ms: 700, act_ms: 1100 }).target).toBe('Open "Settings"')
  const type = { n: 2, op: "TYPE", capture_ms: 300, act_ms: 200 }
  expect(stepParts({ ...type, text: "Fill box 10", value: "1" }).target).toBe('Fill box 10 "1"')
  expect(stepParts({ ...type, text: "the search field", value: "a", by: "you" }).target).toBe('the search field "a" (you)')
  expect(stepParts({ ...type, text: "输入「林」", value: "林" }).target).toBe("输入「林」")
  expect(stepParts({ n: 12, op: "TAP", by: "you", capture_ms: 0, act_ms: 0 })).toEqual({ n: "12", verb: "tap", target: "(you)", time: "0.0s" })
})

test("structured action text is printable just like the transcript", () => {
  const parts = stepParts({ n: 1, op: "T\u0007AP", text: "打\r开", value: "设\u001b置", capture_ms: 0, act_ms: 10 })
  expect(parts.verb).toBe("tap")
  expect(parts.target).toBe('打开 "设置"')
})
