import { expect, test } from "bun:test"
import type { SkydiveEvent } from "@manina/contracts"
import type { DirectDevice } from "../src/index.ts"
import { Decoder, Halt } from "../src/skydive/actions.ts"
import { Encoder, NTP_EPOCH, packets, timingSei, videoSize } from "../src/skydive/codec.ts"
import { control } from "../src/skydive/control.ts"
import { publicAddress, type Media, type SessionEvent } from "../src/skydive/session.ts"
import { png } from "./png.ts"

/** Commands as Skydive sends them, on a 480 x 1040 video of a 720 x 1560 screen. */
function decoder() {
  const d = new Decoder()
  const cmd = (kind: string, fields: Record<string, unknown> = {}) => d.decode({ type: "computer." + kind, ...fields }, 4_006_336_386_268, [480, 1040], [720, 1560])
  const move = (x: number, y: number) => cmd("move", { x: { absolute: x }, y: { absolute: y } })
  return { cmd, move }
}

test("a move and a click are a tap at that place on the phone's own frame", () => {
  const { cmd, move } = decoder()
  move(410, 920)
  expect(cmd("click", { button: "left" })).toEqual({ op: "tap", x: 615, y: 1380 })
  expect(cmd("tap", { x: 200, y: 200 })).toEqual({ op: "tap", x: 300, y: 300 })
  expect(cmd("double_tap", { x: 10, y: 10 })?.op).toBe("double")
})

test("a press, moves and a release are a drag along them; held still, a long press", () => {
  const { cmd, move } = decoder()
  move(398, 153)
  cmd("drag", { button: "left" })
  for (const y of [175, 205, 235, 265, 295, 325, 355, 385, 405]) move(398, y)
  const drag = cmd("release")
  expect(drag?.op).toBe("drag")
  expect(drag?.op === "drag" && drag.path.length).toBe(10)
  move(200, 355)
  cmd("drag", { button: "left" })
  cmd("sleep", { ms: 1000 })
  expect(cmd("release")).toEqual({ op: "hold", x: 300, y: 533, ms: 1000 })
})

test("a Mac's shortcuts become the phone's own ways: Spotlight, Home, Back, the App Switcher", () => {
  const { cmd } = decoder()
  expect(cmd("hotkey", { name: "spotlight" })).toEqual({ op: "spotlight" })
  expect(cmd("hotkey", { keys: ["command", "tab"] })).toEqual({ op: "apps" })
  expect(cmd("hotkey", { keys: ["cmd", "h"] })).toEqual({ op: "home" })
  cmd("hold", { key: "cmd" })
  cmd("press", { character: "[" })
  expect(cmd("release")).toEqual({ op: "back" })
  expect(cmd("hotkey", { name: "copy" })).toEqual({ op: "combo", keys: ["cmd", "c"], ms: 40 })
  expect(cmd("press", { key: "enter" })).toEqual({ op: "key", key: "enter" })
  expect(cmd("text", { text: "天气 today" })).toEqual({ op: "type", text: "天气 today" })
  expect(cmd("finish")).toEqual({ op: "end" })
})

test("a wheel turned down moves the finger up, from where the pointer was put", () => {
  const { cmd, move } = decoder()
  move(240, 520)
  const a = cmd("scroll", { dy: -520, dx: 0 })
  expect(a?.op === "swipe" && a.path[0]![1] > a.path[1]![1]).toBe(true)
})

test("a click with no place, or a place off the video, is refused", () => {
  const { cmd, move } = decoder()
  expect(() => cmd("click", { button: "left" })).toThrow(Halt)
  expect(() => move(480, 1000)).toThrow(Halt)
  expect(() => cmd("text", { text: "two\nlines" })).toThrow(Halt)
})

test("the video is the screen's size up to 1280 x 720, else as many pixels as 480 x 1040", () => {
  expect(videoSize(720, 1560)).toEqual([480, 1040])
  expect(videoSize(1170, 2532)).toEqual([480, 1040])
  expect(videoSize(390, 844)).toEqual([390, 844])
})

