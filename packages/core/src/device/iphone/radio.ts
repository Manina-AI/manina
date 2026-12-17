import type { Subprocess } from "bun"
import { nativePath, THIS_COMPUTER, type Host } from "./host.ts"
import { InputError } from "./hid.ts"
import { coded } from "../../stats.ts"

/** How long a report waits for a phone that stopped listening a moment ago to listen again, in ms. */
export const LINK_BACK_MS = 8_000
/** A phone that stopped listening longer ago than this is not waited for: it is gone, not pausing (ms). */
const LEFT_MS = 45_000
/** A helper that ran this long before it ended was working: the next restart waits 1 s again (ms). */
const HELPER_SETTLED_MS = 60_000

const POWER = ["unknown", "resetting", "unsupported", "permission denied", "powered off", "powered on"]
/** Said when the helper is one from before there could be several phones and this computer has more than one. */
export const HELPER_OUTDATED =
  "the Bluetooth helper is older than this Manina and drives one iPhone only: build it again (./native/build.sh) or install Manina again, then restart the server (`manina serve --stop`)"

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
}

export interface RadioOptions {
  /** The computer the radio is on. */
  host: Host
  /** The name the phones show under Bluetooth. */
  name: string
  /** The phones that paired before. */
  owners: string[]
  /** Devices that are not a phone of this computer's: they never get the reports. */
  denied?: string[]
}

/** One phone, as the radio it shares with this computer's other phones asks it. */
export interface RadioPhone {
  /** The Bluetooth identity of the device the reports go to now: the one that paired as this phone, if one has. */
  owner(): string | undefined
  /** Whether a device is this phone's: the one it has, or a new one that paired as it and is being checked. */
  has?(id: string): boolean
  /** A new device paired while this phone's window was open: the phone may take it as its own. */
  paired(id: string): void
}

/** Said when this computer still held a pairing the iPhone no longer has (a Windows PC), and removed it. */
export const OLD_BOND_REMOVED = `${THIS_COMPUTER} still held an old Bluetooth pairing with the iPhone that the iPhone no longer has (a pairing tapped on the iPhone fails at once then): removed it, so the iPhone can pair again`
/** Said when this computer holds a pairing the iPhone no longer has and could not remove it. */
export const oldBondKept = (status: string) =>
  `${THIS_COMPUTER} still holds an old Bluetooth pairing with the iPhone that the iPhone no longer has, and could not remove it (${status}): a pairing tapped on the iPhone fails at once until it is gone. On ${THIS_COMPUTER}: Settings → Bluetooth & devices → Devices, remove the iPhone; then run \`manina iphone pair\``
/**
 * Said when the iPhone holds the Bluetooth link to this computer but asks nothing on it (helper's `unused`): its
 * keyboard host does not use that link, and stays so until Bluetooth is turned off and on on the iPhone.
 */
export const UNUSED_LINK = `the iPhone holds the Bluetooth link to ${THIS_COMPUTER} but does not use it as a keyboard and pointer, and stays so by itself. On the iPhone: Settings → Bluetooth, turn Bluetooth off, then on again (${THIS_COMPUTER} stays paired and connects again)`
/** Whether a stage says the iPhone holds a link it does not use. */
export const isUnusedLink = (stage: string) => stage === UNUSED_LINK
/** Whether a stage says this computer held a pairing the iPhone no longer has. */
export const isOldBond = (stage: string) => stage.includes("old Bluetooth pairing with the iPhone")

/** A stage that says an attempt to pair failed or was refused: stale once a later one pairs or a phone listens. */
const FAILED = /pairing (?:failed|denied)/i
/**
 * A stage the helper or the host says when a phone reached this computer over Bluetooth: it asked to pair, pairing
 * failed or completed, it subscribed to a report, or it had forgotten this computer. Not "advertising as …".
 */
const CONTACT = /pairing|subscri|forgotten|reached the iPhone/i

