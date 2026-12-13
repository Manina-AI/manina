import { afterAll, afterEach, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { account } from "../src/auth.ts"
import { login, Session, SignedOutError } from "../src/manina/session.ts"

const configBefore = process.env.MANINA_CONFIG_DIR
afterEach(() => {
  if (configBefore === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = configBefore
})

// A stand-in site: the email/GitHub refresh route answers by the session token it is given.
const refreshes: unknown[] = []
const site = Bun.serve({
  port: 0,
  async fetch(req) {
    if (new URL(req.url).pathname !== "/api/auth/cli/refresh") return new Response("not found", { status: 404 })
    const body = (await req.json()) as { sessionToken?: string }
    refreshes.push(body)
    if (body.sessionToken !== "good") return Response.json({ error: "session_invalid" }, { status: 401 })
    return Response.json({ accessToken: "access-1", expiresIn: 3600, expiresAt: Math.floor(Date.now() / 1000) + 3600, accountId: "a" })
  },
})
afterAll(() => site.stop(true))
const env = { name: "test", site: `http://127.0.0.1:${site.port}`, api: "" }

// Signs in through a fake /cli/login page that posts `fields` (plus the state) to the CLI's callback.
async function signIn(fields: Record<string, string>) {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-session-"))
  let opened = ""
  const session = login(env, (url) => {
    opened = url
    const u = new URL(url)
    const body = new URLSearchParams({ state: u.searchParams.get("state")!, ...fields })
    void fetch(`http://127.0.0.1:${u.searchParams.get("port")}/callback`, { method: "POST", body })
  })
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

test("a session token the site no longer knows signs the CLI out", async () => {
  const session = new Session({ type: "oauth", refresh: "revoked", access: "", expires: 0, env, firebaseApiKey: "", tokenKind: "manina" }, false)
  await expect(session.token()).rejects.toBeInstanceOf(SignedOutError)
})

test("Google or Apple sign-in still hands over a Firebase refresh token", async () => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-session-"))
  const realFetch = globalThis.fetch
  let firebaseCall = ""
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (!url.startsWith("https://securetoken.googleapis.com/")) return realFetch(input, init)
    firebaseCall = url
    return Response.json({ id_token: "id-1", expires_in: "3600", refresh_token: "firebase-refresh" })
  }) as typeof fetch
  try {
    const { session } = await signIn({ refresh_token: "firebase-refresh", api_key: "web-key", email: "person@example.com" })
    expect(await session.token()).toBe("id-1")
    expect(firebaseCall).toContain("key=web-key")
    expect(account()?.tokenKind).toBeUndefined()
  } finally {
    globalThis.fetch = realFetch
  }
})

test("each command's Session takes the access token the last one got: one refresh until it nears its end, a new one after sign-out", async () => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-session-"))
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

test("a sign-in says when this computer cannot reach where it is renewed, and nothing when it can", async () => {
  const credential = { type: "oauth" as const, refresh: "good", access: "", expires: 0, email: "a@b.c", firebaseApiKey: "", tokenKind: "manina" as const }
  const open = Bun.serve({ port: 0, fetch: () => new Response("", { status: 405 }) })
  expect(await new Session({ ...credential, env: { ...env, site: `http://127.0.0.1:${open.port}` } }, false).renewal()).toBeUndefined()
  open.stop(true)
  const closed = Bun.serve({ port: 0, fetch: () => new Response("") })
  const port = closed.port
  closed.stop(true)
  expect(await new Session({ ...credential, env: { ...env, site: `http://127.0.0.1:${port}` } }, false).renewal()).toContain(`could not reach 127.0.0.1:${port}`)
})
