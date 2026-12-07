import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ApiError, CHECK, CHECK_AGAIN, CHECK_BOUNCING, Client, isDonePlan, Session, credential, credentials, removeCredential, saveCredential } from "../src/index.ts"

// The settings folder this file was started with, put back after every test (one that fails too): a test that
// sets its own leaves neither it nor an unset one (the real folder) to the tests after it.
import { afterEach } from "bun:test"
const configBefore = process.env.MANINA_CONFIG_DIR
afterEach(() => {
  if (configBefore === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = configBefore
})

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

// For the run, which decides whether to ask the actor again: a refusal that is the direct answer to the request made
// carries its Retry-After as it came; one after a redirect carries nothing. The call itself is as it was: one request,
// the same error.
test("a direct refusal carries its Retry-After, one after a redirect does not, and neither is tried again", async () => {
  const calls: string[] = []
  const api = Bun.serve({
    port: 0,
    fetch: (req) => {
      const path = new URL(req.url).pathname
      calls.push(req.method + " " + path)
      if (path === "/api/playground/act" && req.headers.get("x-test") !== "direct") return new Response(null, { status: 303, headers: { Location: "/elsewhere" } })
      return new Response("{}", { status: 503, headers: { "Retry-After": "7" } })
    },
  })
  try {
    const client = new Client(Session.fake(`http://127.0.0.1:${api.port}`))
    const real = globalThis.fetch
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => real(input, { ...init, headers: { ...(init?.headers as object), "x-test": "direct" } })) as typeof fetch
    const direct = await client.act("goal", "img", "", "", "run1").catch((e) => e)
    globalThis.fetch = real
    expect(direct).toBeInstanceOf(ApiError)
    expect(direct).toMatchObject({ kind: "unavailable", status: 503, answer: { retryAfter: "7" }, message: "Manina is unavailable right now (503)" })
    const redirected = await client.act("goal", "img", "", "", "run1").catch((e) => e)
    expect(redirected).toMatchObject({ kind: "unavailable", status: 503, message: "Manina is unavailable right now (503)" })
    expect(redirected.answer).toBeUndefined()
    expect(calls).toEqual(["POST /api/playground/act", "POST /api/playground/act", "GET /elsewhere"])
  } finally {
    api.stop(true)
  }
  expect(new ApiError("topup", 402).answer).toBeUndefined()
})
