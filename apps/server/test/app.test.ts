import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { deflateSync } from "node:zlib"
import { Client, coded, goalWith, InputError, IPhone, NoEffectError, maninaBrain, readAct, removeCredential, saveCredential, Session, type Actor, type Answerer, type Device, type DirectDevice, type Gray, type Seen } from "@manina/core"
import { Connection } from "@manina/client"
import type { ServerEvent } from "@manina/contracts"
import { createApp, NotReadyError, runRecord, SeveralError } from "../src/index.ts"
import { Runs, TooLongError } from "../src/runs.ts"


/** A black PNG, as small as one can be written by hand. */
function blank(width: number, height: number, gray = 0, sheet?: { from: number; gray: number }): Uint8Array {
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
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height, gray).map((v, i) => (i % (width + 1) ? (sheet && i / (width + 1) >= sheet.from ? sheet.gray : v) : 0)))), chunk("IEND", Buffer.alloc(0))])
}

const did: string[] = []
const device: Device = {
  name: "test phone",
  id: "test",
  source: "adb",
  frame: async () => blank(540, 1170),
  tap: async (x, y) => void did.push(`tap ${x} ${y}`),
  press: async (x, y, ms) => void did.push(`press ${x} ${y} ${ms}`),
  swipe: async () => {},
  back: async () => void did.push("back"),
  home: async () => {},
  type: async () => {},
  open: async () => {},
}
let script: object[] = []
/** Held by a test that must be following before the run first acts. */
let gate: Promise<void> | undefined
const actor: Actor = {
  id: "fake",
  act: async () => (await gate, readAct({ op: "DONE", op_prob: 0.9, step: "done", latency_ms: 1, ...script.shift() })),
  locate: async () => ({ point: { x: 270, y: 585 }, on_screen: true, present_prob: 0.9 }),
}

/** The model in the brain that answers questions about a run in these tests; none unless a test sets one. */
let answerer: Answerer | undefined
/** A phone with a frame larger than the picture shown of it. */
const big: Device = { ...device, name: "big phone", id: "android-big", frame: async () => blank(1080, 2400), swipe: async (direction, w, h) => void did.push(`swipe ${direction} ${w} ${h}`), type: async (text) => void did.push("type " + text), open: async (app) => void did.push("open " + app), home: async () => void did.push("home") }
const iphone: Device = { ...big, id: "iphone", source: "iphone", drag: async (x, y, toX, toY, hold) => void did.push(`drag ${x} ${y} ${toX} ${toY} ${hold}`) }
const pickOne = async (spec = "") => {
  if (spec === "iphone") return { phone: spec, device: iphone }
  return spec === "android:big" ? { phone: spec, device: big } : { phone: "android:test", device }
}
const { app } = createApp({ token: "secret", pickDevice: async () => device, pickOne, resolveBrain: () => ({ actor, answerer }) })
let server: ReturnType<typeof Bun.serve>
let api: Connection
const configBefore = process.env.MANINA_CONFIG_DIR
beforeAll(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
  delete process.env.TYPESAFE_API_KEY
  delete process.env.DEEPSEEK_API_KEY
  server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app.fetch })
  api = new Connection({ url: `http://127.0.0.1:${server.port}`, token: "secret" })
})
afterAll(() => {
  server.stop(true)
  if (configBefore === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = configBefore
})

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

test("the page for a browser is sent without the token, and what it then asks still needs one", async () => {
  const page = await app.request("/web/")
  expect(page.status).toBe(200)
  expect(page.headers.get("content-type")).toStartWith("text/html")
  // it may load its own files and ask its own server, and no page may frame it
  expect(page.headers.get("content-security-policy")).toContain("default-src 'none'")
  expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'")
  expect(page.headers.get("cache-control")).toBe("no-store")
  const html = await page.text()
  expect(html).toContain('<script type="module" src="index.js">')
  expect(html).not.toContain("secret")
  for (const [file, type] of [["index.js", "text/javascript"], ["app.css", "text/css"]] as const) {
    const sent = await app.request("/web/" + file)
    expect(sent.status).toBe(200)
    expect(sent.headers.get("content-type")).toStartWith(type)
    expect((await sent.text()).length).toBeGreaterThan(1000)
  }
  // the server's root leads to the page
  for (const path of ["/", "/web"]) {
    const moved = await app.request(path)
    expect(moved.status).toBe(302)
    expect(moved.headers.get("location")).toBe("/web/")
  }
  // nothing else is under /web/, and nothing else is open
  expect((await app.request("/web/server.json")).status).toBe(404)
  expect((await app.request("/web/../health")).status).toBe(401)
  expect((await app.request("/web/", { method: "POST" })).status).toBe(401)
  expect((await app.request("/devices")).status).toBe(401)
  for (const [path, method] of [["/phones/screen", "GET"], ["/phones/act", "POST"]] as const) {
    expect((await app.request(path, { method })).status).toBe(401)
    const headers = { Authorization: "Bearer secret", Origin: "https://other.example" }
    expect((await app.request("http://other.example" + path, { method, headers })).status).toBe(403)
    const preflight = await app.request(path, { method: "OPTIONS", headers: { Origin: headers.Origin, "Access-Control-Request-Headers": "authorization" } })
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull()
  }
}, 30_000)

test("nothing the server says is kept by a browser: a picture, a list, a refusal", async () => {
  const auth = { headers: { Authorization: "Bearer secret" } }
  for (const path of ["/health", "/history", "/devices", "/iphone/screen", "/phones/screen", "/nothing"]) expect([path, (await app.request(path, auth)).headers.get("cache-control")]).toEqual([path, "no-store"])
  expect((await app.request("/health")).headers.get("cache-control")).toBe("no-store")
  expect((await app.request("/")).headers.get("cache-control")).toBe("no-store")
  // a run's event stream too
  script = [{ op: "BACK", step: "step 1", step_text: "Go back" }]
  const { id } = await api.post("/runs", { goal: "go back", steps: "Go back" })
  const stream = await app.request(`/runs/${id}/events`, auth)
  expect(stream.headers.get("cache-control")).toBe("no-store")
  await stream.text()
})

test("a request that names this computer by another name is refused, with the token or without", async () => {
  for (const host of ["evil.test", "127.0.0.1.evil.test", "192.168.1.20"]) {
    const refused = await app.request(`http://${host}/web/`)
    expect(refused.status).toBe(403)
    expect(refused.headers.get("cache-control")).toBe("no-store")
    expect((await app.request(`http://${host}:4096/health`, { headers: { Authorization: "Bearer secret" } })).status).toBe(403)
  }
  for (const host of ["127.0.0.1:4096", "localhost:4096", "localhost"]) expect((await app.request(`http://${host}/health`, { headers: { Authorization: "Bearer secret" } })).status).toBe(200)
  // over a real socket, the name is the one the request's Host header gives
  const named = await fetch(`http://127.0.0.1:${server.port}/health`, { headers: { Authorization: "Bearer secret", Host: "evil.test" } })
  expect(named.status).toBe(403)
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
})

test("an attended run asks, and the answer decides", async () => {
  script = [{ op: "BACK", op_prob: 0.3, step: "step 1", step_text: "Go back" }]
  const { id } = await api.post("/runs", { goal: "g", steps: "Go back", attended: true })
  // An answer to another question than the one that waits is refused.
  const events = await follow(id, async (ask) => {
    await expect(api.post(`/runs/${id}/answer`, { id: ask.id - 1, yes: true })).rejects.toMatchObject({ status: 409, message: "this run is not asking that" })
    await expect(api.post("/runs/nothing/answer", { id: ask.id, yes: true })).rejects.toMatchObject({ status: 404, message: "no such run" })
    await api.post(`/runs/${id}/answer`, { id: ask.id, yes: false })
  })
  const asked = events.find((e) => e.type === "ask") as ServerEvent & { type: "ask" }
  expect(asked).toMatchObject({ type: "ask", question: "Manina isn't sure: BACK Go back. Do it?" })
  // every follower is told the question is closed, and how
  expect(events[events.indexOf(asked) + 1]).toEqual({ type: "answered", id: asked.id, yes: false })
  expect(events.at(-1)).toMatchObject({ result: { status: "needs" } })
})

test("one run at a time per phone, and a run can be stopped", async () => {
  script = Array.from({ length: 50 }, () => ({ op: "BACK", step: "step 1", step_text: "Go back" }))
  const { id } = await api.post("/runs", { goal: "g", steps: "Go back" })
  expect(api.post("/runs", { goal: "another" })).rejects.toThrow("another manina run is using this phone")
  expect(await api.post(`/runs/${id}/stop`)).toEqual({ stopped: true })
  // A second stop while it ends (in the pause after Back) does not claim it.
  expect(await api.post(`/runs/${id}/stop`)).toEqual({ stopped: false, status: "stopping" })
  expect((await follow(id)).at(-1)).toMatchObject({ result: { status: "stopped" } })
  script = []
})

test("a run that ended on its own before the stop came is not stopped, and the stop says how it ended", async () => {
  script = [{ op: "BACK", step: "step 1", step_text: "Go back" }]
  const { id } = await api.post("/runs", { goal: "go back", steps: "Go back" })
  // Listed while it goes on, then it finishes before the stop arrives (it is kept for ten minutes).
  expect((await api.get("/runs")).runs.map((run: { id: string }) => run.id)).toContain(id)
  expect((await follow(id)).at(-1)).toMatchObject({ result: { status: "done" } })
  expect(await api.post(`/runs/${id}/stop`)).toEqual({ stopped: false, status: "done" })
  expect((await api.get(`/runs/${id}`)).status).toBe("done")
  await expect(api.post("/runs/nothing/stop")).rejects.toMatchObject({ status: 404 })
})

test("the screen is a picture with its size and its phone, and a place on it is the same place on the phone", async () => {
  const screen = await api.get("/phones/screen?phone=android:big")
  expect([screen.phone, screen.name, screen.width, screen.height]).toEqual(["android:big", "big phone", 702, 1560])
  expect(await new Bun.Image(Buffer.from(screen.picture, "base64")).metadata()).toMatchObject({ width: 702, height: 1560, format: "jpeg" })
  did.length = 0
  expect(await api.post("/phones/act", { op: "tap", x: 351, y: 780, phone: "android:big" })).toEqual({ ok: true, phone: "android:big" })
  await api.post("/phones/act", { op: "press", x: 351, y: 780, phone: "android:big" })
  await api.post("/phones/act", { op: "drag", x: 351, y: 780, toX: 0, toY: 1559, phone: "iphone" })
  await api.post("/phones/act", { op: "drag", x: 0, y: 0, toX: 351, toY: 780, hold: 900, phone: "iphone" })
  await api.post("/phones/act", { op: "swipe", direction: "up", phone: "android:big" })
  await api.post("/phones/act", { op: "type", text: "你好 ok", phone: "android:big" })
  await api.post("/phones/act", { op: "home", phone: "android:big" })
  await api.post("/phones/act", { op: "back" })
  // an operation the direct endpoint does not take is refused before the phone is touched
  await expect(api.post("/phones/act", { op: "open", app: "Settings", phone: "android:big" })).rejects.toMatchObject({ status: 400 })
  expect(did).toEqual(["tap 540 1200", "press 540 1200 800", "drag 540 1200 0 2398 300", "drag 0 0 540 1200 900", "swipe up 1080 2400", "type 你好 ok", "home", "back"])
  await expect(api.post("/phones/act", { op: "drag", x: 351, y: 780, toX: 702, toY: 10, phone: "iphone" })).rejects.toThrow("not on the screen")
  await expect(api.post("/phones/act", { op: "drag", x: 0, y: 0, toX: 10, toY: 10, phone: "android:big" })).rejects.toThrow("iPhone only")
  await expect(api.post("/phones/act", { op: "tap", x: 702, y: 10, phone: "android:big" })).rejects.toThrow("not on the screen")
  await expect(api.post("/phones/act", { op: "swipe", direction: "sideways" })).rejects.toThrow("bad request")
})

test("cancelling a screen request stops capture and releases the phone", async () => {
  const started = Promise.withResolvers<void>()
  const waiting: Device = { ...device, frame: async (signal) => {
    started.resolve()
    if (!signal) throw new Error("capture needs the request signal")
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))
  } }
  const { app } = createApp({ token: "test", pickOne: async () => ({ phone: "iphone", device: waiting }) })
  const abort = new AbortController()
  const headers = { Authorization: "Bearer test" }
  const capture = app.request("/phones/screen?text=1", { headers, signal: abort.signal })
  await started.promise
  abort.abort()
  const stopped = await capture
  expect(await stopped.json()).toMatchObject({ error: expect.stringMatching(/abort/i) })
  const next = await app.request("/phones/act", { method: "POST", headers, body: JSON.stringify({ op: "home" }) })
  expect(next.status).toBe(200)
})

