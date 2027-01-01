// `manina iphone pair`: one block that is redrawn in place while the phone pairs and starts mirroring. It names
// exactly what to choose on the iPhone (the Bluetooth name, and the receiver as the network lists it now), what
// not to choose beside it, and counts down the pairing window. Piped, NO_COLOR or TERM=dumb: the same words
// without colour or cursor moves, the steps said once and each new status line once. Above the block, a QR code
// opens the same steps on the iPhone (pair-page.ts), served by this computer on its LAN address.
import { allDone, appName, macReconnect, connectSteps, currentStep, firstPairing, hintAfterMs, listedAs, windowsRow, macOwnRow, macPairingHelp, noKeyboardRadio, notAdvertised, ServerError, turnedAway, type ConnectStep, type Connection } from "@manina/client"
import { BLUETOOTH_NAME, iphoneHost, receiverProgram, receiverRuleCommand } from "@manina/core"
import type { DeviceList, IPhoneStatus, MacState, Pairing } from "@manina/contracts"
import { colors, paint, printable, type Output } from "./output.ts"
import { failedAs } from "./ran.ts"
import { factWords, MIRROR_CHECK_FIRST_MS, MIRROR_CHECK_MS, mirrorDiagnosis, mirrorFacts } from "./mirrorcheck.ts"
import { remoteEndpoint } from "@manina/server"
import { PairPage, pageState, qrLines } from "./pair-page.ts"
import { lanHost } from "./push.ts"

/** How the block is drawn: colours and bold on a terminal, plain when piped. */
export interface Style {
  name: (text: string) => string
  good: (text: string) => string
  turn: (text: string) => string
  bad: (text: string) => string
  dim: (text: string) => string
  bold: (text: string) => string
}

/**
 * A line as the terminal gets it: control characters taken out (a name from the network may carry them), except the
 * colour codes the style itself put in (ESC [ … m), which `printable` alone would cut to "[1m" shown as text.
 */
