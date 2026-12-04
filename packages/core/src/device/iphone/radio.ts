import type { Subprocess } from "bun"
import { nativePath, type Host } from "./host.ts"
import { InputError } from "./hid.ts"
import { coded } from "../../stats.ts"

const POWER = ["unknown", "resetting", "unsupported", "permission denied", "powered off", "powered on"]

export interface RadioStatus {
  /** The computer's Bluetooth: "powered on", "powered off", "permission denied", … */
  radio: string
  advertising: boolean
  /** The phone is bonded and listening to the keyboard and pointer. */
  ready: boolean
  /** The last thing that happened while connecting or pairing. */
  stage: string
  /** The Bluetooth identity of the device the reports go to, when one listens. */
  phone?: string
  /**
   * How many times a device began to listen: iOS keeps the pointer inside the screen as it was when it connected,
   * so each connection is checked again.
   */
  connects: number
}

export interface RadioOptions {
  /** The computer the radio is on. */
  host: Host
  /** The name the phone shows under Bluetooth. */
  name: string
  /** The phone that paired before. */
  owner?: string
  /** Devices that are not the phone: they never get the reports. */
  denied?: string[]
  /** A phone finished pairing: it is the owner from now on. */
  onPaired: (id: string) => void
  /** A device began to listen to the keyboard and pointer. */
  onConnect?: () => void
}

/**
 * This computer as a Bluetooth keyboard and pointer for one iPhone. The helper program holds the radio; this
 * sends it the reports, and the host follows the operating system's own part in pairing.
 */
export class Radio {
  private child: Subprocess<"pipe", "pipe", "inherit">
  private unfollow?: () => void
  private poll: ReturnType<typeof setInterval>
  private ticket = 0
  private pending = new Map<number, (ok: boolean) => void>()
  private accepting = false
  private owner?: string
  readonly status: RadioStatus = { radio: "starting", advertising: false, ready: false, stage: "starting", connects: 0 }

  constructor(private o: RadioOptions) {
    this.owner = o.owner
    this.child = Bun.spawn([nativePath(o.host.helper), "radio"], { stdin: "pipe", stdout: "pipe", stderr: "inherit" })
    this.send({ op: "init", name: o.name, owner: o.owner ?? null, accepting: false, denied: o.denied ?? [] })
    void this.read()
    this.unfollow = o.host.followPairing?.({
      identity: (id) => this.send({ op: "identity", id }),
      wanted: () => Boolean(this.owner || this.accepting),
      note: (stage) => (this.status.stage = stage),
    })
    // Asking for the state also asks the phone to pair again while it is connected and not bonded.
    this.poll = setInterval(() => this.send({ op: "state" }), 1000)
  }

  private send(message: object) {
    try {
      this.child.stdin.write(JSON.stringify(message) + "\n")
      this.child.stdin.flush()
    } catch {}
  }

  private async read() {
    let buffer = ""
    for await (const chunk of this.child.stdout.pipeThrough(new TextDecoderStream())) {
      buffer += chunk
      for (let end; (end = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(end + 1)) {
        let m: any
        try {
          m = JSON.parse(buffer.slice(0, end))
        } catch {
          continue
        }
        if (m.event === "radio") {
          this.status.radio = POWER[m.state] ?? "unknown"
          this.status.advertising = false
        } else if (m.event === "advertising") this.status.advertising = true
        else if (m.event === "error") {
          this.status.radio = m.message
          this.status.advertising = false
        } else if (m.event === "setup") this.status.stage = m.stage
        else if (m.event === "hid") {
          const connected = m.ready && !this.status.ready
          if (connected) this.status.connects++
          this.status.ready = m.ready
          this.status.phone = m.id ?? undefined
          if (connected) this.o.onConnect?.()
        }
        else if (m.event === "paired") {
          this.owner = m.id
          this.o.onPaired(m.id)
        } else if (m.event === "ack") {
          this.pending.get(m.ticket)?.(m.ok)
          this.pending.delete(m.ticket)
        }
      }
    }
    this.status.ready = this.status.advertising = false
    if (["starting", "powered on", "unknown"].includes(this.status.radio)) this.status.radio = "the Bluetooth helper stopped"
    for (const done of this.pending.values()) done(false)
    this.pending.clear()
  }

  /** Let a phone that is not the owner pair, or stop letting one. */
  accept(on: boolean): void {
    this.accepting = on
    this.send({ op: "accept", on })
  }

  /** A device that listens to the reports but is not the phone that mirrors: it gets none from now on. */
  deny(id: string): void {
    if (this.owner === id) this.owner = undefined
    this.send({ op: "deny", id })
  }

  /** Forget the owner: the next phone to pair, while one may, becomes it. */
  forget(): void {
    this.owner = undefined
  }

  /** Send one input report; an InputError when the phone does not take it. */
  async report(report: 1 | 2 | 3, data: Uint8Array): Promise<void> {
    if (!this.status.ready) throw coded(new InputError("the iPhone is not connected as a keyboard and pointer: wait ten seconds and try again; if it stays so, `manina doctor` says what to do"), "bluetooth_lost", "iphone.radio")
    const ticket = ++this.ticket
    const accepted = new Promise<boolean | undefined>((resolve) => {
      this.pending.set(ticket, resolve)
      setTimeout(() => resolve(undefined), 4000).unref()
    })
    this.send({ op: "hid", ticket, report, data: Buffer.from(data).toString("base64") })
    const ok = await accepted
    this.pending.delete(ticket)
    if (ok === undefined) throw coded(new InputError("Bluetooth acknowledgement timed out: look with `manina screen` (it may have been done), then try again"), "bluetooth_ack_timeout", "iphone.radio")
    if (!ok) throw coded(new InputError("Bluetooth report was not accepted"), "bluetooth_report_refused", "iphone.radio")
  }

  async stop(): Promise<void> {
    clearInterval(this.poll)
    this.unfollow?.()
    this.send({ op: "stop" })
    const gone = await Promise.race([this.child.exited, Bun.sleep(2000).then(() => undefined)])
    if (gone === undefined) this.child.kill()
  }
}