/**
 * This computer as a Bluetooth keyboard and pointer for its iPhones. The helper program holds the radio; this
 * sends it the reports, each addressed to one phone, and the host follows the operating system's own part in
 * pairing. A computer has one Bluetooth address, so its phones share one radio (`shared`), each through a
 * `RadioView` of its own.
 */
export class Radio {
  private static one?: Radio
  private child: Subprocess<"pipe", "pipe", "inherit">
  private unfollow?: () => void
  private poll: ReturnType<typeof setInterval>
  private ticket = 0
  private pending = new Map<number, (ok: boolean) => void>()
  private owners: string[]
  private views = new Set<RadioView>()
  /** The phone whose window for a new device is open. */
  private accepting?: RadioView
  /** The devices that paired while the window was open, latest last: one turned away gives way to the one before. */
  private offered: string[] = []
  /** The phones listening now, by their Bluetooth identities. */
  private listening: string[] = []
  /** When each phone stopped listening, while it does not: a phone that slept a moment is waited for (`back`). */
  private left = new Map<string, number>()
  /**
   * The helper is one from before there could be several phones: it says whether its one phone listens, and sends
   * every report to that one. It is used as it was while this computer has one phone, and for none beside others.
   */
  private single = false
  /** What happened to one phone alone (a stage the helper said with its id), until it listens. */
  private stages = new Map<string, string>()
  /**
   * An old pairing of this computer's that a phone had lost, removed or not (`bond`), until a device pairs: the stage
   * of a phone with no device, which another phone's stages would hide at once.
   */
  private bond?: string
  readonly status = { radio: "starting", advertising: false, stage: "starting" }
  /** Stopped on purpose (`stop`): a helper that ends then is not started again. */
  private stopped = false
  /** The devices refused when the helper was last started, for starting it again. */
  private denied: string[] = []
  /**
   * Helpers that ended by themselves in a row: each is started again a little later than the last, 30 s at most.
   * Only a helper that ran HELPER_SETTLED_MS starts the count again: one that starts, says the radio is on and ends
   * again is the same fault, and started again every second it would drop the phones every second.
   */
  private ended = 0
  private spawnedAt = 0
  /** When a Bluetooth central last connected, subscribed or asked to pair (for the usage stats: `contactSince`). */
  private contactAt = 0

  /** The radio this computer's phones share, started for the first one. */
  static shared(o: RadioOptions): Radio {
    return (Radio.one ??= new Radio(o))
  }

  constructor(private o: RadioOptions) {
    this.owners = [...o.owners]
    this.child = this.spawn(o.denied ?? [])
    this.unfollow = o.host.followPairing?.({
      identity: (id) => this.send({ op: "identity", id }),
      wanted: () => Boolean(this.owners.length || this.accepting),
      note: (stage) => {
        this.status.stage = stage
        if (CONTACT.test(stage)) this.contactAt = Date.now()
      },
    })
    // Asking for the state also asks the phone to pair again while it is connected and not bonded.
    this.poll = setInterval(() => this.send({ op: "state" }), 1000)
  }

  /** Start the helper, and read what it says. */
  private spawn(denied: string[]): Subprocess<"pipe", "pipe", "inherit"> {
    this.denied = [...denied]
    this.spawnedAt = Date.now()
    const child = (this.child = Bun.spawn([nativePath(this.o.host.helper), "radio"], { stdin: "pipe", stdout: "pipe", stderr: "inherit", windowsHide: true }))
    // `owner` for a helper from before there could be several phones, which knows that alone.
    this.send({ op: "init", name: this.o.name, owners: this.owners, owner: this.owners.length === 1 ? this.owners[0] : null, accepting: Boolean(this.accepting), denied })
    void this.read(child)
    return child
  }

