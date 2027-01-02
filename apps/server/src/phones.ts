import type { DeviceList, MacState, Pairing, SettingsPane } from "@manina/contracts"
import { turnedAway } from "@manina/client"
import { ADB_TWO_VERSIONS, allowOnMacFirewall, allowReceiverRule, androidDevices, BLUETOOTH_NAME, closeAndroid, closeSimulators, codeOf, coded, describeOthers, firstIphone, HELPER_OUTDATED, HELPER_STOPPED, holdingIphone, IPHONE_CHOICES, LINK_BACK_MS, IPhone, iphoneHost, isOldBond, isUnusedLink, iphoneName, iphoneNames, iphoneNameTaken, iphonePaired, InputError, macFirewall, macName, macReceivers, MAIN_IPHONE, makeShot, RECOMMENDED_IPHONES, meterOf, openAndroid, openSimulator, otherAdbLately, pairedIphones, receiverProgram, receiverRule, restartRadio, runningManinas, simulatorProblem, simulators, loadIphone, logTime, type OtherManina, span, stat, THIS_COMPUTER, type Brain, type Device, type DeviceInfo, type DirectDevice, type FailureCode, type IPhoneStatus, type Locator, type Missing, logLine, type Remirrored, type PairingSeen, type RadioState, type ReceiverFirewall, VERSION } from "@manina/core"

/**
 * The app the server was started from, as System Settings lists it under Accessibility: the terminal's, from what
 * it told the shell; the program itself when nothing started it from a terminal (the login service).
 */
function startedFrom(env: Record<string, string | undefined> = process.env): string {
  const app = env.TERM_PROGRAM
  if (!app) return "manina"
  return app === "Apple_Terminal" ? "Terminal" : app.replace(/\.app$/, "")
}

/** How long what Accessibility allows is taken as it was last looked at, in ms. */
const CLICK_MS = 5000

/** Whether this computer can hold an iPhone, and one has paired with it. */
const hostsIphone = () => iphoneHost() !== undefined && iphonePaired()

/**
 * The iPhone a --phone value (or the `phone` of an /iphone request) names: undefined for "iphone" or nothing
 * (the only one), the name for "iphone:NAME".
 */
export function iphoneOf(spec?: string): string | undefined {
  if (spec === undefined || spec === "iphone") return undefined
  const [kind, name] = phoneSpec(spec)
  if (kind !== "iphone") throw coded(new InputError(`not an iPhone: "${spec}" (iphone, or iphone:NAME)`), "no_phone", "phones.pick")
  // `iphone:any` and `iphone:all` are refused here as names (iphoneName): they stand for a choice among the iPhones.
  return iphoneName(name)
}

/** Whether a --phone value is `iphone:any`: for a run, the first iPhone that is ready and free. */
export const isAny = (spec?: string): boolean => spec?.toLowerCase() === "iphone:any"

/**
 * A --phone value that stands for a choice among the iPhones, where one phone is meant: refused. (A run takes
 * `iphone:any` before it gets here: Runs.start.)
 */
function oneMeant(spec: string): void {
  const [kind, id] = phoneSpec(spec)
  if (kind !== "iphone" || !IPHONE_CHOICES.includes(id.toLowerCase())) return
  const why = id.toLowerCase() === "any"
    ? "iphone:any is for `manina run` only: a place on the screen belongs to the phone it was read from, so name the phone"
    : "iphone:all is not built yet: name each phone"
  throw coded(new InputError(`${why} (\`manina devices\` lists them)`), "input_invalid", "phones.pick")
}

/**
 * A --phone value as its kind and id. A phone reached over Wi-Fi has a serial with a colon in it
 * (192.168.1.5:5555): everything after the first colon is the id.
 */
export function phoneSpec(spec: string): [kind: string, id: string] {
  const at = spec.indexOf(":")
  return at < 0 ? [spec, ""] : [spec.slice(0, at), spec.slice(at + 1)]
}

/** Keep the order documented for scripts. A tie in the preferred kind needs an explicit choice. */
function defaultPhone(names: string[]): string | undefined {
  for (const kind of ["android", "iphone", "simulator"]) {
    const matches = names.filter((name) => phoneSpec(name)[0] === kind)
    if (matches.length) return matches.length === 1 ? matches[0] : undefined
  }
}

/** More than one phone is reachable and none was named: a place on one phone's picture is never tried on another. */
export class SeveralError extends Error {
  constructor(phones: string[]) {
    super(`several phones: say which with --phone (${phones.join(", ")})`)
    coded(this, "several_phones", "phones.pick")
  }
}

/** The phone cannot be used yet, and why, as a kind; `retryAfter`: seconds before asking again is worth it. */
export class NotReadyError extends Error {
  constructor(why: FailureCode, message: string, readonly retryAfter?: number) {
    super(message)
    coded(this, why, "phones.ready")
  }
}

/**
 * No iPhone paired yet: the command that pairs one, and what it will ask on the iPhone, so that a first try knows
 * what is coming.
 */
export function notPaired(pair = "manina iphone pair", mirroring = false): string {
  const extra = mirroring ? " (mirroring is seen without Bluetooth; to add another iPhone beside an existing one, run `manina iphone pair <name>` and use `--phone iphone:<name>`)" : ""
  return `no iPhone has paired with ${THIS_COMPUTER}: run \`${pair}\` in a terminal. It says each step on the iPhone as it comes (Zoom on, Screen Mirroring, then the entry to tap in Settings > Bluetooth), about a minute in all${extra}`
}

/** Not mirroring: where on the iPhone to choose this computer's receiver, by its name. */
function notMirroring(receiver: string): string {
  return `the iPhone is not mirroring: on the iPhone, open Control Centre > Screen Mirroring and choose “${receiver}” (the iPhone on the same Wi-Fi as ${THIS_COMPUTER}). Not listed there: \`manina doctor\` says why`
}

/**
 * After Manina's tries to choose the receiver again failed `times` times in a row, the next is made this long after
 * the last, in ms: 30 s, then twice as long each time, 10 minutes at most. It goes on trying at that pace for as long
 * as the server runs; meanwhile a command says when the next try is.
 */
export const REMIRROR_FIRST_MS = 30_000
export const REMIRROR_MOST_MS = 600_000
export const remirrorAfter = (times: number): number => Math.min(REMIRROR_MOST_MS, REMIRROR_FIRST_MS * 2 ** Math.max(0, times - 1))

/** What became of Manina's try to choose `receiver` again, and what the person can do; `wait`: seconds to the next try. */
export function remirrorSaid(step: Exclude<Remirrored, { ok: true }>["step"], receiver: string, wait: number): string {
  const again = `The next command can try again in ${wait} s`
  switch (step) {
    case "not_learned":
      return `Choose “${receiver}” by hand. Manina can learn its position in Control Centre during a task while mirroring.`
    case "receiver_unlisted":
      return `Manina did not try it itself: ${THIS_COMPUTER}'s receiver “${receiver}” is not listed on the network now (\`manina doctor\` says why). ${again}`
    case "list_changed":
      return `Several receivers were listed. Choose “${receiver}” by hand because their order can change.`
    case "unverified":
      return `Manina could not verify the row for “${receiver}”. Choose it by hand. ${again}`
    case "busy":
      return `Manina could not try it itself: another command holds the phone`
    case "not_chosen":
      return `Manina opened Control Centre > Screen Mirroring and tapped “${receiver}” itself, and the iPhone did not choose it: the iPhone may be locked (ask the person to unlock it) or its Control Centre changed. ${again}`
    case "not_let_in":
      return `Manina chose “${receiver}” on the iPhone itself, and the receiver heard the iPhone but no mirroring started (the iPhone may show “Connecting…”: a firewall in the way, or a weak Wi-Fi). ${again}`
    default:
      return `Manina's try to choose it again failed. ${again}`
  }
}