test("a frame's time goes before its first slice as the SEI Skydive reads", () => {
  // The bytes an earlier client in Python, which worked with the service, wrote for these two times.
  const sei = timingSei(1_765_944_000_123, 5000)
  expect(Buffer.from(sei).toString("hex")).toBe("060528768bb58b6d65473fa68d5354494d4503ececa9401f7ced91000003000003004c4b40800000030000030000030080")
  const big = Uint8Array.from({ length: 3000 }, (_, i) => (i === 0 ? 0x65 : i & 0xff))
  const out = packets([Uint8Array.of(0x67, 1), Uint8Array.of(0x68, 2), Uint8Array.of(6, 9), big], sei)
  // Parameter sets as they are, the encoder's own SEI dropped, ours before the slice, the slice in three fragments.
  expect(out.map((p) => p[0]! & 0x1f)).toEqual([7, 8, 6, 28, 28, 28])
  expect(out[2]).toEqual(sei)
  expect(out.slice(3).map((p) => p[1]! >> 6)).toEqual([2, 0, 1])
  const whole = Buffer.concat([Buffer.from([(out[3]![0]! & 0xe0) | (out[3]![1]! & 0x1f)]), ...out.slice(3).map((p) => p.subarray(2))])
  expect(new Uint8Array(whole)).toEqual(big)
})

test("a picture of the screen is encoded as H.264: parameter sets and a key frame first, then a frame that needs it", async () => {
  const encoder = await Encoder.open(...videoSize(720, 1560))
  const first = await encoder.encode(png(720, 1560, (x, y) => (x + y) & 255))
  expect(first.map((unit) => unit[0]! & 0x1f)).toEqual([7, 8, 5])
  // Constrained Baseline, as the offer says (42e01f).
  expect([first[0]![1], first[0]![2]! & 0xc0]).toEqual([66, 0xc0])
  const next = await encoder.encode(png(720, 1560, (x, y) => (x + y + 9) & 255))
  expect(next.map((unit) => unit[0]! & 0x1f)).toEqual([1])
  expect((await encoder.encode(png(720, 1560), true)).map((unit) => unit[0]! & 0x1f)).toEqual([7, 8, 5])
})

test("the media goes to public addresses only", () => {
  expect(["8.8.8.8", "2606:4700::6810:84e5"].map(publicAddress)).toEqual([true, true])
  expect(["192.168.1.4", "10.0.0.1", "127.0.0.1", "169.254.1.1", "100.64.0.1", "fe80::1", "::1", "fd00::1", "host.local"].map(publicAddress)).toEqual(Array(9).fill(false))
})

/** A session whose commands the test sends: each names the newest frame unless the test names another. */
class FakeMedia implements Media {
  size = [240, 520] as const
  original = [240, 520] as const
  frames: { at: number; picture: Uint8Array }[] = []
  over = false
  error?: string
  texts: string[] = []
  readonly queue: SessionEvent[] = []
  constructor(private source: () => Promise<Uint8Array>) {}
  async open() {
    await this.look()
  }
  /** A frame goes up, as the video sends one. */
  async look() {
    this.frames.push({ at: Date.now() / 1000, picture: await this.source() })
  }
  command(kind: string, fields: Record<string, unknown> = {}, at = this.frames.at(-1)!.at) {
    this.queue.push({ type: "cmd", command: { type: "computer." + kind, ...fields }, ntp: Math.round((at + NTP_EPOCH) * 1000) })
  }
  async next(ms: number) {
    if (!this.queue.length) await Bun.sleep(Math.min(ms, 5))
    return this.queue.shift()
  }
  text(text: string) {
    this.texts.push(text)
  }
  fail(why: string) {
    this.error = why
    this.over = true
  }
  async close() {}
}

function phone() {
  const did: string[] = []
  const pages = { home: png(240, 520, () => 0), settings: png(240, 520, () => 255) }
  let shown = pages.home
  const device: DirectDevice = {
    name: "test phone",
    id: "test",
    source: "iphone",
    frame: async () => shown,
    tap: async (x, y) => {
      did.push(`tap ${x} ${y}`)
      shown = pages.settings
    },
    press: async () => {},
    swipe: async () => {},
    back: async () => void did.push("back"),
    home: async () => void did.push("home"),
    type: async (text) => void did.push("type " + text),
  }
  return { device, did, show: (page: keyof typeof pages) => void (shown = pages[page]) }
}

