import { expect, test } from "bun:test"
import { confirmCode, describeProgress, deviceLines, endLine, printable, readAnswer, readFinal } from "../src/index.ts"

test("only yes, no and Enter answer a question: anything else typed was meant as a message", () => {
  expect(readAnswer("y")).toBe(true)
  expect(readAnswer(" Yes ")).toBe(true)
  expect(readAnswer("")).toBe(true)
  expect(readAnswer("n")).toBe(false)
  expect(readAnswer("no")).toBe(false)
  expect(readAnswer("not that one, the second result")).toBeUndefined()
})

test("a step that publishes, sends, pays or deletes is done only for the code shown with its question", () => {
  expect(readFinal("4821", "4821")).toBe(true)
  expect(readFinal(" 4821 ", "4821")).toBe(true)
  // what could have been typed ahead, before the question and its code were there
  expect(readFinal("y", "4821")).toBeUndefined()
  expect(readFinal("yes", "4821")).toBeUndefined()
  expect(readFinal("4822", "4821")).toBeUndefined()
  expect(readFinal("open the next one", "4821")).toBeUndefined()
  // Enter is not a yes here, and no is no
  expect(readFinal("", "4821")).toBe(false)
  expect(readFinal("n", "4821")).toBe(false)
  for (let i = 0; i < 50; i++) expect(confirmCode()).toMatch(/^[1-9]\d{3}$/)
})

test("progress is told in a few lines: the goal, what was sent, the plan, each step, and what it is doing now", () => {
  const text = describeProgress({
    id: "0123456789abcdef",
    at: "2026-01-01T00:00:00Z",
    goal: "open a result",
    messages: ["the second one"],
    phone: "Pixel",
    plan: "1. Tap the second result",
    steps: [{ n: 1, op: "TAP", text: "Tap the first result", capture_ms: 1, act_ms: 1 }, { n: 2, op: "TYPE", text: "Type", by: "you", capture_ms: 1, act_ms: 1 }],
    phase: "asking",
    asking: { id: 3, question: "Do it?" },
    seconds: 12.4,
  })
  expect(text.split("\n")).toEqual([
    "01234567 · Pixel · open a result",
    "   you: the second one",
    "plan:",
    "   1. Tap the second result",
    " 1 TAP         Tap the first result",
    " 2 TYPE        Type  (you)",
    "now: waiting for your answer: Do it? · 2 steps · 12s",
  ])
  expect(describeProgress({ id: "0123456789", at: "", goal: "g", messages: [], phone: "p", plan: "", steps: [], phase: "ended", status: "needs", text: "stuck", seconds: 3 })).toBe("01234567 · p · g\nended: needs · stuck · 0 steps · 3s")
})

test("what a model or the phone wrote is printed without the characters a terminal acts on", () => {
  expect(printable("\u001b[2K\u001b[1Ait says 12\r\u0007\nnext\tline \u009b31m")).toBe("[2K[1Ait says 12\nnext\tline 31m")
})

test("how a run ended and which phones there are read the same in the command line and the interfaces", () => {
  const result = { id: "r", at: "", goal: "g", phone: "p", planner: "own" as const, plan: "", seconds: 12.4, steps: [{ n: 1, op: "TAP", capture_ms: 1, act_ms: 1 }] }
  expect(endLine({ ...result, status: "done", text: "done" })).toBe("done · 1 steps · 12s")
  expect(endLine({ ...result, status: "needs", text: "Do it on the phone" })).toBe("needs · 1 steps · 12s · Do it on the phone")
  expect(deviceLines({ devices: [{ id: "iphone", platform: "iphone", name: "iPhone16,2", state: "device" }], problems: ["android: adb is not installed"] })).toBe(
    "iphone   iphone               device         iPhone16,2\n(android: adb is not installed)",
  )
  expect(deviceLines({ devices: [], problems: [] })).toBe("No phones. Plug in an Android phone with USB debugging on; for an iPhone, `manina iphone pair` on a Mac.")
})