/**
 * Why no Android phone can be used, when adb or the phone says so: the code of adb's own failure to list them (adb
 * missing, its server not started, another adb in the way), else a phone that has not allowed this computer or is
 * offline, else another adb seen lately; undefined when none is plugged in.
 */
export function androidKept(devices: DeviceInfo[], failed?: unknown, otherAdb = otherAdbLately()): FailureCode | undefined {
  const code = failed === undefined ? undefined : codeOf(failed)?.code
  if (code && code !== "adb_failed") return code
  const state = (s: string) => devices.some((d) => d.platform === "android" && d.state === s)
  if (state("unauthorized") || state("no permissions")) return "unauthorized"
  if (state("offline")) return "offline"
  return otherAdb ? "adb_version_mismatch" : undefined
}

/** Lost input on a PC still has a Bluetooth link. Let the command reach the pointer check under Runs.hold. */
function linked(s: IPhoneStatus): boolean {
  return s.keyboard || Boolean(s.inputLost)
}

/** What an iPhone still lacked, as a kind. */
export function missing(s: IPhoneStatus): Missing {
  if (s.bluetooth !== "powered on") {
    if (s.bluetooth === "powered off") return "bluetooth_off"
    if (s.bluetooth === "permission denied") return "bluetooth_permission"
    // Anything else the helper says is why this computer's Bluetooth cannot be used (on a PC: no adapter, or one
    // that cannot act as a keyboard), or that the helper stopped: not Bluetooth turned off.
    return ["starting", "unknown", "resetting"].includes(s.bluetooth) ? "bluetooth_starting" : "bluetooth_error"
  }
  if (!s.paired) return "not_paired"
  if (!s.keyboard) return s.stage.startsWith("turned away") ? "other_device" : "bluetooth_not_connected"
  if (!s.mirroring) return "not_mirroring"
  return "none"
}

/** This computer's Bluetooth turned off or not allowed for Manina, as a code and the one thing that fixes it. */
function radioBlocked({ bluetooth, bluetoothOwn }: Pick<IPhoneStatus, "bluetooth" | "bluetoothOwn">): { code: "bluetooth_off" | "bluetooth_permission"; said: string } | undefined {
  const windows = process.platform === "win32"
  if (bluetooth === "powered off") return { code: "bluetooth_off", said: `${THIS_COMPUTER}'s Bluetooth is off, so the iPhone cannot connect: turn it on (${windows ? "Settings → Bluetooth & devices" : "Control Centre → Bluetooth"}), and the iPhone links again once it is unlocked near ${THIS_COMPUTER}` }
  if (bluetooth === "permission denied") return { code: "bluetooth_permission", said: `Manina may not use ${THIS_COMPUTER}'s Bluetooth, so the iPhone cannot connect: in System Settings → Privacy & Security → Bluetooth, turn on ${bluetoothOwn ? "Manina" : "the app Manina runs in"}, then run \`manina serve --stop\`` }
  return undefined
}

/** What the helper said of this computer's Bluetooth, as one of RADIO_STATES: never its own words. */
function radioState(said: string): RadioState {
  if (["unknown", "resetting", "unsupported", "starting"].includes(said)) return said as RadioState
  if (said.startsWith(HELPER_STOPPED)) return "helper_stopped"
  if (said === HELPER_OUTDATED) return "helper_outdated"
  if (/no Bluetooth adapter/.test(said)) return "no_adapter"
  if (/cannot act as a keyboard/.test(said)) return "no_peripheral_role"
  if (/could not (?:publish|advertise)|advertising stopped/.test(said)) return "not_advertised"
  return "other"
}

/**
 * Why a paired iPhone was not connected: as the radio said it (a link it held unused, an old pairing of this
 * computer's), else how far the sitting got: its keyboard connected and dropped, a central came and never took the
 * keyboard, or no central came at all.
 */
export function linkState(stage: string, sat: { keyboard: boolean; bluetoothSeen: boolean }): "unused" | "old_bond" | "dropped" | "no_keyboard" | "no_contact" {
  return isUnusedLink(stage) ? "unused" : isOldBond(stage) ? "old_bond" : sat.keyboard ? "dropped" : sat.bluetoothSeen ? "no_keyboard" : "no_contact"
}

/** What `manina iphone pair` found on its computer while the phone did not mirror (POST /iphone/pair/hold). */
export interface ToldFacts {
  announced?: "yes" | "no" | "unknown"
  firewall?: "allowed" | "blocked" | "no_rule" | "block_all" | "off" | "unknown"
  qr?: "not_shown" | "shown_not_opened" | "opened"
}

/**
 * How long a link must stay down before it counts as gone, in ms. An iPhone left idle or locked lets Bluetooth
 * sleep and the helper links it again at once: a drop shorter than this is the same connection going on.
 */
export const GONE_MS = 45_000
/**
 * A command that finds an iPhone's Bluetooth not connected again within this long of the last one that did waits
 * for it before it fails, in ms: LINK_BACK_MS the first time, twice as long each time after, up to
 * ASKED_AGAIN_MAX_TIMES × LINK_BACK_MS (8, 16, 32 s). A script or an agent that tries again at once is slowed to
 * one failure per wait, and the phone may link meanwhile (the person unlocked it). The first one fails at once, and
 * each failure says how long the next call waits.
 */
const ASKED_AGAIN_MS = 60_000
const ASKED_AGAIN_MAX_TIMES = 4
/**
 * How long after an iPhone is first held (the server started, or a command started it) its Bluetooth link is waited
 * for before it has come up once, in ms. The phone links by itself within seconds of the helper starting (1.5–2 s on
 * our test 13 Pro): a command sent meanwhile waits for it instead of failing with bluetooth_not_connected.
 */
export const FIRST_LINK_MS = 30_000
/** No input sent for this long before a link dropped: the phone was idle (it may have slept or locked), in ms. */
const IDLE_MS = 60_000

/**
 * A window that ran out and is opened again within this long is the same pairing for the usage stats, in ms: the guide
 * opens it again at once, up to three times, and a person may run `manina iphone pair` again.
 */
export const REOPEN_MS = 60_000
/**
 * A window that ran out with the phone paired and connected but not mirroring: the phone is let in to mirror after the
 * window too, so the pairing ends when it mirrors (a success, `after_window` saying how long after), or this long
 * after the window ran out (not mirroring), in ms.
 */
export const LATE_MIRROR_MS = 3_600_000

type Link = "mirroring" | "bluetooth"

/**
 * Follows the iPhone for the usage stats, from its status: its two links (the mirroring, and Bluetooth as its
 * keyboard and pointer) coming up and going down, and how a pairing ends. Nothing of the status is sent but kinds.
 * A link that drops and comes back within GONE_MS has not ended: the drop is counted in `drops`, said when it ends.
 */
