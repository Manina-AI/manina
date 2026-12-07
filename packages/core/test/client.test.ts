import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ApiError, CHECK, CHECK_AGAIN, CHECK_BOUNCING, Client, codeOf, InvalidAnswerError, isDonePlan, retryAfter, Session, credential, credentials, removeCredential, saveCredential } from "../src/index.ts"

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

// A paying customer's run ended in error on one 503 from the model (busy for a moment). The run's own `act` is tried
// again on 502, 503, 504 and no connection; nothing else is. Waits are recorded on a clock of the test's, not slept.
function scripted(answers: (() => Response)[], slow = 0) {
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
  let clock = 0
  const wait = async (ms: number) => {
    waits.push(ms)
    clock += ms + slow
  }
  const client = new Client(Session.fake(`http://127.0.0.1:${api.port}`), { wait, random: () => 0, now: () => clock })
  return { client, calls, waits, api }
}
const busy = (status = 503, after?: string | string[]) => () =>
  new Response('{"error":{"code":"busy"}}', { status, headers: new Headers([after ?? []].flat().map((value) => ["Retry-After", value] as [string, string])) })
/** The run's own act, which may be tried again. */
const act = (client: Client, signal?: AbortSignal) => client.act("goal", "img", "", "", "run1", signal, true)

test("the run's act: two 503s with Retry-After: 1, then an answer, is one answer after waiting 1 s twice", async () => {
  const { client, calls, waits, api } = scripted([busy(503, "1"), busy(503, "1")])
  try {
    expect((await act(client)).op).toBe("BACK")
    expect(calls).toEqual(["/api/playground/act", "/api/playground/act", "/api/playground/act"])
    expect(waits).toEqual([1000, 1000])
  } finally {
    api.stop(true)
  }
})

test("the run's act: 502, 503 and 504 with no Retry-After wait about 1, 2 and 4 s, then the error is main's, with its retries", async () => {
  for (const status of [502, 503, 504]) {
    const { client, calls, waits, api } = scripted(Array.from({ length: 5 }, () => busy(status)))
    try {
      const error = await act(client).catch((e) => e)
      expect(error).toBeInstanceOf(ApiError)
      expect(error.message).toBe(`Manina is unavailable right now (${status})`)
      expect(codeOf(error)).toEqual({ code: "account_unavailable", stage: "manina.api", status, retries: 3 })
      expect(calls).toHaveLength(4)
      expect(waits).toEqual([1000, 2000, 4000])
    } finally {
      api.stop(true)
    }
  }
  const jitter = scripted([busy(), busy()])
  try {
    await new Client(jitter.client.session, { wait: async (ms) => void jitter.waits.push(ms), random: () => 0.5 }).act("goal", "img", "", "", "run1", undefined, true)
    expect(jitter.waits).toEqual([1125, 2250])
  } finally {
    jitter.api.stop(true)
  }
})

// The review of #110: -1, or two Retry-After fields (1 and 2), were read as dates in 2001: four tries, no wait between.
test("a Retry-After that is not whole seconds is not read: the waits are as with none", async () => {
  for (const after of ["-1", ["1", "2"], "Wed, 21 Oct 2026 07:28:00 GMT", "soon", "1.5"]) {
    const { client, calls, waits, api } = scripted(Array.from({ length: 4 }, () => busy(503, after)))
    try {
      expect(await act(client).catch((e) => e.status)).toBe(503)
      expect(calls).toHaveLength(4)
      expect(waits).toEqual([1000, 2000, 4000])
    } finally {
      api.stop(true)
    }
  }
  expect(retryAfter(" 3 ")).toBe(3000)
  expect(retryAfter("0")).toBe(0)
  expect(retryAfter(null)).toBeUndefined()
})

