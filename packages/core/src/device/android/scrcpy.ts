import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { connect, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Settled } from "../types.ts"
import { adbProgram } from "./program.ts"
import serverFile from "../../../../../native/android/scrcpy-server-v3.3.3" with { type: "file" }

/**
 * A session with scrcpy-server on an Android phone (native/android/README.md): the screen as a live H.264 stream,
 * and touches, keys, text, the clipboard and app launches over one socket, instead of one `adb` command each. The
 * server runs with the rights `adb shell` has; nothing is installed. Only `adb` is used, so nothing here depends on
 * the computer; the stream is decoded by whatever `Decoder` is given (the computer's helper).
 */

/** The server refuses a client that names another version. */
export const VERSION = "3.3.3"
const REMOTE = "/data/local/tmp/manina-scrcpy.jar"
/** A frame's packet at most this big changes next to nothing on the screen (a cursor, a repeated frame). */
const QUIET_BYTES = 1500

/** Turns the stream into pictures, keeping the latest: the helper's `video` (iphone/video.ts) is one. */
export interface Decoder {
  push(unit: Uint8Array): void
  reset(): void
  frame(): Promise<Uint8Array | undefined>
  stop(): Promise<void>
}

/** The server's file, on this computer, where `adb push` can read it (a compiled program carries it inside). */
function localServer(): string {
  if (!serverFile.startsWith("/$bunfs") && !serverFile.includes("~BUN") && existsSync(serverFile)) return serverFile
  const path = join(tmpdir(), `manina-scrcpy-server-v${VERSION}`)
  const bytes = readFileSync(serverFile)
  if (!existsSync(path) || readFileSync(path).length !== bytes.length) writeFileSync(path, bytes)
  return path
}

const be = {
  u8: (n: number) => Buffer.from([n & 0xff]),
  u16: (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b },
  i32: (n: number) => { const b = Buffer.alloc(4); b.writeInt32BE(n | 0); return b },
  u32: (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b },
  i64: (n: bigint) => { const b = Buffer.alloc(8); b.writeBigInt64BE(n); return b },
}

/** Control messages, as ControlMessageReader.java of scrcpy 3.3.3 reads them. */
export const message = {
  key: (action: 0 | 1, keycode: number) => Buffer.concat([be.u8(0), be.u8(action), be.i32(keycode), be.i32(0), be.i32(0)]),
  text: (text: string) => { const t = Buffer.from(text); return Buffer.concat([be.u8(1), be.u32(t.length), t]) },
  /** action: 0 down, 1 up, 2 move. x, y on a w x h picture of the screen (the stream's size). */
  touch: (action: 0 | 1 | 2, x: number, y: number, w: number, h: number, pressure = 1) =>
    Buffer.concat([be.u8(2), be.u8(action), be.i64(-2n), be.i32(x), be.i32(y), be.u16(w), be.u16(h), be.u16(Math.min(0xffff, Math.round(pressure * 0xffff))), be.i32(0), be.i32(0)]),
  getClipboard: () => Buffer.from([8, 0]),
  setClipboard: (sequence: bigint, text: string, paste: boolean) => { const t = Buffer.from(text); return Buffer.concat([be.u8(9), be.i64(sequence), be.u8(paste ? 1 : 0), be.u32(t.length), t]) },
  uhidCreate: (id: number, name: string, descriptor: Uint8Array) => { const n = Buffer.from(name); return Buffer.concat([be.u8(12), be.u16(id), be.u16(0), be.u16(0), be.u8(n.length), n, be.u16(descriptor.length), descriptor]) },
  uhidInput: (id: number, report: Uint8Array) => Buffer.concat([be.u8(13), be.u16(id), be.u16(report.length), report]),
  uhidDestroy: (id: number) => Buffer.concat([be.u8(14), be.u16(id)]),
  /** A package name, or "?" and words of the app's label: the server finds the app itself. */
  startApp: (name: string) => { const n = Buffer.from(name).subarray(0, 255); return Buffer.concat([be.u8(16), be.u8(n.length), n]) },
  /** Starts the screen's capture and encoding again: a keyframe of the screen as it is now comes next. */
  resetVideo: () => be.u8(17),
}

