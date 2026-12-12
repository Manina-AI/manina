import { expect, test } from "bun:test"
import { confirmCode, describeProgress, describeRun, historyLine, printable, readAnswer, readFinal } from "../src/index.ts"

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
    status: "running",
    answerable: true,
    phase: "asking",
    asking: { id: 3, question: "Do it?" },
    seconds: 12.4,
  })
  expect(text.split("\n")).toEqual([
    "01234567 · Pixel · open a result",
    "   you: the second one",
    "plan:",
    "   1. Tap the second result",
    " 1 Tap the first result",
    " 2 Type · you did it",
    "now: waiting for your answer: Do it? · 2 steps · 12s",
  ])
  expect(describeProgress({ id: "0123456789", at: "", goal: "g", messages: [], phone: "p", plan: "", steps: [], phase: "ended", status: "needs", answerable: false, text: "stuck", seconds: 3 })).toBe("01234567 · p · g\nended: needs · stuck · 0 steps · 3s")
})

test("what a model or the phone wrote is printed without the characters a terminal acts on", () => {
  expect(printable("\u001b[2K\u001b[1Ait says 12\r\u0007\nnext\tline \u009b31m")).toBe("[2K[1Ait says 12\nnext\tline 31m")
})

test("a past run is told on this computer's clock, with how it ended and why it stopped short", () => {
  const at = "2026-12-08T07:16:00Z"
  const local = new Date(at)
  const two = (n: number) => String(n).padStart(2, "0")
  const when = `${local.getFullYear()}-${two(local.getMonth() + 1)}-${two(local.getDate())} ${two(local.getHours())}:${two(local.getMinutes())}`
  const run = { id: "16aeb154aaaa", at, goal: "Open Douyin and read my followers", phone: "iPhone", planner: "auto" as const, plan: "1. Open Douyin", status: "max_steps" as const, text: "stopped after 60 steps without finishing (--max-steps)", seconds: 192, steps: [{ n: 1, op: "TAP", text: "Open Douyin", capture_ms: 1, act_ms: 1 }] }
  expect(historyLine(run)).toBe(`16aeb154  ${when}  step limit   1 steps  192s  Open Douyin and read my followers`)
  expect(historyLine({ ...run, status: "done", text: "done" })).not.toContain("·")
  expect(historyLine({ ...run, status: "done", text: "888" })).toContain("· 888")
  expect(describeRun({ ...run, status: "done", text: "888" })).toContain("ended: done · 1 steps · 192s · 888")
  expect(describeRun({ ...run, status: "needs", text: 'type "hello"' })).toBe(
    [`16aeb154 · ${when} · iPhone`, "goal: Open Douyin and read my followers", "plan:", "   1. Open Douyin", " 1 Open Douyin", 'ended: needs you · 1 steps · 192s · type "hello"'].join("\n"),
  )
})
