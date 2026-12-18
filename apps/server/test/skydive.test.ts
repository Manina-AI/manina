import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Connection, ServerError } from "@manina/client"
import type { SkydiveProgress, SkydiveStarted } from "@manina/contracts"
import type { DirectDevice, SkydiveMedia } from "@manina/core"
import { createApp } from "../src/index.ts"
import { png } from "../../../packages/core/test/png.ts"

const did: string[] = []
const pages = [png(240, 520, () => 0), png(240, 520, () => 255)]
let shown = pages[0]!
const device: DirectDevice = {
  name: "test phone",
  id: "test",
  source: "adb",
  frame: async () => shown,
  tap: async (x, y) => {
    did.push(`tap ${x} ${y}`)
    shown = pages[1]!
  },
  press: async () => {},
  swipe: async () => {},
  back: async () => {},
  home: async () => {},
  type: async () => {},
}

/** Skydive as a script: once it has the task it clicks one place, and says it is done when it is told "done?". */
let media: (SkydiveMedia & { texts: string[] }) | undefined
function scripted(): SkydiveMedia & { texts: string[] } {
  const queue: { type: "cmd"; command: Record<string, unknown>; ntp: number }[] = []
  const frames: { at: number; picture: Uint8Array }[] = []
  const ntp = () => Math.round((frames.at(-1)!.at + 2_208_988_800) * 1000)
  return {
    size: [240, 520],
    original: [240, 520],
    frames,
    over: false,
    texts: [],
    async open() {
      frames.push({ at: Date.now() / 1000, picture: await device.frame() })
    },
    async next(ms) {
      if (!queue.length) await Bun.sleep(Math.min(ms, 5))
      return queue.shift()
    },
    text(text) {
      this.texts.push(text)
      if (this.texts.length === 1) {
        queue.push({ type: "cmd", command: { type: "computer.label", origin: { x: 20, y: 40 }, text: "Opening Settings" }, ntp: ntp() })
        queue.push({ type: "cmd", command: { type: "computer.click", button: "left", x: 100, y: 200 }, ntp: ntp() })
      }
      if (text === "done?") queue.push({ type: "cmd", command: { type: "computer.finish" }, ntp: ntp() })
    },
    fail() {},
    async close() {},
  }
}

const { app } = createApp({ token: "secret", pickOne: async () => ({ phone: "android:test", device }), skydive: { media: async () => (media = scripted()) } })
let server: ReturnType<typeof Bun.serve>
let api: Connection
const configBefore = process.env.MANINA_CONFIG_DIR
beforeAll(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app.fetch })
  api = new Connection({ url: `http://127.0.0.1:${server.port}`, token: "secret" })
})
afterAll(() => {
  server.stop(true)
  if (configBefore === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = configBefore
})

test("a Skydive session does the task on the phone, holds it meanwhile, takes a text sent after, and tells how it ended", async () => {
  const started = await api.post<SkydiveStarted>("/skydive", { text: "Open Settings" })
  expect(started.phone).toBe("android:test")
  // The phone is the session's until it ends: a tap from elsewhere is refused.
  const refused = await api.post("/phones/act", { op: "tap", x: 5, y: 5 }).catch((error) => error)
  expect(refused).toBeInstanceOf(ServerError)
  expect((refused as ServerError).code).toBe("busy")
  expect((refused as ServerError).message).toContain("manina skydive stop")
  let progress = await api.get<SkydiveProgress>(`/skydive/${started.id}?after=0&wait=5`)
  for (let n = 0; n < 50 && !progress.events.some((event) => event.type === "done"); n++) progress = await api.get<SkydiveProgress>(`/skydive/${started.id}?after=0&wait=1`)
  expect(did).toEqual(["tap 100 200"])
  // Skydive's marks reach a page that reads the session, for it to show its words and draw the rest.
  expect(progress.events.find((event) => event.type === "drawing")).toMatchObject({ drawing: { shape: "label", x: 20, y: 40, text: "Opening Settings" } })
  expect(media!.texts[0]).toEndWith("Open Settings")
  expect((await api.get(`/skydive`)).sessions.map((s: { id: string }) => s.id)).toEqual([started.id])
  expect(await api.post(`/skydive/${started.id}/message`, { text: "done?" })).toEqual({ taken: true })
  for (let n = 0; n < 50 && !progress.end; n++) progress = await api.get<SkydiveProgress>(`/skydive/${started.id}?after=${progress.next}&wait=1`)
  expect(progress.end).toEqual({ type: "end", reason: "finished", actions: 1 })
  expect((await api.get(`/skydive`)).sessions).toEqual([])
  // ... and the phone is free again.
  await Bun.sleep(20)
  expect(await api.post("/phones/act", { op: "back" })).toEqual({ ok: true, phone: "android:test" })
})

test("a remote token allowed one phone reaches no session on another", async () => {
  const remote = createApp({ token: "secret", pickOne: async () => ({ phone: "android:test", device }), skydive: { media: async () => scripted() }, remote: () => ({ token: "far", hosts: [], phones: ["iphone:work"] }) }).app
  const ask = (token: string, path: string, body?: object) => remote.fetch(new Request("http://127.0.0.1" + path, { method: body ? "POST" : "GET", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: body && JSON.stringify(body) }))
  const { id } = (await (await ask("secret", "/skydive", { text: "Open Settings" })).json()) as SkydiveStarted
  expect(((await (await ask("far", "/skydive")).json()) as { sessions: unknown[] }).sessions).toEqual([])
  expect((await ask("far", `/skydive/${id}`)).status).toBe(403)
  expect((await ask("far", `/skydive/${id}/stop`, {})).status).toBe(403)
  expect(await (await ask("secret", `/skydive/${id}/stop`, {})).json()).toEqual({ stopped: true })
})

test("with no ChatGPT account signed in, a session is refused with how to sign in, and the phone is not held", async () => {
  const codexBefore = process.env.CODEX_HOME
  process.env.CODEX_HOME = join(process.env.MANINA_CONFIG_DIR!, "no-codex")
  try {
    const bare = createApp({ token: "secret", pickOne: async () => ({ phone: "android:test", device }) }).app
    const ask = (path: string, body?: object) => bare.fetch(new Request("http://127.0.0.1" + path, { method: body ? "POST" : "GET", headers: { Authorization: "Bearer secret", "Content-Type": "application/json" }, body: body && JSON.stringify(body) }))
    for (const res of [await ask("/skydive/sign-in"), await ask("/skydive", { text: "Open Settings" })]) {
      expect(res.status).toBe(409)
      expect(await res.json()).toMatchObject({ code: "model_not_connected", error: expect.stringContaining("manina login openai-codex") })
    }
    expect((await ask("/phones/act", { op: "back" })).status).toBe(200)
  } finally {
    if (codexBefore === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = codexBefore
  }
})