export class IPhoneWatch {
  /** When each link came up; absent while it is down. */
  private up: { mirroring?: number; bluetooth?: number } = {}
  /** A link that went down and has not been down GONE_MS yet: when, why, and whether the phone was idle. */
  private down: { [L in Link]?: { at: number; reason: Missing; idle: boolean } } = {}
  /** Short drops each link came back from since it came up. */
  private drops = { mirroring: 0, bluetooth: 0 }
  private seen = { mirroring: false, bluetooth: false }
  /** A link that ended lost (down GONE_MS): when it went down, until it comes back. */
  private lost: { [L in Link]?: number } = {}
  /** How often Bluetooth came back after a drop since the server started. */
  private reconnects = 0
  /** Manina is choosing the receiver again (`Phones.mirrorBack`): mirroring that comes back meanwhile is its doing, and said by it. */
  private remirroring = false
  private pairing?: number
  /**
   * The sitting so far: windows opened, and what any of them saw (a Bluetooth central, an AirPlay sender, mirroring).
   * A window that runs out is not the end of the sitting yet: the guide opens it again by itself, and a person runs
   * `manina iphone pair` again; within REOPEN_MS that is the same pairing, said once when it ends.
   */
  private sitting = { windows: 0, bluetoothSeen: false, contacted: false, mirrored: false, keyboard: false, first: false }
  /**
   * The window ran out at this time, with what was missing then: the sitting ends REOPEN_MS later unless reopened
   * (LATE_MIRROR_MS when only mirroring was missing).
   */
  private ranOut?: { at: number; lacking: Missing }
  private facts: ToldFacts = {}
  private timer?: ReturnType<typeof setInterval>
  private stopped = false
  private startedAt: number

  /**
   * `lastInput`: when input was last sent to the phone, to tell whether it was idle when a link dropped. `windowSaw`: what
   * the pairing window saw (an AirPlay sender, a Bluetooth central), said when the pairing ends; with `firewall`, what
   * the server itself found of the firewall in front of the receiver, said when `manina iphone pair` told nothing (a
   * pairing opened from the page or by an agent).
   */
  constructor(private status: () => IPhoneStatus, private now: () => number = Date.now, private lastInput: () => number | undefined = () => undefined, private windowSaw: () => PairingSeen & { firewall?: ToldFacts["firewall"] } = () => ({ contacted: false, bluetoothSeen: false })) {
    this.startedAt = now()
  }

  /** What `manina iphone pair` found on its computer, said when this pairing ends. */
  told(facts: ToldFacts): void {
    if (this.pairing !== undefined) this.facts = { ...this.facts, ...facts }
  }

  start(): void {
    this.timer ??= setInterval(() => this.check(), 1000)
    this.timer.unref?.()
  }

  /**
   * Stopped with the server: each link still up has lasted until now, and is said to have ended so (that it
   * goes down then is the server's doing, not lost). One that was down a moment then is said lost when it dropped.
   */
  stop(): void {
    clearInterval(this.timer)
    this.timer = undefined
    if (this.stopped) return
    this.stopped = true
    // A pairing the server's stop cut short says so, and what it still lacked: else it began and never ended.
    if (this.ranOut) this.endPairing("timed_out", this.ranOut.lacking)
    else if (this.pairing !== undefined) this.endPairing("stopped", missing(this.status()))
    for (const link of ["mirroring", "bluetooth"] as const) {
      if (this.up[link] === undefined) continue
      if (this.down[link]) this.gone(link)
      else this.ended(link, this.now(), { ended: "server_stopped" })
    }
  }

  /** Pairing was opened. Opened again while it is open, it is the same pairing: one start, one end, timed from the first. */
  paired(): void {
    if (this.pairing !== undefined) {
      // Opened again after it ran out: the same sitting goes on.
      if (this.ranOut) this.sitting.windows++
      this.ranOut = undefined
      return
    }
    this.pairing = this.now()
    this.facts = {}
    this.sitting = { windows: 1, bluetoothSeen: false, contacted: false, mirrored: false, keyboard: false, first: !this.status().paired }
    stat("pairing_started", {})
  }

  forgotten(): void {
    this.endPairing("forgotten", this.ranOut?.lacking ?? missing(this.status()))
  }

  /** Stops following without a word of the links: the phone is no longer one of this computer's (forgotten). */
  drop(): void {
    clearInterval(this.timer)
    this.timer = undefined
    this.stopped = true
  }

  /**
   * Whether a link that is down now may be back in a moment: it was up when last looked at, or dropped less than
   * GONE_MS ago; or it is Bluetooth, not up yet since the phone was held FIRST_LINK_MS ago (the phone links by
   * itself once the helper starts). A command then waits for it (LINK_BACK_MS) before it fails.
   */
  mayComeBack(link: Link): boolean {
    return this.up[link] !== undefined || (link === "bluetooth" && !this.seen.bluetooth && this.now() - this.startedAt < FIRST_LINK_MS)
  }

  private endPairing(result: "succeeded" | "timed_out" | "forgotten" | "stopped", lacking: Missing, afterWindow?: number) {
    if (this.pairing === undefined) return
    const yes = (on: boolean) => (on ? "yes" : "no") as "yes" | "no"
    this.saw()
    const { windows, bluetoothSeen, contacted, mirrored, first } = this.sitting
    const why =
      lacking === "not_mirroring" ? { announced: this.facts.announced ?? "unknown", firewall: this.facts.firewall ?? this.windowSaw().firewall ?? "unknown" }
      : lacking === "bluetooth_error" ? { radio: radioState(this.status().bluetooth) }
      : lacking === "bluetooth_not_connected" ? { link: linkState(this.status().stage ?? "", this.sitting) }
      : {}
    // What the sitting saw is said whatever was missing: a first pairing mirrors before it pairs, so a phone that never
    // mirrored also ends `not_paired`, and only `mirrored` and `contacted` tell the two apart.
    const ended = (this.ranOut?.at ?? this.now()) - this.pairing
    stat("pairing_ended", { result, missing: lacking, took: span(ended), ...why, contacted: yes(contacted), bluetooth_seen: yes(bluetoothSeen), mirrored: yes(mirrored), first, windows, qr: this.facts.qr ?? "not_shown", ...(afterWindow !== undefined ? { after_window: span(afterWindow) } : {}) })
    this.pairing = undefined
    this.ranOut = undefined
  }

  /** What the open window saw, added to the sitting's. */
  private saw() {
    if (this.pairing === undefined || this.ranOut) return
    const seen = this.windowSaw()
    this.sitting.bluetoothSeen ||= seen.bluetoothSeen
    this.sitting.contacted ||= seen.contacted
    this.sitting.mirrored ||= this.status().mirroring
    this.sitting.keyboard ||= this.status().keyboard
  }

  /** Manina began or ended a try to choose the receiver again. */
  recovering(on: boolean): void {
    this.remirroring = on
  }

  /**
   * A link back after it went down at `at`: said in the log, and in the usage stats unless Manina brought it back or it
   * is Bluetooth back from a short drop (an idle phone's Bluetooth sleeps and links again often: those are `drops`).
   */
  private back(link: Link, at: number, name: string, short: boolean) {
    const seconds = Math.round((this.now() - at) / 1000)
    if (link === "bluetooth") this.reconnects++
    logLine(`iphone:${name}: ${link} back after ${seconds} s${link === "bluetooth" ? ` (reconnect ${this.reconnects})` : ""}`)
    if ((link === "mirroring" && this.remirroring) || (link === "bluetooth" && short)) return
    stat("iphone_recovered", { link, way: "itself", result: "succeeded", failed_step: "none", seconds, attempt: 0, reconnects: this.reconnects })
  }

  private ended(link: Link, at: number, how: { ended: "lost" | "server_stopped"; reason?: Missing; idle?: boolean }) {
    stat("iphone_disconnected", { link, lasted: span(at - this.up[link]!), drops: this.drops[link], ...how })
    this.up[link] = undefined
    this.down[link] = undefined
    this.drops[link] = 0
  }