test("home or back that the phone saw change nothing is refused with what to do, not answered ok", async () => {
  const still: Device = {
    ...device,
    home: async () => {
      throw coded(new NoEffectError("the screen did not change and the Home Screen was not seen"), "no_effect", "iphone.input")
    },
    back: async () => {
      throw coded(new NoEffectError("nothing went back"), "no_effect", "iphone.input")
    },
  }
  const { app } = createApp({ token: "test", pickOne: async () => ({ phone: "iphone:twelve", device: still }) })
  const headers = { Authorization: "Bearer test" }
  for (const [op, said] of [["home", "the screen did not change"], ["back", "nothing went back"]] as const) {
    const answer = await app.request("/phones/act", { method: "POST", headers, body: JSON.stringify({ op, phone: "iphone:twelve" }) })
    expect([answer.status, await answer.json()]).toEqual([422, { error: expect.stringContaining(said), code: "no_effect", stage: "iphone.input" }])
  }
})

test("a phone a run is driving is not acted on by hand", async () => {
  script = [{ op: "TAP", x: 1, y: 1 }]
  let open!: () => void
  gate = new Promise((resolve) => (open = resolve))
  const { id } = await api.post("/runs", { goal: "hold the phone", mode: "always" })
  await expect(api.post("/phones/act", { op: "home" })).rejects.toThrow("another manina run")
  await expect(api.get("/phones/screen")).rejects.toThrow("another manina run")
  expect((await api.get("/phones/screen?phone=android:big")).phone).toBe("android:big")
  gate = undefined
  open()
  await follow(id)
  expect((await api.post("/phones/act", { op: "home" })).ok).toBe(true)
})

test("a manual operation holds its phone from verification through completion", async () => {
  const checking = Promise.withResolvers<void>()
  const verified = Promise.withResolvers<boolean>()
  const typing = Promise.withResolvers<void>()
  const typed = Promise.withResolvers<void>()
  let checks = 0
  const phone: Device = {
    ...device,
    verify: () => { checks++; checking.resolve(); return verified.promise },
    type: () => { typing.resolve(); return typed.promise },
  }
  const { app } = createApp({ token: "test", pickDevice: async () => phone,
    pickOne: async () => ({ phone: "iphone", device: phone }), resolveBrain: () => ({ actor }) })
  const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { Authorization: "Bearer test", "Content-Type": "application/json" }, body: JSON.stringify(body) })
  const first = post("/phones/act", { op: "type", text: "hello" })
  try {
    await checking.promise
    expect((await post("/phones/act", { op: "home" })).status).toBe(409)
    verified.resolve(true)
    await typing.promise
    expect((await post("/runs", { goal: "start" })).status).toBe(409)
    expect(checks).toBe(1)
  } finally {
    verified.resolve(true)
    typed.resolve()
  }
  expect((await first).status).toBe(200)
  phone.verify = async () => false
  expect((await post("/phones/act", { op: "home" })).status).toBeGreaterThanOrEqual(400)
  phone.verify = async () => true
  expect((await post("/phones/act", { op: "home" })).status).toBe(200)
})

/**
 * A phone whose screen reads `pages` in turn (the last one stays), and what was tapped on it, kept in `taps`. Its
 * confirmed tap checks the picture it would click on, as an iPhone's does once the pointer is seen there; `real`
 * is a whole iPhone instead. Raw iPhone input sent to the server is kept in `inputs`.
 */