// The review of #110: each try had its own deadline, so the waits and tries together had none.
test("the run's act is tried again only within 45 s of its first try, the tries' own time included", async () => {
  // A wait that would end past the 45 s is not waited.
  const long = scripted([busy(503, "45")])
  const twice = scripted([busy(503, "20"), busy(503, "20"), busy(503, "20")])
  try {
    expect(await act(long.client).catch((e) => e.status)).toBe(503)
    expect(long.calls).toHaveLength(1)
    expect(long.waits).toEqual([])
    expect(await act(twice.client).catch((e) => e.status)).toBe(503)
    expect(twice.calls).toHaveLength(3)
    expect(twice.waits).toEqual([20000, 20000])
  } finally {
    long.api.stop(true)
    twice.api.stop(true)
  }
  // A try that starts 44.9 s in has 0.1 s left, not its own 15 s.
  const stalled = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) })
  let clock = 0
  let tries = 0
  const real = globalThis.fetch
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (tries++ === 0) return busy(503, "44")()
    return real(input, init)
  }) as typeof fetch
  try {
    const client = new Client(Session.fake(`http://127.0.0.1:${stalled.port}`), { wait: async (ms) => void (clock += ms + 900), now: () => clock })
    const started = Date.now()
    const error = await act(client).catch((e) => e)
    expect(error).toMatchObject({ timedOut: true, message: "Manina did not answer in time" })
    expect(codeOf(error)).toMatchObject({ code: "timeout", retries: 1 })
    expect(Date.now() - started).toBeLessThan(2000)
  } finally {
    globalThis.fetch = real
    stalled.stop(true)
  }
})

test("the run's act: 400, 401, 402 and 409 are said at once; a 429 is too many requests, not the planner's limit", async () => {
  for (const status of [400, 401, 402, 409, 429]) {
    const { client, calls, waits, api } = scripted([busy(status), busy(status)])
    try {
      const error = await act(client).catch((e) => e)
      expect(error).toMatchObject({ status })
      if (status === 402) expect(error).toMatchObject({ kind: "topup", message: "out of credit: top up at manina.ai/account" })
      if (status === 429) {
        expect(error).toMatchObject({ kind: "busy", message: "Manina is getting too many requests right now: try again in a minute" })
        expect(codeOf(error)?.code).toBe("model_rate_limited")
      }
      expect(calls).toHaveLength(1)
      expect(waits).toEqual([])
    } finally {
      api.stop(true)
    }
  }
})

/** Each call but the run's act, as on main: one request, no wait, main's error. */
const others: [string, (client: Client) => Promise<unknown>][] = [
  ["act outside a run's step", (c) => c.act("goal", "img", "", "", "run1")],
  ["plan", (c) => c.plan("goal", "img", "run1", { kind: "plan" })],
  ["locate", (c) => c.locate("img", "Back")],
  ["account", (c) => c.account()],
  ["intents", (c) => c.intents()],
  ["saveIntent", (c) => c.saveIntent({ id: "a1", title: "t", goal: "g", steps: null, platform: "any", schedule: null, enabled: true })],
  ["deleteIntent", (c) => c.deleteIntent("a1")],
  ["saveRun", (c) => c.saveRun({ id: "r1", at: "", goal: "g", source: "cli", planner: "p", plan: null, status: "done", statusText: "", seconds: 1, steps: [], runner: "cli" })],
]

// The review of #110: every call was tried again, so a lost PUT or DELETE of an intent was sent again over a later
// change, `manina auth list` waited 6 s for an optional balance, the phone was held while a run's history was sent,
// the optional planner's retries changed how runs ended, and the iPhone's own locator tapped after Stop.
test("every other call is tried once, as on main, whether busy, refused or out of connection", async () => {
  for (const [name, call] of others) {
    for (const status of [502, 503, 504]) {
      const { client, calls, waits, api } = scripted(Array.from({ length: 4 }, () => busy(status, "1")))
      try {
        const error = await call(client).catch((e) => e)
        expect([name, error]).toMatchObject([name, { kind: "unavailable", status }])
        expect(codeOf(error)).toEqual({ code: "account_unavailable", stage: "manina.api", status })
        expect([name, calls.length, waits]).toEqual([name, 1, []])
      } finally {
        api.stop(true)
      }
    }
    // A 429 is what it was on main: the planner's limit, whatever the call.
    const limited = scripted([busy(429)])
    try {
      const error = (await call(limited.client).catch((e) => e)) as ApiError
      expect([name, error.kind, codeOf(error)?.code]).toEqual([name, "limit", "plan_limit"])
    } finally {
      limited.api.stop(true)
    }
    const gone = Bun.serve({ port: 0, fetch: () => new Response() })
    const url = `http://127.0.0.1:${gone.port}`
    gone.stop(true)
    let tries = 0
    const real = globalThis.fetch
    globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => (tries++, real(input, init))) as typeof fetch
    try {
      const waits: number[] = []
      const error = await call(new Client(Session.fake(url), { wait: async (ms) => void waits.push(ms) })).catch((e) => e)
      expect([name, error instanceof ApiError, codeOf(error), tries, waits]).toEqual([name, false, undefined, 1, []])
    } finally {
      globalThis.fetch = real
    }
  }
})

