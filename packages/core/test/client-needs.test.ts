import { afterAll, expect, test } from "bun:test"
import { ApiError, CAPABILITIES, Client, needsReason, plannerNeeds, Session } from "../src/index.ts"

const headers: (string | null)[] = []
let answer: () => Response = () => Response.json({ plan: ["Tap Wi-Fi"] })
const server = Bun.serve({
  port: 0,
  fetch(req) {
    headers.push(req.headers.get("x-manina-capabilities"))
    return answer()
  },
})
afterAll(() => server.stop(true))
const client = new Client(Session.fake(`http://127.0.0.1:${server.port}`))

test("every call says the client can make long presses and drags, and takes the model's V2 ops", async () => {
  await client.plan("goal", "img", "run1", { kind: "plan" })
  expect(CAPABILITIES).toBe("gestures, act-v2, predict-v1, chunk-1f, goal-only-no-step-text")
  expect(headers.at(-1)).toBe("gestures, act-v2, predict-v1, chunk-1f, goal-only-no-step-text")
})

test("a 422 planner_needs is the planner's NEEDS line, for a check and a plan written again", async () => {
  answer = () => Response.json({ error: { code: "planner_needs", message: "Only a person can do this" } }, { status: 422 })
  for (const kind of ["check", "replan", "plan"] as const) {
    const plan = await client.plan("goal", "img", "run1", { kind, plan: "1. x" })
    expect(needsReason(plan)).toBe("Only a person can do this")
  }
})

test("any other 422 is still an unavailable planner", async () => {
  answer = () => Response.json({ error: { code: "invalid_plan", message: "x" } }, { status: 422 })
  const error = await client.plan("goal", "img", "run1", { kind: "check", plan: "1. x" }).catch((e) => e)
  expect(error).toBeInstanceOf(ApiError)
  expect(error.status).toBe(422)
  expect(plannerNeeds("not json")).toBeUndefined()
  expect(plannerNeeds('{"error":{"code":"planner_needs","message":" "}}')).toBeUndefined()
})