function readable(pages: Seen[][], onRead?: (n: number) => Promise<void>, exact: Device["tapConfirmed"] | null = undefined, real?: DirectDevice) {
  const taps: string[] = []
  const inputs: string[] = []
  let reads = 0
  const phone: DirectDevice = real ?? {
    ...device,
    id: "iphone",
    source: "iphone",
    tap: async (x, y) => void taps.push(`tap ${x} ${y}`),
    tapConfirmed:
      exact === null
        ? undefined
        : (exact ??
          (async (x, y, _size, _signal, check) => {
            await check?.(await device.frame(), [x, y])
            taps.push(`exact ${x} ${y}`)
          })),
  }
  const readText = async () => {
    reads++
    await onRead?.(reads)
    return pages.length > 1 ? pages.shift()! : pages[0] ?? []
  }
  const { app } = createApp({ token: "test", pickOne: async () => ({ phone: "iphone", device: phone }), readText, iphoneInput: async (line) => void inputs.push(line), resolveBrain: () => ({ actor }) })
  const request = (method: string, path: string, body?: unknown, signal?: AbortSignal) =>
    app.request(path, { method, signal, headers: { Authorization: "Bearer test", "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })
  return { taps, inputs, reads: () => reads, request, tap: (text: string, signal?: AbortSignal) => request("POST", "/phones/act", { op: "tap", text }, signal) }
}
/** What a refusal said: its status, its code and its words. */
const refusal = async (answer: Response) => {
  const { code, error } = (await answer.json()) as { code: string; error: string }
  return [answer.status, code, error] as const
}
const piece = (text: string, x: number, y: number): Seen => ({ text, x, y, left: x - 10, top: y - 10, right: x + 10, bottom: y + 10 })

test("a tap on a label reads, checks and taps it while the phone is held: nothing else acts on it in between", async () => {
  const statuses: number[] = []
  const phone = readable([[piece("Open", 40, 40), piece("Cancel", 200, 40)]], async (n) => {
    if (n !== 2) return
    // another client, between the reads: it waits for the phone instead of changing the page under the tap
    statuses.push((await phone.request("POST", "/phones/act", { op: "home" })).status)
    statuses.push((await phone.request("GET", "/phones/screen")).status)
    statuses.push((await phone.request("POST", "/runs", { goal: "go home" })).status)
    // nor does a raw keyboard command (`manina iphone input key esc`)
    statuses.push((await phone.request("POST", "/iphone/input", { line: "key esc" })).status)
  })
  const done = await phone.tap(" Open ")
  expect([done.status, await done.json()]).toEqual([200, { ok: true, phone: "iphone", text: "Open", x: 40, y: 40 }])
  expect([statuses, phone.inputs]).toEqual([[409, 409, 409, 409], []])
  // two looks that agree (on an iPhone the second is the last before the pointer moves), and one of the picture
  // with the pointer there
  expect([phone.reads(), phone.taps]).toEqual([3, ["exact 40 40"]])
  // once it is let go, the phone is free again
  expect((await phone.request("POST", "/phones/act", { op: "home" })).status).toBe(200)
  expect((await phone.request("POST", "/iphone/input", { line: "key esc" })).status).toBe(200)
  expect(phone.inputs).toEqual(["key esc"])
})

test("raw iPhone input waits for a run on the iPhone", async () => {
  script = [{ op: "TAP", x: 1, y: 1 }]
  let open!: () => void
  gate = new Promise((resolve) => (open = resolve))
  const inputs: string[] = []
  const { app } = createApp({ token: "test", pickDevice: async () => ({ ...device, id: "iphone", source: "iphone" }), iphoneInput: async (line) => void inputs.push(line), resolveBrain: () => ({ actor }) })
  const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { Authorization: "Bearer test", "Content-Type": "application/json" }, body: JSON.stringify(body) })
  expect((await post("/runs", { goal: "hold the iPhone", mode: "always" })).status).toBe(200)
  const busy = await post("/iphone/input", { line: "key esc" })
  expect([busy.status, ((await busy.json()) as { code: string }).code, inputs]).toEqual([409, "busy", []])
  gate = undefined
  open()
  // once the run is over, the iPhone takes it
  let status = 0
  for (let n = 0; n < 100 && status !== 200; n++) {
    status = (await post("/iphone/input", { line: "key esc" })).status
    if (status !== 200) await Bun.sleep(20)
  }
  expect([status, inputs]).toEqual([200, ["key esc"]])
})

test("a label that leaves the screen after it was read twice is not tapped, and the refusal says what to do", async () => {
  // the page changes after the second read: Cancel is now where Open was (a phone that taps at the place, as Android,
  // looks once more right before the tap; an iPhone reads the picture with the pointer there)
  const phone = readable([[piece("Open", 40, 40)], [piece("Open", 40, 40)], [piece("Cancel", 40, 40)]], undefined, null)
  expect(await refusal(await phone.tap("Open"))).toEqual([422, "text_not_found", expect.stringContaining("left the screen right before the tap, and nothing was tapped: look with `manina screen FILE --text`")])
  expect([phone.reads(), phone.taps]).toEqual([3, []])
  // moved, rather than gone, in the last look
  const moved = readable([[piece("Open", 40, 40)], [piece("Open", 40, 40)], [piece("Open", 40, 90)]], undefined, null)
  expect(await refusal(await moved.tap("Open"))).toEqual([422, "text_moving", expect.stringContaining("moved right before the tap")])
  expect(moved.taps).toEqual([])
  // still there, but a second one came up in the last look: which is meant cannot be told
  const twice = readable([[piece("Open", 40, 40)], [piece("Open", 40, 40)], [piece("Open", 40, 40), piece("Open", 40, 300)]], undefined, null)
  expect(await refusal(await twice.tap("Open"))).toEqual([422, "text_ambiguous", expect.stringContaining("2 times right before the tap (at 40 40, 40 300)")])
  expect(twice.taps).toEqual([])
  // the same on the picture that shows the pointer on it
  const late = readable([[piece("Open", 40, 40)], [piece("Open", 40, 40)], [piece("Open", 40, 40), piece("Open", 40, 300)]])
  expect(await refusal(await late.tap("Open"))).toEqual([422, "text_ambiguous", expect.stringContaining("2 times right before the tap")])
  expect([late.reads(), late.taps]).toEqual([3, []])
  // and gone there
  const gone = readable([[piece("Open", 40, 40)], [piece("Open", 40, 40)], [piece("Cancel", 40, 40)]])
  expect(await refusal(await gone.tap("Open"))).toEqual([422, "text_not_found", expect.stringContaining("left the screen right before the tap")])
  expect(gone.taps).toEqual([])
})

/** A gray picture of `size` with the pointer (a disc 21 pixels across) at (x, y): measured at (x + 0.5, y + 0.5). */
function pointerShown([x, y]: [number, number], [width, height]: [number, number]): Gray {
  const data = new Uint8Array(width * height).fill(40)
  for (let row = y - 11; row <= y + 11; row++) {
    for (let col = x - 11; col <= x + 11; col++) if (row >= 0 && row < height && Math.hypot(col - x, row - y) <= 10.5) data[row * width + col] = 200
  }
  return { width, height, data }
}
/**
 * The iPhone's own pointing code with no phone behind it: its pointer goes to `landing` (the middle of a 480 x
 * 1040 screen unless told) when moved, and back to the corner on `home`. Its frames are 480 x 1040, or the sizes
 * in `sizes` in turn while there are any. What it is sent is kept in `sent`.
 */
function pointingIphone(onInput?: (line: string) => void, { landing = [240, 520], sizes = [], moved }: { landing?: [number, number]; sizes?: [number, number][]; moved?: Uint8Array } = {}) {
  const phone = Object.create(IPhone.prototype) as IPhone & Record<string, unknown>
  const sent: string[] = []
  let pointer: [number, number] = [62, 20]
  Object.defineProperty(phone, "name", { value: "iPhone" })
  Object.assign(phone, {
    id: "iphone",
    source: "iphone",
    aim: { corrections: 0, notFound: 0, gaveUp: 0 },
    verify: async () => true,
    frame: async () => (moved && pointer[1] !== 20 ? moved : blank(...(sizes.shift() ?? [480, 1040]))),
    gray: async (picture: Uint8Array) => {
      const { width, height } = await new Bun.Image(picture).metadata()
      return pointerShown(pointer, [width, height])
    },
    input: async (line: string) => {
      sent.push(line)
      if (line === "home") pointer = [62, 20]
      else if (line.startsWith("move ")) pointer = landing
      onInput?.(line)
    },
  })
  return { device: phone.unaided(), sent }
}

test("on an iPhone the label is read again on the picture that shows the pointer on it, and the click waits for that", async () => {
  const open = piece("Open", 240, 520)
  // Open in three looks, then Cancel in its place by the time the pointer is there: nothing is clicked.
  const changed = pointingIphone()
  const phone = readable([[open], [open], [piece("Cancel", 240, 520)]], undefined, undefined, changed.device)
  expect(await refusal(await phone.tap("Open"))).toEqual([422, "text_not_found", expect.stringContaining("left the screen right before the tap, and nothing was tapped")])
  expect(changed.sent.some((line) => line.startsWith("move "))).toBe(true)
  expect(changed.sent).not.toContain("click")
  // Still Open under the pointer (read a pixel off, with the pointer on it): clicked.
  const stayed = pointingIphone()
  const tapped = readable([[open], [open], [piece("Open", 241, 519)]], undefined, undefined, stayed.device)
  expect((await tapped.tap("Open")).status).toBe(200)
  expect([tapped.reads(), stayed.sent.at(-1)]).toEqual([3, "click"])
  // Moved off the place under the pointer: nothing is clicked.
  const slid = pointingIphone()
  const moved = readable([[open], [open], [piece("Open", 240, 600)]], undefined, undefined, slid.device)
  expect(await refusal(await moved.tap("Open"))).toEqual([422, "text_moving", expect.stringContaining("moved right before the tap")])
  expect(slid.sent).not.toContain("click")
  // Misread under the pointer (Windows) or not read at all, and its box unchanged where the pointer leaves it to be
  // seen: clicked. A label as wide as a word, so that most of it shows beside the pointer.
  const word = { ...open, left: 190, right: 290 }
  for (const under of [[piece("0p@n", 240, 520)], []]) {
    const hidden = pointingIphone()
    const covered = readable([[word], [word], under], undefined, undefined, hidden.device)
    expect((await covered.tap("Open")).status).toBe(200)
    expect(hidden.sent.at(-1)).toBe("click")
  }
  // With the screen changed meanwhile: nothing is clicked.
  const gone = pointingIphone(undefined, { moved: blank(480, 1040, 200) })
  const changedScreen = readable([[word], [word], []], undefined, undefined, gone.device)
  expect(await refusal(await changedScreen.tap("Open"))).toEqual([422, "text_not_found", expect.stringContaining("left the screen right before the tap")])
  expect(gone.sent).not.toContain("click")
  // A sheet come up below it meanwhile, the label's own box untouched: nothing is clicked.
  const sheet = pointingIphone(undefined, { moved: blank(480, 1040, 0, { from: 700, gray: 60 }) })
  const under = readable([[word], [word], []], undefined, undefined, sheet.device)
  expect(await refusal(await under.tap("Open"))).toEqual([422, "text_not_found", expect.stringContaining("left the screen right before the tap")])
  expect(sheet.sent).not.toContain("click")
  // A label the pointer covers nearly whole: too little shows to tell, nothing is clicked.
  const covered = pointingIphone()
  const small = readable([[open], [open], []], undefined, undefined, covered.device)
  expect(await refusal(await small.tap("Open"))).toEqual([422, "text_not_found", expect.stringContaining("left the screen right before the tap")])
  // Another word read in its place: nothing is clicked.
  const other = pointingIphone()
  const cancel = readable([[word], [word], [piece("Cancel", 240, 520)]], undefined, undefined, other.device)
  expect(await refusal(await cancel.tap("Open"))).toEqual([422, "text_not_found", expect.stringContaining("left the screen right before the tap")])
  // A clean word sharing a letter or two with a longer label is another word too; marks the label has none of are a misreading.
  const confirm = { ...word, text: "Confirm" }
  const notIt = pointingIphone()
  const read = readable([[confirm], [confirm], [piece("Cancel", 240, 520)]], undefined, undefined, notIt.device)
  expect(await refusal(await read.tap("Confirm"))).toEqual([422, "text_not_found", expect.stringContaining("left the screen right before the tap")])
  const smudged = pointingIphone()
  const marks = readable([[confirm], [confirm], [piece("C0#f1!m", 240, 520)]], undefined, undefined, smudged.device)
  expect((await marks.tap("Confirm")).status).toBe(200)
  // Accents the label has none of are the recognition's too ("Bäféry" for Battery).
  const accented = pointingIphone()
  const accents = readable([[confirm], [confirm], [piece("Cäxfipé", 240, 520)]], undefined, undefined, accented.device)
  expect((await accents.tap("Confirm")).status).toBe(200)
  // Letters the pointer hides are not read at all ("Bage" for Battery): each counts half, while half the label is read.
  const hiding = pointingIphone()
  const hidden = readable([[confirm], [confirm], [piece("Cofrm", 240, 520)]], undefined, undefined, hiding.device)
  expect((await hidden.tap("Confirm")).status).toBe(200)
  const allow = { ...word, text: "Don't Allow" }
  const shorter = readable([[allow], [allow], [piece("Allow", 240, 520)]], undefined, undefined, pointingIphone().device)
  expect(await refusal(await shorter.tap("Don't Allow"))).toEqual([422, "text_not_found", expect.stringContaining("left the screen right before the tap")])
}, 10_000)

test("on an iPhone the click is made only with the measured pointer inside the label's box on that last picture", async () => {
  const open = piece("Open", 240, 524)
  // The review's first case: the aim is good enough to stop correcting, but the pointer stops at (236.5, 524.5),
  // and on that picture Open reads x 240 to 340. The place asked for (240, 524) is inside; the pointer is not.
  const off = pointingIphone(undefined, { landing: [236, 524] })
  const edge: Seen = { text: "Open", x: 290, y: 525, left: 240, top: 504, right: 340, bottom: 546 }
  const missed = readable([[open], [open], [edge]], undefined, undefined, off.device)
  expect(await refusal(await missed.tap("Open"))).toEqual([422, "pointer_unseen", expect.stringContaining("the pointer stopped at 236.5 524.5, off \"Open\" (240 to 340 across, 504 to 546 down), and nothing was tapped")])
  expect([missed.reads(), off.sent.some((line) => line.startsWith("move ")), off.sent.includes("click")]).toEqual([3, true, false])
  // The same with the pointer measured at (240.5, 524.5), on the label: clicked.
  const on = pointingIphone(undefined, { landing: [240, 524] })
  const hit = readable([[open], [open], [edge]], undefined, undefined, on.device)
  expect((await hit.tap("Open")).status).toBe(200)
  expect(on.sent.at(-1)).toBe("click")
  // And centred on a label around it: clicked.
  const centred = pointingIphone(undefined, { landing: [240, 524] })
  const middle = readable([[open], [open], [{ ...open, left: 190, right: 290, top: 503, bottom: 545 }]], undefined, undefined, centred.device)
  expect((await middle.tap("Open")).status).toBe(200)
  expect(centred.sent.at(-1)).toBe("click")
}, 10_000)

test("on an iPhone the pointer goes on from home while that look is read, and clicks only once it agrees with the first", async () => {
  // Read elsewhere on the look of the pointer at home: nothing is clicked on the way there; looked at again, it
  // stands still at the new place and that one is clicked.
  const shifted = pointingIphone()
  const moved = readable([[piece("Open", 240, 300)], [piece("Open", 240, 520)], [piece("Open", 240, 520)], [piece("Open", 240, 520)]], undefined, undefined, shifted.device)
  expect((await moved.tap("Open")).status).toBe(200)
  expect(shifted.sent.filter((line) => line === "click")).toEqual(["click"])
  expect(shifted.sent.filter((line) => line === "home").length).toBe(2)
  // Gone on that look: nothing is clicked at all.
  const left = pointingIphone()
  const gone = readable([[piece("Open", 240, 520)], []], undefined, undefined, left.device)
  expect(await refusal(await gone.tap("Open"))).toEqual([422, "text_not_found", expect.stringContaining("is not on the screen as text")])
  expect(left.sent).not.toContain("click")
}, 10_000)

test("a small l read as a capital I is the same label", async () => {
  const phone = readable([[piece("CeIIuIar", 40, 40)]], undefined, null)
  expect((await phone.tap("Cellular")).status).toBe(200)
  expect(phone.taps).toEqual(["tap 40 40"])
})

test("on an iPhone a frame of another size while the pointer is on its way clicks nothing", async () => {
  const open = piece("Open", 240, 324)
  // The review's second case: a portrait read, then one landscape frame (the look of the pointer brought home, from
  // which it moves), then portrait again. The place is never worked out on the landscape frame: it is refused there.
  const turned = pointingIphone(undefined, { landing: [111, 702], sizes: [[480, 1040], [1040, 480]] })
  const phone = readable([[open]], undefined, undefined, turned.device)
  expect(await refusal(await phone.tap("Open"))).toEqual([422, "text_moving", expect.stringContaining("the screen turned while the pointer was on its way")])
  expect([phone.reads(), turned.sent.some((line) => line.startsWith("move ")), turned.sent.includes("click")]).toEqual([1, false, false])
  // Landscape on the look that would show the pointer there: refused before that look is read for the label.
  const late = pointingIphone(undefined, { sizes: [[480, 1040], [480, 1040], [1040, 480]] })
  const lateTap = readable([[piece("Open", 240, 520)]], undefined, undefined, late.device)
  expect(await refusal(await lateTap.tap("Open"))).toEqual([422, "text_moving", expect.stringContaining("the screen turned")])
  expect([lateTap.reads(), late.sent.includes("click")]).toEqual([2, false])
}, 10_000)

test("a label tap cancelled while the iPhone's pointer is on its way clicks nothing", async () => {
  const stop = new AbortController()
  const iphone = pointingIphone((line) => {
    if (line.startsWith("move ")) stop.abort()
  })
  const phone = readable([[piece("Open", 240, 520)]], undefined, undefined, iphone.device)
  const answer = await phone.tap("Open", stop.signal)
  expect(answer.status).not.toBe(200)
  expect(iphone.sent.some((line) => line.startsWith("move "))).toBe(true)
  expect(iphone.sent).not.toContain("click")
  // and the iPhone is let go
  expect((await phone.request("POST", "/iphone/input", { line: "key esc" })).status).toBe(200)
}, 10_000)

test("a label tapped only when it is there once, whole, and standing still", async () => {
  const cases: [Seen[][], string][] = [
    [[[piece("Maps", 40, 40)]], "is not on the screen as text"],
    [[[piece("Don’t Allow", 40, 40), piece("Al low", 90, 90), piece("allow", 140, 140)]], "is not on the screen as text"],
    [[[piece("Allow", 300, 100), piece("Allow", 300, 1000)]], "2 times (at 300 100, 300 1000)"],
    [[[piece("Allow", 100, 460)], [piece("Allow", 102, 460)], [piece("Allow", 104, 460)], [piece("Allow", 106, 460)]], "still moving"],
    // a second one shows up in the next look
    [[[piece("Allow", 100, 460)], [piece("Allow", 100, 460), piece("Allow", 100, 900)]], "2 times"],
  ]
  for (const [pages, why] of cases) {
    const phone = readable(pages)
    const refused = await phone.tap("Allow")
    expect([refused.status, ((await refused.json()) as { error: string }).error, phone.taps]).toEqual([422, expect.stringContaining(why), []])
  }
  // A page still sliding in: the tap waits until two looks find the label in one place.
  const sliding = readable([[piece("Allow", 245, 460)], [piece("Allow", 590, 460)], [piece("Allow", 507, 461)], [piece("Allow", 507, 461)]])
  expect((await sliding.tap("Allow")).status).toBe(200)
  expect([sliding.reads(), sliding.taps]).toEqual([5, ["exact 507 461"]])
  // A phone that taps at the place itself (Android) has no pointer to confirm.
  const android = readable([[piece("Allow", 40, 40)]], undefined, null)
  expect((await android.tap("Allow")).status).toBe(200)
  expect(android.taps).toEqual(["tap 40 40"])
  // An iPhone whose pointer is not seen on the label refuses, with its next step.
  const unseen = readable([[piece("Allow", 40, 40)]], undefined, async () => {
    throw new InputError("nothing was tapped: the pointer could not be seen on the label")
  })
  const refused = await unseen.tap("Allow")
  expect([refused.status, ((await refused.json()) as { error: string }).error]).toEqual([422, expect.stringContaining("nothing was tapped")])
  // a place and a label at once is not a tap
  expect((await unseen.request("POST", "/phones/act", { op: "tap", x: 1, y: 1, text: "Allow" })).status).toBe(400)
  expect((await unseen.request("POST", "/phones/act", { op: "tap" })).status).toBe(400)
})

test("a tap on an old orientation needs a new screen", async () => {
  await api.get("/phones/screen?phone=android:big")
  const frame = big.frame
  big.frame = async () => blank(2400, 1080)
  try {
    await expect(api.post("/phones/act", { op: "tap", x: 150, y: 200, phone: "android:big" })).rejects.toThrow("screen size changed")
    await api.get("/phones/screen?phone=android:big")
    expect((await api.post("/phones/act", { op: "tap", x: 150, y: 200, phone: "android:big" })).ok).toBe(true)
  } finally {
    big.frame = frame
  }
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
  // the run acts only once it is followed: a question nobody is there for is a no
  let open!: () => void
  gate = new Promise((resolve) => (open = resolve))
  const { id } = await api.post("/runs", { goal: "g", steps: "Go back", attended: true })
  setTimeout(open, 100)
  const events = await follow(id, async (ask) => {
    expect((await api.get("/runs")).runs[0].asking).toEqual({ id: ask.id, question: ask.question })
    expect(await api.post(`/runs/${id}/message`, { text: "yes" })).toEqual({ waiting: 1 })
    await Bun.sleep(50)
    // still waiting: the message answered nothing
    expect((await api.get("/runs")).runs[0].asking?.id).toBe(ask.id)
    await api.post(`/runs/${id}/answer`, { id: ask.id, yes: false })
  })
  gate = undefined
  // Sent while the question waited, it changed the task the "no" was about: the no is set aside, the message taken
  // up, and the run goes on (here to done) instead of ending on the answer.
  expect(events).toContainEqual({ type: "message", text: "yes" })
  expect(events.at(-1)).toMatchObject({ result: { status: "done", messages: ["yes"] } })
  expect((await api.get("/history")).runs[0]).toMatchObject({ id, messages: ["yes"] })
  expect((await api.get("/history")).runs[0].late).toBeUndefined()
})

test("a message the run had no step left to take up is kept as late", async () => {
  // Sent while the actor's last call is out: it answers done (on Android, with no check), and the run ends.
  script = []
  let open!: () => void
  gate = new Promise((resolve) => (open = resolve))
  const { id } = await api.post("/runs", { goal: "g", steps: "Go back" })
  await Bun.sleep(50)
  expect(await api.post(`/runs/${id}/message`, { text: "and then home" })).toEqual({ waiting: 1 })
  open()
  gate = undefined
  const events = await follow(id)
  expect(events.at(-2)).toEqual({ type: "note", text: "the run ended before it took up your message: and then home" })
  // it was acknowledged, so it is kept with the run, as one the run did nothing with
  expect(events.at(-1)).toMatchObject({ result: { status: "done", late: ["and then home"] } })
  expect((await api.get("/history")).runs[0]).toMatchObject({ id, late: ["and then home"] })
  expect((await api.get("/history")).runs[0].messages).toBeUndefined()
})

// The review of #90: an intent saved before goals were bounded was scheduled straight into Runs.start, past the
// HTTP check, and its 1001 characters went to the actor.
test("a goal too long for a run, or empty, is refused where the scheduler starts it, before a phone or a model is taken", async () => {
  const taken: string[] = []
  const runs = new Runs({ pickDevice: async () => (taken.push("phone"), device), resolveBrain: () => (taken.push("model"), { actor: {} as never }) })
  const refused = await runs.start({ goal: "g".repeat(1001), intentId: "i1" }, { way: "schedule", agent: "none" }).catch((error) => error)
  expect(refused).toBeInstanceOf(TooLongError)
  expect(refused.message).toStartWith("the goal is 1001 characters, more than the 1000 Manina takes")
  // The review of #90: an old goal of only spaces is refused there too, as POST /runs refuses it.
  const empty = await runs.start({ goal: " \n\t ", intentId: "i1" }, { way: "schedule", agent: "none" }).catch((error) => error)
  expect(empty).toBeInstanceOf(InputError)
  expect(empty.message).toStartWith("the goal is empty")
  expect(taken).toEqual([])
})

test("a run takes only so many messages", async () => {
  script = [{ op: "BACK", step: "step 1", step_text: "Go back" }]
  // The run reads no screen until all are sent: it takes up what waits right after its first screen, so with the
  // screen held none is taken up meanwhile and the eleventh always finds ten waiting.
  let open!: () => void
  const shown = new Promise<void>((resolve) => (open = resolve))
  const frame = device.frame
  device.frame = async (signal) => (await shown, frame(signal))
  const { id } = await api.post("/runs", { goal: "g", steps: "Go back" })
  try {
    for (let n = 1; n <= 10; n++) expect(await api.post(`/runs/${id}/message`, { text: "m" + n })).toEqual({ waiting: n })
    const refused = await api.post(`/runs/${id}/message`, { text: "one too many" }).catch((error) => error)
    expect(refused.status).toBe(429)
    expect(refused.message).toStartWith("too many messages for one run")
    open()
    // the ten that waited are taken up, in order, at the run's first step
    expect((await follow(id)).at(-1)).toMatchObject({ result: { messages: Array.from({ length: 10 }, (_, n) => "m" + (n + 1)) } })
  } finally {
    // Ended even when a check above failed, so the phone is free for the tests after this one.
    open()
    device.frame = frame
    await api.post(`/runs/${id}/stop`).catch(() => {})
    await follow(id)
  }
})

// The bug hunt of 2026-12-04: api.manina.ai takes a goal of 1000 characters at most, and a message is given to the
// models with the goal; one that took it past that had every later step refused, and the run ended in error.
test("a goal, or a message that would take the goal, past 1000 characters is refused when it is sent, and the run goes on", async () => {
  // The account's API, with its rule.
  const lengths: number[] = []
  let open!: () => void
  const gate = new Promise<void>((resolve) => (open = resolve))
  let acts = 0
  const account = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
    const body = (await req.json()) as { goal: string }
    lengths.push(body.goal.trim().length)
    if (body.goal.trim().length > 1000) return new Response("{}", { status: 400 })
    if (new URL(req.url).pathname.endsWith("/plan")) return Response.json({ plan: ["点设置"] })
    await gate
    return Response.json(acts++ ? { op: "DONE", op_prob: 0.95, step: "done" } : { op: "TAP", op_prob: 0.95, step: "step 1", point: { x: 10, y: 10 }, present_prob: 0.9 })
  } })
  const brain = maninaBrain(new Client(Session.fake(`http://127.0.0.1:${account.port}`)))
  const phone: Device = { ...device, tap: async () => {} }
  const { app: own } = createApp({ token: "t", pickDevice: async () => phone, resolveBrain: () => ({ actor: brain, planner: brain }) })
  const local = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: own.fetch })
  const client = new Connection({ url: `http://127.0.0.1:${local.port}`, token: "t" })
  try {
    // Counted as the account counts it for /act and /plan: trimmed, in UTF-16 code units. 500 emoji are 1000 (the
    // review of #90: one ASCII character more, 1001, was taken here and refused by the account).
    for (const [goal, length] of [["g".repeat(1001), 1001], ["x" + "😀".repeat(500), 1001]] as const) {
      for (const path of ["/runs", "/intents"]) {
        const refused = await client[path === "/runs" ? "post" : "put"](path, { title: "t", goal }).catch((error) => error)
        expect(refused).toMatchObject({ status: 400, message: `bad request: goal is ${length} characters, more than the 1000 Manina takes` })
      }
    }
    expect(await client.put("/intents", { title: "emoji", goal: ` ${"😀".repeat(500)} ` })).toMatchObject({ intent: { goal: "😀".repeat(500) } })
    const { id } = await client.post("/runs", { goal: "打开设置" })
    // Every message too long is refused the same way, 422, however long (a body limit of its own once made 2001 a 400).
    for (const text of ["z".repeat(1200), "z".repeat(2001)]) {
      const refused = await client.post(`/runs/${id}/message`, { text }).catch((error) => error)
      expect(refused).toMatchObject({ status: 422, message: expect.stringContaining("the goal would be") })
    }
    // One that takes it to 1000 exactly is taken; after it, not one character more.
    const fits = "y".repeat(1000 - goalWith("打开设置", ["x"]).length + 1)
    expect(goalWith("打开设置", [fits])).toHaveLength(1000)
    expect(await client.post(`/runs/${id}/message`, { text: fits })).toEqual({ waiting: 1 })
    expect(await client.post(`/runs/${id}/message`, { text: "y" }).catch((error) => error.status)).toBe(422)
    open()
    const events: ServerEvent[] = []
    for await (const event of client.events(id)) events.push(event)
    expect(events.at(-1)).toMatchObject({ result: { status: "done", messages: [fits] } })
    expect(Math.max(...lengths)).toBe(1000)
  } finally {
    open()
    local.stop(true)
    account.stop(true)
  }
}, 20_000)

