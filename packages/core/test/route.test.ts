import { afterAll, afterEach, expect, test } from "bun:test"
import { gunzipSync } from "node:zlib"
import { ApiError, Client, Session } from "../src/index.ts"
import { directPath, useRegions } from "../src/manina/route.ts"

type Seen = { at: string; path: string; key: string | null; net: string | null; gzip: boolean; body: any }
const seen: Seen[] = []
let stall = ""
let refuseV1 = 0
let refuseV1Code = "insufficient_balance"
let refusePredictCode = ""
let refusePassthrough = 0
let stallEdge = false
let balance = 0
let actCredit = false

function server(at: string, slowStatus: number) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 30,
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path === "/v1/status") {
        await Bun.sleep(slowStatus)
        return Response.json({ ok: true, region: at })
      }
      if (path === "/api/account") return Response.json({ balance })
      const raw = new Uint8Array(await req.arrayBuffer())
      const gzip = req.headers.get("content-encoding") === "gzip"
      const body = JSON.parse(new TextDecoder().decode(gzip ? gunzipSync(raw) : raw))
      seen.push({ at, path, key: req.headers.get("idempotency-key"), net: req.headers.get("x-manina-prev-step-net"), gzip, body })
      if (at === "edge" && stallEdge) await Bun.sleep(8_000)
      if (at === stall) await Bun.sleep(8_000)
      if (at !== "edge" && path === "/v1/act-predict" && refusePredictCode) {
        return new Response(JSON.stringify({ error: { code: refusePredictCode } }), { status: 402 })
      }
      if (at !== "edge" && path.startsWith("/v1/") && refuseV1) {
        return new Response(JSON.stringify({ error: { code: refuseV1Code } }), { status: refuseV1 })
      }
      if (at !== "edge" && path.startsWith("/api/playground/") && refusePassthrough) {
        return new Response(JSON.stringify({ error: { code: "out_of_credit" } }), { status: refusePassthrough })
      }
      if (path.endsWith("/plan")) return Response.json({ plan: ["1. Back"], latencyMs: 11 })
      if (path.endsWith("/locate")) return Response.json({ point: { x: 1, y: 2 }, on_screen: true, present_prob: 1, latency_ms: 7 })
      return Response.json({ op: "BACK", op_prob: 0.9, step: "step 1", latency_ms: 9, ...(actCredit ? { balanceMicroUsd: balance, freeCreditMicroUsd: 100 } : {}) })
    },
  })
}
const sg = server("sg", 0)
const us = server("us", 200)
const edge = server("edge", 0)
let seq = 0
let edgeApi = `http://127.0.0.1:${edge.port}`
const sgBase = `http://127.0.0.1:${sg.port}`
const usBase = `http://127.0.0.1:${us.port}`
useRegions({ sg: sgBase, us: usBase }, edgeApi)
afterAll(() => [sg, us, edge].forEach((s) => s.stop(true)))
afterEach(() => {
  seen.length = 0
  stall = ""
  refuseV1 = 0
  refuseV1Code = "insufficient_balance"
  refusePredictCode = ""
  refusePassthrough = 0
  stallEdge = false
  actCredit = false
  balance = 0
  delete process.env.MANINA_API_ROUTE
  delete process.env.MANINA_ACT_PREDICT
  edgeApi = `http://127.0.0.1:${edge.port}${++seq ? "" : ""}`
  useRegions({ sg: sgBase, us: usBase }, edgeApi)
})
const client = (api = edgeApi) => new Client(Session.fake(api))

test("model calls go to the region that answered first, a screenshot gzipped, last call's numbers in the next", async () => {
  await client().locate("x".repeat(4000), "Settings")
  expect(seen[0]).toMatchObject({ at: "sg", path: "/v1/locate", gzip: true, body: { text: "Settings" } })
  expect(seen[0]!.key).toBeTruthy()
  await client().act("goal", "img", "1. Back", "", "run1")
  expect(seen[1]).toMatchObject({ at: "sg", path: "/v1/act", gzip: false })
  expect(seen[1]!.net).toMatch(/^client_ms=\d+,srv_ms=7,timeouts=0,retries=0,host=127\.0\.0\.1,ep=locate$/)
  // MANINA_API_ROUTE=edge: through the API as before.
  process.env.MANINA_API_ROUTE = "edge"
  await client().locate("img", "Settings")
  expect(seen[2]).toMatchObject({ at: "edge", path: "/api/playground/locate", gzip: false })
})