  /** A link down GONE_MS: it ended when it dropped. */
  private gone(link: Link) {
    const { at, reason, idle } = this.down[link]!
    this.ended(link, at, { ended: "lost", reason, idle })
    this.lost[link] = at
  }

  check(): void {
    if (this.stopped) return
    const s = this.status()
    const now = this.now()
    for (const [link, on] of [["mirroring", s.mirroring], ["bluetooth", linked(s)]] as const) {
      const since = this.up[link]
      if (on && since === undefined) {
        this.up[link] = now
        stat("iphone_connected", { link, first_since_start: !this.seen[link], while_pairing: this.pairing !== undefined })
        this.seen[link] = true
        const lost = this.lost[link]
        this.lost[link] = undefined
        if (lost !== undefined) this.back(link, lost, s.name, false)
      } else if (on && this.down[link]) {
        // Back within GONE_MS: the same connection going on.
        this.back(link, this.down[link]!.at, s.name, true)
        this.down[link] = undefined
        this.drops[link]++
      } else if (!on && since !== undefined) {
        const down = this.down[link]
        if (!down) {
          const input = this.lastInput()
          this.down[link] = { at: now, reason: missing(s), idle: input === undefined || now - input >= IDLE_MS }
          logLine(`iphone:${s.name}: ${link} dropped (${this.down[link]!.reason}${this.down[link]!.idle ? ", idle" : ""})`)
        } else if (now - down.at >= GONE_MS) this.gone(link)
      }
    }
    if (s.paired && s.keyboard && s.mirroring) {
      const after = this.ranOut && now - this.ranOut.at
      this.ranOut = undefined
      this.endPairing("succeeded", "none", after)
    } else if (this.ranOut) {
      const wait = this.ranOut.lacking === "not_mirroring" ? LATE_MIRROR_MS : REOPEN_MS
      if (now - this.ranOut.at >= wait) this.endPairing("timed_out", this.ranOut.lacking)
    } else if (this.pairing !== undefined && s.pairingSeconds === 0) {
      this.saw()
      this.ranOut = { at: now, lacking: missing(s) }
    } else this.saw()
  }
}

/**
 * How an iPhone finds apps' icons and back arrows: by whichever provider looks at the screen; the model is asked
 * exactly as before. The lookup belongs to the run that holds the phone when it starts, and is counted for that run
 * when the model is asked, if it still holds the phone then; otherwise for none.
 */
export function locator(phone: Device, resolveBrain: () => Brain | Promise<Brain>): Locator {
  return async (frame, text) => {
    const meter = meterOf(phone)
    const shot = await makeShot(frame)
    const actor = (await resolveBrain()).actor
    if (meter && meterOf(phone) === meter) meter.call()
    const hit = await actor.locate({ shot, text })
    if (!hit.on_screen || hit.present_prob < 0.5) return undefined
    return [Math.round((hit.point.x / shot.width) * 1000), Math.round((hit.point.y / shot.height) * 1000)]
  }
}

/**
 * The phones this server reaches: Android phones over adb, and the iPhones it holds where this computer can host
 * them. Each iPhone has its own receiver and is held on its own (`Device.id`); they share one Bluetooth radio.
 */
export class Phones {
  /** The iPhones held, by name, each with what follows it for the usage stats. */
  private held = new Map<string, { phone: IPhone; watch: IPhoneWatch }>()
  /** Whether the pairing prompt can be clicked here, and when that was looked at. */
  private click?: { at: number; may: Promise<boolean | undefined> }
  /**
   * Whether the firewall lets the iPhone's screen in to the receiver, once looked at (a Mac's may block all incoming
   * connections, which is not changed for the person); the look going on; and when a Mac's was looked at last.
   */
  private firewall?: ReceiverFirewall | "block_all"
  private firewallLook?: Promise<void>
  private firewallAt = 0

  constructor(private resolveBrain: () => Brain | Promise<Brain>) {}

  /**
   * Set by whoever does the runs: how a check an iPhone makes by itself (while it pairs) takes the phone, as any
   * use of it does, so that it waits for nothing and moves no pointer under a task or a command.
   */
  holdFor?: (device: Pick<Device, "id" | "verify">) => Promise<Disposable>

  /** Set by whoever does the runs: whether a run or a command holds the phone `id` now. */
  holding?: (id: string) => boolean

  /**
   * The name of the iPhone meant: `name` when given (one of this Mac's, or the first when there is none yet), else
   * the only paired one (the first when none has paired). Between several, none is guessed. A name that has not
   * paired (one being paired, or left over) is never among those counted.
   */
  named(name?: string): string {
    const known = iphoneNames()
    const paired = pairedIphones()
    if (name !== undefined) {
      if (known.includes(name) || (!known.length && name === MAIN_IPHONE)) return name
      const listed = paired.length ? `${THIS_COMPUTER}'s iPhones: ${paired.map((n) => "iphone:" + n).join(", ")}` : `no iPhone has paired with ${THIS_COMPUTER}`
      throw coded(new InputError(`unknown phone "iphone:${name}" (${listed})`), "no_phone", "phones.pick")
    }
    if (paired.length > 1) throw new SeveralError(paired.map((n) => "iphone:" + n))
    return paired[0] ?? known[0] ?? MAIN_IPHONE
  }

  /** The iPhone `name` means (see `named`), started when first wanted: its receiver and the Bluetooth radio stay up with the server. */
  iphone(name?: string): IPhone {
    return this.hold(this.named(name))
  }

  private hold(name: string): IPhone {
    const held = this.held.get(name)
    if (held) return held.phone
    const phone = new IPhone(name)
    // Apps' icons and back arrows are found by whichever provider looks at the screen.
    phone.locate = locator(phone, () => this.resolveBrain())
    phone.exclusive = async (verify) => {
      if (!this.holdFor) return verify()
      using _ = await this.holdFor({ id: phone.id, verify })
    }
    phone.gone = () => void this.release(name, phone)
    // Looked at every second, whether a client is open or not (an agent's run, or the iPhone mirrored right after the
    // server started): a phone connected over Bluetooth and not mirroring is about to be, so the firewall is seen to.
    const watched = () => {
      const status = phone.status()
      if (status.keyboard && !status.mirroring) this.allowReceiver()
      // Mirroring with its keyboard and held by nothing: the pointer is checked now, so the first command need not wait for it.
      if (status.keyboard && status.mirroring && !this.holding?.(phone.id)) phone.checkAhead()
      return status
    }
    const watch = new IPhoneWatch(watched, Date.now, () => phone.lastInput, () => ({ ...phone.pairingSeen(), firewall: this.firewallSeen() }))
    watch.start()
    this.held.set(name, { phone, watch })
    return phone
  }

  /** An iPhone that is no longer one of this computer's: its receiver stops, and it is made afresh if it pairs again. */
  private async release(name: string, phone: IPhone): Promise<void> {
    const held = this.held.get(name)
    if (held?.phone !== phone) return
    this.held.delete(name)
    this.remirrors.delete(name)
    held.watch.drop()
    await phone.stop()
  }

  /** Whether an iPhone held here has its pairing window open now. */
  private pairing(name: string): boolean {
    return (this.held.get(name)?.phone.status().pairingSeconds ?? 0) > 0
  }

  /** The iPhones to show: the paired ones and any pairing now, in the order they were added. */
  private shown(): string[] {
    const paired = pairedIphones()
    return iphoneNames().filter((n) => paired.includes(n) || this.pairing(n))
  }