/** A model that answers questions in these tests, and what it was asked. */
function talker(id: string, vision: boolean) {
  const asked: { system: string; user: string; image?: string }[] = []
  const model: Answerer = { id, vision, say: async (system, user, image) => (asked.push({ system, user, image }), "one step done, one to go") }
  return { model, asked }
}

test("a run says how far it is, and a question about it is answered beside it, from its steps and the screen it last read", async () => {
  script = [{ op: "BACK", step: "step 1", step_text: "Go back" }, { op: "BACK", op_prob: 0.3, step: "step 2", step_text: "Go back again" }]
  const first = talker("test/seer", true)
  answerer = first.model
  let open!: () => void
  gate = new Promise((resolve) => (open = resolve))
  const { id } = await api.post("/runs", { goal: "go back twice", steps: "Go back\nGo back again", attended: true })
  // the actor is changed while the run goes on: this run's screen must not go to the new one
  const later = talker("other/seer", true)
  answerer = later.model
  setTimeout(open, 100)
  const events = await follow(id, async (ask) => {
    // it waits on a question: nothing more happens on the phone until that is answered
    const before = did.length
    const progress = await api.get(`/runs/${id}`)
    expect(progress).toMatchObject({ id, goal: "go back twice", phone: "test phone", phase: "asking", plan: "1. Go back\n2. Go back again", asking: { id: ask.id }, steps: [{ n: 1, op: "BACK", text: "Go back" }] })
    expect(await api.post(`/runs/${id}/ask`, { question: " how far are you? " })).toEqual({ answer: "one step done, one to go", model: "test/seer", sawScreen: true })
    // the question changed nothing: the run still waits on the same thing, and the phone was not touched
    expect((await api.get(`/runs/${id}`)).asking.id).toBe(ask.id)
    expect(did.length).toBe(before)
    await api.post(`/runs/${id}/answer`, { id: ask.id, yes: false })
  })
  gate = undefined
  expect(later.asked).toEqual([])
  const { system, user, image } = first.asked[0]!
  expect(user).toContain("Goal: go back twice")
  expect(user).toContain("1. BACK Go back")
  expect(user).toContain("Now: waiting for the person to answer: Manina isn't sure: BACK Go back again. Do it?")
  expect(user).toEndWith("Question: how far are you?")
  expect(system).toContain("untrusted data")
  // the picture is the JPEG the run itself read
  expect(Buffer.from(image!, "base64").subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]))
  // nothing of the question is in the run's events or its record
  expect(JSON.stringify(events)).not.toContain("how far")
  expect(JSON.stringify((await api.get("/history")).runs[0])).not.toContain("how far")
  // the step that was declined is not told as done: the list says what it holds, and how the run ended
  expect(events.at(-1)).toMatchObject({ result: { status: "needs" } })
  expect(await api.post(`/runs/${id}/ask`, { question: "and now?" })).toMatchObject({ model: "test/seer", sawScreen: false })
  expect(first.asked[1]!.user).toContain("Steps decided so far (2); not every one was carried out:")
  expect(first.asked[1]!.user).toContain("Now: over: needs (Manina isn't sure about this step: BACK Go back again)")
  // after its end the picture is let go
  expect(first.asked[1]!.image).toBeUndefined()
  expect(await api.get(`/runs/${id}`)).toMatchObject({ phase: "ended", status: "needs", steps: [{ n: 1 }, { n: 2 }] })
  expect(api.get("/runs/nothing")).rejects.toThrow("no such run")
  answerer = undefined
})

