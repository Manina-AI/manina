// Manina's ESP32 board (github.com/onehumanbeing/esp32-iphone-agent) as this computer's Bluetooth: plugged in by USB,
// it is the keyboard and pointer the iPhone pairs with, for a PC whose own Bluetooth cannot be one. The screen still
// comes to this computer. It stands where the helper's `radio` does (`Helper` in radio.ts): the same lines in and out,
// but whole commands ("move 300 600") instead of single reports, since the board paces them itself.
//
// The board's side is its computer link over USB serial, docs/cli-protocol.md there: records of frames, a key agreed
// on each time (X25519), then AES-128-GCM both ways. Firmware 0.2.14 or later.

import { createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, type KeyObject } from "node:crypto"
import { existsSync } from "node:fs"
import { hostname } from "node:os"
import { configDir } from "../../paths.ts"
import { nativePath, THIS_COMPUTER } from "./host.ts"
import type { Helper } from "./radio.ts"

const PAIR = 0x01, HELLO = 0x02, DATA = 0x10, PAIRED = 0x81, WELCOME = 0x82, REFUSED = 0xe0
const TAG = 12

/** How long the board has to answer before it is asked again, and before its silence is said, in ms (it boots in seconds). */
const ANSWER_MS = 4_000
const SILENT_MS = 15_000
/** The board says how it is every second: a session quiet for this long is over (ms). */
const QUIET_MS = 6_000
/** The board lets a new phone pair for three minutes from its start; near their end they are opened again (ms). */
const WINDOW_MS = 170_000

export const NO_BOARD = `the ESP32 board is not plugged in to ${THIS_COMPUTER} by USB`
export const OLD_BOARD = "the ESP32 board does not answer: install its newest firmware (0.2.14 or later) at https://manina.ai/install"

/** The board's USB serial port, while it is plugged in. */
export interface Port {
  write(bytes: Uint8Array): void
  output: ReadableStream<Uint8Array>
  close(): void
}

/** Where the board is plugged in: `wait` ends when it is, or when `signal` says to give up. */
export interface Plug {
  wait(signal: AbortSignal): Promise<void>
  open(): Port
}

function program(argv: string[]): Port {
  const child = Bun.spawn(argv, { stdin: "pipe", stdout: "pipe", stderr: "ignore", windowsHide: true })
  return {
    write: (bytes) => {
      child.stdin.write(bytes)
      child.stdin.flush()
    },
    output: child.stdout,
    close: () => child.kill(),
  }
}

/** Windows: the helper finds the board by its USB ids and carries its port (`manina-helper board`). */
export function windowsPlug(helper: string): Plug {
  return {
    async wait(signal) {
      while (!signal.aborted) {
        const child = Bun.spawn([nativePath(helper), "board", "--wait"], { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true, signal })
        if ((await child.exited) === 0) return
        await Bun.sleep(5_000)
      }
    },
    open: () => program([nativePath(helper), "board"]),
  }
}

/** A Mac: the port is named (MANINA_BOARD=/dev/cu.usbmodem…). For trying the board; a Mac's own Bluetooth is enough. */
export function macPlug(path: string): Plug {
  return {
    async wait(signal) {
      while (!existsSync(path) && !signal.aborted) await Bun.sleep(1_000)
    },
    open: () => program(["/bin/sh", "-c", 'exec 3<>"$0" 4<&0 || exit 1; stty raw -echo 115200 <&3; cat <&4 >&3 & trap "kill $!" EXIT TERM; cat <&3', path]),
  }
}

const publicKey = (raw: Uint8Array): KeyObject => createPublicKey({ key: { kty: "OKP", crv: "X25519", x: Buffer.from(raw).toString("base64url") }, format: "jwk" })
const rawKey = (key: KeyObject) => Buffer.from(key.export({ format: "jwk" }).x!, "base64url")
const mac = (key: Uint8Array, ...parts: (string | Uint8Array)[]) => parts.reduce((h, part) => h.update(part), createHmac("sha256", key)).digest().subarray(0, 16)