/** Messages that change nothing on the phone: a picture from before them still shows the screen as it is. */
const ONLY_ASKS = new Set([8, 12, 14, 17])

/** One H.264 packet as the server frames it: config (parameter sets), keyframe, payload, and its PTS (µs, the phone's clock). */
export interface Packet {
  config: boolean
  key: boolean
  data: Uint8Array
  pts: number
}

/**
 * When the stream's pictures were taken, on this computer's clock (Date.now()), from their PTS: a picture still on its
 * way when an action was sent was taken before it, though it comes after. The phone's clock is put on ours by the
 * picture that came quickest; an encoder started again (its PTS going back) is put on it anew.
 */
export class Taken {
  private offset = Infinity
  private last = -Infinity
  /** When the newest picture was taken; 0 before the first. */
  newest = 0

  /** A picture with this PTS came in at `now`. */
  saw(pts: number, now = Date.now()): void {
    const ms = pts / 1000
    if (ms < this.last) this.offset = Infinity
    this.last = ms
    this.offset = Math.min(this.offset, now - ms)
    this.newest = ms + this.offset
  }
}

/**
 * Reads the video socket: a dummy byte, the device's name (64 bytes), the codec and the size (12), then packets of
 * a 12-byte header (pts and flags, size) and the payload. Exported for tests.
 */
/** How long a newer picture is waited for before one is asked for (`fresh`): three of the Mi Note's repeated ones. */
const ASK_MS = 300
/** How long a screen that changed must send no new picture to be taken as settled early (`settle`), in ms. */
const EARLY_QUIET_MS = 150

export class VideoReader {
  private buffer = Buffer.alloc(0)
  private header?: { name: string; codec: string; width: number; height: number }

  constructor(private onPacket: (packet: Packet) => void) {}

  get meta() {
    return this.header
  }

  feed(chunk: Uint8Array): void {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : Buffer.from(chunk)
    if (!this.header) {
      if (this.buffer.length < 77) return
      this.header = {
        name: this.buffer.subarray(1, 65).toString("utf8").replace(/\0[\s\S]*$/, ""),
        codec: this.buffer.subarray(65, 69).toString("latin1"),
        width: this.buffer.readUInt32BE(69),
        height: this.buffer.readUInt32BE(73),
      }
      this.buffer = this.buffer.subarray(77)
    }
    while (this.buffer.length >= 12) {
      const size = this.buffer.readUInt32BE(8)
      if (this.buffer.length < 12 + size) return
      const flags = this.buffer.readUInt8(0)
      const pts = Number(this.buffer.readBigUInt64BE(0) & 0x3fff_ffff_ffff_ffffn)
      this.onPacket({ config: (flags & 0x80) !== 0, key: (flags & 0x40) !== 0, data: new Uint8Array(this.buffer.subarray(12, 12 + size)), pts })
      this.buffer = this.buffer.subarray(12 + size)
    }
  }
}

/** Reads what the server sends back on the control socket: the clipboard (0), its acknowledgement (1), UHID output (2). */
class DeviceReader {
  private buffer = Buffer.alloc(0)
  constructor(private on: { clipboard(text: string): void; ack(sequence: bigint): void }) {}

  feed(chunk: Uint8Array): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    for (;;) {
      const type = this.buffer[0]
      if (type === 0 && this.buffer.length >= 5) {
        const size = this.buffer.readUInt32BE(1)
        if (this.buffer.length < 5 + size) return
        this.on.clipboard(this.buffer.subarray(5, 5 + size).toString("utf8"))
        this.buffer = this.buffer.subarray(5 + size)
      } else if (type === 1 && this.buffer.length >= 9) {
        this.on.ack(this.buffer.readBigInt64BE(1))
        this.buffer = this.buffer.subarray(9)
      } else if (type === 2 && this.buffer.length >= 5) {
        const size = this.buffer.readUInt16BE(3)
        if (this.buffer.length < 5 + size) return
        this.buffer = this.buffer.subarray(5 + size)
      } else return
    }
  }
}

