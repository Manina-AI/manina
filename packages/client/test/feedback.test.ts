import { expect, test } from "bun:test"
import type { RunResult } from "@manina/contracts"
import { feedbackUrl } from "../src/feedback.ts"

const run = (steps: number): RunResult => ({
  id: "61fa92e3-a192-470b-8b06-25764e9ed4f3",
  at: "2026-12-08T07:53:04Z",
  goal: "Turn on Wi-Fi",
  phone: "iPhone (iPhone16,2)",
  local: "iphone:Anna's",
  planner: "auto",
  plan: "1. Open Settings\n2. Tap Wi-Fi",
  status: "max_steps",
  failure: "max_steps",
  seconds: 61,
  steps: Array.from({ length: steps }, (_, i) => ({ n: i + 1, op: "TAP", text: `Wi-Fi switch number ${i + 1} on the settings page`, capture_ms: 100, act_ms: 100 })),
})

test("an explicit public issue URL carries no task or feedback data", () => {
  const url = new URL(feedbackUrl(run(3), { version: "1.2.3", os: "test", words: "private" }))
  expect(url.href).toBe("https://github.com/Manina-AI/manina/issues/new?labels=feedback")
})
