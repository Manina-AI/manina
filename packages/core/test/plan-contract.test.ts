import { afterAll, expect, test } from "bun:test"
import { Client, Session } from "../src/index.ts"
import { PLAN_LIMITS, RUN_ID, appName, clip, clipLines, fitImage, goalOf, runIdOf } from "../src/manina/plan-limits.ts"
import { png } from "./png.ts"

/** The planner's request check, as the account applies it: strict, a field beyond its limit or an unknown one is a 400. */
const KINDS = ["plan", "replan", "check", "type", "open"]
const FIELDS = ["image", "goal", "kind", "plan", "history", "step", "ways", "app", "run_id", "platform"]
function refusal(body: any): string | undefined {
  if (!body || typeof body !== "object") return "not an object"
  for (const key of Object.keys(body)) if (!FIELDS.includes(key)) return `unknown field ${key}`
  const text = (key: string, max: number, nullable = false) => {
    const v = body[key]
    if (v === undefined || (v === null && nullable)) return undefined
    if (typeof v !== "string") return `${key} is not a string`
    if (v.length > max) return `${key} is ${v.length} long, limit ${max}`
    return undefined
  }
  if (typeof body.image !== "string" || body.image.length < 1 || body.image.length > 1_900_000) return "image out of 1..1900000"
  if (typeof body.goal !== "string" || body.goal.trim().length < 1 || body.goal.trim().length > 1000) return "goal out of 1..1000"
  if (!KINDS.includes(body.kind)) return "kind"
  if (body.run_id !== undefined && !RUN_ID.test(body.run_id)) return "run_id is not a UUID"
  if (body.app !== undefined && body.app !== null && (typeof body.app !== "string" || !body.app.trim() || body.app.trim().length > 120)) return "app out of 1..120"
  if (body.platform !== undefined && (typeof body.platform !== "string" || !body.platform.trim() || body.platform.trim().length > 32)) return "platform out of 1..32"
  return text("plan", 4000) ?? text("history", 8000, true) ?? text("step", 1000, true) ?? text("ways", 2000)
}

const seen: any[] = []
let strict = true
let oldApi = false
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const body: any = await req.json().catch(() => null)
    seen.push(body)
    const bad = (strict && refusal(body)) || (oldApi && ("ways" in body || "app" in body) ? "old" : "")
    if (bad) return new Response(bad, { status: 400 })
    return Response.json({ plan: ["1) Open Settings"], text: "hi", app: "Settings" })
  },
})
afterAll(() => server.stop(true))
const client = new Client(Session.fake(`http://127.0.0.1:${server.port}`))
const UUID = "123e4567-e89b-42d3-a456-426614174000"
const asks = [{ kind: "plan" }, { kind: "replan" }, { kind: "check" }, { kind: "type" }, { kind: "open" }] as const

test("the limits cases one by one: each is refused by the check unless the client fits it", () => {
  expect(refusal({ image: "x".repeat(1_900_001), goal: "g", kind: "plan" })).toContain("image")
  expect(refusal({ image: "x", goal: "g", kind: "plan", run_id: "not-a-uuid" })).toContain("run_id")
  expect(refusal({ image: "x", goal: "g", kind: "plan", plan: "p".repeat(4001) })).toContain("plan")
  expect(refusal({ image: "x", goal: "g", kind: "type", step: "s".repeat(1001) })).toContain("step")
  expect(refusal({ image: "x", goal: "g", kind: "check", ways: "w".repeat(2001) })).toContain("ways")
  expect(refusal({ image: "x", goal: "g", kind: "plan", app: "a".repeat(121) })).toContain("app")
  expect(refusal({ image: "x", goal: "g", kind: "plan", app: "  " })).toContain("app")
  expect(refusal({ image: "x", goal: "g".repeat(1001), kind: "plan" })).toContain("goal")
})

test("every field the client sends is within the planner's limits, whatever it is given, in the first request", async () => {
  const long = (n: number) => "line of text\n".repeat(Math.ceil(n / 13) + 5)
  const hostile = {
    goal: "  " + "g".repeat(3000),
    runId: "run1",
    ask: { plan: long(9000), history: long(30000), step: "s".repeat(5000), ways: "w".repeat(9000), app: "  " + "a".repeat(500) },
  }
  for (const base of asks) {
    for (const why of ["done", "bouncing", "again", "leaving"] as const) {
      seen.length = 0
      const out = await client.plan(hostile.goal, "img", hostile.runId, { ...base, ...hostile.ask, ...(base.kind === "check" ? { why } : {}) })
      expect(out).toBeTruthy()
      expect(seen.length).toBe(1) // answered on the first request: no 400, no second ask
      expect(refusal(seen[0])).toBeUndefined()
      expect(seen[0]).not.toHaveProperty("run_id")
      expect(seen[0]).not.toHaveProperty("app")
    }
  }
  // A good run id and app go as they are, an app trimmed.
  seen.length = 0
  await client.plan("goal", "img", UUID, { kind: "replan", plan: "1. x", app: "  Settings " })
  expect(seen[0]).toMatchObject({ run_id: UUID, app: "Settings" })
})

test("a frame beyond the planner's size is sent smaller, in the first request", async () => {
  const noise = png(2400, 2400, () => Math.floor(Math.random() * 256))
  const big = await new Bun.Image(noise).jpeg({ quality: 95 }).toBase64()
  expect(big.length).toBeGreaterThan(PLAN_LIMITS.image)
  seen.length = 0
  expect(await client.plan("goal", big, UUID, { kind: "plan" })).toBeTruthy()
  expect(seen.length).toBe(1)
  expect(seen[0].image.length).toBeLessThanOrEqual(PLAN_LIMITS.image)
  const fitted = await new Bun.Image(Buffer.from(seen[0].image, "base64")).metadata()
  expect(fitted.width).toBeGreaterThanOrEqual(540) // enough left to plan from
})

test("a refusal the client could not foresee is asked again once, without what may be the cause", async () => {
  strict = false
  oldApi = true
  seen.length = 0
  expect(await client.plan("goal", "img", UUID, { kind: "check", plan: "1. x", ways: " A wheel is typed.", app: "Clock" })).toBeTruthy()
  oldApi = false
  strict = true
  expect(seen.length).toBe(2)
  expect(seen[1]).not.toHaveProperty("ways")
  expect(seen[1]).not.toHaveProperty("app")
  expect(seen[1]).not.toHaveProperty("run_id")
  expect(seen[1].history).toContain("A wheel is typed.")
})

test("the helpers", () => {
  expect(RUN_ID.test(UUID)).toBe(true)
  expect(runIdOf("run1")).toBeUndefined()
  expect(runIdOf(UUID)).toBe(UUID)
  expect(appName("  ")).toBeNull()
  expect(appName(undefined)).toBeNull()
  expect(appName("x".repeat(121))).toBeNull()
  expect(appName(" Clock ")).toBe("Clock")
  expect(goalOf(" " + "g".repeat(2000)).length).toBe(1000)
  expect(clip("a😀", 2)).toBe("a") // no half of a pair left
  expect(clipLines("one\ntwo\nthree", 9)).toBe("one\ntwo")
  expect(clipLines("x".repeat(20), 9)).toBe("x".repeat(9))
})

test("fitImage leaves a fitting frame alone", async () => {
  expect(await fitImage("abc")).toBe("abc")
})