export const shown = (line: string): string =>
  line
    .split(/(\x1b\[[0-9;]*m)/)
    .map((part, i) => (i % 2 ? part : printable(part)))
    .join("")

export const styleFor = (on: boolean): Style => {
  const sgr = (open: string, close: string) => (text: string) => (on ? `\x1b[${open}m${text}\x1b[${close}m` : text)
  return {
    name: (text) => (on ? `\x1b[1;36m“${text}”\x1b[22;39m` : `“${text}”`),
    good: (text) => paint("good", text, on),
    turn: (text) => paint("turn", text, on),
    bad: (text) => paint("bad", text, on),
    dim: sgr("2", "22"),
    bold: sgr("1", "22"),
  }
}

/** What the block shows. */
export interface PairView {
  status: IPhoneStatus
  mac?: MacState
  /** This computer's other phones, by receiver: not the one to choose for this phone. */
  otherPhones?: { receiver: string; name: string; keyboard?: boolean }[]
  /** This computer's other phones that were connected before pairing began: not taken as this iPhone. */
  connectedBefore?: string[]
  /** Said under the block, once each: the next step after a long wait, what the phone reported. */
  notes?: string[]
  /** The command that opens the window again. */
  retry: string
  /** The pairing window counts down in the status line (a terminal: it is redrawn every second). */
  clock?: boolean
  /** This is a first pairing: its order of steps stays to the end, also once the phone is paired. */
  first?: boolean
  /** The iPhone opened the page this computer serves: it is on this computer's Wi-Fi. */
  reached?: boolean
  /** A new pairing in this window, still waiting for the keyboard subscription. */
  pairedAt?: number
}

const here = (mac?: MacState) => (mac?.windows ? "this PC" : "this Mac")

/** This computer's own AirPlay Receiver, as the network lists it: a Mac's; a PC has none. */
const ownAirPlay = (v: Pick<PairView, "status" | "mac">) => (v.mac?.windows ? undefined : v.status.computerReceiver)

/** The names an iPhone lists beside this phone's receiver that are not to be chosen, each once with why. */
export function notThese(v: Pick<PairView, "status" | "mac" | "otherPhones">): string[] {
  const s = v.status
  const own = ownAirPlay(v)
  const said = new Map<string, string>()
  for (const [name, why] of [
    ...(v.otherPhones ?? []).map((p) => [p.receiver, `iphone:${p.name}'s`]),
    ...(own ? [[own, `${here(v.mac)}'s own AirPlay`]] : []),
    ...(s.receiversAlike ?? []).map((name) => [name, "another computer running Manina"]),
  ] as [string, string][])
    if (name !== s.receiver && !said.has(name)) said.set(name, why)
  return [...said].map(([name, why]) => `“${name}” (${why})`)
}

/** The one next step when the phone is connected over Bluetooth and does not mirror. */
export function mirrorHint(v: Pick<PairView, "status" | "mac">, st: Style): string {
  const s = v.status
  const alike = s.receiversAlike?.length ? ` Another computer on this network also runs Manina (${s.receiversAlike.map((n) => `“${n}”`).join(", ")}): ${here(v.mac)} is ${st.name(s.receiver)}.` : ""
  const own = ownAirPlay(v) ? ` Mirroring to “${ownAirPlay(v)}” is ${here(v.mac)}'s own AirPlay: stop it and choose ${st.name(s.receiver)}.` : ""
  // On Windows the firewall may hold the receiver back: the installer's rule, or Windows' own prompt.
  const wall = v.mac?.windows && v.mac.windows.firewall !== "allowed" ? " and let the receiver through Windows Firewall (this command makes its rule as it starts: Yes on Windows' administrator prompt)" : ""
  if (s.mirroringLost === "no_picture") return `The iPhone started mirroring but no picture arrived. In Control Centre → Screen Mirroring, tap Stop Mirroring, then choose ${st.name(s.receiver)} again.`
  return `${s.keyboard ? "Bluetooth is connected, but the iPhone is not mirroring." : "The iPhone is not mirroring yet."} On the iPhone: Control Centre → Screen Mirroring → ${st.name(s.receiver)}. Not in the list? Put the iPhone on the same Wi-Fi as ${here(v.mac)}${wall}.${alike}${own}`
}

/**
 * An iPhone connected over Bluetooth as another of this computer's phones while this one waits to pair: most likely
 * the iPhone in hand, which keeps its pairing (one on a Mac's Apple Account cannot remove it, and comes back on it
 * by itself: on our test 13 Pro, also after the Mac removed it). It needs no new pairing, only its name.
 */
export const connectedAs = (other: string, name: string) =>
  `An iPhone is connected as iphone:${other}, paired with this computer before: if that is this iPhone, it needs no new pairing. Use it as iphone:${other} (\`manina iphone rename ${other} NAME\` calls it otherwise). To pair it as ${name} instead, run \`manina iphone forget ${other}\`, then \`manina iphone pair ${name}\` again: the pairing it has is taken back.`

/** The one next step when nothing has paired over Bluetooth for a while. */
export function pairHint(v: Pick<PairView, "mac" | "status">, st: Style): string {
  const not = v.mac?.windows ? `, not “PC”` : ` (or ${macOwnRow(v.mac)})`
  return `Nothing has paired over Bluetooth yet. On the iPhone, Settings → Bluetooth: tap ${st.name(listedAs(v.status, v.mac, BLUETOOTH_NAME))} and then Pair${not}. Not listed? Go back and open Settings → Bluetooth again, with the iPhone near ${here(v.mac)}: a page opened before Manina started may not list it (if it was added before under Accessibility → Touch → AssistiveTouch → Devices → Bluetooth Devices, forget it there first).${v.mac?.windows ? ` Tapping it fails at once (“Connection Unsuccessful”)? Go back, open Settings → Bluetooth again and tap it again: an old entry for ${here(v.mac)} no longer works.` : ""}`
}

/** Help for the step still waiting under the block. */
export function hintFor(v: PairView, st: Style): string | undefined {
  const now = currentStep(connectSteps(v.status, v.mac))
  if (!now) return undefined
  // Another of this computer's phones is connected while this one waits: most likely this iPhone, paired before.
  const holder = v.otherPhones?.find((p) => p.keyboard && !v.connectedBefore?.includes(p.name))
  if (holder && !v.status.paired && (now.key === "pair" || now.key === "mirroring")) return connectedAs(holder.name, v.status.name)
  if (now.key === "mirroring") return mirrorHint(v, st)
  if (now.key !== "pair") return now.stuck?.replace("/connect", `\`${v.retry}\``)
  return macPairingHelp(v.status, v.mac) ?? (!v.status.paired ? pairHint(v, st) : now.stuck)
}

/** What the phone itself reported that is worth a line (another phone took the receiver, an address was refused). */
const FIREWALL_ASKING = "Windows Firewall does not let the receiver in yet: Windows asks for an administrator once, to make its rule (Yes on its prompt)."
const FIREWALL_MADE = "The firewall rule for the receiver is made: the iPhone's screen can come in."

const MAC_FIREWALL_ASKING = "This Mac's firewall does not let the receiver in yet: macOS asks for your password once, to let it in."

/** What the server found of the firewall in front of the receiver, and did about it, as a note. */
export function firewallNote(mac?: MacState): string | undefined {
  if (mac && !mac.windows) {
    if (mac.firewall === "asking") return MAC_FIREWALL_ASKING
    if (mac.firewall === "not_allowed") return "This Mac's firewall was not changed, so the iPhone's screen cannot come in. Run `manina iphone pair` again and enter your password on the Mac's prompt."
    return undefined
  }
  const firewall = mac?.windows?.firewall
  if (firewall === "asking") return FIREWALL_ASKING
  if (firewall === "allowed") return FIREWALL_MADE
  if (firewall !== "not_allowed") return undefined
  const receiver = remoteEndpoint() ? undefined : receiverProgram()
  return `No firewall rule was made, so the iPhone's screen cannot come in. ${receiver ? `In PowerShell as administrator: ${receiverRuleCommand(receiver)}` : "Run `manina iphone pair` again and choose Yes on Windows' administrator prompt."}`
}

export const noteOf = (s: IPhoneStatus) => (/choose Screen Mirroring|not let in|the picture on|did not show/.test(s.stage) ? s.stage : undefined)

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`

/**
 * Why no iPhone could pair when the window closed with this computer's Bluetooth not usable (turned off, not allowed
 * for Manina, or not started): that, and what to do, in place of the hint to tap this computer on the iPhone.
 */
export function bluetoothBlocked(v: Pick<PairView, "status" | "mac" | "retry">): { code: "bluetooth_off" | "bluetooth_permission" | "bluetooth_error" | "bluetooth_unsupported" | "helper_missing"; said: string } | undefined {
  const bt = v.status.bluetooth
  if (v.status.paired && v.status.keyboard) return undefined
  if (bt === "powered on") {
    if (v.mac?.windows && !v.status.paired && v.status.advertising === false)
      return { code: "bluetooth_error", said: `The PC did not advertise its Bluetooth keyboard. Turn Bluetooth off and on in Quick Settings, close Windows Settings, then run \`${v.retry}\` again.` }
    return undefined
  }
  const step = connectSteps(v.status, v.mac)[0]!
  const mac = here(v.mac) === "this PC" ? "This PC" : "This Mac"
  // A phone paired before cannot connect either: the same setting is what keeps it away.
  const so = v.status.paired ? `so iphone:${v.status.name} cannot connect` : "so no iPhone could pair"
  if (bt === "powered off") return { code: "bluetooth_off", said: `${mac}'s Bluetooth is off, ${so}. ${step.what}, then run \`${v.retry}\` again.` }
  if (bt === "permission denied") return { code: "bluetooth_permission", said: `Manina may not use ${here(v.mac)}'s Bluetooth, ${so}. ${step.what}, then run \`manina serve --stop\` and \`${v.retry}\` again.` }
  if (step.mark === "fail") return { code: v.mac?.windows && noKeyboardRadio(bt) ? "bluetooth_unsupported" : "helper_missing", said: `${step.what[0]!.toUpperCase()}${step.what.slice(1)}.` }
  if (v.mac?.windows && notAdvertised(bt)) return { code: "bluetooth_error", said: `${mac}'s Bluetooth could not show Manina to phones (${bt}), ${so}. ${step.what}, then run \`${v.retry}\` again. If it says this again, restart this PC, then run it again.` }
  return { code: "bluetooth_error", said: `${mac}'s Bluetooth could not be used (${bt}), ${so}. Run \`manina serve --stop\`, then \`${v.retry}\` again.` }
}