function open(port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => resolve(socket))
    socket.once("error", reject)
  })
}

/** Resolves with the first bytes the socket gets, or undefined when it closes first (the server is not listening yet). */
function firstBytes(socket: Socket): Promise<Buffer | undefined> {
  return new Promise((resolve) => {
    socket.once("data", (chunk: Buffer) => {
      socket.pause()
      resolve(chunk)
    })
    socket.once("close", () => resolve(undefined))
    socket.once("error", () => resolve(undefined))
  })
}

async function adbOut(serial: string, args: string[]): Promise<string> {
  const child = Bun.spawn([adbProgram() ?? "adb", "-s", serial, ...args], { stdout: "pipe", stderr: "pipe", windowsHide: true })
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  if (code !== 0) throw new Error(`adb ${args.join(" ")}: exit ${code} ${err.trim()}`)
  return out.trim()
}

export class Scrcpy {
  /** The server's log lines, the last ones. */
  readonly log: string[] = []
  /** Resolves when the server or its stream ends. */
  readonly ended: Promise<void>
  private finish!: () => void
  private closed = false
  private lastBusy = 0
  private lastPacket = 0
  /** When the pictures were taken; and when something that may change the screen was last sent (Date.now()). */
  private taken = new Taken()
  private sentAt = 0
  /** A keyframe was asked for: it is no change of the screen (`settle`, `changed`). */
  private resetting = false
  private sequence = 1n
  private acks = new Map<bigint, () => void>()
  private clipboardWaiters: ((text: string) => void)[] = []
  private logWaiters: ((line: string) => void)[] = []

  private constructor(
    readonly serial: string,
    private server: ReturnType<typeof Bun.spawn>,
    private port: number,
    private video: Socket,
    private control: Socket,
    private decoder: Decoder,
    readonly reader: VideoReader,
  ) {
    this.ended = new Promise((resolve) => (this.finish = resolve))
  }