test("Skydive's click on the screen it sees is tapped on the phone, and its finish ends the session", async () => {
  const { device, did } = phone()
  const media = new FakeMedia(() => device.frame())
  const events: SkydiveEvent[] = []
  const running = control({ device, media, text: "Open Settings", notify: (event) => events.push(event), signal: new AbortController().signal })
  await Bun.sleep(20)
  expect(media.texts[0]).toEndWith("Open Settings")
  media.command("move", { x: { absolute: 100 }, y: { absolute: 200 } })
  media.command("click", { button: "left" })
  await Bun.sleep(60)
  media.command("finish")
  expect(await running).toEqual({ type: "end", reason: "finished", actions: 1 })
  expect(did).toEqual(["tap 100 200"])
  expect(events.filter((e) => e.type === "done")).toEqual([{ type: "done", step: 1, op: "tap", effect: true, ms: expect.any(Number) }])
})

test("a stop while Skydive pauses ends the session at once, not when the pause is over", async () => {
  const { device } = phone()
  const media = new FakeMedia(() => device.frame())
  const stop = new AbortController()
  const running = control({ device, media, text: "Open Settings", notify: () => {}, signal: stop.signal })
  await Bun.sleep(20)
  media.command("sleep", { ms: 10_000 })
  await Bun.sleep(30)
  const asked = performance.now()
  stop.abort()
  expect((await running).reason).toBe("stopped")
  expect(performance.now() - asked).toBeLessThan(500)
})

test("a click decided on a screen that has moved on since is not made: Skydive is told to look again", async () => {
  const { device, did, show } = phone()
  const media = new FakeMedia(() => device.frame())
  const events: SkydiveEvent[] = []
  const stop = new AbortController()
  const running = control({ device, media, text: "Open Settings", notify: (event) => events.push(event), signal: stop.signal })
  await Bun.sleep(20)
  // The page changes by itself (a sheet comes up) after the frame the click was decided on.
  show("settings")
  media.command("click", { button: "left", x: 100, y: 200 })
  await Bun.sleep(60)
  expect(did).toEqual([])
  expect(events.some((e) => e.type === "refresh")).toBe(true)
  // Once a newer frame has gone up, Skydive is asked to look at it.
  await Bun.sleep(650)
  await media.look()
  await Bun.sleep(150)
  expect(media.texts.at(-1)).toStartWith("The phone's screen changed")
  stop.abort()
  expect((await running).reason).toBe("stopped")
})

test.each([false, true])("a refresh after a safety check preserves the current request (voice: %s)", async (live) => {
  const { device, did } = phone()
  const media = new FakeMedia(() => device.frame())
  const stop = new AbortController()
  const messages = ["Open Clock instead"]
  const running = control({ device, media, live, text: "Open Settings", messages: () => messages.shift(), notify: () => {}, signal: stop.signal })
  await Bun.sleep(20)
  media.queue.push({ type: "safety", checking: true }, { type: "safety", checking: false, outcome: "allowed" }, { type: "lost" })
  await Bun.sleep(650)
  await media.look()
  await Bun.sleep(150)
  stop.abort()
  expect((await running).reason).toBe("stopped")
  expect(did).toEqual([])
  if (live) expect(media.texts).toHaveLength(2)
  else {
    expect(media.texts).toHaveLength(3)
    expect(media.texts[2]).toContain("Open Clock instead")
    expect(media.texts[2]).not.toContain("Open Settings")
  }
})

test("a voice session goes on after Skydive says it is done, and leaves out what a phone cannot do", async () => {
  const { device, did } = phone()
  const media = new FakeMedia(() => device.frame())
  const events: SkydiveEvent[] = []
  const stop = new AbortController()
  const running = control({ device, media, text: "", live: true, notify: (event) => events.push(event), signal: stop.signal })
  await Bun.sleep(20)
  expect(media.texts[0]).toEndWith("Wait for my spoken instructions before taking any action.")
  media.command("click", { button: "left", x: 100, y: 200 })
  await Bun.sleep(60)
  media.command("finish")
  await Bun.sleep(30)
  // On the next frame, a place off the screen is no reason to hang up on the person.
  await media.look()
  media.command("move", { x: { absolute: 999 }, y: { absolute: 10 } })
  await Bun.sleep(60)
  expect(did).toEqual(["tap 100 200"])
  expect(events.map((e) => e.type).filter((type) => ["done", "listening", "notice", "end"].includes(type))).toEqual(["done", "listening", "notice"])
  stop.abort()
  expect((await running).reason).toBe("stopped")
})