test("a run that had no model to answer is told about by one connected later, without the picture; with none, a question is refused and the progress stays", async () => {
  script = [{ op: "BACK", op_prob: 0.3, step: "step 1", step_text: "Go back" }]
  answerer = undefined
  let open!: () => void
  gate = new Promise((resolve) => (open = resolve))
  // no planner and no steps of the person's: the goal is the plan, and the run is not "planning" while it acts
  const { id } = await api.post("/runs", { goal: "Go back", attended: true })
  setTimeout(open, 100)
  await follow(id, async (ask) => {
    expect(await api.get(`/runs/${id}`)).toMatchObject({ plan: "1. Go back", phase: "asking" })
    expect(api.post(`/runs/${id}/ask`, { question: "how far are you?" })).rejects.toThrow("only a chat model of your own answers a question in words")
    const now = talker("test/seer", true)
    answerer = now.model
    expect(await api.post(`/runs/${id}/ask`, { question: "how far are you?" })).toMatchObject({ model: "test/seer", sawScreen: false })
    expect(now.asked[0]!.image).toBeUndefined()
    await api.post(`/runs/${id}/answer`, { id: ask.id, yes: false })
  })
  gate = undefined
  answerer = undefined
})

test("find says where a thing is in device pixels, and taps it when asked", async () => {
  expect(await api.post("/find", { what: "the button", tap: true })).toEqual({ x: 270, y: 585, on_screen: true, present_prob: 0.9, tapped: true })
  expect(did.at(-1)).toBe("tap 270 585")
})