  /**
   * Start the helper of the radio there is again, with the phones that are paired now and the devices refused now:
   * one that was refused and forgotten since is let pair again. The phones reconnect by themselves.
   */
  static async restart(owners: string[], denied: string[]): Promise<void> {
    const radio = Radio.one
    if (!radio) return
    const old = radio.child
    radio.send({ op: "stop" })
    if ((await Promise.race([old.exited, Bun.sleep(2000).then(() => undefined)])) === undefined) old.kill()
    radio.owners = [...owners]
    radio.offered = []
    radio.stages.clear()
    radio.leftAll()
    Object.assign(radio.status, { radio: "starting", advertising: false, stage: "starting" })
    radio.spawn(denied)
  }

  private send(message: object) {
    try {
      this.child.stdin.write(JSON.stringify(message) + "\n")
      this.child.stdin.flush()
    } catch {}
  }

  private async read(child: Subprocess<"pipe", "pipe", "inherit">) {
    let buffer = ""
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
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
        } else if (m.event === "setup") {
          if (CONTACT.test(String(m.stage))) this.contactAt = Date.now()
          if (typeof m.id === "string") this.stages.set(m.id, m.stage)
          else this.status.stage = m.stage
        }
        else if (m.event === "hid") {
          // A helper built before there could be several phones says `ready` as true or false, with the one device
          // its reports go to.
          this.single = typeof m.ready === "boolean"
          const was = this.listening
          this.listening = Array.isArray(m.ready) ? m.ready : m.ready === true && typeof m.id === "string" ? [m.id] : []
          for (const id of was) if (!this.listening.includes(id)) this.left.set(id, Date.now())
          for (const id of this.listening) {
            this.stages.delete(id)
            this.left.delete(id)
          }
          // A failed attempt said before is over once a phone listens: GET /devices no longer shows it.
          if (this.listening.length && FAILED.test(this.status.stage)) this.status.stage = "connected: the iPhone listens to the keyboard and pointer"
          this.offerAgain()
        }
        else if (m.event === "bond" && typeof m.id === "string") {
          this.contactAt = Date.now()
          const stage = m.removed ? OLD_BOND_REMOVED : oldBondKept(String(m.status))
          this.stages.set(m.id, stage)
          this.bond = stage
        }
        else if (m.event === "unused" && typeof m.id === "string") this.stages.set(m.id, UNUSED_LINK)
        else if (m.event === "paired") {
          this.contactAt = Date.now()
          this.bond = undefined
          if (FAILED.test(this.status.stage)) this.status.stage = "Bluetooth pairing complete"
          this.paired(m.id)
        }
        else if (m.event === "ack") {
          this.pending.get(m.ticket)?.(m.ok)
          this.pending.delete(m.ticket)
        }
      }
    }
    // A helper started again in its place (`restart`) says what there is from now on.
    if (child !== this.child) return
    this.leftAll()
    this.status.advertising = false
    if (["starting", "powered on", "unknown"].includes(this.status.radio)) this.status.radio = "the Bluetooth helper stopped"
    for (const done of this.pending.values()) done(false)
    this.pending.clear()
    // A helper that ended by itself (it crashed, or was killed) is started again: without it this computer is no
    // longer seen over Bluetooth, and the iPhone finds no Manina to connect to (on our test Mac, after the helper
    // alone was stopped). Its phones reconnect by themselves, as after `restart`.
    if (this.stopped) return
    if (Date.now() - this.spawnedAt >= HELPER_SETTLED_MS) this.ended = 0
    const wait = Math.min(30_000, 1000 * 2 ** this.ended++)
    setTimeout(() => {
      if (this.stopped || child !== this.child) return
      this.status.radio = "starting"
      this.spawn(this.denied)
    }, wait)
  }

  /**
   * No phone listens any more because the helper ended or is started again: each one that listened is waited for
   * as after a moment's sleep (`back`), since it links again by itself within seconds.
   */
  private leftAll() {
    for (const id of this.listening) this.left.set(id, Date.now())
    this.listening = []
  }

  /** A device paired while a window was open: the phone whose window it is may take it, unless it is another phone. */
  private paired(id: string) {
    if (this.owners.includes(id) || !this.accepting) return
    if (!this.offered.includes(id)) this.offered.push(id)
    this.accepting.phone.paired(id)
    // Not taken: the helper made it an owner, and it is none.
    const phone = this.accepting.phone
    if (!(phone.has ? phone.has(id) : phone.owner() === id)) this.send({ op: "owners", ids: this.owners })
  }

  /** The device the open window's phone had was turned away: the one that paired before it, still listening, is offered. */
  private offerAgain() {
    const view = this.accepting
    if (!view || view.phone.owner()) return
    const back = this.offered.findLast((id) => this.listening.includes(id) && !this.owners.includes(id))
    if (back) view.phone.paired(back)
  }

  /** One phone's view of the radio. */
  view(phone: RadioPhone): RadioView {
    const view = new RadioView(this, phone)
    this.views.add(view)
    return view
  }

  /** An old helper (`single`) beside a second phone: it could send one phone's reports to another. */
  private get outdated(): boolean {
    return this.single && (this.views.size > 1 || this.owners.length > 1)
  }

  /** Whether the device `id` listens to the reports now. */
  listens(id: string): boolean {
    return this.listening.includes(id)
  }

  /** Whether a Bluetooth central connected, subscribed or asked to pair since `at` (ms since the epoch). */
  contactSince(at: number): boolean {
    return this.contactAt >= at && this.contactAt > 0
  }

  /** What the radio is doing for the phone whose device is `owner`. */
  statusOf(owner: string | undefined): RadioStatus {
    if (this.outdated) return { ...this.status, radio: HELPER_OUTDATED, advertising: false, ready: false }
    const ready = Boolean(owner && this.listening.includes(owner))
    const stage = (owner ? this.stages.get(owner) : this.bond) || this.status.stage
    return { ...this.status, stage, ready, phone: ready ? owner : undefined }
  }

  /** The devices that paired as this computer's phones, from now on. */
  setOwners(ids: string[]): void {
    if (ids.join() === this.owners.join()) return
    this.owners = [...ids]
    this.send({ op: "owners", ids })
  }

  /** Let a device that is no phone of this computer's pair as `view`'s phone, or stop letting one. One window at a time. */
  accept(view: RadioView, on: boolean): void {
    if (on) {
      if (this.accepting !== view) this.offered = []
      this.accepting = view
    } else if (this.accepting === view) this.accepting = undefined
    else return
    this.send({ op: "accept", on })
  }

  /**
   * Remove this computer's own Bluetooth pairing with the devices `ids`, where the helper does (`Host.unpairs`):
   * "pair" and "unbonded" leave one that listens; "forget" removes it all the same.
   */
  unpair(ids: string[], why: "pair" | "forget"): void {
    if (this.o.host.unpairs && ids.length) this.send({ op: "unpair", ids, why })
  }

  /** A device that listens to the reports but is not a phone that mirrors: it gets none from now on. */
  deny(id: string): void {
    this.owners = this.owners.filter((owner) => owner !== id)
    this.offered = this.offered.filter((offered) => offered !== id)
    this.send({ op: "deny", id })
  }

  /**
   * The device `owner` once it listens again, when it stopped a moment ago (LEFT_MS): an idle or locked phone lets
   * Bluetooth sleep, and the helper links it again within seconds. Waits `ms` at most; undefined when it does not.
   */
  async back(owner: string | undefined, ms = LINK_BACK_MS): Promise<string | undefined> {
    const left = owner === undefined ? undefined : this.left.get(owner)
    if (this.outdated || left === undefined || Date.now() - left > LEFT_MS) return undefined
    for (const until = Date.now() + ms; Date.now() < until; await Bun.sleep(200)) if (this.statusOf(owner).phone) return owner
    return this.statusOf(owner).phone
  }

  /**
   * Send one input report to the device `to`; an InputError when the phone does not take it. `owner`: the phone's
   * device, to say how long it has been gone when `to` is none.
   */
  async report(to: string | undefined, report: 1 | 2 | 3, data: Uint8Array, owner?: string): Promise<void> {
    if (this.outdated) throw coded(new InputError(HELPER_OUTDATED), "helper_missing", "iphone.radio")
    if (!to) throw coded(new InputError(this.notListening(owner)), "bluetooth_lost", "iphone.radio")
    const ticket = ++this.ticket
    const accepted = new Promise<boolean | undefined>((resolve) => {
      this.pending.set(ticket, resolve)
      setTimeout(() => resolve(undefined), 4000).unref()
    })
    this.send({ op: "hid", ticket, to, report, data: Buffer.from(data).toString("base64") })
    const ok = await accepted
    this.pending.delete(ticket)
    if (ok === undefined) throw coded(new InputError("Bluetooth acknowledgement timed out: look with `manina screen` (it may have been done), then try again"), "bluetooth_ack_timeout", "iphone.radio")
    if (!ok) throw coded(new InputError("Bluetooth report was not accepted"), "bluetooth_report_refused", "iphone.radio")
  }

  /** Why a report finds no phone: a moment's drop that outlasted the wait, or a phone gone for longer. */
  private notListening(owner: string | undefined): string {
    const left = owner === undefined ? undefined : this.left.get(owner)
    if (left !== undefined && Date.now() - left <= LEFT_MS)
      return "the iPhone is not connected as a keyboard and pointer (it dropped a moment ago and is not back yet): wait ten seconds and try again"
    const since = left === undefined ? "" : ` (it left ${Math.max(1, Math.round((Date.now() - left) / 60_000))} min ago)`
    return `the iPhone is not connected as a keyboard and pointer${since}: unlock it and keep it near this computer; if it stays so, \`manina doctor\` says what to do`
  }

  /** A phone is let go of: the radio stops with the last one. */
  async drop(view: RadioView): Promise<void> {
    this.accept(view, false)
    this.views.delete(view)
    if (this.views.size) return
    if (Radio.one === this) Radio.one = undefined
    await this.stop()
  }

  async stop(): Promise<void> {
    this.stopped = true
    clearInterval(this.poll)
    this.unfollow?.()
    this.send({ op: "stop" })
    const gone = await Promise.race([this.child.exited, Bun.sleep(2000).then(() => undefined)])
    if (gone === undefined) this.child.kill()
  }
}

