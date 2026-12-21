import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { account, saveCredential } from "../src/auth.ts"
import { unreachable } from "../src/failure.ts"
import { Client } from "../src/manina/client.ts"
import { login, Session, SignedOutError } from "../src/manina/session.ts"

const configBefore = process.env.MANINA_CONFIG_DIR
beforeEach(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-session-"))
})
afterEach(() => {
  if (configBefore === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = configBefore
})

// A stand-in site: the refresh route answers by the session token it is given.
const refreshes: unknown[] = []
// And the switch from an older Google or Apple sign-in (POST /api/auth/cli/firebase).
const migrations: unknown[] = []
let migrateAnswer = 200
const site = Bun.serve({
  port: 0,
  async fetch(req) {
    if (new URL(req.url).pathname === "/api/auth/cli/firebase") {
      migrations.push(await req.json())
      if (migrateAnswer !== 200) return Response.json({ error: "rate_limited" }, { status: migrateAnswer })
      return Response.json({ sessionToken: "good", accessToken: "access-migrated", expiresAt: Math.floor(Date.now() / 1000) + 3600, expiresIn: 3600, accountId: "a" })
    }
    if (new URL(req.url).pathname !== "/api/auth/cli/refresh") return new Response("not found", { status: 404 })
    const body = (await req.json()) as { sessionToken?: string }
    refreshes.push(body)
    if (body.sessionToken === "offline") return new Response("unavailable", { status: 503 })
    if (body.sessionToken !== "good") return Response.json({ error: "session_invalid" }, { status: 401 })
    return Response.json({ accessToken: "access-1", expiresIn: 3600, expiresAt: Math.floor(Date.now() / 1000) + 3600, accountId: "a" })
  },
})
afterAll(() => site.stop(true))
const env = { name: "test", site: `http://127.0.0.1:${site.port}`, api: "" }

// Signs in through a fake /cli/login page that posts `fields` (plus the state) to the CLI's callback.
async function signIn(fields: Record<string, string>, signal?: AbortSignal) {
  let opened = ""
  const session = login(env, (url) => {
    opened = url
    const u = new URL(url)
    const body = new URLSearchParams({ state: u.searchParams.get("state")!, ...fields })
    void fetch(`http://127.0.0.1:${u.searchParams.get("port")}/callback`, { method: "POST", body })
  }, signal)
  return { session: await session, opened: () => opened }
}

test("email or GitHub sign-in: the site's session token is kept and buys the access token", async () => {
  const { session, opened } = await signIn({ token_kind: "manina", session_token: "good", email: "person@example.com" })
  expect(new URL(opened()).searchParams.get("kinds")).toBe("firebase,manina")
  expect(new URL(opened()).searchParams.get("from")).toBe("cli")
  expect(await session.token()).toBe("access-1")
  expect(refreshes.at(-1)).toEqual({ sessionToken: "good" })
  expect(account()).toMatchObject({ tokenKind: "manina", refresh: "good", firebaseApiKey: "", email: "person@example.com" })
})

test("the callback only acknowledges receipt when the site cannot verify the sign-in", async () => {
  let reply!: Promise<Response>
  const result = login(env, (url) => {
    const params = new URL(url).searchParams
    const body = new URLSearchParams({ state: params.get("state")!, token_kind: "manina", session_token: "offline" })
    reply = fetch(`http://127.0.0.1:${params.get("port")}/callback`, { method: "POST", body })
  })
  await expect(result).rejects.toThrow(/503/)
  expect((await reply).status).toBe(202)
  expect(account()).toBeUndefined()
})

test("a session token the site no longer knows signs the CLI out", async () => {
  const session = new Session({ type: "oauth", refresh: "revoked", access: "", expires: 0, env, firebaseApiKey: "", tokenKind: "manina" }, false)
  await expect(session.token()).rejects.toBeInstanceOf(SignedOutError)
})

// Google's token service as the CLI sees it: a refresh answers with a fresh ID token, or the network fails.
function fakeGoogle(answer: "ok" | "unreachable") {
  const realFetch = globalThis.fetch
  const calls: string[] = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (!url.startsWith("https://securetoken.googleapis.com/")) return realFetch(input, init)
    calls.push(url)
    if (answer === "unreachable") throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect"), { code: "ECONNREFUSED", hostname: "securetoken.googleapis.com" }) })
    return Response.json({ id_token: "id-1", expires_in: "3600", refresh_token: "firebase-refresh" })
  }) as typeof fetch
  return { calls, restore: () => (globalThis.fetch = realFetch) }
}

test("a Google or Apple sign-in from an older site is renewed through Google once, then switched to a Manina session", async () => {
  const google = fakeGoogle("ok")
  try {
    const { session } = await signIn({ refresh_token: "firebase-refresh", api_key: "web-key", email: "person@example.com" })
    expect(await session.token()).toBe("access-migrated")
    expect(google.calls).toHaveLength(1)
    expect(google.calls[0]).toContain("key=web-key")
    expect(migrations.at(-1)).toEqual({ idToken: "id-1" })
    expect(account()).toMatchObject({ tokenKind: "manina", refresh: "good", firebaseApiKey: "", email: "person@example.com" })
    // The next command renews through the site only.
    expect(await new Session(account()!, false).token()).toBe("access-1")
    expect(google.calls).toHaveLength(1)
  } finally {
    google.restore()
  }
})