/**
 * This computer's Bluetooth is off or not allowed for Manina while the phone is not connected (not paired yet, or
 * paired before and not connected): only the person can change that, so a pairing run by an agent stops (`pair`).
 */
export function bluetoothOff(status: IPhoneStatus): boolean {
  return !(status.paired && status.keyboard) && (status.bluetooth === "permission denied" || status.bluetooth === "powered off")
}

/**
 * A new bond arrives a poll or two before the keyboard subscribes. An existing bond without a keyboard
 * really does need to reconnect. Once the receiver has a sender, give the first picture time to arrive.
 */
export function pairAction(s: IPhoneStatus, pairedAt?: number, now = Date.now()) {
  if (s.paired && !s.keyboard) return pairedAt !== undefined && now - pairedAt < 5_000 ? "linking" : "reconnect"
  if (s.mirroring) return
  if (s.receiverStarting || s.mirroringLost === "catching_up") return "receiving"
  return "select"
}

const linking = (v: PairView) => `Paired · connecting the keyboard. On the iPhone, set Zoom to 1.0× (step ${(v.first ?? firstPairing(v.status)) ? 1 : 2}).`

/** The status line: what is waited for now, and the pairing window. */
export function statusLine(v: PairView, st: Style): string {
  const s = v.status
  const steps = connectSteps(s, v.mac)
  const now = currentStep(steps)
  if (allDone(steps)) return st.good(`✓ iphone:${s.name} is paired and mirroring${s.model ? ` (${s.model})` : ""}.`)
  if (now?.mark === "fail") return st.bad(`✕ ${now.what}`)
  const window = s.pairingSeconds && v.clock ? st.dim(`  ·  pairing open · ${clock(s.pairingSeconds)} left`) : ""
  if (!s.pairingSeconds && !s.paired) return st.bad(`✕ The pairing window closed. ${bluetoothBlocked(v)?.said ?? `Run \`${v.retry}\` to open it again.`}`)
  const action = pairAction(s, v.pairedAt)
  const doing =
    now?.key === "bluetooth" ? `${now.where}: ${now.what}`
    : now?.key === "pair" && action === "linking" ? linking(v)
    : now?.key === "pair" ? (now.reconnect ? now.what : `Waiting for the iPhone to pair over Bluetooth (step ${(v.first ?? firstPairing(s)) ? 4 : 1})`)
    : now?.key === "mirroring" && action === "receiving" ? `AirPlay connected to ${st.name(s.receiver)} · waiting for the first picture`
    : now?.key === "mirroring" ? `${s.keyboard ? "Bluetooth connected · on" : "On"} the iPhone, open Control Centre → Screen Mirroring → tap ${st.name(s.receiver)} (step ${(v.first ?? firstPairing(s)) ? 3 : 4})`
    : "Waiting for the iPhone"
  return st.turn("◐ ") + doing + window
}

/** The notes under the block: a note of several lines (the mirroring checks) goes on under its first. One that says what went right begins with ✓. */
const noteLines = (notes: string[] = [], st: Style) =>
  notes.flatMap((note) => note.split("\n").map((line, i) => (i ? line : line.startsWith("✓ ") ? st.good("✓ ") + line.slice(2) : st.turn("! ") + line.charAt(0).toUpperCase() + line.slice(1))))

/** The iPhone opened the pairing page: it reached this computer over Wi-Fi. */
export const REACHED = "✓ The iPhone reached this computer over Wi-Fi."
/** The QR code was up a minute, the iPhone not mirroring, and the page never asked for. */
export const NOT_REACHED = "If Safari could not open the page, the iPhone is not on this computer's Wi-Fi (or the network keeps devices apart): put both on the same Wi-Fi."
/** After this long with the QR code up, no mirroring and the page never asked for, NOT_REACHED is said. */
const QR_HINT_MS = 60_000

/** The whole block. */
export function render(v: PairView, st: Style): string[] {
  const s = v.status
  const steps = connectSteps(s, v.mac)
  const step = (key: ConnectStep["key"]) => steps.find((x) => x.key === key)
  const mark = (m: ConnectStep["mark"] | undefined, text: string) =>
    m === "done" ? `${st.good("✓")} ${text}` : m === "now" ? `${st.turn("◐")} ${st.bold(text)}` : m === "warn" ? `${st.turn("!")} ${text}` : m === "fail" ? `${st.bad("✕")} ${text}` : st.dim(`· ${text}`)
  const bluetooth = listedAs(v.status, v.mac, BLUETOOTH_NAME)
  const pairing = step("pair")
  const reconnect = pairing?.reconnect
  const action = pairAction(s, v.pairedAt)
  const mirroring = step("mirroring")
  const not = notThese(v)
  const lines = [st.bold(`Pair iphone:${s.name} with ${here(v.mac)}`), ""]
  const phone = ["On the iPhone:"]
  // This computer's own steps show only while they are not done.
  const bt = step("bluetooth")
  if (bt && bt.mark !== "done") lines.push(`   ${mark(bt.mark, `${bt.where}: ${bt.what}${bt.aside ? `  (${bt.aside})` : ""}`)}`)
  // Accessibility lets Manina click Connect on the Mac's own Bluetooth prompt: what to turn on, and where it is.
  if (step("accessibility")?.mark === "warn" && v.mac) {
    const app = v.mac.app
    lines.push(
      `   ${mark("warn", `Mac: System Settings → Privacy & Security → Accessibility → turn on ${st.name(app)}`)}`,
      st.dim(`      so Manina can click Connect on the Mac's Bluetooth prompt for you (or click it yourself).`),
      st.dim(`      System Settings is open there${v.mac.appPath ? `; not in the list? drag in ${v.mac.appPath} (shown in Finder)` : ""}.`),
    )
  } else if (step("accessibility")?.mark === "done" && !s.keyboard) lines.push(`   ${mark("done", `Mac: ${v.mac?.app ?? "your terminal"} may click Connect for you (Accessibility)`)}`)
  if (lines.length > 2) lines.push("")
  // A first pairing takes Bluetooth last (`firstPairing`); a phone paired before links again by itself, so it is first.
  const first = v.first ?? firstPairing(s)
  const bluetoothStep = (n: number) => [
    `${n}  ${mark(pairing?.mark, reconnect ? (action === "linking" ? linking(v) : pairing.what) : `Settings → Bluetooth → tap ${st.name(bluetooth)} → Pair`)}`,
    ...(reconnect ? [] : pairing?.mark === "done" ? (s.mirroring ? [] : [st.dim(`      Paired: it links again by itself. Nothing to tap in Bluetooth (${here(v.mac)} may still show under Other Devices; tapping it only says “Pairing took too long”).`)]) : [st.dim(v.mac?.windows ? `      ${windowsRow(bluetooth)} Look under Other Devices, or My Devices if paired before.` : `      Under Other Devices, or ${macOwnRow(v.mac)}. Not names like Manina04 (ESP32 boards).`), st.dim(v.mac?.windows ? `      Not listed, or nothing happens when you tap it? Go back, open Bluetooth again near this PC and tap it again: it can take two or three tries.` : `      Not listed? Go back, then open Bluetooth again near this Mac: a page opened earlier may not list it.`), ...(v.mac?.windows ? [] : [st.dim(`      An iPhone on this Mac's Apple Account needs no tap: it connects by itself in a few seconds (tapping it there only says “Pairing took too long”).`)])]),
    // The helper accepts the pairing on the PC by itself. With Windows Settings open, the PC is listed twice under the
    // same name (its own Bluetooth beside Manina's keyboard): the server closes Settings as the window opens, and it is
    // to stay closed.
    ...(v.mac?.windows && !reconnect && pairing?.mark !== "done"
      ? [
          st.dim(`      Tap Pair on the iPhone; nothing to click on the PC.`),
          st.dim(`      Keep Windows Settings closed while pairing: while it is open, the iPhone lists this PC twice.`),
        ]
      : []),
  ]
  const zoomStep = (n: number) => [
    `${n}  ${mark(step("assistive")?.mark, "Settings → Accessibility → Zoom on at 1.0×")}`,
    ...(step("assistive")?.mark === "done" ? [] : [st.dim(`      Check 1.0× on the iPhone itself. Set Maximum Zoom Level to its lowest, turn on Show While Mirroring and hide Zoom Controller. For pointer fallback, turn on AssistiveTouch under Accessibility → Touch.`), ...(first && !s.keyboard ? [st.dim(`      Before Bluetooth: an iPhone that connects without it can be turned away.`)] : [])]),
  ]
  const mirrorSteps = (n: number) => [
    `${n}  ${mark(s.mirroring || v.reached ? "done" : "todo", `Same Wi-Fi as ${here(v.mac)}`)}`,
    `${n + 1}  ${mark(mirroring?.mark, `Control Centre → Screen Mirroring → ${st.name(s.receiver)}`)}`,
    ...(action === "select" ? [st.dim("      Swipe down from the top right (up from the bottom on a Home button iPhone). Tap the two overlapping rectangles.")] : []),
    ...(not.length && !s.mirroring ? [st.dim(`      not ${not.join(" · ")}`)] : []),
  ]
  lines.push(
    ...phone,
    ...(first ? [...zoomStep(1), ...mirrorSteps(2), ...bluetoothStep(4)] : [...bluetoothStep(1), ...zoomStep(2), ...mirrorSteps(3)]),
    "",
    statusLine(v, st),
    ...noteLines(v.notes, st),
  )
  return lines
}