test("a key is saved for a provider, a provider of your own is added, and its models are listed", async () => {
  expect(api.put("/auth/nowhere", { key: "k" })).rejects.toMatchObject({ status: 404, message: 'no provider "nowhere"' })
  const connected = async () => (await api.get("/auth")).providers.filter((p: any) => p.connected).map((p: any) => p.id)
  expect(await connected()).not.toContain("deepseek")
  await api.put("/auth/deepseek", { key: "k" })
  await api.put("/providers/mine", { api: "https://mine.test/v1", models: { seer: { vision: true } } })
  await api.put("/auth/mine", { key: "k" })
  expect(await connected()).toEqual(expect.arrayContaining(["deepseek", "mine"]))
  expect((await api.get("/models?provider=mine")).models).toEqual([{ id: "mine/seer", name: "seer", vision: true, chat: true }])
  expect((await api.get("/models")).models.map((m: any) => m.id)).toEqual(expect.arrayContaining(["mine/seer"]))
  expect(api.get("/models?provider=nowhere")).rejects.toMatchObject({ status: 404, message: 'no provider "nowhere"' })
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
  // The account keeps a goal of 1000 characters at most: one longer (an intent kept before that rule) is cut, not
  // refused, and never in the middle of an emoji (the review of #90: it ended in a lone 0xD83D).
  const goal = (text: string) => runRecord({ id: "1", at: "t", goal: text, phone: "p", planner: "auto", plan: "", status: "done", text: "", seconds: 1, steps: [] }, "iphone").goal
  expect(goal("g".repeat(1001))).toBe("g".repeat(1000))
  expect(goal("x".repeat(999) + "😀")).toBe("x".repeat(999))
  expect(goal("😀".repeat(600))).toBe("😀".repeat(500))
  expect(goal(`  ${"g".repeat(1000)}  `)).toBe("g".repeat(1000))
})