  /**
   * Several iPhones and a command for one of them that names none: it is refused with each one's command and what
   * each is doing now, so the one in hand can be told from the rest (on our test Mac, "main, thirteen" alone did not
   * say which was the iPhone on the desk).
   */
  private whichOne(command: "pair" | "forget"): never {
    const names = pairedIphones()
    const what = (name: string) => {
      const s = this.held.get(name)?.phone.status()
      if (!s) return "not started yet"
      const model = s.model ? ` (${s.model})` : ""
      return `${s.keyboard ? "connected over Bluetooth" : "not connected"}${s.mirroring ? `, mirroring${model}` : model}`
    }
    const each = names.map((name) => `\`manina iphone ${command} ${name}\` (${what(name)})`).join(", ")
    const also = command === "pair" ? `; another iPhone gets a new name, \`manina iphone pair NEWNAME\`` : ""
    throw coded(new InputError(`${THIS_COMPUTER} has ${names.length} iPhones, so say which to ${command}: ${each}${also}. \`manina iphone status\` shows each`), "several_phones", "phones.pick")
  }

  /** The iPhone `pair` with `name` is for: that name, else the only paired one (the first, when none has). */
  pairTarget(name?: string): string {
    const paired = pairedIphones()
    if (name === undefined && paired.length > 1) this.whichOne("pair")
    return name ?? paired[0] ?? iphoneNames()[0] ?? MAIN_IPHONE
  }

  /** Resolve without starting a receiver or holding the phone while someone reads the prompt. */
  prepareForget(name?: string) {
    const chosen = this.forgetTarget(name)
    return { name: chosen, verify: IPhone.beforeForget(chosen) }
  }

  /** The iPhone `forget` with `name` is for: that one, else the only paired one. */
  forgetTarget(name?: string): string {
    if (name === undefined && pairedIphones().length > 1) this.whichOne("forget")
    return this.named(name)
  }

  /**
   * Let an iPhone pair for a few minutes: `name`, a new one or one to pair again; with none, the only paired one
   * (the first, when none has). One window at a time. A new phone past RECOMMENDED_IPHONES pairs too, and its
   * `advice` says so.
   */
  pair(name?: string): Pairing {
    const paired = pairedIphones()
    const chosen = this.pairTarget(name)
    const count = paired.includes(chosen) ? paired.length : paired.length + 1
    const advice =
      count > RECOMMENDED_IPHONES
        ? `iphone:${chosen} is iPhone number ${count} on ${THIS_COMPUTER}: up to ${RECOMMENDED_IPHONES} on one computer is what is recommended. Pairing it anyway.`
        : undefined
    for (const [other, { phone }] of this.held) {
      if (other !== chosen && phone.status().pairingSeconds > 0) {
        throw coded(new InputError(`iphone:${other} is pairing now: pair another iPhone once that is done (30 minutes at most)`), "busy", "phones.pick")
      }
    }
    const known = iphoneNames()
    if (!known.includes(chosen)) {
      const taken = iphoneNameTaken(chosen)
      if (taken) throw coded(new InputError(taken), "input_invalid", "phones.pick")
    }
    // No iPhone paired yet, and a name for it: the first phone (its identity, and its receiver "Manina") gets that
    // name, so that it is not left behind as an unpaired "main" beside it.
    // The devices forgotten under the old name stay under it: the phone forgotten there is not taken as the new one.
    if (name !== undefined && !paired.length && !known.includes(name) && known.length === 1) this.renameHeld(known[0]!, name, true)
    const phone = this.hold(chosen)
    phone.pair()
    this.allowReceiver(true)
    this.held.get(chosen)?.watch.paired()
    return { ...phone.status(), ...(advice ? { advice } : {}) }
  }

  /**
   * `manina iphone pair` still waits for the iPhone `name`: its window stays open a little longer (`holdPairing`), and
   * what the command found on its computer goes with the pairing's end in the usage stats.
   */
  holdPairing(name: string, facts: ToldFacts): void {
    const held = this.held.get(name)
    if (!held || !this.pairing(name)) return
    held.phone.holdPairing()
    held.watch.told(facts)
  }

  /**
   * Another Manina running on this computer that holds what an iPhone pairs and mirrors with (`holdingIphone`): its
   * Bluetooth radio, video helper or AirPlay receiver, each with the server that started it. A server holding none
   * (a simulator's or an Android phone's) is not counted. A receiver of one of this computer's own phones left alone
   * (its server gone) is not counted either: it is ended when that phone's receiver starts.
   */
  async othersRunning(): Promise<OtherManina[]> {
    const ours = new Set(iphoneNames().map((n) => loadIphone(n).identity.toLowerCase()))
    return holdingIphone(await runningManinas()).filter((o) => !(o.what === "receiver" && o.identity && ours.has(o.identity)))
  }

  /**
   * `pair`, after letting an iPhone that was turned away for its pointer in again: it is forgotten, and the
   * Bluetooth helper starts again without refusing its device (it was told to, and only a new helper forgets that).
   */
  async openPairing(name: string): Promise<Pairing> {
    // Another Manina's radio holds the Bluetooth name: pairing would wait 15 minutes for nothing.
    // Listed without holding the event loop; the receiver that starts below uses the same listing.
    const others = await this.othersRunning()
    if (others.length) throw new NotReadyError("busy", describeOthers(others, THIS_COMPUTER))
    const before = this.held.get(name)?.phone.status()
    if (!before || !turnedAway(before)) return this.pair(name)
    this.forget(name)
    await restartRadio()
    return { ...this.pair(name), again: true }
  }

  /**
   * Call the iPhone `from` (with none, the only one) `to` from now on: refused for a name that cannot be given or is
   * taken. Whoever calls it holds the phone (no run or command on it meanwhile). Its receiver keeps its name.
   */
  rename(from: string | undefined, to: string): IPhoneStatus {
    const old = this.named(from)
    const name = iphoneName(to)
    if (name !== old) {
      const taken = iphoneNameTaken(name, old)
      if (taken) throw coded(new InputError(taken), "input_invalid", "phones.pick")
    }
    return this.renameHeld(old, name).status()
  }

  /** The iPhone held as `from` is held as `to` from now on, its usage stats following it. */
  private renameHeld(from: string, to: string, keepFormer = false): IPhone {
    const phone = this.hold(from)
    phone.rename(to, keepFormer)
    const held = this.held.get(from)
    if (held) {
      this.held.delete(from)
      this.remirrors.delete(from)
      this.held.set(to, held)
      phone.gone = () => void this.release(to, phone)
    }
    return phone
  }

  /** Forget an iPhone: it is not let in until it pairs again. With several, the one named. */
  forget(name?: string, verify?: (held?: IPhone) => void): IPhoneStatus {
    const chosen = this.forgetTarget(name)
    verify?.()
    const phone = this.hold(chosen)
    verify?.(phone)
    this.held.get(chosen)?.watch.forgotten()
    phone.forget()
    return phone.status()
  }

  /** Set an iPhone's pointer travel by hand, or with null drop that and the measured one (it is measured again). */
  pointer(name: string | undefined, travel: [number, number, number] | null): IPhoneStatus {
    const phone = this.iphone(name)
    phone.setPointer(travel ?? undefined)
    return phone.status()
  }

  /** The status of every iPhone of this Mac's (the first, when none has paired): each is held from then on. */
  statuses(): IPhoneStatus[] {
    const shown = this.shown()
    return (shown.length ? shown : [this.named()]).map((name) => this.hold(name).status())
  }

