import type { Socket, Subprocess } from "bun"
import { randomBytes } from "node:crypto"
import { launchOutside } from "./keep.ts"

/** What the receiver reports. */
export type AirPlayEvent =
  | { type: "ready"; port: number }
  /** A sender opened a connection. */
  | { type: "connected" }
  /** While any sender is admitted, this one became the owner. */
  | { type: "owner"; ip: string }
  /** A session begins: the sender's own id (its AirPlay deviceID), the same on every receiver it chooses. */
  | { type: "sender"; id: string }
  | { type: "model"; model: string }
  | { type: "mirror"; on: boolean }
  /** One H.264 access unit, Annex B. */
  | { type: "video"; data: Uint8Array }
  /** The sender said it is still there (every two seconds while it mirrors, whether or not the screen changes). */
  | { type: "heartbeat" }
  | { type: "exit"; code: number | null }

export interface AirPlayOptions {
  /** Where the receiver program is. */
  program: string
  /** The name shown under Screen Mirroring. */
  name: string
  /** A MAC-like identity, "02:xx:xx:xx:xx:xx", stable for this computer. */
  identity: string
  /** Where the receiver keeps its key. */
  keyFile: string
  width: number
  height: number
  fps: number
  /** This computer's LAN IPv4: the receiver is announced on that interface only. */
  lanAddress?: string
  onEvent: (event: AirPlayEvent) => void
  /**
   * A receiver a server before this one kept (`keep`), waiting on this Unix socket: it is taken over, and the
   * mirroring going on in it goes on. When it cannot be reached, `fallback` runs first and a new receiver is started.
   */
  adopt?: { socket: string; pid: number; fallback: () => void }
  /**
   * Started outside this server's process (`launchOutside`, Windows), reached on a pipe of its own: a receiver kept
   * for the next server (`stop(keep)`) is then not in the job of the scheduled task that started this server, which
   * would stay "running" because of it and start no next server. When that fails, a child of this server's own.
   */
  outside?: boolean
}

/**
 * The AirPlay mirroring receiver, a separate program (GPL-3.0, built from UxPlay). It admits one sender, by
 * IPv4 address: nobody until `admit` names one.
 */
/** How long a new server tries to reach a kept receiver's socket before it starts its own, in ms. */
const ADOPT_MS = 3000

export class AirPlay {
  private child?: Subprocess<"pipe", "pipe", "inherit">
  private socket?: Socket<undefined>
  /** The pid of a receiver taken over: it is no child of this process. */
  private adopted?: number
  /** Lines said before the receiver was reached (one taken over is reached a moment later). */
  private waiting: string[] = []
  private buffer = Buffer.alloc(0)
  private ended?: Promise<void>
  private onEvent: (event: AirPlayEvent) => void

  constructor(o: AirPlayOptions) {
    this.onEvent = o.onEvent
    if (!o.adopt && !o.outside) {
      this.spawn(o)
      return
    }
    this.launched = !o.adopt
    let pid = o.adopt?.pid ?? 0
    this.ended = new Promise<void>((done) => {
      const handlers = {
        open: (s: Socket<undefined>) => {
          this.socket = s
          this.adopted = pid
          for (const line of this.waiting.splice(0)) s.write(line + "\n")
        },
        data: (_s: Socket<undefined>, chunk: Uint8Array) => this.feed(chunk),
        close: () => (this.onEvent({ type: "exit", code: null }), done()),
        error: () => {},
      }
      // The receiver opens its socket once it sees its server's input close, a moment after that server went:
      // asked again for up to ADOPT_MS while it runs.
      const attempt = async () => {
        let socket = o.adopt?.socket
        if (!socket) {
          const name = `manina-receiver-${randomBytes(6).toString("hex")}`
          socket = `\\\\.\\pipe\\${name}`
          const started = await launchOutside(o.program, ["--pipe", socket, ...this.args(o)])
          if (!started) throw new Error("not started")
          pid = started
        }
        // A receiver just started answers once it announced itself, within seconds.
        for (const until = Date.now() + (o.adopt ? ADOPT_MS : 15_000); ; await Bun.sleep(100)) {
          try {
            return await Bun.connect({ unix: socket, socket: handlers })
          } catch (error) {
            if (Date.now() >= until || !alive(pid)) throw error
          }
        }
      }
      attempt().catch(() => {
        if (!o.adopt && pid && alive(pid)) process.kill(pid)
        // Stopped meanwhile: none is started.
        if (this.stopping) return done()
        o.adopt?.fallback()
        this.spawn(o)
        void this.child!.exited.then(() => done())
      })
    })
  }

