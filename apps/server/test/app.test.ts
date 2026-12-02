import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { deflateSync } from "node:zlib"
import { listRuns, readAct, type Actor, type Device } from "@manina/core"
import { Connection } from "@manina/client"
import type { ServerEvent } from "@manina/contracts"
import { createApp, runRecord } from "../src/index.ts"


/** A black PNG, as small as one can be written by hand. */
function blank(width: number, height: number): Uint8Array {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
    return n >>> 0
  })
  const chunk = (type: string, body: Uint8Array) => {
    const out = Buffer.alloc(12 + body.length)
    out.writeUInt32BE(body.length, 0)
    out.write(type, 4)
    out.set(body, 8)
    out.writeUInt32BE((out.subarray(4, 8 + body.length).reduce((c, b) => crcTable[(c ^ b) & 255]! ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0, 8 + body.length)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))), chunk("IEND", Buffer.alloc(0))])
}

const did: string[] = []
const device: Device = {
  name: "test phone",
  id: "test",
  source: "adb",
  frame: async () => blank(540, 1170),
  tap: async (x, y) => void did.push(`tap ${x} ${y}`),
  swipe: async () => {},
  back: async () => void did.push("back"),
  home: async () => {},
  type: async () => {},
  open: async () => {},
}
let script: object[] = []
const actor: Actor = {
  id: "fake",
  act: async () => readAct({ op: "DONE", op_prob: 0.9, step: "done", latency_ms: 1, ...script.shift() }),
  locate: async () => ({ point: { x: 270, y: 585 }, on_screen: true, present_prob: 0.9 }),
}

const { app } = createApp({ token: "secret", pickDevice: async () => device, resolveBrain: () => ({ actor }) })
let server: ReturnType<typeof Bun.serve>
let api: Connection
beforeAll(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
  delete process.env.TYPESAFE_API_KEY
  delete process.env.DEEPSEEK_API_KEY
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app.fetch })
  api = new Connection({ url: `http://127.0.0.1:${server.port}`, token: "secret" })
})
afterAll(() => server.stop(true))

async function follow(id: string, onAsk?: (ask: ServerEvent & { type: "ask" }) => Promise<void>): Promise<ServerEvent[]> {
  const events: ServerEvent[] = []
  for await (const event of api.events(id)) {
    events.push(event)
    if (event.type === "ask") await onAsk?.(event)
  }
  return events
}

test("a request without the token is refused", async () => {
  expect((await app.request("/health")).status).toBe(401)
  expect((await app.request("/health", { headers: { Authorization: "Bearer secret" } })).status).toBe(200)
  // a path that is not there is refused the way everything else is: JSON with the reason
  expect(api.get("/nothing")).rejects.toThrow("no such thing: /nothing")
})

test("a run is started, followed to its end, and kept", async () => {
  script = [{ op: "BACK", step: "step 1", step_text: "Go back" }]
  const { id, phone } = await api.post("/runs", { goal: "go back", steps: "Go back" })
  expect(phone).toBe("test phone")
  const events = await follow(id)
  expect(events.map((e) => e.type)).toEqual(["step", "step", "end"])
  expect(events.at(-1)).toMatchObject({ type: "end", result: { id, status: "done" } })
  expect(did).toContain("back")
  expect((await api.get("/history")).runs[0].id).toBe(id)
  expect(listRuns()[0]!.id).toBe(id)
})

test("an attended run asks, and the answer decides", async () => {
  script = [{ op: "BACK", op_prob: 0.3, step: "step 1", step_text: "Go back" }]
  const { id } = await api.post("/runs", { goal: "g", steps: "Go back", attended: true })
  // An answer to another question than the one that waits is refused.
  const events = await follow(id, async (ask) => {
    expect(api.post(`/runs/${id}/answer`, { id: ask.id - 1, yes: true })).rejects.toThrow("not asking that")
    await api.post(`/runs/${id}/answer`, { id: ask.id, yes: false })
  })
  expect(events.find((e) => e.type === "ask")).toMatchObject({ type: "ask", question: "Manina isn't sure: BACK Go back. Do it?" })
  expect(events.at(-1)).toMatchObject({ result: { status: "needs" } })
})