/** The screen while another Manina runs on this computer: what it is, and the command that stops it. */
export function blockedScreen(said: string, name: string | undefined, st: Style): string[] {
  const [what = "", ...rest] = said.split("\n")
  const stop = rest.pop() ?? ""
  return [
    st.bold(`Pair ${name ? `iphone:${name}` : "an iPhone"} with this computer`),
    "",
    st.bad("✕ ") + what.charAt(0).toUpperCase() + what.slice(1),
    ...rest.map((line) => st.dim(line)),
    "",
    st.turn("◐ ") + stop.replace("Stop it, then pair again:", "Stop it:") + st.dim("   (this goes on by itself once it has stopped)"),
  ]
}

/** The block is redrawn in place where colours are allowed: a terminal, not TERM=dumb nor NO_COLOR. */
export const redrawn = (stream: { isTTY?: boolean }) => colors(stream)

/** The last line on stdout once the phone mirrors: said there unless the block already showed it on the same terminal. */
export const doneLine = (v: PairView, redraw: boolean, stdoutTty: boolean) => (redraw && stdoutTty ? "" : statusLine(v, styleFor(false)))

/** The block on stderr: redrawn in place on a terminal; piped, the steps once and each changed line once. */
export class Screen {
  private rows = 0
  private said = new Set<string>()
  constructor(private tty: boolean, private quiet: boolean, private write: (text: string) => unknown = (text) => process.stderr.write(text)) {}

