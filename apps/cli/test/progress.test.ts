import { expect, test } from "bun:test"
import { printable } from "../src/output.ts"
import { describeProgress } from "../src/tasks.ts"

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
