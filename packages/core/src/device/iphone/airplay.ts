import type { Subprocess } from "bun"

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
}

/**
 * The AirPlay mirroring receiver, a separate program (GPL-3.0, built from UxPlay). It admits one sender, by
 * IPv4 address: nobody until `admit` names one.
 */
export class AirPlay {
  private child: Subprocess<"pipe", "pipe", "inherit">

  constructor(o: AirPlayOptions) {
    const args = [o.name, o.identity, o.keyFile, String(o.width), String(o.height), String(o.fps)]
    if (o.lanAddress) args.push(o.lanAddress)
    this.child = Bun.spawn([o.program, ...args], { stdin: "pipe", stdout: "pipe", stderr: "inherit", windowsHide: true })
    void this.read(o.onEvent)
  }

  /** Each event is a type byte, the payload's length and a number (little-endian), then the payload. */
  private async read(onEvent: (event: AirPlayEvent) => void) {
    let buffer = Buffer.alloc(0)
    for await (const chunk of this.child.stdout) {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : Buffer.from(chunk)
      for (;;) {
        if (buffer.length < 9) break
        const size = buffer.readUInt32LE(1)
        if (size > 16 << 20) {
          this.child.kill()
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
      }
    }
    onEvent({ type: "exit", code: await this.child.exited })
  }

  private command(line: string) {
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

  async stop(): Promise<void> {
    try {
      this.child.stdin.end()
    } catch {}
    const gone = await Promise.race([this.child.exited, Bun.sleep(3000).then(() => undefined)])
    if (gone === undefined) this.child.kill()
  }
}

/** No receiver running: what a phone has while it is not paired and no window is open. */
export const AIR_OFF: Pick<AirPlay, "admit" | "close" | "stop"> = { admit() {}, close() {}, async stop() {} }
