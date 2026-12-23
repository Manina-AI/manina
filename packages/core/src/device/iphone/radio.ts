import type { Socket } from "bun"
import { randomBytes } from "node:crypto"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { nativePath, THIS_COMPUTER, type Host } from "./host.ts"
import { boardHelper, macPlug, windowsPlug, type Plug } from "./board.ts"
import { checkKeys, InputError } from "./hid.ts"
import { forgetResident, launchOutside, noteResident, resident, stamp, type Resident } from "./keep.ts"
import { coded } from "../../stats.ts"

/**
 * The helper as this server talks to it: its own child on stdin and stdout, or one that stays between servers
 * (`Host.residentRadio`) on its pipe. Lines in, lines out.
 */
export interface Helper {
  write(line: string): void
  /** This server lets go of it: a child ends, one that stays waits for the next server. */
  end(): void
  output: ReadableStream<Uint8Array>
  /** It ended, or (one that stays) this server is no longer connected to it. */
  exited: Promise<unknown>
  kill(): void
  pid?: number
}

function spawned(program: string): Helper {
  const child = Bun.spawn([program, "radio"], { stdin: "pipe", stdout: "pipe", stderr: "inherit", windowsHide: true })
  return {
    write: (line) => (child.stdin.write(line), child.stdin.flush()),
    end: () => child.stdin.end(),
    output: child.stdout,
    exited: child.exited,
    kill: () => child.kill(),
    pid: child.pid,
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const kill = (pid: number) => {
  try {
    process.kill(pid)
  } catch {}
}

/** How long a server tries to reach the helper on its pipe: one that stays answers at once, a new one within seconds (ms). */
const REACH_MS = 3_000
const START_MS = 15_000

/** The helper's pipe, reached while it runs, for `ms` at most. */
async function reach(socket: string, pid: number, ms: number, push: (chunk: Uint8Array) => void, closed: () => void): Promise<Socket<undefined> | undefined> {
  for (const until = Date.now() + ms; alive(pid); await Bun.sleep(100)) {
    try {
      return await Bun.connect({ unix: socket, socket: { data: (_s, chunk) => push(chunk), close: closed, error: () => {} } })
    } catch {
      if (Date.now() >= until) return undefined
    }
  }
  return undefined
}

/**
 * End the helper that stays between servers, when one runs (`manina serve --stop`: Manina is stopped, and this
 * computer is no longer a keyboard and pointer).
 */
export async function stopResident(): Promise<void> {
  const there = resident()
  if (!there) return
  const s = await reach(there.socket, there.pid, REACH_MS, () => {}, () => {})
  await endRecorded(there, s)
}

/** A stale note can name a pid Windows has given to another process. Only force an exit for this pipe's helper. */
async function endRecorded(there: Resident, socket?: Socket<undefined>): Promise<void> {
  if (socket) {
    socket.write(JSON.stringify({ op: "stop" }) + "\n")
    for (let i = 0; i < 20 && alive(there.pid); i++) await Bun.sleep(100)
  }
  if (process.platform === "win32" && alive(there.pid)) {
    const name = /manina-radio-[0-9a-f]{12}$/.exec(there.socket)?.[0]
    if (name && Number.isSafeInteger(there.pid) && there.pid > 0) {
      const script = `(Get-CimInstance Win32_Process -Filter "ProcessId = ${there.pid} AND Name = 'manina-helper.exe'").CommandLine`
      try {
        const command = Bun.spawnSync(["powershell", "-NoProfile", "-Command", script], { stderr: "ignore", windowsHide: true })
        if (command.stdout.toString().replaceAll('"', "").trim().endsWith(` radio --pipe ${name}`)) kill(there.pid)
      } catch {}
    }
  }
  forgetResident()
}

/**
 * The helper that stays between servers (`Host.residentRadio`): the one there is when it is this build, else a new
 * one (another build is told to stop first). One that cannot be reached is replaced by a child of this server's own,
 * as on a Mac. Lines written meanwhile go to whichever it turns out to be. Its log lines come as `log` events.
 */
function residentHelper(program: string): Helper {
  let to: { write(line: string): unknown; end(): unknown } | undefined
  const waiting: string[] = []
  let push!: (chunk: Uint8Array) => void, close!: () => void
  const output = new ReadableStream<Uint8Array>({ start: (c) => ((push = (chunk) => c.enqueue(chunk)), (close = () => { try { c.close() } catch {} })) })
  let ended!: () => void
  const exited = new Promise<void>((done) => (ended = done))
  const closed = () => (close(), ended())
  const helper: Helper = {
    write: (line) => (to ? to.write(line) : waiting.push(line), undefined),
    end: () => to?.end(),
    output,
    exited,
    kill: () => helper.pid && kill(helper.pid),
  }
  void (async () => {
    const sha256 = stamp(program)?.sha256 ?? ""
    const there = resident()
    if (there) {
      // Not this build's, or not answering (it serves one server at a time): ended, and one of this build started.
      const quiet = () => {}
      const s = await reach(there.socket, there.pid, REACH_MS, there.sha256 === sha256 ? push : quiet, there.sha256 === sha256 ? closed : quiet)
      if (s && there.sha256 === sha256) {
        to = s
        helper.pid = there.pid
      } else await endRecorded(there, s)
    }
    if (!to) {
      const name = `manina-radio-${randomBytes(6).toString("hex")}`
      const socket = process.platform === "win32" ? `\\\\.\\pipe\\${name}` : join(tmpdir(), `${name}.sock`)
      const pid = await launchOutside(program, ["radio", "--pipe", process.platform === "win32" ? name : socket])
      const s = pid ? await reach(socket, pid, START_MS, push, closed) : undefined
      if (s && pid) {
        noteResident({ pid, socket, sha256 })
        to = s
        helper.pid = pid
      } else {
        if (pid) kill(pid)
        let own: Helper
        try {
          own = spawned(program)
        } catch {
          // Security software kept it from starting: said as the radio's error, and the restart backoff takes over.
          push(new TextEncoder().encode(JSON.stringify({ event: "error", message: `the Bluetooth helper could not start: security software may block it — allow ${dirname(program)}` }) + "\n"))
          return closed()
        }
        to = { write: own.write, end: own.end }
        helper.pid = own.pid
        void own.exited.then(ended)
        void (async () => {
          for await (const chunk of own.output) push(chunk)
          close()
        })()
      }
    }
    for (const line of waiting.splice(0)) to.write(line)
  })()
  return helper
}

/** How long a report waits for a phone that stopped listening a moment ago to listen again, in ms. */
export const LINK_BACK_MS = 8_000
/** A phone that stopped listening longer ago than this is not waited for: it is gone, not pausing (ms). */
const LEFT_MS = 45_000
/** A helper that ran this long before it ended was working: the next restart waits 1 s again (ms). */
const HELPER_SETTLED_MS = 60_000

/** The helper's words for a PC whose own Bluetooth cannot be a keyboard: an ESP32 board plugged in is used instead. */
const NO_RADIO = /no Bluetooth adapter|cannot act as a keyboard/

/** MANINA_BOARD: use the ESP32 board though this computer has Bluetooth (on a Mac, the board's serial port). */
const plugOf = (host: Host): Plug | undefined =>
  process.platform === "win32" ? windowsPlug(host.helper) : process.env.MANINA_BOARD ? macPlug(process.env.MANINA_BOARD) : undefined

/** How long a board plugged in takes to be found, at most (ms). */
const BOARD_FOUND_MS = 2_500

const POWER = ["unknown", "resetting", "unsupported", "permission denied", "powered off", "powered on"]
/** Said when the helper says `ready` as true or false: one built before there could be several phones. */
export const HELPER_OUTDATED =
  "the Bluetooth helper is older than this Manina: build it again (./native/build.sh) or install Manina again, then restart the server (`manina serve --stop`)"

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
  /** The ESP32 board that is the keyboard and pointer in place of this computer's Bluetooth: its name on the iPhone. */
  board?: string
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
  /** The device seen to be this phone (not one that only paired as it and is still to be checked), if there is one. */
  verified?(): string | undefined
  /** Whether a device is this phone's: the one it has, or a new one that paired as it and is being checked. */
  has?(id: string): boolean
  /**
   * A new device paired while this phone's window was open: the phone may take it as its own. `fresh`: the pairing
   * was made now, on the iPhone (not a device bonded before that began to listen): the newest, taken first.
   */
  paired(id: string, fresh?: boolean): void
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
 * What the helper says when it lets a device's pairing request through: with no window open, only a phone paired
 * before (an owner) is let through, pairing again after this computer's record of it was removed.
 */
const LET_THROUGH = "accepting Bluetooth pairing"
/** How long after a paired phone asks to pair again this computer's own prompt for it is answered. */
const REBOND_MS = 30_000

/**
 * This computer as a Bluetooth keyboard and pointer for its iPhones. The helper program holds the radio; this
 * sends it the reports, each addressed to one phone, and the host follows the operating system's own part in
 * pairing. A computer has one Bluetooth address, so its phones share one radio (`shared`), each through a
 * `RadioView` of its own.
 */
export class Radio {
  private static one?: Radio
  private child: Helper
  private unfollow?: () => void
  private poll: ReturnType<typeof setInterval>
  private ticket = 0
  private pending = new Map<number, (ok: boolean, error?: string) => void>()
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
  /** What happened to one phone alone (a stage the helper said with its id), until it listens. */
  private stages = new Map<string, string>()
  /**
   * An old pairing of this computer's that a phone had lost, removed or not (`bond`), until a device pairs: the stage
   * of a phone with no device, which another phone's stages would hide at once.
   */
  private bond?: string
  readonly status: { radio: string; advertising: boolean; stage: string; board?: string } = { radio: "starting", advertising: false, stage: "starting" }
  /** The ESP32 board is the helper, not this computer's own Bluetooth. */
  private onBoard = Boolean(process.env.MANINA_BOARD)
  /** A board is waited for, on a PC whose own Bluetooth cannot be a keyboard. */
  private seeking?: AbortController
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
  /** When a paired phone last asked to pair again with no window open (the helper let it through); 0 once answered. */
  private rebondAt = 0
  /**
   * The open window has its phone: a pairing completed in it, or the phone's own device linked again with the pairing
   * it had. Its prompt is no longer answered (a stranger's would be next).
   */
  private windowPaired = false
  /** The devices listening since before the window opened: one of them says nothing about the phone being paired in it. */
  private before: string[] = []

  /** The radio this computer's phones share, started for the first one. */
  static shared(o: RadioOptions): Radio {
    return (Radio.one ??= new Radio(o))
  }

  constructor(private o: RadioOptions) {
    this.owners = [...o.owners]
    this.child = this.spawn(o.denied ?? [])
    this.unfollow = o.host.followPairing?.({
      identity: (id) => this.send({ op: "identity", id }),
      // Never merely because a phone is paired: the prompt answered is whatever device asks, a stranger's keyboard too.
      wanted: () => Boolean(this.accepting && !this.windowPaired) || Date.now() - this.rebondAt < REBOND_MS,
      // One prompt per request: the next one may be anyone's.
      clicked: () => (this.rebondAt = 0),
      note: (stage) => {
        this.status.stage = stage
        if (CONTACT.test(stage)) this.contactAt = Date.now()
      },
    })
    // Asking for the state also asks the phone to pair again while it is connected and not bonded.
    this.poll = setInterval(() => this.send({ op: "state" }), 1000)
  }

  /**
   * Start the helper, and read what it says. Where it stays between servers (`Host.residentRadio`), the one a server
   * before this one left is reached instead: its keyboard stayed published, and the phones listening to it go on.
   */
  private spawn(denied: string[]): Helper {
    this.denied = [...denied]
    this.spawnedAt = Date.now()
    const plug = this.onBoard ? plugOf(this.o.host) : undefined
    const start = () => {
      const program = nativePath(this.o.host.helper)
      return this.o.host.residentRadio ? residentHelper(program) : spawned(program)
    }
    const child = (this.child = plug ? boardHelper(plug) : start())
    this.send({ op: "init", name: this.o.name, owners: this.owners, accepting: Boolean(this.accepting), denied })
    void this.read(child)
    return child
  }

  /**
   * Start the helper of the radio there is again, with the phones that are paired now and the devices refused now:
   * one that was refused and forgotten since is let pair again. The phones reconnect by themselves.
   */
  static async restart(owners: string[], denied: string[]): Promise<void> {
    await Radio.one?.again(owners, denied)
  }

  private async again(owners: string[], denied: string[]): Promise<void> {
    await this.end({ op: "stop" })
    this.owners = [...owners]
    this.offered = []
    this.stages.clear()
    this.leftAll()
    Object.assign(this.status, { radio: "starting", advertising: false, stage: "starting" })
    this.spawn(denied)
  }

  /**
   * This PC's own Bluetooth cannot be a keyboard (`why`): once an ESP32 board is plugged in, it is, from then on. One
   * that is there already is found within a moment, so `why` is said only after it: a pairing ends on it at once.
   */
  private seekBoard(why: string): void {
    const plug = this.onBoard || this.seeking ? undefined : plugOf(this.o.host)
    if (!plug) return
    const { signal } = (this.seeking = new AbortController())
    this.status.radio = "starting"
    setTimeout(() => {
      if (!this.onBoard && this.status.radio === "starting") this.status.radio = why
    }, BOARD_FOUND_MS).unref()
    void plug.wait(signal).then(() => {
      if (signal.aborted || this.stopped) return
      this.onBoard = true
      return this.again(this.owners, this.denied)
    }).catch(() => {}).finally(() => (this.seeking = undefined))
  }

  /**
   * Let the helper go: with `stop` it ends, else it ends with its input, or (one that stays between servers) waits
   * for the next server. One that does not end within 2 s is ended.
   */
  private async end(stop?: { op: "stop" }): Promise<void> {
    const child = this.child
    if (stop) this.send(stop)
    child.end()
    if ((await Promise.race([child.exited.then(() => true), Bun.sleep(2000).then(() => false)])) === false) child.kill()
    // One that stays is let go of before it ends: what has to be gone is the process.
    for (let i = 0; stop && child.pid && alive(child.pid) && i < 20; i++) await Bun.sleep(100)
    if (stop && child.pid && alive(child.pid)) child.kill()
  }

  private send(message: object) {
    try {
      this.child.write(JSON.stringify(message) + "\n")
    } catch {}
  }

  private async read(child: Helper) {
    let buffer = ""
    const text = new TextDecoder()
    for await (const chunk of child.output) {
      buffer += text.decode(chunk, { stream: true })
      for (let end; (end = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(end + 1)) {
        let m: any
        try {
          m = JSON.parse(buffer.slice(0, end))
        } catch {
          continue
        }
        if (m.event === "log") process.stderr.write(`${m.line}\n`)
        else if (m.event === "radio") {
          this.status.radio = POWER[m.state] ?? "unknown"
          this.status.advertising = false
        } else if (m.event === "advertising") this.status.advertising = true
        else if (m.event === "board") this.status.board = m.name
        else if (m.event === "error") {
          this.status.radio = m.message
          this.status.advertising = false
          if (NO_RADIO.test(m.message)) this.seekBoard(m.message)
        } else if (m.event === "setup") {
          if (CONTACT.test(String(m.stage))) this.contactAt = Date.now()
          if (m.stage === LET_THROUGH && !this.accepting) this.rebondAt = Date.now()
          else if (m.stage === "Bluetooth pairing complete" || FAILED.test(String(m.stage))) {
            this.rebondAt = 0
            if (m.stage === "Bluetooth pairing complete" && this.accepting) this.windowPaired = true
          }
          if (typeof m.id === "string") this.stages.set(m.id, m.stage)
          else this.status.stage = m.stage
        }
        else if (m.event === "hid") {
          if (!Array.isArray(m.ready)) this.status.radio = HELPER_OUTDATED
          const was = this.listening
          this.listening = Array.isArray(m.ready) ? m.ready : []
          for (const id of was) if (!this.listening.includes(id)) this.left.set(id, Date.now())
          // An iPhone on this Mac's Apple Account links again without pairing anew, so nothing says "complete".
          this.before = this.before.filter((id) => this.listening.includes(id))
          const own = this.accepting?.phone.verified?.()
          if (own && this.listening.includes(own) && !this.before.includes(own)) this.windowPaired = true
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
          this.paired(m.id, m.fresh === true)
        }
        else if (m.event === "ack") {
          this.pending.get(m.ticket)?.(m.ok, m.error)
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
    // One that cannot be started (security software took its program away) is said in the radio's status, with what
    // brings it back, and tried again later: else the server would end with it, and every phone with the server.
    const again = () =>
      setTimeout(() => {
        if (this.stopped || child !== this.child) return
        this.status.radio = "starting"
        try {
          this.spawn(this.denied)
        } catch (error) {
          this.status.radio = error instanceof Error ? error.message : String(error)
          again()
        }
      }, Math.min(30_000, 1000 * 2 ** this.ended++))
    again()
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
  private paired(id: string, fresh = false) {
    if (this.owners.includes(id) || !this.accepting) return
    if (!this.offered.includes(id)) this.offered.push(id)
    this.accepting.phone.paired(id, fresh)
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
      this.windowPaired = false
      this.before = [...this.listening]
    } else if (this.accepting === view) this.accepting = undefined
    else return
    this.send({ op: "accept", on })
  }

  /**
   * Remove this computer's own Bluetooth pairing with the devices `ids`, where the helper does (`Host.unpairs`):
   * "pair" and "unbonded" leave one that listens; "forget" removes it all the same.
   */
  unpair(ids: string[], why: "pair" | "forget"): void {
    if ((this.o.host.unpairs || this.status.board) && ids.length) this.send({ op: "unpair", ids, why })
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
  async back(owner: string | undefined, ms = LINK_BACK_MS, signal?: AbortSignal): Promise<string | undefined> {
    const left = owner === undefined ? undefined : this.left.get(owner)
    if (left === undefined || Date.now() - left > LEFT_MS) return undefined
    for (const until = Date.now() + ms; Date.now() < until && !signal?.aborted; await Bun.sleep(200)) {
      if (this.statusOf(owner).phone) return owner
    }
    return this.statusOf(owner).phone
  }

  /**
   * Send one input report to the device `to`; an InputError when the phone does not take it. `owner`: the phone's
   * device, to say how long it has been gone when `to` is none.
   */
  async report(to: string | undefined, report: 1 | 2 | 3, data: Uint8Array, owner?: string): Promise<void> {
    if (!to && this.status.radio === HELPER_OUTDATED) throw coded(new InputError(HELPER_OUTDATED), "helper_missing", "iphone.radio")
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

  /**
   * Have the ESP32 board carry out one command, as `Pointer.run` takes it: it paces the reports itself. An InputError
   * when it did not.
   */
  async command(to: string | undefined, command: string, arg: string, owner?: string): Promise<void> {
    if (!to) throw coded(new InputError(this.notListening(owner)), "bluetooth_lost", "iphone.radio")
    if (command === "type") checkKeys(arg)
    const ticket = ++this.ticket
    const [dx = 0, dy = 0, step = 10] = command === "move" || command === "flick" ? arg.split(/\s+/).map(Number) : []
    const done = new Promise<{ ok?: boolean; error?: string }>((resolve) => {
      this.pending.set(ticket, (ok, error) => resolve({ ok, error }))
      // A move is a report of `step` at most every 8 ms, 20 ms on a slow link; a text takes four seconds at most.
      setTimeout(() => resolve({}), 8000 + (Math.hypot(dx, dy) / Math.max(1, step)) * 20).unref()
    })
    this.send({ op: "command", ticket, line: arg ? `${command} ${arg}` : command })
    const { ok, error } = await done
    this.pending.delete(ticket)
    if (ok === undefined) throw coded(new InputError("the ESP32 board did not answer in time: look with `manina screen` (it may have been done), then try again"), "bluetooth_ack_timeout", "iphone.radio")
    if (!ok) throw coded(new InputError(error || "the ESP32 board did not take it"), "bluetooth_report_refused", "iphone.radio")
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

  /**
   * The helper ends; one that stays between servers (`Host.residentRadio`) is let go of instead, and stays while a
   * phone is paired (it ends by itself when none is): the server restarts, updates or ends when idle without the
   * keyboard and pointer going and coming back.
   */
  async stop(): Promise<void> {
    this.stopped = true
    this.seeking?.abort()
    clearInterval(this.poll)
    this.unfollow?.()
    await this.end(this.o.host.residentRadio ? undefined : { op: "stop" })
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
  async report(report: 1 | 2 | 3, data: Uint8Array, guard?: () => void): Promise<void> {
    const [to, owner] = await this.reached(guard)
    return this.radio.report(to, report, data, owner)
  }

  /** Have the ESP32 board carry out one command on this phone (`status.board`). */
  async command(command: string, arg: string, guard?: () => void): Promise<void> {
    const [to, owner] = await this.reached(guard)
    return this.radio.command(to, command, arg, owner)
  }

  /** This phone's device, waited for when it stopped listening a moment ago. */
  private async reached(guard?: () => void): Promise<[to: string | undefined, owner: string | undefined]> {
    const owner = this.phone.owner()
    let to = this.status.phone
    if (!to) {
      const started = Date.now()
      to = await this.radio.back(owner, this.backMs)
      this.waitedMs += Date.now() - started
    }
    // A queued command can expire while the phone reconnects.
    guard?.()
    return [to, owner]
  }

  /** How long reports waited for this phone to listen again, in all, in ms. */
  waitedMs = 0

  /** How long a report waits for this phone when it stopped listening a moment ago: LINK_BACK_MS, shorter in tests. */
  backMs = LINK_BACK_MS

  stop(): Promise<void> {
    return this.radio.drop(this)
  }
}