test("a task's session leaves out a text it cannot type, tells Skydive why, and goes on", async () => {
  const { device, did } = phone()
  const media = new FakeMedia(() => device.frame())
  const events: SkydiveEvent[] = []
  const running = control({ device, media, text: "Write a note", notify: (event) => events.push(event), signal: new AbortController().signal })
  await Bun.sleep(20)
  media.command("type", { text: "two\nlines" })
  await Bun.sleep(30)
  media.command("click", { button: "left", x: 100, y: 200 })
  await Bun.sleep(60)
  media.command("finish")
  expect((await running).reason).toBe("finished")
  expect(did).toEqual(["tap 100 200"])
  expect(media.texts.at(-1)).toBe("Use a single line of up to 256 characters.")
  expect(events.some((e) => e.type === "notice" && e.text.includes("was told"))).toBe(true)
})

test("a voice session left open with nothing from Skydive ends by itself", async () => {
  const { device } = phone()
  const media = new FakeMedia(() => device.frame())
  const events: SkydiveEvent[] = []
  const end = await control({ device, media, text: "", live: true, idle: 150, notify: (event) => events.push(event), signal: new AbortController().signal })
  expect(end.reason).toBe("nothing")
  expect(events.some((e) => e.type === "notice" && e.text.includes("voice session ended"))).toBe(true)
})

test("on a phone that shows a tap a moment later, what was decided before the new page came is not done on it", async () => {
  const did: string[] = []
  const pages = { home: png(240, 520, () => 0), sheet: png(240, 520, (_, y) => (y < 260 ? 255 : 0)) }
  let shown = pages.home
  // An Android phone takes the tap at once, and its picture shows it 0.2 s later.
  const device: DirectDevice = {
    name: "test phone",
    id: "test",
    source: "android",
    frame: async () => shown,
    tap: async (x, y) => {
      did.push(`tap ${x} ${y}`)
      setTimeout(() => (shown = pages.sheet), 200)
    },
    press: async () => {},
    swipe: async () => {},
    back: async () => {},
    home: async () => {},
    type: async () => {},
  }
  const media = new FakeMedia(() => device.frame())
  const events: SkydiveEvent[] = []
  const stop = new AbortController()
  const running = control({ device, media, text: "Open the menu", notify: (event) => events.push(event), signal: stop.signal })
  await Bun.sleep(20)
  // Two taps decided on the same frame: the second's place looks the same on the new page, which came of the first.
  media.command("click", { button: "left", x: 100, y: 100 })
  media.command("click", { button: "left", x: 200, y: 450 })
  await Bun.sleep(700)
  expect(did).toEqual(["tap 100 100"])
  expect(events.find((e) => e.type === "done")).toMatchObject({ effect: true })
  expect(events.some((e) => e.type === "refresh")).toBe(true)
  stop.abort()
  expect((await running).reason).toBe("stopped")
})

test("an iPhone's pointer goes where Skydive put it before the click comes, and the click is made there", async () => {
  const { device, did } = phone()
  device.hover = async (x, y) => void did.push(`hover ${x} ${y}`)
  const media = new FakeMedia(() => device.frame())
  const stop = new AbortController()
  const running = control({ device, media, text: "Open Settings", notify: () => {}, signal: stop.signal })
  await Bun.sleep(20)
  media.command("move", { x: { absolute: 100 }, y: { absolute: 200 } })
  await Bun.sleep(150)
  media.command("click", { button: "left" })
  await Bun.sleep(60)
  expect(did).toEqual(["hover 100 200", "tap 100 200"])
  stop.abort()
  expect((await running).reason).toBe("stopped")
})