test("one run at a time per phone, and a run can be stopped", async () => {
  script = Array.from({ length: 50 }, () => ({ op: "BACK", step: "step 1", step_text: "Go back" }))
  const { id } = await api.post("/runs", { goal: "g", steps: "Go back" })
  expect(api.post("/runs", { goal: "another" })).rejects.toThrow("another manina run is using this phone")
  await api.post(`/runs/${id}/stop`)
  expect((await follow(id)).at(-1)).toMatchObject({ result: { status: "stopped" } })
  script = []
})

test("find says where a thing is in device pixels, and taps it when asked", async () => {
  expect(await api.post("/find", { what: "the button", tap: true })).toEqual({ x: 270, y: 585, on_screen: true, present_prob: 0.9, tapped: true })
  expect(did.at(-1)).toBe("tap 270 585")
})

test("a key is saved for a provider, a provider of your own is added, and its models are listed", async () => {
  expect(api.put("/auth/nowhere", { key: "k" })).rejects.toThrow('no provider "nowhere"')
  const connected = async () => (await api.get("/auth")).providers.filter((p: any) => p.connected).map((p: any) => p.id)
  expect(await connected()).not.toContain("deepseek")
  await api.put("/auth/deepseek", { key: "k" })
  await api.put("/providers/mine", { api: "https://mine.test/v1", models: { seer: { vision: true } } })
  await api.put("/auth/mine", { key: "k" })
  expect(await connected()).toEqual(expect.arrayContaining(["deepseek", "mine"]))
  expect((await api.get("/models?provider=mine")).models).toEqual([{ id: "mine/seer", name: "seer", vision: true, chat: true }])
  expect((await api.get("/models")).models.map((m: any) => m.id)).toEqual(expect.arrayContaining(["mine/seer"]))
  expect(api.get("/models?provider=nowhere")).rejects.toThrow('no provider "nowhere"')
  expect(await api.put("/config", { actor: "mine/seer" })).toMatchObject({ actor: "mine/seer", provider: { mine: { api: "https://mine.test/v1" } } })
  expect(await api.delete("/auth/deepseek")).toEqual({ removed: true })
  expect(await connected()).not.toContain("deepseek")
  expect(api.put("/providers/Bad Id", { api: "https://x.test" })).rejects.toThrow("provider id")
  expect(api.post("/runs", {})).rejects.toThrow("bad request")
})

test("a provider that is signed in to: the sign-in gives the page to open, the browser comes back to this computer, and the provider is connected", async () => {
  const listed = async () => (await api.get("/auth")).providers.find((p: any) => p.id === "openai-codex")
  expect(await listed()).toMatchObject({ name: "OpenAI Codex", method: "browser", connected: false })
  // only the sign-in that is offered can be started: not a key provider's, though pi-ai has one for some
  for (const id of ["deepseek", "anthropic", "openai"]) expect(api.post(`/auth/${id}/login`, {})).rejects.toThrow("connected with a key")
  expect(await api.get("/auth/openai-codex/login")).toEqual({ state: "error", error: "no sign-in was started" })
  // it takes no key
  const refused = await api.put("/auth/openai-codex", { key: "k" }).catch((error) => error)
  expect(refused).toMatchObject({ status: 422, message: expect.stringContaining("takes no key") })
  const real = globalThis.fetch
  const access = `h.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct" } })).toString("base64url")}.s`
  let exchanged: URLSearchParams | undefined
  // the token exchange is the provider's: answered here; everything else goes where it was going
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    if (url !== "https://auth.openai.com/oauth/token") return real(input as any, init)
    exchanged = new URLSearchParams(String(init?.body))
    return Response.json({ access_token: access, refresh_token: "refresh-1", expires_in: 3600 })
  }) as typeof fetch
  try {
    // a sign-in that is started again: the first one is stopped, and whoever waits on it is told so, not that it worked
    const first = await api.post("/auth/openai-codex/login", {})
    const started = await api.post("/auth/openai-codex/login", {})
    expect(started.attempt).not.toBe(first.attempt)
    expect(await api.get(`/auth/openai-codex/login?attempt=${first.attempt}`)).toEqual({ state: "error", error: "another sign-in was started for it" })
    expect(started.state).toBe("waiting")
    const page = new URL(started.url)
    expect(page.origin + page.pathname).toBe("https://auth.openai.com/oauth/authorize")
    expect(await api.get(`/auth/openai-codex/login?attempt=${started.attempt}`)).toEqual(started)
    // what the browser does after the person signs in
    const back = await real(`${page.searchParams.get("redirect_uri")!.replace("localhost", "127.0.0.1")}?code=the-code&state=${page.searchParams.get("state")}`)
    expect(back.status).toBe(200)
    for (let i = 0; i < 50 && (await api.get(`/auth/openai-codex/login?attempt=${started.attempt}`)).state === "waiting"; i++) await Bun.sleep(20)
    expect(await api.get(`/auth/openai-codex/login?attempt=${started.attempt}`)).toEqual({ state: "done" })
    expect(await api.get(`/auth/openai-codex/login?attempt=${first.attempt}`)).toEqual({ state: "error", error: "another sign-in was started for it" })
  } finally {
    globalThis.fetch = real
  }
  expect(exchanged!.get("code")).toBe("the-code")
  expect(exchanged!.get("grant_type")).toBe("authorization_code")
  expect(await listed()).toMatchObject({ connected: true, detail: "OAuth" })
  expect((await api.get("/models?provider=openai-codex")).models.length).toBeGreaterThan(0)
  // signing out is removing what was kept
  expect(await api.delete("/auth/openai-codex")).toEqual({ removed: true })
  expect(await listed()).toMatchObject({ connected: false })
})

