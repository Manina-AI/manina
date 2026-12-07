import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ApiError, CHECK, CHECK_AGAIN, CHECK_BOUNCING, Client, codeOf, isDonePlan, retryAfter, Session, credential, credentials, removeCredential, saveCredential } from "../src/index.ts"

const seen: { method: string; path: string; auth: string | null; body: any }[] = []
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname
    seen.push({ method: req.method, path, auth: req.headers.get("authorization"), body: await req.json().catch(() => null) })
    if (path === "/api/playground/plan") return Response.json({ plan: ["1) Open Settings", "Tap WLAN"], text: "hi", app: "Settings" })
    if (path === "/api/playground/act") return Response.json({ op: "BACK", op_prob: 0.9, step: "step 1", latency_ms: 5 })
    if (path === "/api/account") return new Response("", { status: 402 })
    if (path.startsWith("/api/intents/")) return Response.json({ intent: { ...seen.at(-1)!.body, id: path.split("/").pop() } })
    return Response.json({})
  },
})
afterAll(() => server.stop(true))
const client = new Client(Session.fake(`http://127.0.0.1:${server.port}`))

test("the planner's lines come back numbered", async () => {
  expect(await client.plan("goal", "img", "run1", { kind: "plan" })).toBe("1. Open Settings\n2. Tap WLAN")
  expect(seen.at(-1)).toMatchObject({ method: "POST", auth: "Bearer test", body: { goal: "goal", kind: "plan", run_id: "run1" } })
  expect(seen.at(-1)!.body).not.toHaveProperty("plan")
  expect(await client.plan("goal", "img", "run1", { kind: "type", plan: "1. x", step: "Type hi" })).toBe("hi")
  expect(seen.at(-1)!.body).toMatchObject({ plan: "1. x", history: null, step: "Type hi" })
})

test("a check is a replan to the account's planner, with the check as the last of the actions", async () => {
  await client.plan("goal", "img", "run1", { kind: "check", plan: "1. x", history: '{"action": "back"} -> screen changed' })
  const body = seen.at(-1)!.body
  expect(body).toMatchObject({ kind: "replan", plan: "1. x" })
  expect(body).not.toHaveProperty("step")
  expect(body.history).toBe('{"action": "back"} -> screen changed\n' + CHECK)
  await client.plan("goal", "img", "run1", { kind: "check", plan: "1. x" })
  expect(seen.at(-1)!.body.history).toBe(CHECK)
  await client.plan("goal", "img", "run1", { kind: "check", why: "bouncing", plan: "1. x" })
  expect(seen.at(-1)!.body).toMatchObject({ kind: "replan", history: CHECK_BOUNCING })
  await client.plan("goal", "img", "run1", { kind: "check", why: "again", plan: "1. x" })
  expect(seen.at(-1)!.body).toMatchObject({ kind: "replan", history: CHECK_AGAIN })
  expect(["DONE", "1. DONE", "已完成", "目标已完成。"].every(isDonePlan)).toBe(true)
  expect(["1. DONE\n2. Tap A", "Tap Done", "点\"完成\""].some(isDonePlan)).toBe(false)
})

test("an action is read", async () => {
  expect((await client.act("goal", "img", "", "", "run1")).op).toBe("BACK")
  expect(seen.at(-1)!.body).toMatchObject({ plan: null, history: null })
})

test("a refusal says what to do", async () => {
  const error = await client.account().catch((e) => e)
  expect(error).toBeInstanceOf(ApiError)
  expect(error.kind).toBe("topup")
})

// The ID token was refreshed before the timeout started, with no timeout of its own: a sign-in service that did not
// answer held the run until TCP gave up or the person stopped it.
test("refreshing the ID token falls under the request's timeout", async () => {
  const real = globalThis.fetch
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).startsWith("https://securetoken.googleapis.com/")) return real(url, init)
    return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))
  }) as typeof fetch
  try {
    const expired = new Session({ type: "oauth", refresh: "r", access: "", expires: 0, env: { name: "test", site: "", api: `http://127.0.0.1:${server.port}` }, firebaseApiKey: "k" }, false)
    const call = (new Client(expired) as any).call("GET", "/api/account", undefined, 100)
    const error = await call.catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ kind: "unavailable", timedOut: true, message: "Manina did not answer in time" })
  } finally {
    globalThis.fetch = real
  }
  expect(new ApiError("unavailable").message).toBe("Manina is unavailable right now")
  expect(new ApiError("unavailable", 503).message).toBe("Manina is unavailable right now (503)")
})

