import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { deflateSync } from "node:zlib"
import { coded, IPhone, readAct, setStatsSink, type Actor, type Answerer, type Device, type DirectDevice, type Gray, type Seen } from "@manina/core"
import { Connection } from "@manina/client"
import type { ServerEvent } from "@manina/contracts"
import { createApp, NotReadyError, runRecord } from "../src/index.ts"
import { fastClock } from "../../../packages/core/test/clock.ts"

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
const { app } = createApp({ token: "secret", pickDevice: async (spec) => (await pickOne(spec)).device, pickOne, resolveBrain: () => ({ actor, answerer }), pauses: { settle: 0, wait: 0 } })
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
  const { id } = await api.post("/runs", { goal: "g", steps: "Go back", attended: true, mode: "ask" })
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

test("a follower that leaves while a question waits, and comes back (a page reloaded), can still answer it", async () => {
  script = [{ op: "BACK", op_prob: 0.3, step: "step 1", step_text: "Go back" }]
  const { id } = await api.post("/runs", { goal: "go back", steps: "Go back", attended: true, mode: "ask" })
  const leave = new AbortController()
  for await (const event of api.events(id, leave.signal)) if (event.type === "ask") break
  leave.abort()
  await Bun.sleep(50)
  const events = await follow(id, async (ask) => void (await api.post(`/runs/${id}/answer`, { id: ask.id, yes: true })))
  expect(events.filter((e) => e.type === "answered")).toEqual([expect.objectContaining({ yes: true })])
  expect(events.at(-1)).toMatchObject({ result: { status: "done" } })
})