test("if the switch is refused, the Google sign-in keeps working and is tried again on the next renewal", async () => {
  const google = fakeGoogle("ok")
  migrateAnswer = 429
  try {
    const { session } = await signIn({ refresh_token: "firebase-refresh", api_key: "web-key" })
    expect(await session.token()).toBe("id-1")
    expect(account()?.tokenKind).toBeUndefined()
    migrateAnswer = 200
    // Its token run out: the next renewal.
    const again = new Session({ ...account()!, expires: 0, env: { ...env, api: "http://retry.test" } })
    expect(await again.token()).toBe("access-migrated")
    expect(account()?.tokenKind).toBe("manina")
  } finally {
    migrateAnswer = 200
    google.restore()
  }
})

test("an interrupted migration keeps the previous sign-in and a retry can replace it", async () => {
  await signIn({ token_kind: "manina", session_token: "good", email: "first@example.com" })
  const previous = account()
  const google = fakeGoogle("ok")
  const fetchGoogle = globalThis.fetch
  const timeout = AbortSignal.timeout
  try {
    for (const reason of ["stop", "timeout"]) {
      const stop = new AbortController()
      const deadline = new AbortController()
      AbortSignal.timeout = () => deadline.signal
      globalThis.fetch = (async (input, init) => {
        const response = await fetchGoogle(input, init)
        // The exchange answered just as the wait ended.
        if (String(input).endsWith("/cli/firebase")) (reason === "stop" ? stop : deadline).abort()
        return response
      }) as typeof fetch
      await expect(signIn({ refresh_token: "old", api_key: "test" }, stop.signal)).rejects.toThrow()
      expect(account()).toEqual(previous)
    }
  } finally {
    AbortSignal.timeout = timeout
    google.restore()
  }
  await signIn({ token_kind: "manina", session_token: "good", email: "next@example.com" })
  expect(account()?.email).toBe("next@example.com")
})

test("an older Google sign-in that cannot reach Google says to run manina login once", async () => {
  const google = fakeGoogle("unreachable")
  try {
    const session = new Session({ type: "oauth", refresh: "firebase-refresh", access: "", expires: 0, env, firebaseApiKey: "web-key" }, false)
    const error = (await session.token().catch((e) => e)) as Error
    expect(error.message).toContain("run `manina login` once")
    expect(error.message).toContain("securetoken.googleapis.com (ECONNREFUSED)")
    // Said as it is: not mistaken for a network error to try again, which would hide what to do.
    expect(unreachable(error)).toBeUndefined()
  } finally {
    google.restore()
  }
})

test("each command's Session takes the access token the last one got: one refresh until it nears its end, a new one after sign-out", async () => {
  const credential = { type: "oauth" as const, refresh: "good", access: "", expires: 0, env: { ...env, api: "http://kept.test" }, firebaseApiKey: "", tokenKind: "manina" as const }
  const before = refreshes.length
  // As resolveBrain makes them: a new Session for each command.
  for (let i = 0; i < 3; i++) expect(await new Session(credential).token()).toBe("access-1")
  expect(refreshes.length - before).toBe(1)
  // Another sign-in (a different session token) is never handed this one's token.
  await expect(new Session({ ...credential, refresh: "revoked" }).token()).rejects.toBeInstanceOf(SignedOutError)
  expect(refreshes.length - before).toBe(2)
  // A session for tests (persist off) neither takes nor keeps one.
  expect(await new Session({ ...credential, env: { ...env, api: "http://apart.test" } }, false).token()).toBe("access-1")
  expect(await new Session({ ...credential, env: { ...env, api: "http://apart.test" } }, false).token()).toBe("access-1")
  expect(refreshes.length - before).toBe(4)
})

test("a server started again uses the token the last one kept; one the API no longer takes is renewed and the call goes through", async () => {
  const api = Bun.serve({ port: 0, fetch: (req) => (req.headers.get("authorization") === "Bearer access-1" ? Response.json({ credits: 1 }) : new Response("no", { status: 401 })) })
  try {
    const credential = { type: "oauth" as const, refresh: "good", access: "", expires: 0, env: { ...env, api: `http://127.0.0.1:${api.port}/kept` }, firebaseApiKey: "", tokenKind: "manina" as const }
    saveCredential("manina", { ...credential, access: "revoked-access", expires: Date.now() + 3600_000 })
    const before = refreshes.length
    expect(await new Client(new Session(account()!)).account()).toEqual({ credits: 1 })
    expect(refreshes.length - before).toBe(1)
    expect(account()).toMatchObject({ access: "access-1" })
    // The next server (another process: nothing kept in memory) starts from it with no renewal.
    expect(await new Session({ ...account()!, env: { ...credential.env, api: `http://127.0.0.1:${api.port}` } }).token()).toBe("access-1")
    expect(refreshes.length - before).toBe(1)
  } finally {
    api.stop(true)
  }
})

test("a sign-in says when this computer cannot reach where it is renewed, and nothing when it can", async () => {
  const credential = { type: "oauth" as const, refresh: "good", access: "", expires: 0, email: "a@b.c", firebaseApiKey: "", tokenKind: "manina" as const }
  const asked: string[] = []
  const open = Bun.serve({ port: 0, fetch: (req) => (asked.push(`${req.method} ${new URL(req.url).pathname}`), new Response("", { status: 405 })) })
  expect(await new Session({ ...credential, env: { ...env, site: `http://127.0.0.1:${open.port}` } }, false).renewal()).toBeUndefined()
  open.stop(true)
  // The look asks for the site's home page, not its renewal route, which takes a POST only.
  expect(asked).toEqual(["HEAD /"])
  const closed = Bun.serve({ port: 0, fetch: () => new Response("") })
  const port = closed.port
  closed.stop(true)
  expect(await new Session({ ...credential, env: { ...env, site: `http://127.0.0.1:${port}` } }, false).renewal()).toContain(`could not reach 127.0.0.1:${port}`)
})
