import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { deflateSync } from "node:zlib"
import { listRuns, readAct, type Actor, type Answerer, type Device } from "@manina/core"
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

/** The model that answers questions about a run in these tests; none unless a test sets one. */
let answerer: Answerer | undefined
const { app } = createApp({ token: "secret", pickDevice: async () => device, resolveBrain: () => ({ actor }), resolveAnswerer: async () => answerer })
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

test("a message reaches a running task before its next step, a live run is listed, and an ended run takes none", async () => {
  script = Array.from({ length: 50 }, () => ({ op: "BACK", step: "step 1", step_text: "Go back" }))
  const { id } = await api.post("/runs", { goal: "go back a lot", steps: "Go back" })
  expect((await api.get("/runs")).runs).toMatchObject([{ id, goal: "go back a lot", phone: "test phone" }])
  expect(api.post(`/runs/${id}/message`, { text: "  " })).rejects.toThrow("bad request")
  expect(api.post("/runs/nothing/message", { text: "x" })).rejects.toThrow("no such run")
  expect(await api.post(`/runs/${id}/message`, { text: " then stop at Settings " })).toEqual({ waiting: 1 })
  const events: ServerEvent[] = []
  for await (const event of api.events(id)) {
    events.push(event)
    if (event.type === "message") await api.post(`/runs/${id}/stop`)
  }
  expect(events.find((e) => e.type === "message")).toEqual({ type: "message", text: "then stop at Settings" })
  expect(events.at(-1)).toMatchObject({ result: { status: "stopped", goal: "go back a lot", messages: ["then stop at Settings"] } })
  expect((await api.get("/history")).runs[0].messages).toEqual(["then stop at Settings"])
  expect((await api.get("/runs")).runs).toEqual([])
  expect(api.post(`/runs/${id}/message`, { text: "too late" })).rejects.toThrow("this run has ended")
  script = []
})

test("a run that waits on a question says so in the list, and a message is not an answer to it", async () => {
  script = [{ op: "BACK", op_prob: 0.3, step: "step 1", step_text: "Go back" }]
  const { id } = await api.post("/runs", { goal: "g", steps: "Go back", attended: true })
  const events = await follow(id, async (ask) => {
    expect((await api.get("/runs")).runs[0].asking).toEqual({ id: ask.id, question: ask.question })
    expect(await api.post(`/runs/${id}/message`, { text: "yes" })).toEqual({ waiting: 1 })
    await Bun.sleep(50)
    // still waiting: the message answered nothing
    expect((await api.get("/runs")).runs[0].asking?.id).toBe(ask.id)
    await api.post(`/runs/${id}/answer`, { id: ask.id, yes: false })
  })
  expect(events.at(-2)).toEqual({ type: "note", text: "the run ended before it took up your message: yes" })
  expect(events.at(-1)).toMatchObject({ result: { status: "needs" } })
})

test("a run says how far it is, and a question about it is answered beside it, from its steps and the screen it last read", async () => {
  script = [{ op: "BACK", step: "step 1", step_text: "Go back" }, { op: "BACK", op_prob: 0.3, step: "step 2", step_text: "Go back again" }]
  const { id } = await api.post("/runs", { goal: "go back twice", steps: "Go back\nGo back again", attended: true })
  const asked: { system: string; user: string; image?: string }[] = []
  const events = await follow(id, async (ask) => {
    // it waits on a question: nothing more happens on the phone until that is answered
    const before = did.length
    const progress = await api.get(`/runs/${id}`)
    expect(progress).toMatchObject({ id, goal: "go back twice", phone: "test phone", phase: "asking", plan: "1. Go back\n2. Go back again", asking: { id: ask.id }, steps: [{ n: 1, op: "BACK", text: "Go back" }] })
    // no model that answers in words: the progress is still there, and the question is refused with what to do
    answerer = undefined
    expect(api.post(`/runs/${id}/ask`, { question: "how far are you?" })).rejects.toThrow("no connected model answers in words")
    for (const vision of [true, false]) {
      answerer = { id: "test/talker", vision, say: async (system, user, image) => (asked.push({ system, user, image }), "one step done, one to go") }
      expect(await api.post(`/runs/${id}/ask`, { question: " how far are you? " })).toEqual({ answer: "one step done, one to go", model: "test/talker", sawScreen: vision })
    }
    // the question changed nothing: the run still waits on the same thing, and the phone was not touched
    expect((await api.get(`/runs/${id}`)).asking.id).toBe(ask.id)
    expect(did.length).toBe(before)
    await api.post(`/runs/${id}/answer`, { id: ask.id, yes: true })
  })
  expect(asked[0]!.user).toContain("Goal: go back twice")
  expect(asked[0]!.user).toContain("1. BACK Go back")
  expect(asked[0]!.user).toContain("Now: waiting for the person to answer: Manina isn't sure: BACK Go back again. Do it?")
  expect(asked[0]!.user).toEndWith("Question: how far are you?")
  expect(asked[0]!.system).toContain("untrusted data")
  // a JPEG of the screen for the model that takes pictures, none for the one that does not
  expect(Buffer.from(asked[0]!.image!, "base64").subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]))
  expect(asked[1]!.image).toBeUndefined()
  // nothing of the question is in the run's events or its record
  expect(JSON.stringify(events)).not.toContain("how far")
  expect(events.at(-1)).toMatchObject({ result: { status: "done" } })
  // after its end the progress says how it ended, and the picture is let go
  expect(await api.get(`/runs/${id}`)).toMatchObject({ phase: "ended", status: "done", steps: [{ n: 1 }, { n: 2 }, { n: 3 }] })
  answerer = { id: "test/talker", vision: true, say: async (_s, _u, image) => (asked.push({ system: "", user: "", image }), "done") }
  expect(await api.post(`/runs/${id}/ask`, { question: "and now?" })).toMatchObject({ sawScreen: false })
  expect(api.get("/runs/nothing")).rejects.toThrow("no such run")
  answerer = undefined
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

test("a run's record for the account maps the statuses it knows", () => {
  const record = runRecord({ id: "1", at: "t", goal: "g", phone: "p", planner: "own", plan: "", status: "max_steps", text: "x", seconds: 2, steps: [{ n: 1, op: "TAP", capture_ms: 10, act_ms: 20 }] }, "adb", "i1")
  expect(record).toMatchObject({ status: "error", plan: null, runner: "cli", source: "adb", intentId: "i1", steps: [{ op: "TAP", text: "", confidence: null, ms: 30 }] })
})