test("one run at a time per phone, and a run can be stopped", async () => {
  script = Array.from({ length: 50 }, () => ({ op: "BACK", step: "step 1", step_text: "Go back" }))
  // The phone holds the run in its first Back until the stops are answered: else it can end between the two.
  const pressed = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const back = spyOn(device, "back").mockImplementation(async () => (pressed.resolve(), release.promise))
  try {
    const { id } = await api.post("/runs", { goal: "g", steps: "Go back" })
    await Promise.race([pressed.promise, follow(id)]) // a run that ends before its Back fails below, not by the timeout
    await expect(api.post("/runs", { goal: "another" })).rejects.toThrow("another manina run is using this phone")
    expect(await api.post(`/runs/${id}/stop`)).toEqual({ stopped: true })
    // A second stop while it ends does not claim it.
    expect(await api.post(`/runs/${id}/stop`)).toEqual({ stopped: false, status: "stopping" })
    release.resolve()
    expect((await follow(id)).at(-1)).toMatchObject({ result: { status: "stopped" } })
  } finally {
    release.resolve()
    back.mockRestore()
    script = []
  }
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

test("an iPhone's screen says how old its picture is, and warns when the phone has gone quiet", async () => {
  let age = { ms: 1200, quiet: false }
  iphone.pictureAge = () => age
  const fresh = await api.get("/phones/screen?phone=iphone")
  expect([fresh.frameAgeMs, fresh.stale]).toEqual([1200, undefined])
  age = { ms: 12_000, quiet: true }
  expect(await api.get("/phones/screen?phone=iphone")).toMatchObject({ frameAgeMs: 12_000, stale: true, warning: expect.stringContaining("may be from before the last action") })
  delete iphone.pictureAge
})

test("a phone a run is driving is not acted on by hand", async () => {
  script = [{ op: "TAP", x: 1, y: 1 }]
  let open!: () => void
  gate = new Promise((resolve) => (open = resolve))
  const { id } = await api.post("/runs", { goal: "hold the phone", mode: "always" })
  await expect(api.post("/phones/act", { op: "home" })).rejects.toThrow("another manina run")
  // a look moves nothing: it is answered under the run, never busy
  expect((await api.get("/phones/screen")).picture).toBeString()
  expect((await api.get("/phones/screen?phone=android:big")).phone).toBe("android:big")
  gate = undefined
  open()
  await follow(id)
  expect((await api.post("/phones/act", { op: "home" })).ok).toBe(true)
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
  // A run is made on this phone too: else it took one of this computer's real phones (adb's, an iPhone's).
  const { app } = createApp({ token: "test", pickOne: async () => ({ phone: "iphone", device: phone }), pickDevice: async () => ({ ...device, ...phone }), readText, iphoneInput: async (line) => void inputs.push(line), resolveBrain: () => ({ actor }) })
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
  const codes: string[] = []
  const phone = readable([[piece("Open", 40, 40), piece("Cancel", 200, 40)]], async (n) => {
    if (n !== 2) return
    // another client, between the reads: it waits for the phone instead of changing the page under the tap (a
    // look changes nothing, and is answered)
    statuses.push((await phone.request("POST", "/phones/act", { op: "home" })).status)
    statuses.push((await phone.request("GET", "/phones/screen")).status)
    const run = await phone.request("POST", "/runs", { goal: "go home" })
    statuses.push(run.status)
    // refused because the tap holds the phone, not for want of one
    codes.push(((await run.json()) as { code: string }).code)
    // nor does a raw keyboard command (`manina iphone input key esc`)
    statuses.push((await phone.request("POST", "/iphone/input", { line: "key esc" })).status)
  })
  const done = await phone.tap(" Open ")
  expect([done.status, await done.json()]).toEqual([200, { ok: true, phone: "iphone", text: "Open", x: 40, y: 40 }])
  expect([statuses, codes, phone.inputs]).toEqual([[409, 200, 409, 409], ["busy"], []])
  // two looks that agree (on an iPhone the second is the last before the pointer moves), and one of the picture
  // with the pointer there
  expect([phone.reads(), phone.taps]).toEqual([3, ["exact 40 40"]])
  // once it is let go, the phone is free again
  expect((await phone.request("POST", "/phones/act", { op: "home" })).status).toBe(200)
  expect((await phone.request("POST", "/iphone/input", { line: "key esc" })).status).toBe(200)
  expect(phone.inputs).toEqual(["key esc"])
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
    moves: 0,
    pictureLag: 100,
    verify: async () => true,
    frame: async () => (moved && pointer[1] !== 20 ? moved : blank(...(sizes.shift() ?? [480, 1040]))),
    gray: async (picture: Uint8Array) => {
      const { width, height } = await new Bun.Image(picture).metadata()
      return pointerShown(pointer, [width, height])
    },
    busy: Promise.resolve(),
    pointer: {
      run: async (command: string, rest: string) => {
        const line = rest ? `${command} ${rest}` : command
        sent.push(line)
        if (line === "home") pointer = [62, 20]
        else if (line.startsWith("move ")) pointer = [...landing]
        onInput?.(line)
      },
    },
  })
  return { device: phone.unaided(), sent, phone }
}

test("a direct iPhone coordinate tap refuses an unverified aim without clicking", async () => {
  using _ = { [Symbol.dispose]: fastClock() }
  const warnings: unknown[] = []
  setStatsSink((event, props) => {
    if (event === "tap_unconfirmed") warnings.push(props)
  })
  using sink = { [Symbol.dispose]: () => setStatsSink(undefined) }
  const tap = async (landing: [number, number], calibration: ReturnType<IPhone["calibration"]>) => {
    const { device, sent, phone } = pointingIphone(undefined, { landing })
    phone.calibration = () => calibration
    const { request } = readable([], undefined, undefined, device)
    const response = await request("POST", "/phones/act", { op: "tap", x: 240, y: 520 })
    const landed = landing[0] === 240 && landing[1] === 520
    expect(response.status).toBe(landed ? 200 : 422)
    expect(sent.filter((line) => line === "click")).toHaveLength(landed ? 1 : 0)
    return response.json()
  }
  expect(await tap([240, 520], "auto")).toEqual({ ok: true, phone: "iphone", sent: true, pointerConfirmed: true })
  expect(warnings).toHaveLength(0)
  // Same frame after each move, then a pointer that never arrives despite corrections.
  for (const [where, calibration] of [[[62, 20], "manual"], [[268, 550], "approx"]] as const) {
    await tap([...where], calibration)
  }
  expect(warnings).toMatchObject([
    { calibrated: true, calibration: "manual" },
    { calibrated: false, calibration: "approx" },
  ])
})

test("on an iPhone a label the pointer covers is clicked when Windows misreads it, never when another word or a sheet is there", async () => {
  using _ = { [Symbol.dispose]: fastClock() }
  // A label as wide as a word, so that most of it shows beside the pointer.
  const word = { ...piece("Open", 240, 520), left: 190, right: 290 }
  const confirm = { ...word, text: "Confirm" }
  const tap = async (pages: Seen[][], label: string, moved?: Uint8Array) => {
    const iphone = pointingIphone(undefined, { moved })
    const status = (await readable(pages, undefined, undefined, iphone.device).tap(label)).status
    return [status, iphone.sent.includes("click")]
  }
  // Misread under the pointer ("Bäféry", "Bage" for Battery), or not read at all: clicked.
  for (const under of [[piece("0p@n", 240, 520)], []]) expect(await tap([[word], [word], under], "Open")).toEqual([200, true])
  expect(await tap([[confirm], [confirm], [piece("Cofrm", 240, 520)]], "Confirm")).toEqual([200, true])
  // Cut in pieces by the pointer ("B", "tt", "ry" for Battery): clicked; pieces of another word are not.
  const battery = { ...word, text: "Battery" }
  const cut = (...parts: string[]) => parts.map((part, i) => piece(part, 200 + i * 40, 520))
  expect(await tap([[battery], [battery], cut("B", "tt", "ry")], "Battery")).toEqual([200, true])
  expect(await tap([[confirm], [confirm], cut("C", "nc", "el")], "Confirm")).toEqual([422, false])
  // Another word in its place, or a sheet come up below it with the label's own box untouched: nothing is clicked.
  expect(await tap([[confirm], [confirm], [piece("Cancel", 240, 520)]], "Confirm")).toEqual([422, false])
  expect(await tap([[word], [word], []], "Open", blank(480, 1040, 0, { from: 700, gray: 60 }))).toEqual([422, false])
})

test("on an iPhone the click is made only with the measured pointer inside the label's box on that last picture", async () => {
  using _ = { [Symbol.dispose]: fastClock() }
  const open = piece("Open", 240, 524)
  // The review's first case: the aim is good enough to stop correcting, but the pointer stops at (236.5, 524.5),
  // and on that picture Open reads x 240 to 340. The place asked for (240, 524) is inside; the pointer is not.
  const off = pointingIphone(undefined, { landing: [236, 524] })
  const edge: Seen = { text: "Open", x: 290, y: 525, left: 240, top: 504, right: 340, bottom: 546 }
  const missed = readable([[open], [open], [edge]], undefined, undefined, off.device)
  const refused = await refusal(await missed.tap("Open"))
  expect(refused).toEqual([422, "pointer_unseen", expect.stringContaining("the pointer stopped at 236.5 524.5, off \"Open\" (240 to 340 across, 504 to 546 down), and nothing was tapped")])
  // The way on is through the model: tap X Y is only for going on without it.
  expect(refused[2]).toContain('tap it with `manina find "Open" --tap`')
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
})

test("on an iPhone the pointer goes on from home while that look is read, and clicks only once it agrees with the first", async () => {
  using _ = { [Symbol.dispose]: fastClock() }
  // Read elsewhere on the look of the pointer at home: nothing is clicked on the way there; looked at again, it
  // stands still at the new place and that one is clicked.
  const shifted = pointingIphone()
  const moved = readable([[piece("Open", 240, 300)], [piece("Open", 240, 520)], [piece("Open", 240, 520)], [piece("Open", 240, 520)]], undefined, undefined, shifted.device)
  expect((await moved.tap("Open")).status).toBe(200)
  expect(shifted.sent.filter((line) => line === "click")).toEqual(["click"])
  // Gone on that look: nothing is clicked at all.
  const left = pointingIphone()
  const gone = readable([[piece("Open", 240, 520)], []], undefined, undefined, left.device)
  expect((await gone.tap("Open")).status).toBe(422)
  expect(left.sent).not.toContain("click")
})

test("an iPhone rechecks a repeat tap from home but aims straight at a different row", async () => {
  using _ = { [Symbol.dispose]: fastClock() }
  const iphone = pointingIphone()
  const open = piece("Open", 240, 520)
  const phone = readable([[open]], undefined, undefined, iphone.device)
  expect((await phone.tap("Open")).status).toBe(200)
  const first = iphone.sent.length
  expect((await phone.tap("Open")).status).toBe(200)
  expect(iphone.sent.slice(first)).toEqual(["home", expect.stringMatching(/^move /), "click"])
  // Moved by anything else meanwhile: home first again.
  await iphone.device.swipe("up", 480, 1040)
  const before = iphone.sent.length
  expect((await phone.tap("Open")).status).toBe(200)
  expect(iphone.sent.slice(before)).toContain("home")
  // A label close by (a row further down): straight there as well.
  const landing: [number, number] = [240, 520]
  const close = pointingIphone(undefined, { landing })
  const rows = readable([[open, piece("Next", 240, 560)]], undefined, undefined, close.device)
  expect((await rows.tap("Open")).status).toBe(200)
  landing[1] = 560
  const after = close.sent.length
  expect((await rows.tap("Next")).status).toBe(200)
  expect(close.sent.slice(after)).not.toContain("home")
  // Home already (`back` leaves it there), with nothing sent since: no other trip home.
  const homed = pointingIphone()
  const page = readable([[open]], undefined, undefined, homed.device)
  await homed.phone.input("home")
  expect((await page.tap("Open")).status).toBe(200)
  expect(homed.sent.filter((line) => line === "home")).toEqual(["home"])
})

test("on an iPhone a pointer that stopped inside the label, a little off its middle, is clicked without a correction", async () => {
  using _ = { [Symbol.dispose]: fastClock() }
  const iphone = pointingIphone(undefined, { landing: [240, 528] })
  const phone = readable([[{ ...piece("Open", 240, 520), left: 190, top: 500, right: 290, bottom: 540 }]], undefined, undefined, iphone.device)
  expect((await phone.tap("Open")).status).toBe(200)
  expect(iphone.sent.filter((line) => line.startsWith("move ")).length).toBe(1)
  expect(iphone.sent.at(-1)).toBe("click")
})

test("a small l read as a capital I is the same label", async () => {
  const phone = readable([[piece("CeIIuIar", 40, 40)]], undefined, null)
  expect((await phone.tap("Cellular")).status).toBe(200)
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

test("a run's record keeps where each tap went and what the run said while it went, after which step", async () => {
  script = [{ op: "TAP", step: "step 1", step_text: "Tap the middle", point: { x: 270, y: 585 }, present_prob: 0.9 }, ...Array.from({ length: 50 }, () => ({ op: "BACK", step: "step 1", step_text: "Go back" }))]
  const { id } = await api.post("/runs", { goal: "tap then go back", steps: "Tap the middle" })
  for await (const event of api.events(id)) {
    if (event.type === "step" && event.step.n === 2) await api.post(`/runs/${id}/message`, { text: "then stop" })
    if (event.type === "message") await api.post(`/runs/${id}/stop`)
  }
  const kept = (await api.get("/history")).runs[0]
  expect(kept.steps[0]).toMatchObject({ op: "TAP", at: { x: 500, y: 500 } })
  expect(kept.notes).toContainEqual({ step: expect.any(Number), text: expect.stringContaining("your own steps are kept") })
  script = []
})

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
  const { id } = await api.post("/runs", { goal: "go back twice", steps: "Go back\nGo back again", attended: true, mode: "ask" })
  // the actor is changed while the run goes on: this run's screen must not go to the new one
  const later = talker("other/seer", true)
  answerer = later.model
  setTimeout(open, 100)
  const events = await follow(id, async (ask) => {
    // it waits on a question: nothing more happens on the phone until that is answered
    const before = did.length
    const progress = await api.get(`/runs/${id}`)
    expect(progress).toMatchObject({ id, goal: "go back twice", phone: "test phone", status: "running", phase: "asking", plan: "1. Go back\n2. Go back again", asking: { id: ask.id }, steps: [{ n: 1, op: "BACK", text: "Go back" }] })
    expect(await api.post(`/runs/${id}/ask`, { question: " how far are you? " })).toEqual({ answer: "one step done, one to go", model: "test/seer", sawScreen: true })
    // the question changed nothing: the run still waits on the same thing, and the phone was not touched
    expect((await api.get(`/runs/${id}`)).asking.id).toBe(ask.id)
    // asked for, the last picture the run read comes with it
    const { screen } = await api.get(`/runs/${id}?include_screen=1`)
    expect([Buffer.from(screen.picture, "base64").subarray(0, 2), screen.width > 0]).toEqual([Buffer.from([0xff, 0xd8]), true])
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
  expect((await api.get(`/runs/${id}?include_screen=1`)).screen).toBeUndefined()
  expect(api.get("/runs/nothing")).rejects.toThrow("no such run")
  answerer = undefined
})

test("find returns picture coordinates that match screen and tap, while --tap taps device pixels", async () => {
  expect(await api.post("/find", { what: "the button", tap: true })).toEqual({ x: 270, y: 585, on_screen: true, present_prob: 0.9, tapped: true })
  expect(did.at(-1)).toBe("tap 270 585")
  // On a 1080x2400 phone (picture shrunk to 702x1560), --tap hits the 1080x2400 frame while x,y fit `manina tap X Y`.
  const bigHit = await api.post("/find", { what: "the button", tap: true, phone: "android:big" })
  expect(bigHit).toEqual({ x: 351, y: 761, on_screen: true, present_prob: 0.9, tapped: true })
  expect(did.at(-1)).toBe("tap 540 1170")
  await api.post("/phones/act", { op: "tap", x: bigHit.x, y: bigHit.y, phone: "android:big" })
  expect(did.at(-1)).toBe("tap 540 1171")
  device.settle = async () => void did.push("still")
  try {
    expect((await api.post("/find", { what: "the button", tap: true, settle: true })).settled).toBe(true)
    expect(did.slice(-2)).toEqual(["tap 270 585", "still"])
  } finally {
    delete device.settle
  }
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
  // signing out is removing what was kept, and an actor or planner that named it goes back to the default
  await api.put("/config", { actor: "openai-codex/gpt-5.5", planner: "deepseek/deepseek-chat" })
  expect(await api.delete("/auth/openai-codex")).toEqual({ removed: true, unset: ["actor"] })
  expect(await api.get("/auth")).toMatchObject({ config: { planner: "deepseek/deepseek-chat" } })
  expect((await api.get("/auth")).config.actor).toBeUndefined()
  expect(await listed()).toMatchObject({ connected: false })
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

test("a run this computer cannot reach the sign-in for is refused at once with the host, and may be tried again", async () => {
  const offline = Object.assign(new TypeError("Unable to connect. Is the computer able to access the url?"), { code: "ECONNREFUSED", path: "https://securetoken.googleapis.com/v1/token?key=SECRET" })
  const { app: cut } = createApp({ token: "secret", pickDevice: async () => device, resolveBrain: () => ({ actor: { ...actor, ready: async () => Promise.reject(offline) } }) })
  const res = await cut.request("http://127.0.0.1/runs", { method: "POST", headers: { Authorization: "Bearer secret", "Content-Type": "application/json" }, body: JSON.stringify({ goal: "g" }) })
  const body = (await res.json()) as { error: string; host: string; retryable: boolean; code: string }
  expect([res.status, body.host, body.retryable, body.code]).toEqual([503, "securetoken.googleapis.com", true, "model_unreachable"])
  expect(body.error).not.toContain("SECRET")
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
  // That run goes on to its end: wait for it here, or it ends during a later test file and is counted there.
  for (let i = 0; i < 500; i++) {
    const going = (await (await refusing.request("http://127.0.0.1/runs", { headers: { Authorization: "Bearer secret" } })).json()) as { runs: unknown[] }
    if (going.runs.length === 0) break
    await Bun.sleep(10)
  }
  // Signed out of the Manina account: the person's to see to as well, and not a 401, which says the token was refused.
  const account = await refusing.request("http://127.0.0.1/account", { headers: { Authorization: "Bearer secret" } })
  expect([account.status, ((await account.json()) as { code: string }).code]).toEqual([409, "signed_out"])
})

test("a question waits for an answer from a client that only polls, and says what a yes does", async () => {
  script = [{ op: "BACK", op_prob: 0.3, step: "step 1", step_text: "Go back" }]
  const { id } = await api.post("/runs", { goal: "go back", steps: "Go back", attended: true, mode: "ask" })
  let progress = await api.get(`/runs/${id}`)
  for (let i = 0; i < 100 && progress.phase !== "asking"; i++) {
    await Bun.sleep(20)
    progress = await api.get(`/runs/${id}`)
  }
  expect(progress).toMatchObject({ status: "running", answerable: true, question: { prompt: "Manina isn't sure: BACK Go back. Do it?", action: "BACK Go back" } })
  const before = did.length
  await api.post(`/runs/${id}/answer`, { id: progress.question.id, yes: true })
  const events = await follow(id)
  expect(did.slice(before)).toEqual(["back"])
  expect(events.at(-1)).toMatchObject({ result: { status: "done" } })
  expect(await api.get(`/runs/${id}`)).toMatchObject({ phase: "ended", answerable: false })
  expect((await api.get(`/runs/${id}`)).question).toBeUndefined()
})

test("a question only someone at the phone can do says so with onPhone", async () => {
  script = [{ op: "TAP", op_prob: 0.95, step: "step 1", step_text: "Tap About", point: null, present_prob: 0.1 }]
  const { id } = await api.post("/runs", { goal: "open About", steps: "Tap About", attended: true, mode: "ask" })
  let progress = await api.get(`/runs/${id}`)
  for (let i = 0; i < 100 && progress.phase !== "asking"; i++) {
    await Bun.sleep(20)
    progress = await api.get(`/runs/${id}`)
  }
  expect(progress).toMatchObject({ answerable: true, question: { onPhone: true } })
  await api.post(`/runs/${id}/answer`, { id: progress.question.id, yes: false })
  expect((await follow(id)).at(-1)).toMatchObject({ result: { status: "needs" } })
})

test("a screen's text that fails to read once is read again on a new picture", async () => {
  const phone = readable([[piece("General", 100, 200)]], async (n) => {
    if (n === 1) throw coded(new Error("the screen's picture was taken, but reading the text on it failed: cannot read picture"), "ocr_failed", "iphone.ocr")
  })
  const answer = await phone.request("GET", "/phones/screen?text=1")
  expect(answer.status).toBe(200)
  expect(((await answer.json()) as { text: Seen[] }).text.map((t) => t.text)).toEqual(["General"])
  expect(phone.reads()).toBe(2)
})