  /** Copies the server to the phone, starts it and connects to it; throws when it does not start within 10 s. */
  static async start(serial: string, decoder: Decoder): Promise<Scrcpy> {
    const scid = Math.floor(Math.random() * 0x7fffffff).toString(16).padStart(8, "0")
    // The port is forwarded while the server is copied: it names a socket the server makes only when started.
    const forwarded = adbOut(serial, ["forward", "tcp:0", `localabstract:scrcpy_${scid}`])
    const [pushed] = await Promise.allSettled([adbOut(serial, ["push", localServer(), REMOTE]), forwarded])
    if (pushed.status === "rejected") {
      await forwarded.then((port) => adbOut(serial, ["forward", "--remove", `tcp:${Number(port)}`])).catch(() => {})
      throw pushed.reason
    }
    const port = Number(await forwarded)
    const args = [`scid=${scid}`, "log_level=info", "audio=false", "tunnel_forward=true", "video_codec=h264", "max_fps=60", "cleanup=true", "clipboard_autosync=false"]
    const server = Bun.spawn([adbProgram() ?? "adb", "-s", serial, "shell", `CLASSPATH=${REMOTE} app_process / com.genymobile.scrcpy.Server ${VERSION} ${args.join(" ")}`], { stdout: "pipe", stderr: "pipe", stdin: "ignore", windowsHide: true })
    const lines: string[] = []
    const pending: Packet[] = []
    let session: Scrcpy | undefined
    const reader = new VideoReader((packet) => (session ? session.packet(packet) : pending.push(packet)))
    const readLines = async (stream: ReadableStream<Uint8Array>) => {
      let rest = ""
      for await (const chunk of stream) {
        rest += new TextDecoder().decode(chunk)
        const parts = rest.split("\n")
        rest = parts.pop()!
        for (const line of parts.map((l) => l.trim()).filter(Boolean)) session ? session.line(line) : lines.push(line)
      }
    }
    void readLines(server.stdout as ReadableStream<Uint8Array>).catch(() => {})
    void readLines(server.stderr as ReadableStream<Uint8Array>).catch(() => {})
    const fail = async (why: string) => {
      server.kill()
      await decoder.stop().catch(() => {})
      await adbOut(serial, ["forward", "--remove", `tcp:${port}`]).catch(() => {})
      throw new Error(`the video stream did not start: ${why}${lines.length ? ` (${lines.slice(-3).join(" | ")})` : ""}`)
    }
    // In forward mode adb accepts a connection before the server listens and then closes it: the dummy byte says it is the server.
    let video: Socket | undefined
    let first: Buffer | undefined
    const until = Date.now() + 10_000
    while (!first && Date.now() < until) {
      if (server.exitCode !== null) return fail("the server stopped")
      await Bun.sleep(100)
      video = await open(port).catch(() => undefined)
      if (video) first = await firstBytes(video)
    }
    if (!video || !first) return fail("no answer in 10 s")
    const control = await open(port).catch(() => undefined)
    if (!control) return fail("no control connection")
    session = new Scrcpy(serial, server, port, video, control, decoder, reader)
    session.log.push(...lines)
    reader.feed(first.subarray(0))
    video.on("data", (chunk: Buffer) => reader.feed(chunk))
    video.resume()
    for (const packet of pending) session.packet(packet)
    const devices = new DeviceReader({
      clipboard: (text) => session!.clipboardWaiters.shift()?.(text),
      ack: (sequence) => {
        session!.acks.get(sequence)?.()
        session!.acks.delete(sequence)
      },
    })
    control.on("data", (chunk: Buffer) => devices.feed(chunk))
    const end = () => void session!.close()
    video.once("close", end)
    control.once("close", end)
    void server.exited.then(end)
    return session
  }

  private packet(packet: Packet) {
    const now = performance.now()
    this.lastPacket = now
    const asked = this.resetting && (packet.config || packet.key)
    if (packet.key) this.resetting = false
    if (!asked && (packet.config || packet.data.length > QUIET_BYTES)) this.lastBusy = now
    this.decoder.push(packet.data)
    if (!packet.config) this.taken.saw(packet.pts)
  }

  private line(line: string) {
    this.log.push(line)
    if (this.log.length > 50) this.log.shift()
    for (const waiter of this.logWaiters) waiter(line)
  }

  /** The next log line that `match` accepts, within `ms`; undefined when none comes. */
  nextLine(match: (line: string) => boolean, ms: number): Promise<string | undefined> {
    return new Promise((resolve) => {
      const waiter = (line: string) => {
        if (!match(line)) return
        done(line)
      }
      const done = (line?: string) => {
        clearTimeout(timer)
        this.logWaiters = this.logWaiters.filter((w) => w !== waiter)
        resolve(line)
      }
      const timer = setTimeout(() => done(), ms)
      this.logWaiters.push(waiter)
    })
  }

  get alive(): boolean {
    return !this.closed
  }

  /** The stream's size when it started: the screen's, in the orientation it had. */
  get size(): [number, number] | undefined {
    const meta = this.reader.meta
    return meta ? [meta.width, meta.height] : undefined
  }

  send(bytes: Uint8Array): void {
    if (this.closed) throw new Error("the phone's stream has ended")
    this.control.write(bytes)
    if (!ONLY_ASKS.has(bytes[0]!)) this.sentAt = Date.now()
  }

  /** The latest picture as a JPEG, waiting up to `ms` for the first one. */
  async frame(ms = 3000, signal?: AbortSignal): Promise<Uint8Array | undefined> {
    const until = performance.now() + ms
    for (;;) {
      signal?.throwIfAborted()
      if (this.closed) return undefined
      const picture = await this.decoder.frame()
      if (picture || performance.now() > until) return picture
      await Bun.sleep(30)
    }
  }