  /**
   * The picture of an iPhone's screen now, for a client that only shows it; nothing unless this server already
   * holds that iPhone and it is mirroring. Looking never starts one: no Bluetooth, no receiver.
   */
  async screen(name?: string): Promise<Uint8Array | undefined> {
    // Several iPhones and none named, or a name that is none of them: refused as such (409, 422), not "no picture".
    return this.held.get(this.named(name))?.phone.mirroredFrame()
  }

  /** Whether an iPhone held now is mirroring. It holds none to find out. */
  mirroring(): boolean {
    return [...this.held.values()].some((held) => held.phone.status().mirroring)
  }

  /**
   * Windows: a PC whose firewall has no rule for the receiver never gets the iPhone's screen (it stays on
   * "Connecting…"). install.ps1 and `manina update` make the rule; an npm install, a new version's receiver, or an
   * administrator prompt turned down leaves none. It is looked at once, and when missing Windows is asked for an
   * administrator to make it; `again` (a pairing opened) asks again after a no.
   *
   * A Mac with its firewall on: a receiver in its list as blocked (macOS's own prompt answered Deny) gets no screen
   * either, and macOS is asked for an administrator's password to let it in, the same way. One not in the list is
   * let in on a real Mac (tried: it mirrored, and was then listed as Allow by itself): nothing is asked for it.
   * Blocking all incoming connections is the person's choice: it is said, looked at again every ten seconds.
   */
  private allowReceiver(again = false): void {
    if (this.firewallLook) return
    if (this.firewall === "allowed" || (this.firewall === "not_allowed" && !again)) return
    if (process.platform === "darwin") {
      if (!again && Date.now() - this.firewallAt < 10_000) return
      this.firewallAt = Date.now()
      const receivers = macReceivers()
      if (!receivers.length) return
      this.firewallLook = (async () => {
        const state = macFirewall(receivers)
        if (state === undefined) return
        if (state === "off" || state === "allowed") return void (this.firewall = "allowed")
        if (state === "block_all") return void (this.firewall = "block_all")
        if (state !== "blocked") return
        this.firewall = "asking"
        this.firewall = (await allowOnMacFirewall(receivers)) ? "allowed" : "not_allowed"
      })().finally(() => (this.firewallLook = undefined))
      return
    }
    if (process.platform !== "win32") return
    const receiver = receiverProgram()
    if (!receiver) return
    this.firewallLook = (async () => {
      const rule = await receiverRule(receiver)
      if (rule === undefined || rule === "allowed") return void (this.firewall = rule && "allowed")
      this.firewall = "asking"
      this.firewall = (await allowReceiverRule(receiver, VERSION)) ? "allowed" : "not_allowed"
    })().finally(() => (this.firewallLook = undefined))
  }

  /**
   * The firewall in front of the receiver as this server found it, for the usage stats: let in, blocking all, or not
   * let in (a PC with no rule made, a Mac whose list blocks the receiver); undefined when it was not looked at.
   */
  private firewallSeen(): ToldFacts["firewall"] {
    if (this.firewall === "allowed" || this.firewall === "block_all") return this.firewall
    if (this.firewall === undefined) return undefined
    return process.platform === "win32" ? "no_rule" : "blocked"
  }

  /**
   * Hold the paired iPhones from the start: they reconnect by themselves. With none paired, nothing is held: the
   * Bluetooth radio starts only for an iPhone (`hold`), so a server for simulators or Android phones never takes it.
   * Another Manina's radio up already keeps these from connecting: server.log says whose it is.
   */
  startPaired(): void {
    if (!hostsIphone()) return
    for (const name of pairedIphones()) {
      try {
        this.hold(name)
      } catch (error) {
        console.error(`iphone:${name}: ` + (error as Error).message)
      }
    }
    void this.othersRunning().then((others) => {
      const radios = others.filter((o) => o.what === "radio")
      if (radios.length) console.error(`${logTime()} manina: ` + describeOthers(radios, THIS_COMPUTER))
    })
  }

  /**
   * What this Mac has for its iPhones: its name under Bluetooth, and whether the pairing prompt can be clicked,
   * looked at only while an iPhone could pair (none has, or a window is open), and at most every few seconds.
   */
  private async mac(statuses: IPhoneStatus[]): Promise<MacState> {
    const app = startedFrom()
    if (process.platform === "win32") {
      const firewall = this.firewall === "block_all" ? undefined : this.firewall
      return { app, windows: { name: BLUETOOTH_NAME, ...(firewall ? { firewall } : {}) } }
    }
    // An iPhone that reached the Mac before may show its computer name instead of the advertised name.
    const computer = macName()
    const host = iphoneHost()
    // Kept off the local network: the app to allow under Local Network is named by where it is.
    const appPath = statuses.some((s) => s.localNetwork === "denied") ? host?.appPath?.() : undefined
    const named = { app, ...(computer ? { bluetoothName: computer } : {}), ...(this.firewall ? { firewall: this.firewall } : {}), ...(appPath ? { appPath } : {}) }
    if (!host?.mayClick || !(statuses.length === 0 || statuses.some((s) => !s.paired || s.pairingSeconds > 0))) return named
    const now = Date.now()
    if (!this.click || now - this.click.at > CLICK_MS) this.click = { at: now, may: host.mayClick() }
    const accessibility = await this.click.may
    const clickPath = accessibility === false ? host.appPath?.() : undefined
    return accessibility === undefined ? named : { ...named, accessibility, ...(clickPath ? { appPath: clickPath } : {}) }
  }

  /** Open a pane of this Mac's System Settings. */
  openSettings(pane: SettingsPane): void {
    const host = iphoneHost()
    if (!host?.openSettings) throw coded(new InputError("this computer has no such settings"), "input_invalid", "server")
    host.openSettings(pane)
  }

  async list(): Promise<DeviceList> {
    const { list } = await this.listed()
    const names = this.namesHere(list.devices)
    if (names.length > 1) list.defaultPhone = defaultPhone(names)
    return list
  }

  /**
   * `list`, and why no Android phone can be used when it is adb's or the phone's to say, for the usage stats: adb
   * missing, its server not started, another adb in the way, the computer not allowed, the phone offline.
   */
  private async listed(): Promise<{ list: DeviceList; android?: FailureCode }> {
    const problems: string[] = []
    let failed: unknown
    const devices = await androidDevices().catch((error) => {
      problems.push("android: " + (error as Error).message)
      failed = error
      return [] as DeviceInfo[]
    })
    const android = androidKept(devices, failed)
    // Listed all the same, but another adb keeps stopping this one's server: the phone's link drops each time.
    if (otherAdbLately() && !problems.some((p) => p.includes(ADB_TWO_VERSIONS))) problems.push("android: " + ADB_TWO_VERSIONS)
    devices.push(...(await simulators()))
    const simctl = simulatorProblem()
    if (simctl) problems.push("simulator: " + simctl)
    if (iphoneHost()) {
      // Each by what --phone takes for it: "iphone" for the one that means, "iphone:NAME" for the others.
      // Between several paired, none is "iphone" (`named` guesses none).
      const only = pairedIphones().length > 1 ? undefined : this.named()
      const shown = this.shown()
      // None paired: the one being looked at already (`manina iphone status`), as before.
      if (!shown.length && only && this.held.has(only)) shown.push(only)
      const statuses: IPhoneStatus[] = []
      for (const name of shown) {
        const id = name === only ? "iphone" : `iphone:${name}`
        try {
          const status = this.hold(name).status()
          const state = !status.keyboard ? "not connected" : !status.mirroring ? "not mirroring" : "device"
          devices.push({ id, phone: `iphone:${name}`, platform: "iphone", name: status.model || undefined, state, iphone: status })
          statuses.push(status)
        } catch (error) {
          problems.push(`${id}: ` + (error as Error).message)
        }
      }
      // One of them not connected while another Manina's radio holds the Bluetooth name: said, with whose it is.
      if (statuses.some((s) => !s.keyboard)) {
        const radios = (await this.othersRunning()).filter((o) => o.what === "radio")
        if (radios.length) problems.push("iphone: " + describeOthers(radios, THIS_COMPUTER).split("\n").join(" "))
      }
      return { list: { devices, problems, mac: await this.mac(statuses) }, android }
    }
    return { list: { devices, problems }, android }
  }