test("a sign-in can be stopped, which frees the port the browser was to come back to; with the port taken, it says so instead of waiting", async () => {
  const started = await api.post("/auth/openai-codex/login", {})
  // somebody else's sign-in is not stopped by naming another attempt
  await api.delete(`/auth/openai-codex/login?attempt=${started.attempt + 100}`)
  expect((await api.get(`/auth/openai-codex/login?attempt=${started.attempt}`)).state).toBe("waiting")
  await api.delete(`/auth/openai-codex/login?attempt=${started.attempt}`)
  for (let i = 0; i < 50 && (await api.get(`/auth/openai-codex/login?attempt=${started.attempt}`)).state === "waiting"; i++) await Bun.sleep(20)
  expect(await api.get(`/auth/openai-codex/login?attempt=${started.attempt}`)).toEqual({ state: "error", error: "the sign-in was stopped, or took too long" })
  // the port is free again: something else takes it, and a sign-in then says what is in the way
  const holder = Bun.listen({ hostname: "127.0.0.1", port: 1455, socket: { data() {} } })
  try {
    expect(api.post("/auth/openai-codex/login", {})).rejects.toThrow("port 1455 on this computer is in use")
  } finally {
    holder.stop(true)
  }
})

test("two sign-ins started at once: one is stopped and the other waits, and only that one holds the port", async () => {
  const [one, two] = await Promise.all([api.post("/auth/openai-codex/login", {}), api.post("/auth/openai-codex/login", {})])
  const [first, last] = one.attempt < two.attempt ? [one, two] : [two, one]
  expect(await api.get(`/auth/openai-codex/login?attempt=${first.attempt}`)).toEqual({ state: "error", error: "another sign-in was started for it" })
  expect((await api.get(`/auth/openai-codex/login?attempt=${last.attempt}`)).state).toBe("waiting")
  await api.delete(`/auth/openai-codex/login?attempt=${last.attempt}`)
  for (let i = 0; i < 50 && (await api.get(`/auth/openai-codex/login?attempt=${last.attempt}`)).state === "waiting"; i++) await Bun.sleep(20)
  // nothing of either is left listening
  Bun.listen({ hostname: "127.0.0.1", port: 1455, socket: { data() {} } }).stop(true)
})

test("a Manina sign-in that waits is not cancelled by a second one that is refused", async () => {
  const started = await api.post("/auth/manina/login", {})
  expect(started).toMatchObject({ state: "waiting", url: expect.stringContaining("/cli/login?port=") })
  expect(api.post("/auth/manina/login", { env: "nowhere" })).rejects.toThrow("unknown --env")
  expect(await api.get(`/auth/manina/login?attempt=${started.attempt}`)).toEqual(started)
  await api.delete("/auth/manina/login")
})

test("a run's record for the account maps the statuses it knows", () => {
  const record = runRecord({ id: "1", at: "t", goal: "g", phone: "p", planner: "own", plan: "", status: "max_steps", text: "x", seconds: 2, steps: [{ n: 1, op: "TAP", capture_ms: 10, act_ms: 20 }] }, "adb", "i1")
  expect(record).toMatchObject({ status: "error", plan: null, runner: "cli", source: "adb", intentId: "i1", steps: [{ op: "TAP", text: "", confidence: null, ms: 30 }] })
})