  /**
   * Whether the latest picture was taken after `since` (Date.now()) and after the last action sent, within `ms`. On
   * our test Mi Note, a run started 3 s after another was otherwise given the page that one ended on, from before the
   * Home key, and was taken as done at once. A phone that repeats its picture while the screen stands still (the
   * Mi Note, 10 a second) sends a newer one by itself; one that sends nothing then is asked for one (`resetVideo`)
   * after ASK_MS. Asked at once, the Mi Note's encoder stopped altogether a second later in 3 runs of 30.
   */
  async fresh(since: number, ms: number, signal?: AbortSignal): Promise<boolean> {
    const after = Math.max(since, this.sentAt)
    // Before the first picture: the first comes when the stream has started, after anything asked before.
    if (this.taken.newest === 0 || this.taken.newest >= after) return true
    const start = performance.now()
    let asked = false
    while (this.taken.newest < after) {
      signal?.throwIfAborted()
      const waited = performance.now() - start
      if (this.closed || waited > ms) return false
      if (!asked && waited >= ASK_MS) {
        asked = this.resetting = true
        this.send(message.resetVideo())
      }
      await Bun.sleep(10)
    }
    return true
  }

  /**
   * Waits until the screen has stopped changing: no frame bigger than a cursor's for `quiet` ms, at least `least` ms
   * after now and at most `most` ms. Never longer than the fixed wait it replaces.
   */
  async settle(most: number, signal?: AbortSignal, least = 120, quiet = 250, early = false): Promise<Settled> {
    const start = performance.now()
    await Bun.sleep(least)
    while (!this.closed && !signal?.aborted) {
      const now = performance.now()
      if (now - Math.max(this.lastBusy, start) >= quiet) return "still"
      if (now - start >= most) return "limit"
      // With `early`, a screen that changed and then sent nothing for EARLY_QUIET_MS is taken as settled (run.ts
      // looks again before it acts on that picture).
      if (early && this.lastBusy > start && now - this.lastBusy >= EARLY_QUIET_MS) return "early"
      await Bun.sleep(30)
    }
    return "limit"
  }

  /** Waits until the screen starts changing (a frame bigger than a cursor's) after `since` (performance.now()), at most `ms`. */
  async changed(since: number, ms: number, signal?: AbortSignal): Promise<boolean> {
    const until = performance.now() + ms
    while (!this.closed && !signal?.aborted && performance.now() < until) {
      if (this.lastBusy > since) return true
      await Bun.sleep(30)
    }
    return this.lastBusy > since
  }

  /** Puts `text` on the phone's clipboard and, on Android 7 and later, pastes it where the focus is. */
  async setClipboard(text: string, paste: boolean, ms = 3000): Promise<void> {
    const sequence = this.sequence++
    const acked = new Promise<boolean>((resolve) => {
      this.acks.set(sequence, () => resolve(true))
      setTimeout(() => resolve(false), ms)
    })
    this.send(message.setClipboard(sequence, text, paste))
    if (!(await acked)) throw new Error("the phone did not take the text on its clipboard")
  }

  /** The phone's clipboard; undefined when it does not answer within `ms` (it says nothing when the clipboard is empty). */
  clipboard(ms = 400): Promise<string | undefined> {
    return new Promise((resolve) => {
      const waiter = (text: string) => {
        clearTimeout(timer)
        resolve(text)
      }
      const timer = setTimeout(() => {
        this.clipboardWaiters = this.clipboardWaiters.filter((w) => w !== waiter)
        resolve(undefined)
      }, ms)
      this.clipboardWaiters.push(waiter)
      this.send(message.getClipboard())
    })
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.video.destroy()
    this.control.destroy()
    this.server.kill()
    await adbOut(this.serial, ["forward", "--remove", `tcp:${this.port}`]).catch(() => {})
    await this.decoder.stop().catch(() => {})
    this.finish()
  }
}