// The API sent 200 and part of the body, then held the connection: the read of the body was outside the timeout's
// handling and threw a bare "TimeoutError: The operation timed out."
test("an answer whose body stops coming is timed out like one that never came", async () => {
  const stalled = Bun.serve({
    port: 0,
    fetch: () => new Response(new ReadableStream({ start: (body) => body.enqueue(new TextEncoder().encode("{")) }), { headers: { "Content-Type": "application/json" } }),
  })
  try {
    const call = (new Client(Session.fake(`http://127.0.0.1:${stalled.port}`)) as any).call("GET", "/api/account", undefined, 250)
    const error = await call.catch((e: unknown) => e)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ timedOut: true, message: "Manina did not answer in time" })
    // The person stopping it is not a timeout.
    const stop = new AbortController()
    const stopped = (new Client(Session.fake(`http://127.0.0.1:${stalled.port}`)) as any).call("GET", "/api/account", undefined, 5_000, stop.signal)
    setTimeout(() => stop.abort(), 50)
    expect(await stopped.catch((e: unknown) => e)).not.toBeInstanceOf(ApiError)
  } finally {
    stalled.stop(true)
  }
})

test("a new intent gets an id and a platform", async () => {
  const saved = await client.saveIntent({ title: "t", goal: "g", steps: null, platform: "", schedule: null, enabled: true })
  expect(saved.id).toMatch(/^[0-9a-f]{32}$/)
  expect(saved.platform).toBe("any")
})

test("credentials are kept per provider, and a 0.1 session is still read", () => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
  writeFileSync(
    join(process.env.MANINA_CONFIG_DIR, "session.json"),
    JSON.stringify({ env: { name: "live", site: "s", api: "a" }, email: "a@b.c", firebase_api_key: "k", refresh_token: "r" }),
  )
  expect(credential("manina")).toMatchObject({ type: "oauth", email: "a@b.c", refresh: "r" })
  saveCredential("deepseek", { type: "api_key", key: "sk" })
  expect(Object.keys(credentials()).sort()).toEqual(["deepseek", "manina"])
  expect(removeCredential("deepseek")).toBe(true)
  expect(removeCredential("deepseek")).toBe(false)
  expect(removeCredential("manina")).toBe(true)
  expect(credential("manina")).toBeUndefined()
  delete process.env.MANINA_CONFIG_DIR
})

// A paying customer's run ended in error on one 503 from the model (busy for a moment, nothing charged). The API is
// tried again for 502, 503, 504 and no connection; never for what it refuses. The waits are recorded, not slept.
function scripted(answers: (() => Response)[]) {
  const calls: string[] = []
  const api = Bun.serve({
    port: 0,
    fetch(req) {
      calls.push(new URL(req.url).pathname)
      const next = answers.shift()
      return next ? next() : Response.json({ op: "BACK", op_prob: 0.9, step: "step 1" })
    },
  })
  const waits: number[] = []
  const wait = async (ms: number) => void waits.push(ms)
  const client = new Client(Session.fake(`http://127.0.0.1:${api.port}`), { wait, random: () => 0 })
  return { client, calls, waits, api }
}
const busy = (status = 503, after?: string) => () => new Response('{"error":{"code":"busy"}}', { status, headers: after ? { "Retry-After": after } : {} })

test("two 503s with Retry-After: 1, then an answer: one action, after waiting 1 s twice", async () => {
  const { client, calls, waits, api } = scripted([busy(503, "1"), busy(503, "1")])
  try {
    expect((await client.act("goal", "img", "", "", "run1")).op).toBe("BACK")
    expect(calls).toEqual(["/api/playground/act", "/api/playground/act", "/api/playground/act"])
    expect(waits).toEqual([1000, 1000])
  } finally {
    api.stop(true)
  }
})

test("502, 503 and 504 with no Retry-After wait about 1, 2 and 4 s, then the error is today's", async () => {
  for (const status of [502, 503, 504]) {
    const { client, calls, waits, api } = scripted([busy(status), busy(status), busy(status), busy(status), busy(status)])
    try {
      const error = await client.act("goal", "img", "", "", "run1").catch((e) => e)
      expect(error).toBeInstanceOf(ApiError)
      expect(error.message).toBe(`Manina is unavailable right now (${status})`)
      expect(codeOf(error)).toMatchObject({ code: "account_unavailable", status, retries: 3 })
      expect(calls).toHaveLength(4)
      expect(waits).toEqual([1000, 2000, 4000])
    } finally {
      api.stop(true)
    }
  }
  // A little jitter on each wait.
  const { client, waits, api } = scripted([busy(), busy()])
  try {
    await (new Client(client.session, { wait: async (ms) => void waits.push(ms), random: () => 0.5 })).act("goal", "img", "", "", "run1")
    expect(waits).toEqual([1125, 2250])
  } finally {
    api.stop(true)
  }
})