test("with confirm, an action waits for the person to confirm its step, and Skydive's marks are passed on to show", async () => {
  const { device, did } = phone()
  const media = new FakeMedia(() => device.frame())
  const events: SkydiveEvent[] = []
  let confirmed: string | undefined
  const stop = new AbortController()
  const running = control({ device, media, text: "Open Settings", confirm: true, confirmed: () => confirmed, notify: (event) => events.push(event), signal: stop.signal })
  await Bun.sleep(20)
  media.command("circle", { center: { x: 240, y: 520 }, radius: 40, text: "Settings" })
  media.command("click", { button: "left", x: 100, y: 200 })
  await Bun.sleep(200)
  expect(did).toEqual([])
  expect(events.find((e) => e.type === "drawing")).toMatchObject({ drawing: { shape: "circle", x: 240, y: 520, radius: 40, text: "Settings" } })
  const asked = events.find((e) => e.type === "confirm")
  expect(asked).toMatchObject({ type: "confirm", step: 1, label: "Tap (100, 200)" })
  confirmed = asked?.type === "confirm" ? asked.code : undefined
  await Bun.sleep(200)
  expect(did).toEqual(["tap 100 200"])
  stop.abort()
  expect((await running).reason).toBe("stopped")
})

test("a click Skydive makes once it saw the iPhone's pointer get there is made, however long before the move was", async () => {
  const { device, did } = phone()
  device.hover = async (x, y) => void did.push(`hover ${x} ${y}`)
  const media = new FakeMedia(() => device.frame())
  const events: SkydiveEvent[] = []
  const stop = new AbortController()
  const running = control({ device, media, text: "Move to Settings, wait, then open it", notify: (event) => events.push(event), signal: stop.signal })
  await Bun.sleep(20)
  // The move was decided on a frame 3.5 s ago; the click on one now, with the pointer seen there.
  const now = Date.now() / 1000
  media.frames.unshift({ at: now - 3.5, picture: media.frames[0]!.picture })
  media.command("move", { x: { absolute: 100 }, y: { absolute: 200 } }, now - 3.5)
  await Bun.sleep(150)
  await media.look()
  media.command("click", { button: "left" })
  await Bun.sleep(60)
  expect(did).toEqual(["hover 100 200", "tap 100 200"])
  expect(events.some((e) => e.type === "end")).toBe(false)
  stop.abort()
  expect((await running).reason).toBe("stopped")
})

test("a click that comes while the iPhone's pointer is on its way is made once it gets there, not left as outdated", async () => {
  const { device, did } = phone()
  device.hover = async (x, y) => {
    await Bun.sleep(300)
    did.push(`hover ${x} ${y}`)
  }
  const media = new FakeMedia(() => device.frame())
  const stop = new AbortController()
  const running = control({ device, media, text: "Open Settings", notify: () => {}, signal: stop.signal })
  await Bun.sleep(20)
  // Both decided on a frame 3.55 s old: in time when the click comes, too old once a 0.3 s aim was waited out.
  const then = Date.now() / 1000 - 3.55
  media.frames.unshift({ at: then, picture: media.frames[0]!.picture })
  media.command("move", { x: { absolute: 100 }, y: { absolute: 200 } }, then)
  await Bun.sleep(100)
  media.command("click", { button: "left" }, then)
  await Bun.sleep(400)
  expect(did).toEqual(["hover 100 200", "tap 100 200"])
  stop.abort()
  expect((await running).reason).toBe("stopped")
})

test("an icon tapped twice on one frame is tapped once when the first opens an app that shows only later", async () => {
  const did: string[] = []
  const pages = { home: png(240, 520, () => 0), app: png(240, 520, () => 255) }
  let shown = pages.home
  // The app's window comes 0.45 s after the tap: later than a tap's effect is looked for.
  const device: DirectDevice = {
    name: "test phone",
    id: "test",
    source: "android",
    frame: async () => shown,
    tap: async (x, y) => {
      did.push(`tap ${x} ${y}`)
      setTimeout(() => (shown = pages.app), 450)
    },
    press: async () => {},
    swipe: async () => {},
    back: async () => {},
    home: async () => {},
    type: async () => {},
  }
  const media = new FakeMedia(() => device.frame())
  const stop = new AbortController()
  const running = control({ device, media, text: "Open the browser", notify: () => {}, signal: stop.signal })
  await Bun.sleep(20)
  media.command("click", { button: "left", x: 100, y: 400 })
  media.command("click", { button: "left", x: 100, y: 400 })
  await Bun.sleep(1200)
  expect(did).toEqual(["tap 100 400"])
  stop.abort()
  expect((await running).reason).toBe("stopped")
})