  /**
   * For `--phone iphone:any`: this Mac's paired iPhones in the order they were added, each by the --phone value
   * `manina devices` lists it under; with `device` when it is connected and mirroring, else `why` not. Which of
   * them is free is the caller's to say (Runs.start holds the one it takes in the same step).
   */
  anyIphones(): { phone: string; device?: Device; why?: string }[] {
    const paired = iphoneHost() ? pairedIphones() : []
    if (!paired.length) throw new NotReadyError("not_paired", notPaired())
    return paired.map((name) => {
      const phone = paired.length === 1 ? "iphone" : `iphone:${name}`
      try {
        const device = this.hold(name)
        const status = device.status()
        if (status.bluetooth === HELPER_OUTDATED) return { phone, why: HELPER_OUTDATED }
        if (!linked(status)) return { phone, why: "not connected over Bluetooth" }
        if (status.otherPicture) return { phone, why: `showing the picture of iphone:${status.otherPicture}` }
        if (!status.mirroring) return { phone, why: "not mirroring" }
        return { phone, device }
      } catch (error) {
        return { phone, why: (error as Error).message }
      }
    })
  }

  /**
   * Pick the phone: "android[:SERIAL]", "iphone[:NAME]", "simulator[:UDID]", or "" for the default phone. "auto" (the interface's choice, a scheduled
   * intent for any phone) takes the Android phone, else the paired iPhone, else the only booted iOS Simulator.
   */
  async pick(spec = ""): Promise<Device> {
    if (spec === "") {
      const { names } = await this.phonesHere()
      spec = defaultPhone(names) ?? ""
      if (!spec && names.length > 1) throw new SeveralError(names)
    }
    if (spec === "auto") spec = ""
    oneMeant(spec)
    const [kind, id] = phoneSpec(spec)
    if (kind === "android") return openAndroid(id)
    if (kind === "iphone") return this.ready(id ? iphoneName(id) : undefined)
    if (kind === "simulator") return openSimulator(id)
    if (kind !== "") throw coded(new Error(`unknown phone "${spec}": use android[:SERIAL], iphone[:NAME] or simulator[:UDID]`), "no_phone", "phones.pick")
    let noAdb = false
    const android = await androidDevices().catch((error: unknown) => ((noAdb = codeOf(error)?.code === "adb_not_found"), [] as DeviceInfo[]))
    if (android.some((phone) => phone.state === "device")) return openAndroid("")
    if (!hostsIphone() && (await simulators()).length) return openSimulator("")
    // A Mac or PC with no iPhone paired yet and no Android phone plugged in: an iPhone user is not sent to set up adb.
    if (!hostsIphone() && iphoneHost() !== undefined && !android.length) {
      throw new NotReadyError("not_paired", `no phone: pair an iPhone with \`manina iphone pair\`, or ${noAdb ? "for an Android phone run `manina android setup` (adb is not installed here), then plug it in with USB debugging on" : "plug in an Android phone with USB debugging on"}`)
    }
    if (!hostsIphone()) return openAndroid("")
    return this.ready()
  }

  /**
   * The phones here by their --phone values (an Android phone only when it can be used), and what kept one out. A
   * paired iPhone away from this computer (no Bluetooth) is not counted beside a phone that can be used: else an
   * Android phone plugged in would be refused as one of several. Alone, it is the one meant, and says what it needs.
   * One whose link dropped a moment ago (it locked) counts: a command waits for it (`linksBack`).
   */
  private async phonesHere(): Promise<{ names: string[]; problems: string[]; android?: FailureCode }> {
    const { list: { devices, problems }, android } = await this.listed()
    return { names: this.namesHere(devices), problems, android }
  }

  private namesHere(devices: DeviceInfo[]): string[] {
    const here = devices.filter((d) => d.platform !== "android" || d.state === "device")
    const away = (d: DeviceInfo) => d.platform === "iphone" && d.state === "not connected" && !this.held.get(d.phone?.slice("iphone:".length) ?? "")?.watch.mayComeBack("bluetooth")
    const usable = here.filter((d) => !away(d))
    return (usable.length ? usable : here).map((d) => (d.platform === "iphone" ? d.id : `${d.platform}:${d.id}`))
  }

  /**
   * The phone to act on by hand, with its --phone value. With none named it is the only phone there is: between
   * several, none is guessed. The client chooses every action.
   */
  async one(spec?: string): Promise<{ phone: string; device: DirectDevice }> {
    if (spec !== undefined) oneMeant(spec)
    let chosen = spec
    if (chosen === undefined) {
      const { names, problems, android } = await this.phonesHere()
      if (names.length > 1) throw new SeveralError(names)
      // No phone: counted as what kept the Android phone out when adb or the phone said so (adb missing, not allowed…).
      if (!names.length) throw coded(new InputError(["no phone available: see `manina devices` and connect a phone", ...problems].join("; ")), android ?? "no_phone", "phones.pick")
      chosen = names[0]!
    }
    const [kind, id] = phoneSpec(chosen)
    if (kind === "iphone") {
      const name = this.named(id ? iphoneName(id) : undefined)
      if (!this.held.has(name) && !(iphoneHost() && pairedIphones().includes(name))) throw new NotReadyError("not_paired", "no paired iPhone: see `manina devices`")
      return { phone: chosen, device: (await this.ready(name)).unaided() }
    }
    if (kind !== "android" && kind !== "simulator") throw coded(new InputError(`unknown phone "${chosen}": use android[:SERIAL], iphone[:NAME] or simulator[:UDID]`), "no_phone", "phones.pick")
    const device = await this.pick(chosen)
    return { phone: device.id.replace(/^(android|simulator)-/, `${kind}:`), device }
  }

  /**
   * A link that dropped a moment ago (the phone slept, or Bluetooth paused) is waited for, LINK_BACK_MS (8 s) at most,
   * before a command fails with it: the status when it is back, or when the wait ends.
   */
  private async linksBack(name: string, phone: IPhone): Promise<IPhoneStatus> {
    let status = phone.status()
    const watch = this.held.get(name)?.watch
    // Right after the helper starts, the radio is still "starting" for a moment: the phone links once it is on.
    const radio = (s: IPhoneStatus) => s.bluetooth === "powered on" || (s.bluetooth === "starting" && Boolean(watch?.mayComeBack("bluetooth")))
    const waiting = (s: IPhoneStatus) => s.paired && radio(s) &&
      ((!linked(s) && watch?.mayComeBack("bluetooth")) || (!s.mirroring && watch?.mayComeBack("mirroring")))
    for (const until = Date.now() + this.linkBackMs; waiting(status) && Date.now() < until; status = phone.status()) await Bun.sleep(250)
    return status
  }

  /** How long a command waits for a link that just dropped: LINK_BACK_MS, shorter in tests. */
  linkBackMs = LINK_BACK_MS

  /** When a command last found each iPhone, by name, not connected over Bluetooth, and how many did so in a row. */
  private notConnected = new Map<string, { at: number; times: number }>()