/** The key both sides hold after PAIR and PAIRED: one side's private key, and the public keys of both. */
export function pairKey(own: KeyObject, computer: Uint8Array, board: Uint8Array, side: "computer" | "board" = "computer"): Buffer {
  const shared = diffieHellman({ privateKey: own, publicKey: publicKey(side === "computer" ? board : computer) })
  return Buffer.from(hkdfSync("sha256", shared, "esp32agent-pair-v1", Buffer.concat([computer, board]), 32))
}

/** A session's keys, to the board and from it. */
export function sessionKeys(key: Uint8Array, ours: Uint8Array, theirs: Uint8Array): [Buffer, Buffer] {
  const both = Buffer.from(hkdfSync("sha256", key, Buffer.concat([ours, theirs]), "esp32agent-session-v1", 32))
  return [both.subarray(0, 16), both.subarray(16)]
}

const nonce = (stream: "C" | "B", header: Uint8Array) => Buffer.concat([Buffer.from(stream), Buffer.alloc(7), header.subarray(1, 5)])

export function seal(key: Uint8Array, stream: "C" | "B", count: number, text: Uint8Array): Buffer {
  const header = Buffer.alloc(5)
  header[0] = DATA
  header.writeUInt32LE(count, 1)
  const cipher = createCipheriv("aes-128-gcm", key, nonce(stream, header), { authTagLength: TAG })
  cipher.setAAD(header)
  return Buffer.concat([header, cipher.update(text), cipher.final(), cipher.getAuthTag()])
}

/** What a frame says and its number; undefined when it is not this session's. */
export function unseal(key: Uint8Array, stream: "C" | "B", frame: Buffer): { count: number; text: Buffer } | undefined {
  if (frame.length < 5 + TAG) return undefined
  const header = frame.subarray(0, 5)
  try {
    const cipher = createDecipheriv("aes-128-gcm", key, nonce(stream, header), { authTagLength: TAG })
    cipher.setAAD(header)
    cipher.setAuthTag(frame.subarray(-TAG))
    return { count: header.readUInt32LE(1), text: Buffer.concat([cipher.update(frame.subarray(5, -TAG)), cipher.final()]) }
  } catch {
    return undefined
  }
}

export const record = (frame: Uint8Array) => Buffer.concat([Buffer.of(0xa5, 0x5a, frame.length & 0xff, frame.length >> 8), frame])

/** The frames in what the port says; what is between records (the board's own log lines) is passed over. */
export function records(): (chunk: Uint8Array) => Buffer[] {
  let kept: Buffer = Buffer.alloc(0)
  return (chunk) => {
    kept = Buffer.concat([kept, chunk])
    const frames: Buffer[] = []
    for (;;) {
      const start = kept.indexOf(Buffer.of(0xa5, 0x5a))
      if (start < 0) {
        kept = kept.subarray(kept.at(-1) === 0xa5 ? -1 : kept.length)
        return frames
      }
      kept = kept.subarray(start)
      const length = kept.length < 4 ? Infinity : kept.readUInt16LE(2)
      if (kept.length < 4 + length) return frames
      frames.push(kept.subarray(4, 4 + length))
      kept = kept.subarray(4 + length)
    }
  }
}

/** What the board says of itself every second, as far as it is used here. */
interface BoardStatus {
  /** Its name under the iPhone's Settings > Bluetooth: "ESP32 Agent 1A2B". */
  name?: string
  /** Its input: over Bluetooth, or USB (then the board is this computer's mouse, not the phone's). */
  hidm?: "ble" | "usb"
  /** A phone is paired and listens to its keyboard and pointer. */
  hid?: "ok" | "off"
  /** Manina's app on the iPhone is using the board: it takes nothing from a computer meanwhile. */
  busy?: number
  /** Since it started, in ms. */
  up?: number
  ble?: { n?: number }
}

