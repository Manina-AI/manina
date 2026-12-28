import { afterAll, afterEach, expect, test } from "bun:test"
import { gunzipSync } from "node:zlib"
import { Client, Session } from "../src/index.ts"
import { useRegions } from "../src/manina/route.ts"

type Seen = { at: string; path: string; key: string | null; net: string | null; gzip: boolean; body: any }
const seen: Seen[] = []
let stall = ""
let refuse = 0

function server(at: string, slowStatus: number) {
  return Bun.serve({
    port: 0,
    idleTimeout: 30,
    async fetch(req) {
      const path = new URL(req.url).pathname
      if (path === "/v1/status") {
        await Bun.sleep(slowStatus)
        return Response.json({ ok: true, region: at })
      }
      const raw = new Uint8Array(await req.arrayBuffer())
      const gzip = req.headers.get("content-encoding") === "gzip"
      const body = JSON.parse(new TextDecoder().decode(gzip ? gunzipSync(raw) : raw))
      seen.push({ at, path, key: req.headers.get("idempotency-key"), net: req.headers.get("x-manina-prev-step-net"), gzip, body })
      if (at === stall) await Bun.sleep(8_000)
      if (refuse && at !== "edge") return new Response(JSON.stringify({ error: { code: "insufficient_balance" } }), { status: refuse })
      if (path.endsWith("/locate")) return Response.json({ point: { x: 1, y: 2 }, on_screen: true, present_prob: 1, latency_ms: 7 })
      return Response.json({ op: "BACK", op_prob: 0.9, step: "step 1", latency_ms: 9 })
    },
  })
}
const sg = server("sg", 0)
const us = server("us", 200)
const edge = server("edge", 0)
const edgeApi = `http://127.0.0.1:${edge.port}`
useRegions({ sg: `http://127.0.0.1:${sg.port}`, us: `http://127.0.0.1:${us.port}` }, edgeApi)
afterAll(() => [sg, us, edge].forEach((s) => s.stop(true)))
afterEach(() => {
  seen.length = 0
  stall = ""
  refuse = 0
  delete process.env.MANINA_API_ROUTE
})
const client = () => new Client(Session.fake(edgeApi))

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

test("a 402 from a region is asked once more through the API, same key", async () => {
  refuse = 402
  await client().act("goal", "img", "1. Back", "", "run1")
  expect(seen.map((s) => `${s.at} ${s.path}`)).toEqual(["sg /v1/act", "edge /api/playground/act"])
  expect(seen[0]!.key).toBe(seen[1]!.key)
})