  draw(lines: string[]) {
    if (this.quiet) return
    if (!this.tty) {
      // The steps once; then only the status line and the notes, each when it is new.
      const tail = this.rows ? lines.lastIndexOf("") + 1 : 0
      for (const line of lines.slice(tail)) {
        if (line && this.said.has(line)) continue
        this.said.add(line)
        this.write(shown(line) + "\n")
      }
      this.rows = 1
      return
    }
    const width = process.stderr.columns || 80
    const text = lines.map(shown)
    this.write((this.rows ? `\x1b[${this.rows}A\r` : "") + "\x1b[J" + text.join("\n") + "\n")
    this.rows = text.reduce((n, line) => n + Math.max(1, Math.ceil(Bun.stringWidth(line) / width)), 0)
  }
}

/**
 * Let an iPhone pair and follow it to mirroring. A phone that was turned away is let in again first. System
 * Settings opens where something is to be turned on or allowed on this Mac.
 */
/** How long this computer's Bluetooth stays off or not allowed before a pairing run by an agent stops, in ms. */
const BLOCKED_MS = 10_000
/** The helper's words as an iPhone begins to pair: the Mac's own prompt to connect it comes next. */
const PAIRING_NOW = /requesting Bluetooth pairing|accepting Bluetooth pairing/
const CONNECT_NOW = "The Mac is about to ask to connect this iPhone: click Connect on its prompt as soon as it shows, before the iPhone gives up and says the pairing took too long."
/** The same with Accessibility given: the click can still miss (System Events not allowed). */
const CONNECT_MAYBE = "The Mac is about to ask to connect this iPhone: Manina clicks Connect on its prompt when it can; if the prompt is still there, click Connect, before the iPhone gives up and says the pairing took too long."

/** What the server did right after pairing (POST /iphone/pointer "settle"). */
interface Settled {
  measured?: { travel: number[]; seconds: number }
  measureFailed?: string
  wayBack?: boolean
}

/**
 * Right after the phone mirrors, while the person is still at it: its pointer's travel measured when it is still the
 * default, and where Screen Mirroring is in Control Centre read, so a later drop of the mirroring can be mended
 * without the person. A server from before this, or a failure, leaves both to the first command, as before.
 */