  /** How long a command waits for Bluetooth after `times` commands in a row found it not connected, in ms. */
  private backoff(times: number): number {
    return this.linkBackMs * Math.min(ASKED_AGAIN_MAX_TIMES, 2 ** (times - 1))
  }

  /** The last failures in a row, when the last was within ASKED_AGAIN_MS. */
  private lastNotConnected(name: string): { at: number; times: number } | undefined {
    const last = this.notConnected.get(name)
    return last && Date.now() - last.at < ASKED_AGAIN_MS ? last : undefined
  }

  /**
   * Bluetooth not connected, asked again soon after the last command that found so: waited for (ASKED_AGAIN_MS),
   * whatever this computer's Bluetooth says. A script that asks again and again while it is off is slowed as much as
   * one that asks while the phone is away.
   */
  private async askedAgain(name: string, phone: IPhone, status: IPhoneStatus): Promise<IPhoneStatus> {
    const last = this.lastNotConnected(name)
    if (linked(status) || !status.paired || !last) return status
    for (const until = Date.now() + this.backoff(last.times); !linked(status) && Date.now() < until; status = phone.status()) await Bun.sleep(250)
    return status
  }

  private async ready(name?: string): Promise<IPhone> {
    const named = this.named(name)
    const phone = this.hold(named)
    phone.used()
    const status = await this.askedAgain(named, phone, await this.linksBack(named, phone))
    const times = (this.lastNotConnected(named)?.times ?? 0) + 1
    if (linked(status)) this.notConnected.delete(named)
    else this.notConnected.set(named, { at: Date.now(), times })
    const pair = status.name === firstIphone() ? "manina iphone pair" : `manina iphone pair ${status.name}`
    if (!status.paired) throw new NotReadyError("not_paired", notPaired(pair, status.mirroring))
    if (status.bluetooth === HELPER_OUTDATED) throw new NotReadyError("helper_missing", HELPER_OUTDATED)
    if (!linked(status)) {
      const wait = Math.round(this.backoff(times) / 1000)
      // This computer's Bluetooth is off or not allowed for Manina: no unlocking of the phone links it again.
      const off = radioBlocked(status)
      if (off) throw new NotReadyError(off.code, `${off.said}. Only the person can do this: ask them, then retry after ${wait} s (a call sooner waits up to ${wait} s)`, wait)
      const another = status.mirroring || status.stage.includes("not let in")
        ? `. Pairing an additional iPhone instead? Run \`manina iphone pair <name>\` and use \`--phone iphone:<name>\` so iphone:${status.name} stays paired`
        : ""
      throw new NotReadyError("bluetooth_not_connected", `the iPhone is not connected over Bluetooth (${status.stage}). Manina keeps reaching for it from ${THIS_COMPUTER}, and it links again once the person unlocks the iPhone near ${THIS_COMPUTER}. Do not poll: ask them, then retry after ${wait} s (a call sooner waits up to ${wait} s for the link), or check with \`manina iphone status\`${another}`, wait)
    }
    // The picture can return before the first command has closed Control Centre and released the phone.
    if (status.mirroring && !this.remirrors.get(named)?.going && (this.holding?.(phone.id) || !phone.pictureIdle?.())) this.remirrors.delete(named)
    // Not while it pairs (the person is choosing it), nor with another phone's picture here (that one has to choose its own).
    else if (!status.pairingSeconds && !status.otherPicture) {
      const back = await this.mirrorBack(named, phone)
      if (back) throw new NotReadyError("not_mirroring", `${notMirroring(status.receiver)}. ${back.said}`, back.wait)
    }
    if (!phone.status().mirroring) throw new NotReadyError("not_mirroring", notMirroring(status.receiver))
    phone.used()
    // Whether the keyboard reaches the phone that mirrors is checked once the phone is held (Runs.hold): the
    // check moves the pointer, which nothing else may do meanwhile.
    return phone
  }

  /** Manina's tries to choose each iPhone's receiver again, by name: failed in a row, when the last ended and where, and the one going on. */
  private remirrors = new Map<string, { times: number; at: number; step?: Exclude<Remirrored, { ok: true }>["step"]; going?: Promise<Remirrored> }>()

  /**
   * An iPhone connected over Bluetooth and not mirroring: its receiver chosen again on the phone by Manina
   * (`IPhone.mirrorBack`), holding the phone meanwhile. Commands that come while a try goes on wait for it; after a
   * failed one, the next waits its turn (`remirrorAfter`) and commands meanwhile are told what failed and when the
   * next try is. Undefined once it mirrors; else what to say and the seconds to the next try.
   */
  private async mirrorBack(name: string, phone: IPhone): Promise<{ said: string; wait: number } | undefined> {
    const watch = this.held.get(name)?.watch
    const state = this.remirrors.get(name) ?? { times: 0, at: 0 }
    this.remirrors.set(name, state)
    const left = state.at + remirrorAfter(state.times) - Date.now()
    const receiver = phone.status().receiver
    if (!state.going && state.times && left > 0 && state.step) return { said: remirrorSaid(state.step, receiver, Math.ceil(left / 1000)), wait: Math.ceil(left / 1000) }
    state.going ??= (async (): Promise<Remirrored> => {
      const started = Date.now()
      watch?.recovering(true)
      try {
        if (!this.holdFor) return await phone.mirrorBack()
        using _ = await this.holdFor({ id: phone.id })
        return await phone.mirrorBack()
      } catch (error) {
        const busy = codeOf(error)?.code === "busy"
        if (!busy) logLine(`iphone:${name}: choosing the receiver again failed: ${(error as Error).message}`)
        return { ok: false, step: busy ? "busy" : "error", ms: Date.now() - started }
      } finally {
        if (watch) {
          watch.check()
          watch.recovering(false)
        }
      }
    })().then((done) => {
      state.going = undefined
      const seconds = Math.round(done.ms / 1000)
      if (done.ok) {
        if (done.ms) logLine(`iphone:${name}: mirroring chosen again by Manina in ${(done.ms / 1000).toFixed(1)} s (try ${state.times + 1})`)
        if (done.ms) stat("iphone_recovered", { link: "mirroring", way: "manina", result: "succeeded", failed_step: "none", seconds, attempt: state.times + 1 })
        this.remirrors.delete(name)
        return done
      }
      // Another command holding the phone is no failed try: nothing was done on the phone.
      if (done.step === "busy") return done
      state.times++
      state.at = Date.now()
      state.step = done.step
      if (["not_chosen", "unverified"].includes(done.step)) phone.doubtWayBack()
      const wait = Math.ceil(remirrorAfter(state.times) / 1000)
      logLine(`iphone:${name}: mirroring not chosen again (${done.step}, try ${state.times}, ${seconds} s); next try in ${wait} s`)
      // A phone whose way back was never read is not a try that failed: said once, not every command.
      if (done.step !== "not_learned" || state.times === 1) stat("iphone_recovered", { link: "mirroring", way: "manina", result: "failed", failed_step: done.step, seconds, attempt: state.times })
      return done
    })
    const done = await state.going
    if (done.ok) return undefined
    const wait = done.step === "busy" ? 2 : Math.ceil(remirrorAfter(state.times) / 1000)
    return { said: remirrorSaid(done.step, receiver, wait), wait }
  }

  /** `keep`: the receivers of iPhones that mirror stay running for the next server (`IPhone.stop`). */
  async stop(keep = false): Promise<void> {
    for (const { watch } of this.held.values()) watch.stop()
    await Promise.all([...[...this.held.values()].map(({ phone }) => phone.stop(keep)), closeAndroid(), closeSimulators()])
  }
}