/** The radio as one phone sees it: its own readiness, and reports sent to its own device alone. */
export class RadioView {
  constructor(private radio: Radio, readonly phone: RadioPhone) {}

  /** Whether a Bluetooth central connected, subscribed or asked to pair since `at`. */
  contactSince(at: number): boolean {
    return this.radio.contactSince(at)
  }

  get status(): RadioStatus {
    return this.radio.statusOf(this.phone.owner())
  }

  /** Let a new device pair as this phone, or stop letting one. */
  accept(on: boolean): void {
    this.radio.accept(this, on)
  }

  deny(id: string): void {
    this.radio.deny(id)
  }

  /** Remove this computer's own Bluetooth pairing with the devices `ids` (a Windows PC's; nothing on a Mac). */
  unpair(ids: string[], why: "pair" | "forget"): void {
    this.radio.unpair(ids, why)
  }

  /** Whether the device `id` listens to the reports now. */
  listens(id: string): boolean {
    return this.radio.listens(id)
  }

  /** The devices that paired as this computer's phones, all of them, from now on. */
  owners(ids: string[]): void {
    this.radio.setOwners(ids)
  }

  /** Send one input report to this phone; an InputError when it does not take it. */
  async report(report: 1 | 2 | 3, data: Uint8Array): Promise<void> {
    const owner = this.phone.owner()
    return this.radio.report(this.status.phone ?? (await this.radio.back(owner, this.backMs)), report, data, owner)
  }

  /** How long a report waits for this phone when it stopped listening a moment ago: LINK_BACK_MS, shorter in tests. */
  backMs = LINK_BACK_MS

  stop(): Promise<void> {
    return this.radio.drop(this)
  }
}