/** The board as the radio's helper. It has one phone, under one identity: the board's own. */
export function boardHelper(plug: Plug): Helper {
  // The board keeps four computers by this and replaces one it knows, so it is the same each time.
  const client = createHash("sha256").update(`manina ${hostname()} ${configDir()}`).digest().subarray(0, 16)
  const over = new AbortController()
  let out!: ReadableStreamDefaultController<Uint8Array>
  const output = new ReadableStream<Uint8Array>({ start: (c) => void (out = c) })
  let ended!: () => void
  const exited = new Promise<void>((done) => (ended = done))
  const say = (event: object) => {
    if (!over.signal.aborted) out.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"))
  }

  let port: Port | undefined
  let own: { key: KeyObject; public: Buffer } | undefined
  let key: Buffer | undefined
  let ours = Buffer.alloc(0)
  let session: { to: Buffer; from: Buffer; sent: number; got: number } | undefined
  let [opened, asked, heard, reopened] = [0, 0, 0, 0]
  let id = ""
  let status: BoardStatus = {}
  let owners: string[] = []
  let denied: string[] = []
  let accepting = false
  let said = ""
  const tickets = new Map<number, true>()

  const frame = (bytes: Uint8Array) => port?.write(record(bytes))
  const ready = () => Boolean(session && status.hidm === "ble" && status.hid === "ok" && !status.busy && !denied.includes(id))
  const listening = () => say({ event: "hid", ready: ready() && (accepting || owners.includes(id)) ? [id] : [] })
  /** The board's state in words, once each time it changes. */
  const state = (now: string, event: object) => {
    if (said !== now) say(event)
    said = now
  }

  /** Ask for a session: a key first, agreed anew each time (over USB the board asks for no window to pair in). */
  function ask() {
    const pair = generateKeyPairSync("x25519")
    own = { key: pair.privateKey, public: rawKey(pair.publicKey) }
    asked = Date.now()
    frame(Buffer.concat([Buffer.of(PAIR), own.public, client]))
  }

  function lost() {
    session = undefined
    for (const ticket of tickets.keys()) say({ event: "ack", ticket, ok: false })
    tickets.clear()
    listening()
  }

  function command(line: string): boolean {
    if (!session) return false
    frame(seal(session.to, "C", ++session.sent, Buffer.from(`c${line}`)))
    return true
  }

  /** Forget the phones the board knows and let a new one pair, for three minutes: only its plain command line does. */
  const letNew = () => {
    reopened = Date.now()
    port?.write(Buffer.from("0 unpair\n"))
  }

  /** A new phone is let pair: offered once it listens, and the board's own window kept open until then. */
  function pairing() {
    if (!accepting || !session || !id || owners.includes(id)) return
    if (ready()) {
      owners.push(id)
      say({ event: "paired", id, fresh: true })
      listening()
    } else if (status.hidm === "ble" && !status.busy && !status.ble?.n && Math.min(status.up ?? 0, Date.now() - reopened) > WINDOW_MS) letNew()
  }

  function told(now: BoardStatus) {
    status = now
    if (now.hidm === "usb") return void command("1 hidmode ble") // the board starts again, as the phone's keyboard
    if (now.hidm !== "ble") return state("old", { event: "error", message: OLD_BOARD })
    if (said !== "on") {
      say({ event: "radio", state: 5 })
      say({ event: "board", name: now.name ?? "ESP32 Agent" })
      say({ event: "advertising" })
      say({ event: "setup", stage: `visible to the iPhone as ${now.name ?? "ESP32 Agent"} (the ESP32 board)` })
      said = "on"
    }
    if (now.busy) say({ event: "setup", stage: "Manina's app on the iPhone is using the ESP32 board: close the app there" })
    listening()
    pairing()
  }

  function take(bytes: Buffer) {
    const body = bytes.subarray(1)
    if (bytes[0] === REFUSED) {
      asked = 0
      return lost()
    }
    if (bytes[0] === PAIRED && own && body.length === 54) {
      key = pairKey(own.key, own.public, body.subarray(0, 32))
      if (!mac(key, "paired", client).equals(body.subarray(38))) return
      ours = randomBytes(16)
      frame(Buffer.concat([Buffer.of(HELLO), client, ours]))
    } else if (bytes[0] === WELCOME && key && body.length === 38) {
      const theirs = body.subarray(0, 16)
      if (!mac(key, "hello", ours, theirs).equals(body.subarray(22))) return
      const [to, from] = sessionKeys(key, ours, theirs)
      session = { to, from, sent: 0, got: 0 }
      id = `board:${body.subarray(16, 22).toString("hex")}`
      heard = Date.now()
      command("0 ping") // it says nothing until a first command proves this side holds the key
    } else if (bytes[0] === DATA && session) {
      const m = unseal(session.from, "B", bytes)
      if (!m) return
      if (m.count !== ++session.got) return lost()
      heard = Date.now()
      const text = m.text.subarray(1).toString()
      if (m.text[0] === "s".charCodeAt(0)) {
        try {
          told(JSON.parse(text))
        } catch {}
      } else if (m.text[0] === "r".charCodeAt(0)) {
        const [, n, ok, error] = /^(\d+) (ok|err)\b ?(.*)$/s.exec(text) ?? []
        const ticket = Number(n) - 10
        if (tickets.delete(ticket)) say({ event: "ack", ticket, ok: ok === "ok", ...(ok === "ok" ? {} : { error }) })
      }
    }
  }

  const tick = setInterval(() => {
    if (!port) return
    if (session && Date.now() - heard > QUIET_MS) lost()
    if (session) return
    if (Date.now() - asked > ANSWER_MS) ask()
    if (Date.now() - opened > SILENT_MS && Date.now() - heard > SILENT_MS) state("old", { event: "error", message: OLD_BOARD })
  }, 500)

  void (async () => {
    while (!over.signal.aborted) {
      const waiting = setTimeout(() => state("none", { event: "error", message: NO_BOARD }), 2_000)
      await plug.wait(over.signal).catch(() => Bun.sleep(5_000))
      clearTimeout(waiting)
      if (over.signal.aborted) break
      try {
        port = plug.open()
        opened = Date.now()
        ask()
        const read = records()
        for await (const chunk of port.output) for (const bytes of read(chunk)) take(bytes)
      } catch {}
      port?.close()
      port = undefined
      lost()
      // Unplugged, or starting again: it is said to be gone only if it stays so (`waiting`).
      await Bun.sleep(1_000)
    }
  })()

  function stop() {
    if (over.signal.aborted) return
    over.abort()
    clearInterval(tick)
    port?.close()
    out.close()
    ended()
  }

  return {
    output,
    exited,
    end: stop,
    kill: stop,
    write(line) {
      const m = JSON.parse(line)
      if (m.op === "init") [owners, denied, accepting] = [[...m.owners], [...m.denied], m.accepting]
      else if (m.op === "owners") owners = [...m.ids]
      else if (m.op === "deny") {
        denied.push(m.id)
        owners = owners.filter((owner) => owner !== m.id)
      } else if (m.op === "accept") {
        accepting = m.on
        pairing()
      } else if (m.op === "unpair" && m.why === "forget" && m.ids.includes(id)) letNew()
      else if (m.op === "command") {
        // The board's own request numbers start at 10: the few before are this side's own.
        if (command(`${m.ticket + 10} ${m.line}`)) tickets.set(m.ticket, true)
        else say({ event: "ack", ticket: m.ticket, ok: false })
      } else if (m.op === "hid") say({ event: "ack", ticket: m.ticket, ok: false })
      else if (m.op === "stop") return stop()
      if (m.op !== "command") listening()
    },
  }
}
