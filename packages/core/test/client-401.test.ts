import { afterAll, expect, test } from "bun:test"
import { ApiError, Client, Session } from "../src/index.ts"

// An API that refuses the first access token it handed out (401) and takes the next one.
let tokens = 0
let accepted = "access-2"
const calls: string[] = []
let refreshes = 0
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname
    if (path === "/api/auth/cli/refresh") {
      refreshes++
      if ((((await req.json()) as { sessionToken?: string }).sessionToken ?? "").startsWith("revoked")) return Response.json({ error: "session_invalid" }, { status: 401 })
      return Response.json({ accessToken: `access-${++tokens}`, expiresIn: 3600, expiresAt: Math.floor(Date.now() / 1000) + 3600 })
    }
    calls.push(`${path} ${req.headers.get("authorization")}`)
    return req.headers.get("authorization") === `Bearer ${accepted}` ? Response.json({ balance: 5 }) : Response.json({ error: "unauthorized" }, { status: 401 })
  },
})
afterAll(() => server.stop(true))
const base = `http://127.0.0.1:${server.port}`
const session = (refresh: string) => new Session({ type: "oauth", refresh, access: "", expires: 0, env: { name: "test", site: base, api: base }, firebaseApiKey: "", tokenKind: "manina" }, false)

test("a 401 renews the access token once and sends the call again", async () => {
  tokens = 0
  calls.length = 0
  const out = await new Client(session("good")).account()
  expect(out).toMatchObject({ balance: 5 })
  expect(calls).toEqual(["/api/account Bearer access-1", "/api/account Bearer access-2"])
  expect(tokens).toBe(2)
})

test("a 401 that the new token does not cure is one retry, not a loop", async () => {
  tokens = 0
  calls.length = 0
  accepted = "never"
  const error = await new Client(session("good")).account().catch((e) => e)
  expect(error).toBeInstanceOf(ApiError)
  expect(error.status).toBe(401)
  expect(calls).toHaveLength(2)
  accepted = "access-2"
})

test("a revoked sign-in is signed out at the renewal, and a fixed test token is not renewed", async () => {
  tokens = 0
  accepted = "never"
  await expect(new Client(session("revoked")).account()).rejects.toThrow(/not signed in/)
  const fixed = await new Client(Session.fake(base)).account().catch((e) => e)
  expect(fixed.status).toBe(401)
  expect(tokens).toBe(0)
  accepted = "access-2"
})

test("a sign-in the site refused is not asked about again for a while, by any new session", async () => {
  refreshes = 0
  for (let i = 0; i < 5; i++) await expect(session("revoked-twice").token()).rejects.toThrow(/not signed in/)
  expect(refreshes).toBe(1)
  // Another sign-in is its own.
  expect(await session("fresh-one").token()).toStartWith("access-")
})