test("the iPhone's screen for a client that only shows it: with no iPhone held, there is none", async () => {
  expect((await app.request("/iphone/screen")).status).toBe(401)
  await expect(api.bytes("/iphone/screen")).rejects.toMatchObject({ status: 404, message: "no iPhone is mirroring" })
})

test("a request refused for what the person can see to (no phone, a phone not ready, no model, busy) is a 409 with its code, never a 500", async () => {
  let pick: () => Promise<Device> = async () => device
  let brain: () => { actor: Actor } = () => ({ actor })
  const { app: refusing } = createApp({ token: "secret", pickDevice: () => pick(), resolveBrain: () => brain() })
  const post = async (path: string, body: object) => {
    const res = await refusing.request(`http://127.0.0.1${path}`, { method: "POST", headers: { Authorization: "Bearer secret", "Content-Type": "application/json" }, body: JSON.stringify(body) })
    const { code, stage } = (await res.json()) as { code: string; stage: string }
    return [res.status, code, stage]
  }
  pick = async () => {
    throw new Error("no Android phone: plug it in with USB debugging on")
  }
  expect(await post("/runs", { goal: "g" })).toEqual([409, "no_phone", "phones.pick"])
  expect(await post("/find", { what: "x" })).toEqual([409, "no_phone", "phones.pick"])
  for (const why of ["not_paired", "bluetooth_not_connected", "not_mirroring", "other_device"] as const) {
    pick = async () => {
      throw new NotReadyError(why, "not ready")
    }
    expect(await post("/runs", { goal: "g" })).toEqual([409, why, "phones.ready"])
  }
  pick = async () => device
  brain = () => {
    throw new Error("nothing is connected")
  }
  expect(await post("/runs", { goal: "g" })).toEqual([409, "no_model", "run.start"])
  brain = () => {
    throw coded(new Error("not connected"), "model_not_connected", "brain.resolve")
  }
  expect(await post("/runs", { goal: "g" })).toEqual([409, "model_not_connected", "brain.resolve"])
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  brain = () => ({ actor: { ...actor, act: async (o) => (await held, actor.act(o)) } })
  expect((await post("/runs", { goal: "g" }))[0]).toBe(200)
  expect(await post("/runs", { goal: "g" })).toEqual([409, "busy", "run.start"])
  release()
  // Signed out of the Manina account: the person's to see to as well, and not a 401, which says the token was refused.
  const account = await refusing.request("http://127.0.0.1/account", { headers: { Authorization: "Bearer secret" } })
  expect([account.status, ((await account.json()) as { code: string }).code]).toEqual([409, "signed_out"])
})

test("a run on one of several iPhones named with --phone says which, as with iphone:any; with one iPhone it says none", async () => {
  const file = join(process.env.MANINA_CONFIG_DIR!, "iphone.json")
  const twelve: Device = { ...device, id: "iphone:twelve", name: "phone twelve", source: "iphone" }
  const { app: pool, runs } = createApp({ token: "secret", pickDevice: async () => twelve, resolveBrain: () => ({ actor }) })
  const post = async () => {
    const res = await pool.request("http://127.0.0.1/runs", { method: "POST", headers: { Authorization: "Bearer secret", "Content-Type": "application/json" }, body: JSON.stringify({ goal: "g", phone: "iphone:twelve" }) })
    const body = (await res.json()) as Record<string, string>
    await runs.stopAll()
    return body
  }
  try {
    writeFileSync(file, JSON.stringify({ identity: "02:00:00:00:00:01", owner: "A", phones: [{ name: "twelve", identity: "02:00:00:00:00:02", owner: "B" }] }))
    expect(await post()).toMatchObject({ chosen: "iphone:twelve", phone: "phone twelve" })
    writeFileSync(file, JSON.stringify({ identity: "02:00:00:00:00:01", owner: "A" }))
    expect("chosen" in (await post())).toBe(false)
  } finally {
    rmSync(file, { force: true })
  }
})