test("a region that stalls: the same call, same key, to the other region", async () => {
  stall = "sg"
  const found = await client().locate("img", "Settings")
  expect(found.on_screen).toBe(true)
  expect(seen.map((s) => s.at)).toEqual(["sg", "us"])
  expect(seen[0]!.key).toBe(seen[1]!.key)
}, 10_000)

test("a 402 on /v1/act switches to the regional /api/playground/act passthrough (same key), never falling back to the slow edge", async () => {
  process.env.MANINA_ACT_PREDICT = "0"
  refuseV1 = 402
  stallEdge = true
  await client().act("goal", "img", "1. Back", "", "run1")
  expect(seen.map((s) => `${s.at} ${s.path}`)).toEqual(["sg /v1/act", "sg /api/playground/act"])
  expect(seen[0]!.key).toBe(seen[1]!.key)
  expect(directPath("/api/playground/act")).toBe("/api/playground/act")
  // Subsequent calls go straight to the regional passthrough without probing /v1/act again.
  await client().act("goal", "img", "1. Back", "", "run1")
  expect(seen.map((s) => `${s.at} ${s.path}`)).toEqual(["sg /v1/act", "sg /api/playground/act", "sg /api/playground/act"])
})

test("free-credit account with act-predict on downgrades /v1/act-predict (402 paid_account_required) -> /v1/act (402) -> regional /api/playground/act passthrough", async () => {
  process.env.MANINA_ACT_PREDICT = "1"
  // Fresh origin key so apiFeatures starts clean for this test.
  const freshApi = `http://localhost:${edge.port}`
  useRegions({ sg: sgBase, us: usBase }, freshApi)
  refusePredictCode = "paid_account_required"
  refuseV1 = 402
  stallEdge = true
  await client(freshApi).act("goal", "img", "1. Back", "", "run1")
  expect(seen.map((s) => `${s.at} ${s.path}`)).toEqual(["sg /v1/act-predict", "sg /v1/act", "sg /api/playground/act"])
  expect(seen[1]!.key).toBe(seen[2]!.key)
  // Next call goes straight to sg /api/playground/act in 1 hop.
  await client(freshApi).act("goal", "img", "1. Back", "", "run1")
  expect(seen.map((s) => `${s.at} ${s.path}`)).toEqual(["sg /v1/act-predict", "sg /v1/act", "sg /api/playground/act", "sg /api/playground/act"])
})

test("a 402 on regional /api/playground/plan (0 balance) returns <1s without resending to the edge", async () => {
  refusePassthrough = 402
  stallEdge = true
  const started = Date.now()
  let caught: unknown
  try {
    await client().plan("Open Settings", "x".repeat(4000), "run1", { kind: "plan" })
  } catch (err) {
    caught = err
  }
  expect(Date.now() - started).toBeLessThan(1_000)
  expect(caught).toBeInstanceOf(ApiError)
  expect((caught as ApiError).status).toBe(402)
  expect(seen.map((s) => `${s.at} ${s.path}`)).toEqual(["sg /api/playground/plan"])
  expect(directPath("/api/playground/plan")).toBe("/api/playground/plan")
})

test("0 balance on /v1/locate + regional passthrough returns 402 fast without touching the edge; 404 on passthrough falls back to edge", async () => {
  refuseV1 = 402
  refusePassthrough = 402
  stallEdge = true
  let caught: unknown
  try {
    await client().locate("img", "Settings")
  } catch (err) {
    caught = err
  }
  expect(caught).toBeInstanceOf(ApiError)
  expect((caught as ApiError).status).toBe(402)
  expect(seen.map((s) => `${s.at} ${s.path}`)).toEqual(["sg /v1/locate", "sg /api/playground/locate"])

  // Only when an older regional gateway answers 404 on /api/playground/locate does it fall back to the edge.
  seen.length = 0
  stallEdge = false
  refusePassthrough = 404
  const found = await client().locate("img", "Settings")
  expect(found.on_screen).toBe(true)
  expect(seen.map((s) => `${s.at} ${s.path}`)).toEqual(["sg /api/playground/locate", "edge /api/playground/locate"])
  expect(directPath("/api/playground/locate")).toBeUndefined()
})

test("adaptive prediction follows the first unfinished step and leaves navigation on act", async () => {
  process.env.MANINA_ACT_PREDICT = "adaptive"
  const c = client()
  const plan = '1. Open Settings\n2. Tap the search field\n3. Type "Battery"\n4. Tap the Battery result'
  for (const done of [[], [1], [1, 2, 3]]) {
    await c.act('Search for "Battery" in Settings', "img", plan, "", "test", undefined, false, done)
  }
  expect(seen.map((s) => s.path)).toEqual(["/v1/act", "/v1/act-predict", "/v1/act"])
  expect(seen[1]!.body.done_steps).toEqual([1])
  expect(seen[2]!.body.done_steps).toEqual([1, 2, 3])
})