test("a Retry-After that would take the waits past 20 s in all is not waited", async () => {
  const long = scripted([busy(503, "30")])
  const capped = scripted([busy(503, "8"), busy(503, "8"), busy(503, "8")])
  try {
    expect(await long.client.act("goal", "img", "", "", "run1").catch((e) => e.status)).toBe(503)
    expect(long.calls).toHaveLength(1)
    expect(long.waits).toEqual([])
    expect(await capped.client.act("goal", "img", "", "", "run1").catch((e) => e.status)).toBe(503)
    expect(capped.calls).toHaveLength(3)
    expect(capped.waits).toEqual([8000, 8000])
  } finally {
    long.api.stop(true)
    capped.api.stop(true)
  }
  expect(retryAfter("Wed, 21 Oct 2026 07:28:03 GMT", Date.parse("Wed, 21 Oct 2026 07:28:00 GMT"))).toBe(3000)
  expect(retryAfter("soon")).toBeUndefined()
  expect(retryAfter(null)).toBeUndefined()
})

test("400, 401, 402 and 409 are said at once, never tried again; 402 is out of credit", async () => {
  for (const status of [400, 401, 402, 409]) {
    const { client, calls, waits, api } = scripted([busy(status), busy(status)])
    try {
      const error = await client.act("goal", "img", "", "", "run1").catch((e) => e)
      expect(error).toMatchObject({ status })
      if (status === 402) expect(error).toMatchObject({ kind: "topup", message: "out of credit: top up at manina.ai/account" })
      expect(calls).toHaveLength(1)
      expect(waits).toEqual([])
    } finally {
      api.stop(true)
    }
  }
})

test("a 429 from the actor is not the planner's daily limit; from the planner it still is", async () => {
  const { client, calls, waits, api } = scripted([busy(429), busy(429)])
  try {
    const act = await client.act("goal", "img", "", "", "run1").catch((e) => e)
    expect(act).toMatchObject({ kind: "busy", status: 429 })
    expect(act.message).not.toContain("planner")
    expect(codeOf(act)?.code).toBe("model_rate_limited")
    expect(await client.plan("goal", "img", "run1", { kind: "plan" }).catch((e) => e)).toMatchObject({ kind: "limit", status: 429 })
    expect(calls).toHaveLength(2)
    expect(waits).toEqual([])
  } finally {
    api.stop(true)
  }
})

test("no connection is tried again too; after the last try its error is today's", async () => {
  const gone = Bun.serve({ port: 0, fetch: () => new Response() })
  const url = `http://127.0.0.1:${gone.port}`
  gone.stop(true)
  const waits: number[] = []
  const client = new Client(Session.fake(url), { wait: async (ms) => void waits.push(ms), random: () => 0 })
  const error = await client.act("goal", "img", "", "", "run1").catch((e) => e)
  expect(error).not.toBeInstanceOf(ApiError)
  expect(waits).toEqual([1000, 2000, 4000])
  // Reached on the second try.
  const { client: flaky, calls, waits: flakyWaits, api } = scripted([])
  const real = globalThis.fetch
  let tries = 0
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (tries++ === 0) throw new TypeError("connection reset")
    return real(input, init)
  }) as typeof fetch
  try {
    expect((await flaky.act("goal", "img", "", "", "run1")).op).toBe("BACK")
    expect(calls).toHaveLength(1)
    expect(flakyWaits).toEqual([1000])
  } finally {
    globalThis.fetch = real
    api.stop(true)
  }
})

test("stopping the run ends a wait at once", async () => {
  // The real wait: the API asks for 10 s.
  const api = Bun.serve({ port: 0, fetch: busy(503, "10") })
  try {
    const stop = new AbortController()
    const started = Date.now()
    const call = new Client(Session.fake(`http://127.0.0.1:${api.port}`)).act("goal", "img", "", "", "run1", stop.signal)
    setTimeout(() => stop.abort(), 50)
    const error = await call.catch((e) => e)
    expect(error).not.toBeInstanceOf(ApiError)
    expect(error.name).toBe("AbortError")
    expect(Date.now() - started).toBeLessThan(2000)
  } finally {
    api.stop(true)
  }
})