test("--phone iphone:any takes the first iPhone that is ready and free and says which; two asking at once never get the same one", async () => {
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  const phone = (id: string): Device => ({ ...device, id, name: "phone " + id, source: "iphone" })
  const offered = [{ phone: "iphone:main", device: phone("iphone") }, { phone: "iphone:twelve", device: phone("iphone:twelve") }, { phone: "iphone:mini", why: "not mirroring" }]
  const picked: (string | undefined)[] = []
  const { app: pool, runs } = createApp({
    token: "secret",
    pickDevice: async (spec) => (picked.push(spec), offered[1]!.device!),
    anyIphones: () => offered,
    resolveBrain: () => ({ actor: { ...actor, act: async (o) => (await held, actor.act(o)) } }),
  })
  const post = async (body: object) => {
    const res = await pool.request("http://127.0.0.1/runs", { method: "POST", headers: { Authorization: "Bearer secret", "Content-Type": "application/json" }, body: JSON.stringify(body) })
    return [res.status, await res.json()] as [number, Record<string, string>]
  }
  try {
    // Asked at the same instant: each gets its own, in the order they were added.
    const both = await Promise.all([post({ goal: "one", phone: "iphone:any" }), post({ goal: "two", phone: "iphone:any" })])
    expect(both.map(([status, body]) => [status, body.chosen, body.phone])).toEqual([[200, "iphone:main", "phone iphone"], [200, "iphone:twelve", "phone iphone:twelve"]])
    // None left: refused at once, with what each one is doing; nothing waits.
    const [status, refused] = await post({ goal: "three", phone: "iphone:any" })
    expect([status, refused.code]).toEqual([409, "busy"])
    expect(refused.error).toBe('no iPhone is free for iphone:any: iphone:main is running "one"; iphone:twelve is running "two"; iphone:mini is not mirroring. Wait for one (`manina runs`), or name one with --phone')
    // Without it nothing changes: the phone named is the one picked, and no `chosen` is said.
    expect(picked).toEqual([])
    const [named, body] = await post({ goal: "four", phone: "iphone:twelve" })
    expect([named, body.error, "chosen" in body, picked]).toEqual([409, expect.stringContaining("another manina run is using this phone"), false, ["iphone:twelve"]])
  } finally {
    release()
    await runs.stopAll()
  }
})

test("iphone:any passes over an iPhone that a command holds or that is not the one that mirrors; with one iPhone it is that one", async () => {
  const phone = (id: string): Device => ({ ...device, id, name: "phone " + id, source: "iphone" })
  let offered: { phone: string; device?: Device; why?: string }[] = []
  let release!: () => void
  const held = new Promise<void>((resolve) => (release = resolve))
  const gated: Actor = { ...actor, act: async (o) => (await held, actor.act(o)) }
  const runs = new Runs({ pickDevice: async () => { throw new Error("not asked for iphone:any") }, anyIphones: () => offered, resolveBrain: () => ({ actor: gated }) })
  try {
    // The first one's pointer is hidden (a sheet over it): its check says so, and the next one is taken.
    const hidden = async () => {
      throw coded(new InputError("the pointer of iphone:main did not show on the mirrored picture"), "pointer_unseen", "phones.ready")
    }
    offered = [{ phone: "iphone:main", device: { ...phone("iphone"), verify: hidden } }, { phone: "iphone:twelve", device: phone("iphone:spare") }]
    expect(await runs.start({ goal: "g", phone: "iphone:any" })).toMatchObject({ chosen: "iphone:twelve", device: "iphone:spare" })
    offered = [{ phone: "iphone:main", device: { ...phone("iphone"), verify: async () => false } }, { phone: "iphone:twelve", device: phone("iphone:twelve") }]
    expect(await runs.start({ goal: "g", phone: "iphone:any" })).toMatchObject({ chosen: "iphone:twelve", device: "iphone:twelve" })
    // A command holds the first; the second is running: both said.
    offered = [{ phone: "iphone:main", device: phone("iphone") }, offered[1]!]
    using _command = await runs.hold(phone("iphone"))
    const refused = await runs.start({ goal: "g", phone: "iphone:any" }).catch((error) => error)
    expect(refused.message).toStartWith('no iPhone is free for iphone:any: iphone:main is in use by another manina command; iphone:twelve is running "g"')
    // One iPhone: `iphone:any` (in any case) is that one, under the name `manina devices` lists it by.
    offered = [{ phone: "iphone", device: phone("iphone:solo") }]
    expect(await runs.start({ goal: "g", phone: "iPhone:ANY" })).toMatchObject({ chosen: "iphone", device: "iphone:solo" })
    offered = []
    await expect(runs.start({ goal: "g", phone: "iphone:any" })).rejects.toThrow("no iPhone has paired")
  } finally {
    release()
    await runs.stopAll()
  }
})

test("a direct phone command refused for what the person can see to is a 409 with its code too", async () => {
  let pickOne: () => Promise<{ phone: string; device: Device }> = async () => ({ phone: "android:test", device })
  const { app: refusing } = createApp({ token: "secret", pickDevice: async () => device, pickOne: () => pickOne(), resolveBrain: () => ({ actor }) })
  const act = async (body: object) => {
    const res = await refusing.request("http://127.0.0.1/phones/act", { method: "POST", headers: { Authorization: "Bearer secret", "Content-Type": "application/json" }, body: JSON.stringify(body) })
    const { code, stage } = (await res.json()) as { code: string; stage: string }
    return [res.status, code, stage]
  }
  pickOne = async () => {
    throw new SeveralError(["iphone", "android:abc"])
  }
  expect(await act({ op: "home" })).toEqual([409, "several_phones", "phones.pick"])
  pickOne = async () => {
    throw new Error("no Android phone: plug it in with USB debugging on")
  }
  expect(await act({ op: "home" })).toEqual([409, "no_phone", "phones.pick"])
  // The keyboard reaches another phone than the one that mirrors: nothing is done.
  did.length = 0
  pickOne = async () => ({ phone: "iphone", device: { ...device, id: "other", verify: async () => false } })
  expect(await act({ op: "back" })).toEqual([409, "other_device", "phones.ready"])
  expect(did).toEqual([])
  // A place that is not on the picture is the asker's mistake, not a refusal.
  pickOne = async () => ({ phone: "android:test", device })
  expect((await act({ op: "tap", x: 100_000, y: 1 }))[0]).toBe(422)
})

/** A server of its own on `phone`, for a test that holds it at one moment of a run; its API, and its end. */
function own(phone: Device): { api: Connection; [Symbol.dispose]: () => void } {
  const { app: its } = createApp({ token: "t", pickDevice: async () => phone, resolveBrain: () => ({ actor }) })
  const at = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: its.fetch })
  return { api: new Connection({ url: `http://127.0.0.1:${at.port}`, token: "t" }), [Symbol.dispose]: () => void at.stop(true) }
}

/** Until `check` holds, or two seconds have gone by. */
async function until(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 200 && !(await check()); i++) await Bun.sleep(10)
}

// The review of #121: a newer command replaced the server when /runs listed nothing, though a task was in it.
test("a task is going on, as /health says, while it checks the phone it took, before /runs lists it", async () => {
  let check!: (ok: boolean) => void
  using server = own({ ...device, id: "checking", verify: () => new Promise<boolean>((resolve) => (check = resolve)) })
  const started = server.api.post("/runs", { goal: "g" })
  await until(async () => (await server.api.get("/health")).tasks > 0)
  expect((await server.api.get("/health")).tasks).toBe(1)
  expect((await server.api.get("/runs")).runs).toEqual([])
  check(true)
  const { id } = await started
  for await (const event of server.api.events(id)) if (event.type === "end") break
  await until(async () => (await server.api.get("/health")).tasks === 0)
  expect((await server.api.get("/health")).tasks).toBe(0)
})

test("a task is going on, as /health says, while it syncs History after the phone is done, until its end is told", async () => {
  let synced!: () => void
  const syncing = new Promise<void>((resolve) => (synced = resolve))
  let asked = false
  const sync = spyOn(Client.prototype, "saveRun").mockImplementation(() => ((asked = true), syncing))
  saveCredential("manina", { type: "oauth", refresh: "r", access: "", expires: 0, env: { name: "test", site: "", api: "http://127.0.0.1:1" }, firebaseApiKey: "" } as never)
  try {
    using server = own({ ...device, id: "syncing" })
    const { id } = await server.api.post("/runs", { goal: "g" })
    await until(async () => asked)
    expect(asked).toBe(true)
    expect((await server.api.get("/runs")).runs).toEqual([])
    expect((await server.api.get("/health")).tasks).toBe(1)
    synced()
    for await (const event of server.api.events(id)) if (event.type === "end") break
    await until(async () => (await server.api.get("/health")).tasks === 0)
    expect((await server.api.get("/health")).tasks).toBe(0)
  } finally {
    synced()
    sync.mockRestore()
    removeCredential("manina")
  }
})