async function settle(api: Connection, status: IPhoneStatus, out: Output): Promise<{ data: Settled; line?: string }> {
  if (status.touch !== "available" && status.pointer?.from === "default") out.say(`Measuring the pointer on iphone:${status.name}: leave the iPhone as it is (10 to 60 s, longer when its picture comes late)…`)
  let settled: Settled
  try {
    settled = await api.post<IPhoneStatus & Settled>("/iphone/pointer", { phone: `iphone:${status.name}`, travel: "settle" })
  } catch (error) {
    if (error instanceof ServerError && (error.code === "input_invalid" || error.code === "ocr_failed")) throw error
    return { data: {} }
  }
  const data: Settled = { ...(settled.measured ? { measured: { travel: [...settled.measured.travel], seconds: settled.measured.seconds } } : {}), ...(settled.measureFailed ? { measureFailed: settled.measureFailed } : {}), ...(settled.wayBack !== undefined ? { wayBack: settled.wayBack } : {}) }
  const line = settled.measured
    ? `The pointer is measured (${settled.measured.seconds} s): taps land where they aim from the first command.`
    : settled.measureFailed
      ? `The pointer was not measured (${settled.measureFailed.replace(/\.$/, "")}): it is tried again at the first task.`
      : undefined
  return { data, ...(line ? { line } : {}) }
}

const zoomTip = (s: IPhoneStatus) => s.zoomPending
  ? `Check the iPhone itself. If magnified, choose Zoom Out. For touch, set Maximum Zoom Level to its lowest, turn on Show While Mirroring and hide Zoom Controller. Only at 1.0×, run manina iphone confirm-zoom ${s.name}.`
  : "Check 1.0× on the iPhone itself. For touch, set Maximum Zoom Level to its lowest, turn on Show While Mirroring and hide Zoom Controller. If only the pointer connects, forget the computer in Bluetooth settings and pair again for touch."