test("adaptive prediction covers same-screen actions and chains of dialogs", async () => {
  process.env.MANINA_ACT_PREDICT = "adaptive"
  const c = client()
  for (const plan of ['Tap "7"\nTap "+"', "Tap the checkbox\nTap the next checkbox", "Dismiss the popup\nClose the dialog", "Open General\nTap About", "Open Keyboard", "Close the sheet"]) {
    await c.act("Follow the steps", "img", plan, "", "test")
  }
  expect(seen.map((s) => s.path)).toEqual(["/v1/act-predict", "/v1/act-predict", "/v1/act-predict", "/v1/act", "/v1/act", "/v1/act"])
})

test("a zero balance without a credit amount skips the paid probe until a new balance arrives", async () => {
  process.env.MANINA_ACT_PREDICT = "1"
  const c = client()
  balance = 0
  await c.account()
  await c.act("goal", "img", "1. Back", "", "run1")
  await client().act("goal", "img", "1. Back", "", "run2")
  balance = 100
  await c.account()
  await c.act("goal", "img", "1. Back", "", "run3")
  expect(seen.map((s) => s.path)).toEqual(["/v1/act", "/v1/act-predict", "/v1/act-predict"])
})

test("adaptive skips an app launch, a final instruction and a keyboard batch", async () => {
  process.env.MANINA_ACT_PREDICT = "adaptive"
  const c = client()
  await c.act("Open Settings and search for Battery", "img", "", "", "test")
  await c.act("Find Battery", "img", "1. Open Settings\n2. Search for Battery", "", "test", undefined, false, [1])
  await c.act("Compute 7+8", "img", 'Tap "7"\nTap "+"', "", "test", undefined, false, [], true)
  await c.act("Compute 7+8", "img", "", "", "test")
  expect(seen.map((s) => s.path)).toEqual(["/v1/act", "/v1/act", "/v1/act", "/v1/act-predict"])
})

test("adaptive uses a credit snapshot in an act response without an account request", async () => {
  process.env.MANINA_ACT_PREDICT = "adaptive"
  const c = client()
  actCredit = true
  await c.act("Open Settings", "img", "", "", "test")
  await c.act("Search for Battery", "img", "", "", "test")
  balance = 100
  await c.act("Search for Battery", "img", "", "", "test")
  await c.act("Search for Battery", "img", "", "", "test")
  expect(seen.map((s) => s.path)).toEqual(["/v1/act", "/v1/act", "/v1/act", "/v1/act-predict"])
})

test("without a setting prediction is selective, and the off switch overrides it", async () => {
  delete process.env.MANINA_ACT_PREDICT
  const c = client()
  await c.act("Go to General", "img", "Tap General", "", "test")
  await c.act("Search for maps", "img", "", "", "test")
  process.env.MANINA_ACT_PREDICT = "0"
  await c.act("Search for maps", "img", "", "", "test")
  expect(seen.map(s => s.path)).toEqual(["/v1/act", "/v1/act-predict", "/v1/act"])
})

// Flows are only for the live API: its name, with the regions on this machine.
const live = "https://api.manina.ai"

test("a saved step goes to the regional gateway like an act, never the edge", async () => {
  useRegions({ sg: sgBase, us: usBase }, live)
  await new Client(Session.fake(live)).flow("step", { image: "img" })
  expect(seen.map((s) => `${s.at} ${s.path}`)).toEqual(["sg /api/playground/flow/step"])
  expect(directPath("/api/playground/flow/step")).toBe("/api/playground/flow/step")
  expect(directPath("/api/playground/flow/compile")).toBeUndefined()
})

test("a saved step that a stalled region does not answer in time ends the try once: the model decides, not 25 s later", async () => {
  useRegions({ sg: sgBase, us: usBase }, live)
  stall = "sg"
  const started = Date.now()
  let caught: unknown
  await new Client(Session.fake(live), 8_000, 10_000, 600).flow("step", { image: "img" }).catch((e) => (caught = e))
  expect(Date.now() - started).toBeLessThan(3_000)
  expect(caught).toBeInstanceOf(ApiError)
  expect(seen.map((s) => s.at)).toEqual(["sg"])
}, 10_000)