// The review of #110: a refused connection was tried again three times and the stats said 0 retries.
test("the run's act: no connection is tried again, and its error says how many times", async () => {
  const gone = Bun.serve({ port: 0, fetch: () => new Response() })
  const url = `http://127.0.0.1:${gone.port}`
  gone.stop(true)
  let tries = 0
  const real = globalThis.fetch
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => (tries++, real(input, init))) as typeof fetch
  try {
    const waits: number[] = []
    const error = await act(new Client(Session.fake(url), { wait: async (ms) => void waits.push(ms), random: () => 0 })).catch((e) => e)
    expect(error).not.toBeInstanceOf(ApiError)
    expect(codeOf(error)).toEqual({ code: "model_unreachable", stage: "manina.api", retries: 3 })
    expect(tries).toBe(4)
    expect(waits).toEqual([1000, 2000, 4000])
  } finally {
    globalThis.fetch = real
  }
  // Reached on the second try.
  const { client, calls, waits, api } = scripted([])
  let first = true
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (first) {
      first = false
      throw new TypeError("connection refused")
    }
    return real(input, init)
  }) as typeof fetch
  try {
    expect((await act(client)).op).toBe("BACK")
    expect(calls).toHaveLength(1)
    expect(waits).toEqual([1000])
  } finally {
    globalThis.fetch = real
    api.stop(true)
  }
})

// The review of #110: after a 503 and a retry, an unreadable answer or a body cut off said 0 retries.
test("the run's act: an answer that fails after a retry says the retry, and is not tried again", async () => {
  const unreadable = scripted([busy(), () => Response.json({})])
  try {
    const error = await act(unreadable.client).catch((e) => e)
    expect(error).toBeInstanceOf(InvalidAnswerError)
    expect(codeOf(error)).toEqual({ code: "model_output_unreadable", stage: "provider.answer", retries: 1 })
    expect(unreadable.calls).toHaveLength(2)
  } finally {
    unreadable.api.stop(true)
  }
  // A 200 whose body breaks off: it may have been charged.
  const answers = [busy(), () => new Response(new ReadableStream({ pull: (body) => body.error(new TypeError("connection reset")) }))]
  let tries = 0
  const real = globalThis.fetch
  globalThis.fetch = (async () => (tries++, answers.shift()!())) as unknown as typeof fetch
  try {
    const waits: number[] = []
    const error = await act(new Client(Session.fake("http://127.0.0.1:9"), { wait: async (ms) => void waits.push(ms), random: () => 0 })).catch((e) => e)
    expect(error).toBeInstanceOf(TypeError)
    expect(codeOf(error)).toEqual({ code: "model_unreachable", stage: "manina.api", retries: 1 })
    expect(tries).toBe(2)
    expect(waits).toEqual([1000])
  } finally {
    globalThis.fetch = real
  }
})

test("stopping ends the run's act's wait at once, and nothing more is sent", async () => {
  // The real wait: the API asks for 10 s.
  let calls = 0
  const api = Bun.serve({ port: 0, fetch: () => (calls++, busy(503, "10")()) })
  try {
    const stop = new AbortController()
    const started = Date.now()
    const call = act(new Client(Session.fake(`http://127.0.0.1:${api.port}`)), stop.signal)
    setTimeout(() => stop.abort(), 50)
    const error = await call.catch((e) => e)
    expect(error).not.toBeInstanceOf(ApiError)
    expect(error.name).toBe("AbortError")
    expect(Date.now() - started).toBeLessThan(2000)
    await Bun.sleep(100)
    expect(calls).toBe(1)
  } finally {
    api.stop(true)
  }
})