export async function pair(api: Connection, out: Output, name?: string): Promise<number> {
  const tty0 = Boolean(process.stderr.isTTY)
  // Another Manina on this computer holds the Bluetooth name: said first, and on a terminal waited out (the server
  // refuses to pair while it runs). A server from before /others has nothing to say here.
  const blocked = async () => (await api.get<{ said?: string }>("/others").catch(() => undefined))?.said
  let holding = await blocked()
  if (holding && (!tty0 || out.json)) throw new Error(holding)
  const screen = new Screen(redrawn(process.stderr), out.json)
  while (holding) {
    screen.draw(blockedScreen(holding, name, styleFor(colors(process.stderr))))
    await Bun.sleep(1000)
    holding = await blocked()
  }
  const pairing = await api.post<Pairing>("/iphone/pair", { phone: name === undefined ? undefined : `iphone:${name}` })
  let status: IPhoneStatus = pairing
  let pairedAt: number | undefined
  // Not while its touch or pointer is still to be checked (`pointerSeen` false): this command waits for that.
  if (status.paired && status.keyboard && status.mirroring && status.pointerSeen !== false) return out.print(status, `iphone:${status.name} is already paired and mirroring (Screen Mirroring → “${status.receiver}”).${name === undefined ? " Adding another iPhone? Run `manina iphone pair NAME`." : ""} ${zoomTip(status)}`), 0
  const tty = redrawn(process.stderr)
  const st = styleFor(colors(process.stderr))
  const retry = `manina iphone pair${name ? " " + name : ""}`
  const notes: string[] = []
  const note = (text?: string) => text && !notes.includes(text) && notes.push(text)
  if (pairing.advice) note(pairing.advice)
  // `pair` with no name pairs the one phone there is again: a second iPhone paired now would take its place.
  if (name === undefined && status.paired) note(`iphone:${status.name} is paired already: an iPhone paired now takes its place. Adding another iPhone? Stop (Ctrl-C) and run \`manina iphone pair NAME\`.`)
  if (pairing.again) note(`Letting iphone:${status.name} in again (its pointer did not show).`)
  let mac: MacState | undefined
  let otherPhones: PairView["otherPhones"] = []
  /** What was found on this computer while the phone did not mirror, as words for the usage stats. */
  let found: ReturnType<typeof factWords> | undefined
  // The page for the iPhone, and when its QR code was drawn.
  let page: PairPage | undefined
  let qrAt: number | undefined
  const qr = () => (page?.opened ? "opened" : qrAt ? "shown_not_opened" : "not_shown")
  const poll = async () => {
    // Still waiting: the window stays open (up to 30 minutes); once this command stops, it stays open 15 minutes from
    // its opening. A server from before the hold says 404, and closes it as it did.
    await api.post("/iphone/pair/hold", { phone: `iphone:${status.name}`, ...found, qr: qr() }).catch(() => {})
    const list = await api.get<DeviceList>("/devices")
    mac = list.mac
    otherPhones = list.devices.flatMap((d) => (d.iphone && d.iphone.name !== status.name ? [{ receiver: d.iphone.receiver, name: d.iphone.name, keyboard: d.iphone.keyboard }] : []))
    const wasPaired = status.paired
    status = list.devices.find((d) => d.iphone?.name === status.name)?.iphone ?? (await api.get<IPhoneStatus>("/iphone?" + new URLSearchParams({ phone: `iphone:${status.name}` })))
    if (!wasPaired && status.paired) pairedAt = Date.now()
    if (status.keyboard || !status.paired) pairedAt = undefined
  }
  // The server asks the network for this receiver's name as the window opens: the steps wait for its answer.
  if (tty && !out.json) process.stderr.write(st.dim("Looking for this computer's name on the network…") + "\r")
  await Bun.sleep(1800)
  if (tty && !out.json) process.stderr.write("\x1b[2K")
  await poll().catch(() => {})
  const listedFirst = status.receiver
  let first = firstPairing(status)
  // The same steps on the iPhone, from a QR code: served on this computer's LAN address only, while this command
  // waits. Not with a server on another computer: the iPhone is to reach that one, not this one.
  let served: ReturnType<typeof Bun.serve> | undefined
  // The address the receiver is announced on, so that the page loading means the iPhone reaches what it mirrors to.
  // Not on Windows: Windows Firewall lets in the receiver only (it has a rule), so the iPhone could not open the page.
  const host = remoteEndpoint() || process.platform !== "darwin" ? undefined : (iphoneHost()?.lanAddress() ?? (await lanHost().catch(() => undefined)))
  if (host) {
    const made = new PairPage(pageState(status, mac, listedAs(status, mac, BLUETOOTH_NAME)), () => note(REACHED))
    try {
      served = Bun.serve({ hostname: host, port: 0, fetch: (request) => made.handle(request) })
      page = made
    } catch {}
  }
  using _served = { [Symbol.dispose]: () => (page?.close(), served?.stop(true)) }
  if (page && served) {
    const url = `http://${host}:${served.port}${page.path}`
    const wall = mac?.windows ? [st.dim("Windows may ask whether manina may use private networks: Allow, so the iPhone can open the page."), ""] : []
    const code = [st.bold("Scan this with the iPhone's Camera: the same steps open on the iPhone, ticked as they are done."), ...qrLines(url), "", ...wall]
    // Drawn only where it fits whole above the block (and a few notes): a code cut off at the top cannot be scanned.
    const width = process.stderr.columns || 80
    const block = render({ status, mac, otherPhones, notes, retry, clock: tty, first }, st).reduce((n, line) => n + Math.max(1, Math.ceil(Bun.stringWidth(shown(line)) / width)), 0)
    const fits = (process.stderr.rows ?? 0) >= code.length + block + 4
    // On stderr, never in the JSON on stdout.
    if (tty && !out.json && fits) {
      process.stderr.write(code.map(shown).join("\n") + "\n")
      qrAt = Date.now()
    } else process.stderr.write(`The same steps on the iPhone, in Safari: ${url}${tty && !out.json ? " (make this window taller for a QR code to scan)" : ""}\n`)
  }
  // Another of this computer's phones that connects while this one waits to pair is most likely this iPhone, paired
  // before under that name: its device is that phone's, and no new name's window takes it.
  const connectedBefore = new Set(otherPhones.filter((p) => p.keyboard).map((p) => p.name))
  const opened = new Set<string>()
  let waiting: { key: string; since: number; told?: boolean } | undefined
  // Connected over Bluetooth with no picture for a while: what keeps it away is looked for on this computer, once.
  let checked: "no" | "checking" | "done" = remoteEndpoint() ? "done" : "no"
  // Run by an agent (no terminal, or --json): this computer's Bluetooth off or not allowed for BLOCKED_MS is said at
  // once, not waited out to the window's end: only the person can change it, and an agent runs pair again each time
  // the window closes.
  let blockedSince: number | undefined
  let gaveUp = false
  for (;;) {
    if (status.receiver !== listedFirst) note(`${here(mac) === "this PC" ? "This PC" : "This Mac"} is now listed as ${st.name(status.receiver)} under Screen Mirroring: choose that.`)
    note(noteOf(status))
    // The iPhone has begun to pair: the Mac shows its own prompt within seconds, and the iPhone gives up ("pairing
    // took too long") if Connect is not clicked on it soon. Said as it begins whatever Accessibility says (the click
    // knows only English and Chinese buttons), with a bell on a terminal unless Manina may click it.
    if (!status.paired && !mac?.windows && PAIRING_NOW.test(status.stage)) {
      const clicks = mac?.accessibility === true
      if (note(clicks ? CONNECT_MAYBE : CONNECT_NOW) && !clicks && tty && !out.json) process.stderr.write("\x07")
    }
    // Windows: the server makes the receiver's firewall rule as the window opens, asking for an administrator.
    const wall = firewallNote(mac)
    if (wall === FIREWALL_MADE ? notes.includes(FIREWALL_ASKING) : wall) note(wall)
    if (notes.includes(MAC_FIREWALL_ASKING) && mac?.firewall === "allowed") note(FIREWALL_MADE)
    if (!status.paired) for (const p of otherPhones.filter((p) => p.keyboard && !connectedBefore.has(p.name))) note(connectedAs(p.name, status.name))
    page?.show(pageState(status, mac, listedAs(status, mac, BLUETOOTH_NAME)))
    if (qrAt && !page?.opened && !status.mirroring && Date.now() - qrAt >= QR_HINT_MS) note(NOT_REACHED)
    const steps = connectSteps(status, mac)
    const now = currentStep(steps)
    if (!status.paired || (now?.key === "pair" && !now.reconnect)) note(macPairingHelp(status, mac))
    if (now?.key !== waiting?.key) waiting = now ? { key: now.key, since: Date.now() } : undefined
    const action = pairAction(status, pairedAt)
    if (now && waiting && action !== "receiving" && action !== "linking" && !waiting.told && Date.now() - waiting.since >= hintAfterMs(now)) {
      waiting.told = true
      note(hintFor({ status, mac, otherPhones, connectedBefore: [...connectedBefore], retry }, st))
    }
    if (now?.key === "mirroring" && waiting && action !== "receiving" && checked === "no" && Date.now() - waiting.since > (now.first ? MIRROR_CHECK_FIRST_MS : MIRROR_CHECK_MS)) {
      checked = "checking"
      const since = waiting.since
      const after = now.first ? "this step began" : "Bluetooth connected"
      void mirrorFacts(status.receiver, Boolean(mac?.windows), appName(mac)).then((facts) => {
        checked = "done"
        found = factWords(facts)
        if (!status.mirroring && pairAction(status, pairedAt) === "select") note(mirrorDiagnosis(facts, Math.round((Date.now() - since) / 1000), after).join("\n"))
      })
    }
    const pane = (now?.pane ? now : steps.find((step) => step.key === "accessibility" && step.mark === "warn" && (now?.key === "pair" || now?.first)))?.pane
    if (pane && !opened.has(pane)) {
      opened.add(pane)
      await api.post("/mac/settings", { pane }).catch(() => {})
    }
    first ||= firstPairing(status)
    const view: PairView = { status, pairedAt, mac, otherPhones, connectedBefore: [...connectedBefore], notes, retry, clock: tty, reached: page?.opened, first }
    const done = allDone(steps)
    blockedSince = bluetoothOff(status) ? (blockedSince ?? Date.now()) : undefined
    gaveUp = Boolean((!tty0 || out.json) && blockedSince !== undefined && Date.now() - blockedSince >= BLOCKED_MS)
    const over = now?.mark === "fail" || status.pairingSeconds === 0 || gaveUp
    // Piped, the last line goes to stdout below: it is not said twice.
    screen.draw(tty || !(done || over) ? render(view, st) : render(view, st).slice(0, -1 - noteLines(notes, st).length))
    if (done) {
      const settled = await settle(api, status, out)
      const tip = zoomTip(status)
      return out.print({ ...status, ...settled.data }, [doneLine(view, tty, Boolean(process.stdout.isTTY)), settled.line, tip].filter(Boolean).join("\n")), 0
    }
    if (over) break
    await Bun.sleep(1000)
    try {
      await poll()
    } catch (error) {
      // A new name that no phone paired as is let go when its window closes.
      if (!(error instanceof ServerError && error.code === "no_phone")) throw error
      status = { ...status, paired: false, keyboard: false, pairingSeconds: 0 }
    }
  }
  const noBluetooth = bluetoothBlocked({ status, mac, retry })
  const code = turnedAway(status) ? "pointer_unseen" : noBluetooth ? noBluetooth.code : !status.paired ? "not_paired" : !status.keyboard ? "bluetooth_not_connected" : !status.mirroring ? "not_mirroring" : "other"
  failedAs(code)
  const plain = styleFor(false)
  const help = macPairingHelp(status, mac)
  const said = turnedAway(status)
    ? `Turned away: its pointer did not show on the mirrored picture. Turn AssistiveTouch on (Settings → Accessibility → Touch), then run \`${retry}\` again: it lets the iPhone in again.`
    : noBluetooth
      ? `${gaveUp ? "" : "The pairing window closed. "}${noBluetooth.said}`
    : help
      ? `Run \`${retry}\` again. ${help}`
    : !status.paired && mac?.windows
      ? `The pairing window closed. Run \`${retry}\` again and keep Windows Settings closed. ${pairHint({ mac, status }, plain)}`
    : !status.paired
      ? `The pairing window closed and no iPhone paired. Run \`${retry}\` to open it again, and while it waits, on the iPhone, ${status.mirroring ? "" : `choose “${status.receiver}” under Control Centre → Screen Mirroring, then `}tap “${listedAs(status, mac, BLUETOOTH_NAME)}” under Settings → Bluetooth.`
      : !status.keyboard
        ? mac && !mac.windows
          ? `Paired, but not connected over Bluetooth. ${macReconnect(`“${mac.bluetoothName ?? listedAs(status, mac, BLUETOOTH_NAME)}”`)} Then run \`${retry}\` again.`
          : `Paired, but not connected over Bluetooth. Unlock the iPhone near ${here(mac)}, and in Settings → Bluetooth tap “${listedAs(status, mac, BLUETOOTH_NAME)}” if it says Not Connected, then run \`${retry}\` again.`
        : status.mirroringLost === "no_picture"
          ? `Run \`${retry}\` again. ${mirrorHint({ status, mac }, plain)}`
        // A paired phone is let in after the window too: one this computer knows at its address, one that never
        // mirrored as the first sender to choose the receiver.
        : `The pairing window closed before mirroring. iphone:${status.name} is paired with ${here(mac)}, so there is no need to pair again: ${mirrorHint({ status, mac }, plain).replace(/^Bluetooth is connected, but the iPhone is not mirroring\. On the iPhone: /, "on the iPhone, ")}`
  return pairFailed(out, status, code, said)
}

/**
 * How a pairing that ended without the phone mirroring answers: the words that say what to do, as an error with
 * its code under --json (an agent reads `status`), else the ✕ line.
 */
export function pairFailed(out: Output, status: IPhoneStatus, code: string, said: string): number {
  if (out.json) return out.fail(Object.assign(new Error(said), { code }), status)
  out.print(status, "✕ " + said)
  return 1
}
