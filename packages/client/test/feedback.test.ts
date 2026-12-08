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

test("feedback opens an issue filled in with the run, with steps left out from the middle when it is long", () => {
  const about = { version: "1.2.3", os: "macOS (darwin 25.6.0, arm64)", actor: "manina", planner: "manina", words: "it kept tapping the same switch" }
  const url = new URL(feedbackUrl(run(3), about))
  expect(url.origin + url.pathname).toBe("https://github.com/Manina-AI/manina/issues/new")
  expect(url.searchParams.get("title")).toBe("Run did not finish: step limit")
  expect(url.searchParams.get("labels")).toBe("feedback")
  const body = url.searchParams.get("body")!
  expect(body.split("\n").slice(0, 8)).toEqual([
    "it kept tapping the same switch",
    "",
    "- Manina 1.2.3 on macOS (darwin 25.6.0, arm64)",
    "- Phone: iPhone (iPhone16,2)",
    "- Actor: manina · planner: manina",
    "- Ended: step limit (failure code: max_steps)",
    "- 3 steps · 61s · run 61fa92e3-a192-470b-8b06-25764e9ed4f3",
    "",
  ])
  expect(body).toContain("This issue is public: delete anything private")
  expect(body).toContain("goal: Turn on Wi-Fi")
  expect(body).toContain("Wi-Fi switch number 3")
  // the name the person gave their iPhone is not in it
  expect(body).not.toContain("Anna")

  const long = feedbackUrl(run(400), about)
  expect(long.length).toBeLessThanOrEqual(7000)
  const cut = new URL(long).searchParams.get("body")!
  expect(cut).toContain("Wi-Fi switch number 1 ")
  expect(cut).toContain("Wi-Fi switch number 400 ")
  expect(cut).toMatch(/… \d+ steps left out …/)
})