  private args(o: AirPlayOptions): string[] {
    return [o.name, o.identity, o.keyFile, String(o.width), String(o.height), String(o.fps), ...(o.lanAddress ? [o.lanAddress] : [])]
  }

  private spawn(o: AirPlayOptions) {
    const args = this.args(o)
    // Detached on Windows: else it is in the job of this server's process, and ends with it, kept or not. It still
    // ends by itself when its input closes and it was not kept.
    const detached = process.platform === "win32"
    this.child = Bun.spawn([o.program, ...args], { stdin: "pipe", stdout: "pipe", stderr: "inherit", windowsHide: true, detached })
    for (const line of this.waiting.splice(0)) this.command(line)
    void this.read(this.child)
  }

  /** Stopped: a receiver not reached by then is not started as a child instead. */
  private stopping = false
  /** Started outside this server (`outside`), not taken over from a server before it. */
  private launched = false

  /** Whether this receiver was taken over from a server before this one. */
  get kept(): boolean {
    return this.adopted !== undefined && !this.launched
  }

  /** The receiver's pid, once it runs. */
  get pid(): number | undefined {
    return this.adopted ?? this.child?.pid
  }

  private async read(child: Subprocess<"pipe", "pipe", "inherit">) {
    for await (const chunk of child.stdout) this.feed(chunk)
    this.onEvent({ type: "exit", code: await child.exited })
  }

  /** Each event is a type byte, the payload's length and a number (little-endian), then the payload. */
  private feed(chunk: Uint8Array) {
    const onEvent = this.onEvent
    let buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : Buffer.from(chunk)
    for (;;) {
      if (buffer.length < 9) break
      const size = buffer.readUInt32LE(1)
      if (size > 16 << 20) {
        this.child?.kill()
        this.socket?.end()
        buffer = Buffer.alloc(0)
        break
      }
      if (buffer.length < 9 + size) break
      const type = String.fromCharCode(buffer[0]!)
      const number = buffer.readUInt32LE(5)
      const data = buffer.subarray(9, 9 + size)
      buffer = buffer.subarray(9 + size)
      if (type === "R") onEvent({ type: "ready", port: number })
      else if (type === "C") onEvent({ type: "connected" })
      else if (type === "P") onEvent({ type: "owner", ip: data.toString("ascii") })
      else if (type === "D") {
        const id = data.toString("ascii")
        if (/^[\x21-\x7e]{1,64}$/.test(id)) onEvent({ type: "sender", id })
      } else if (type === "M") onEvent({ type: "model", model: data.toString("ascii") })
      else if (type === "B" || type === "E") onEvent({ type: "mirror", on: type === "B" })
      else if (type === "V") onEvent({ type: "video", data: new Uint8Array(data) })
      else if (type === "F") onEvent({ type: "heartbeat" })
    }
    this.buffer = buffer
  }

  private command(line: string) {
    if (this.socket) return void this.socket.write(line + "\n")
    if (!this.child) return void this.waiting.push(line)
    try {
      this.child.stdin.write(line + "\n")
      this.child.stdin.flush()
    } catch {}
  }

  /** Admit this IPv4 address only; "any": the next sender on the local network, which is then the only one. */
  admit(ip: string): void {
    this.command("owner " + ip)
  }

  /** Admit nobody. */
  close(): void {
    this.admit("127.0.0.1")
  }

  /**
   * End it; with `keep`, it is left running for `keep.seconds` and waits on `keep.socket` for the next server, which
   * takes over the mirroring going on (`adopt`). Nobody comes in that time, and it ends by itself.
   */
  async stop(keep?: { seconds: number; socket: string }): Promise<void> {
    this.stopping = true
    if (keep) this.command(`keep ${keep.seconds} ${keep.socket}`)
    if (this.socket) {
      this.socket.end()
      if (keep) return
      // Taken over, it is no child of this process: its pid says when it is gone.
      const pid = this.adopted!
      for (let i = 0; i < 30 && alive(pid); i++) await Bun.sleep(100)
      if (alive(pid)) process.kill(pid, "SIGKILL")
      return
    }
    const child = this.child
    if (!child) return void (await this.ended)
    try {
      child.stdin.end()
    } catch {}
    if (keep) return
    const gone = await Promise.race([child.exited, Bun.sleep(3000).then(() => undefined)])
    if (gone === undefined) child.kill()
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** No receiver running: what a phone has while it is not paired and no window is open. */
export const AIR_OFF: Pick<AirPlay, "admit" | "close" | "stop"> = { admit() {}, close() {}, async stop() {} }
