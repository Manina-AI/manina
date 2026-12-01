import type { Subprocess } from "bun"
import { helperPath } from "./helpers.ts"
import { InputError } from "./hid.ts"
import { HELPER } from "./video.ts"

const BUNDLE = "ai.manina.helper"
const POWER = ["unknown", "resetting", "unsupported", "permission denied", "powered off", "powered on"]

export interface RadioStatus {
  /** The Mac's Bluetooth: "powered on", "powered off", "permission denied", … */
  radio: string
  advertising: boolean
  /** The phone is bonded and listening to the keyboard and pointer. */
  ready: boolean
  /** The last thing that happened while connecting or pairing. */
  stage: string
  /** The Bluetooth identity of the device the reports go to, when one listens. */
  phone?: string
}

export interface RadioOptions {
  /** The name the phone shows under Bluetooth. */
  name: string
  /** The phone that paired before. */
  owner?: string
  /** Devices that are not the phone: they never get the reports. */
  denied?: string[]
  /** A phone finished pairing: it is the owner from now on. */
  onPaired: (id: string) => void
}

/**
 * This Mac as a Bluetooth keyboard and pointer for one iPhone. The helper program holds the radio; this
 * sends it the reports, follows macOS's pairing, and answers the Mac's own pairing prompt.
 */
export class Radio {
  private child: Subprocess<"pipe", "pipe", "inherit">
  private watcher?: Subprocess<"ignore", "pipe", "ignore">
  private poll: ReturnType<typeof setInterval>
  private ticket = 0
  private pending = new Map<number, (ok: boolean) => void>()
  private accepting = false
  private owner?: string
  readonly status: RadioStatus = { radio: "starting", advertising: false, ready: false, stage: "starting" }

  constructor(private o: RadioOptions) {
    this.owner = o.owner
    this.child = Bun.spawn([helperPath(HELPER), "radio"], { stdin: "pipe", stdout: "pipe", stderr: "inherit" })
    this.send({ op: "init", name: o.name, owner: o.owner ?? null, accepting: false, denied: o.denied ?? [] })
    void this.read()
    void this.watchPairing()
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
          this.status.ready = m.ready
          this.status.phone = m.id ?? undefined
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

  /**
   * Follow bluetoothd's pairing decisions. It denies a pairing request from a phone identity no session is
   * attached to, and names that identity only in its log: the helper is told, attaches, and the phone's next
   * request is shown. macOS then asks its own user to confirm; for the paired phone, or while a new one may
   * pair, that is answered here (it needs Accessibility permission; without it, click Connect on the Mac).
   */
  private async watchPairing() {
    const predicate = 'process == "bluetoothd" AND (eventMessage CONTAINS "Denying pairing request from device" OR eventMessage CONTAINS "Displaying pairing request alert")'
    try {
      this.watcher = Bun.spawn(["/usr/bin/log", "stream", "--style", "compact", "--predicate", predicate], { stdin: "ignore", stdout: "pipe", stderr: "ignore" })
    } catch {
      return
    }
    let buffer = ""
    for await (const chunk of this.watcher.stdout.pipeThrough(new TextDecoderStream())) {
      buffer += chunk
      for (let end; (end = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(end + 1)) {
        const line = buffer.slice(0, end)
        if (line.includes("Denying pairing request")) {
          const id = /device "([0-9A-Fa-f-]{36})"/.exec(line)?.[1]
          if (id) this.send({ op: "identity", id })
        } else if (line.includes(BUNDLE) && (this.owner || this.accepting)) void this.confirm()
      }
    }
  }

  /** Click Connect on the Mac's pairing prompt. The phone shows the same request, and its user confirms it there. */
  private async confirm() {
    const script =
      'tell application "System Events" to tell process "BluetoothUIServer" to click (first button of window 1 whose name is in {"连接", "Connect", "配对", "Pair"})'
    for (let i = 0; i < 10; i++) {
      await Bun.sleep(1000)
      const done = Bun.spawn(["/usr/bin/osascript", "-e", script], { stdout: "ignore", stderr: "ignore" })
      if ((await done.exited) === 0) {
        this.status.stage = "confirmed the pairing request on this Mac"
        return
      }
    }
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
    if (!this.status.ready) throw new InputError("the iPhone is not connected as a keyboard and pointer (manina iphone status)")
    const ticket = ++this.ticket
    const accepted = new Promise<boolean | undefined>((resolve) => {
      this.pending.set(ticket, resolve)
      setTimeout(() => resolve(undefined), 4000).unref()
    })
    this.send({ op: "hid", ticket, report, data: Buffer.from(data).toString("base64") })
    const ok = await accepted
    this.pending.delete(ticket)
    if (ok === undefined) throw new InputError("Bluetooth acknowledgement timed out")
    if (!ok) throw new InputError("Bluetooth report was not accepted")
  }

  async stop(): Promise<void> {
    clearInterval(this.poll)
    this.watcher?.kill()
    this.send({ op: "stop" })
    const gone = await Promise.race([this.child.exited, Bun.sleep(2000).then(() => undefined)])
    if (gone === undefined) this.child.kill()
  }
}
