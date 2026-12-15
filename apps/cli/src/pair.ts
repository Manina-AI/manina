// `manina iphone pair`: one block that is redrawn in place while the phone pairs and starts mirroring. It names
// exactly what to choose on the iPhone (the Bluetooth name, and the receiver as the network lists it now), what
// not to choose beside it, and counts down the pairing window. Piped, NO_COLOR or TERM=dumb: the same words
// without colour or cursor moves, the steps said once and each new status line once. Above the block, a QR code
// opens the same steps on the iPhone (pair-page.ts), served by this computer on its LAN address.
import { allDone, connectSteps, currentStep, hintAfterMs, ServerError, turnedAway, type ConnectStep, type Connection } from "@manina/client"
import { BLUETOOTH_NAME, iphoneHost, receiverProgram, receiverRuleCommand } from "@manina/core"
import type { DeviceList, IPhoneStatus, MacState, Pairing } from "@manina/contracts"
import { colors, paint, printable, type Output } from "./output.ts"
import { failedAs } from "./ran.ts"
import { factWords, MIRROR_CHECK_MS, mirrorDiagnosis, mirrorFacts } from "./mirrorcheck.ts"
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
  /** The iPhone opened the page this computer serves: it is on this computer's Wi-Fi. */
  reached?: boolean
}

const here = (mac?: MacState) => (mac?.windows ? "this PC" : "this Mac")

/** The name the iPhone lists this computer under in Settings > Bluetooth: the PC's, or the Mac's computer name. */
export const bluetoothName = (mac?: MacState) => mac?.windows?.name ?? mac?.bluetoothName ?? BLUETOOTH_NAME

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
  const wall = v.mac?.windows ? " and let the receiver through Windows Firewall (this command makes its rule as it starts: Yes on Windows' administrator prompt)" : ""
  return `Bluetooth is connected, but the iPhone is not mirroring. On the iPhone: Control Centre → Screen Mirroring → ${st.name(s.receiver)}. Not in the list? Put the iPhone on the same Wi-Fi as ${here(v.mac)}${wall}.${alike}${own}`
}

/** An iPhone connected over Bluetooth as another of this computer's phones while this one waits to pair. */
export const connectedAs = (other: string, name: string) =>
  `An iPhone is connected as iphone:${other}, paired with this computer before. If that is this iPhone, use iphone:${other}; or run \`manina iphone forget ${other}\`, forget this computer under the iPhone's Settings → Bluetooth → My Devices, and run \`manina iphone pair ${name}\` again.`

/** The one next step when nothing has paired over Bluetooth for a while. */
export function pairHint(v: Pick<PairView, "mac">, st: Style): string {
  return `Nothing has paired over Bluetooth yet. On the iPhone, Settings → Bluetooth: tap ${st.name(bluetoothName(v.mac))} and then Pair, not “${v.mac?.windows ? "PC" : "Mac"}”. Not listed? Keep that page open, with the iPhone near ${here(v.mac)} (if it was added before under Accessibility → Touch → AssistiveTouch → Devices → Bluetooth Devices, forget it there first).${v.mac?.windows ? ` Tapping it fails at once (“Connection Unsuccessful”)? Go back, open Settings → Bluetooth again and tap it again: an old entry for ${here(v.mac)} no longer works.` : ""}`
}

/** The phone's Bluetooth device was another iPhone's, which was forgotten: it is not taken under this name. */
const forgottenDevice = (s: IPhoneStatus) => /which was forgotten/.test(s.stage)

/** Help for the step still waiting under the block. */
export function hintFor(v: PairView, st: Style): string | undefined {
  const now = currentStep(connectSteps(v.status, v.mac))
  if (!now) return undefined
  // Said already (`noteOf`): tapping the PC again on the iPhone changes nothing.
  if (now.key === "pair" && !v.status.paired && forgottenDevice(v.status)) return undefined
  if (now.key === "mirroring") return mirrorHint(v, st)
  if (now.key !== "pair") return now.stuck?.replace("/connect", `\`${v.retry}\``)
  // Another of this computer's phones is connected while this one waits: most likely this iPhone, paired before.
  const holder = v.otherPhones?.find((p) => p.keyboard && !v.connectedBefore?.includes(p.name))
  if (holder && !v.status.paired) return connectedAs(holder.name, v.status.name)
  return !v.status.paired ? pairHint(v, st) : now.stuck
}

/** What the phone itself reported that is worth a line (another phone took the receiver, an address was refused). */
const FIREWALL_ASKING = "Windows Firewall does not let the receiver in yet: Windows asks for an administrator once, to make its rule (Yes on its prompt)."
const FIREWALL_MADE = "The firewall rule for the receiver is made: the iPhone's screen can come in."

/** Windows: what the server found of the firewall rule that lets the iPhone's screen in to the receiver, as a note. */
export function firewallNote(mac?: MacState): string | undefined {
  const firewall = mac?.windows?.firewall
  if (firewall === "asking") return FIREWALL_ASKING
  if (firewall === "allowed") return FIREWALL_MADE
  if (firewall !== "not_allowed") return undefined
  const receiver = remoteEndpoint() ? undefined : receiverProgram()
  return `No firewall rule was made, so the iPhone's screen cannot come in. ${receiver ? `In PowerShell as administrator: ${receiverRuleCommand(receiver)}` : "Run `manina iphone pair` again and choose Yes on Windows' administrator prompt."}`
}

export const noteOf = (s: IPhoneStatus) => (/choose Screen Mirroring|not let in|the picture on|did not show|which was forgotten/.test(s.stage) ? s.stage : undefined)

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`

/**
 * Why no iPhone could pair when the window closed with this computer's Bluetooth not usable (turned off, not allowed
 * for Manina, or not started): that, and what to do, in place of the hint to tap this computer on the iPhone.
 */
export function bluetoothBlocked(v: Pick<PairView, "status" | "mac" | "retry">): { code: "bluetooth_off" | "bluetooth_permission" | "bluetooth_error" | "helper_missing"; said: string } | undefined {
  const bt = v.status.bluetooth
  if (v.status.paired || bt === "powered on") return undefined
  const step = connectSteps(v.status, v.mac)[0]!
  const mac = here(v.mac) === "this PC" ? "This PC" : "This Mac"
  if (bt === "powered off") return { code: "bluetooth_off", said: `${mac}'s Bluetooth is off, so no iPhone could pair. ${step.what}, then run \`${v.retry}\` again.` }
  if (bt === "permission denied") return { code: "bluetooth_permission", said: `Manina may not use ${here(v.mac)}'s Bluetooth, so no iPhone could pair. ${step.what}, then run \`manina serve --stop\` and \`${v.retry}\` again.` }
  if (step.mark === "fail") return { code: "helper_missing", said: `${step.what[0]!.toUpperCase()}${step.what.slice(1)}.` }
  return { code: "bluetooth_error", said: `${mac}'s Bluetooth could not be used (${bt}), so no iPhone could pair. Run \`manina serve --stop\`, then \`${v.retry}\` again.` }
}

/** The status line: what is waited for now, and the pairing window. */
export function statusLine(v: PairView, st: Style): string {
  const s = v.status
  const steps = connectSteps(s, v.mac)
  const now = currentStep(steps)
  if (allDone(steps)) return st.good(`✓ iphone:${s.name} is paired and mirroring${s.model ? ` (${s.model})` : ""}.`)
  if (now?.mark === "fail") return st.bad(`✕ ${now.what}`)
  const window = s.pairingSeconds && v.clock ? st.dim(`  ·  pairing open · ${clock(s.pairingSeconds)} left`) : ""
  if (!s.pairingSeconds && !s.paired) return st.bad(`✕ The pairing window closed. ${bluetoothBlocked(v)?.said ?? `Run \`${v.retry}\` to open it again.`}`)
  const doing =
    now?.key === "bluetooth" ? `${now.where}: ${now.what}`
    : now?.key === "pair" ? (s.paired && !s.pairingSeconds ? now.what : "Waiting for the iPhone to pair over Bluetooth (step 1)")
    : now?.key === "mirroring" ? `Bluetooth connected · waiting for Screen Mirroring → ${st.name(s.receiver)} (step 4)`
    : "Waiting for the iPhone"
  return st.turn("◐ ") + doing + window
}

/** The notes under the block: a note of several lines (the mirroring checks) goes on under its first. One that says what went right begins with ✓. */
const noteLines = (notes: string[] = [], st: Style) =>
  notes.flatMap((note) => note.split("\n").map((line, i) => (i ? line : line.startsWith("✓ ") ? st.good("✓ ") + line.slice(2) : st.turn("! ") + line.charAt(0).toUpperCase() + line.slice(1))))

/** The iPhone opened the pairing page: it reached this computer over Wi-Fi. */
export const REACHED = "✓ The iPhone reached this computer over Wi-Fi."
/** The QR code was up a minute, Bluetooth connected, and the page never asked for. */
export const NOT_REACHED = "If Safari could not open the page, the iPhone is not on this computer's Wi-Fi (or the network keeps devices apart): put both on the same Wi-Fi."
/** After this long with the QR code up, Bluetooth connected and the page never asked for, NOT_REACHED is said. */
const QR_HINT_MS = 60_000

/** The whole block. */
export function render(v: PairView, st: Style): string[] {
  const s = v.status
  const steps = connectSteps(s, v.mac)
  const step = (key: ConnectStep["key"]) => steps.find((x) => x.key === key)
  const mark = (m: ConnectStep["mark"] | undefined, text: string) =>
    m === "done" ? `${st.good("✓")} ${text}` : m === "now" ? `${st.turn("◐")} ${st.bold(text)}` : m === "warn" ? `${st.turn("!")} ${text}` : m === "fail" ? `${st.bad("✕")} ${text}` : st.dim(`· ${text}`)
  const bluetooth = bluetoothName(v.mac)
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
  lines.push(
    ...phone,
    `1  ${mark(step("pair")?.mark, `Settings → Bluetooth → tap ${st.name(bluetooth)} → Pair`)}`,
    ...(step("pair")?.mark === "done" ? [] : [st.dim(`      ${v.mac?.windows || v.mac?.bluetoothName ? `${here(v.mac)}'s name` : "it may show as this Mac's name"}, under Other Devices (My Devices if it paired before). Not “${v.mac?.windows ? "PC" : "Mac"}” under Other Devices (${here(v.mac)}'s own Bluetooth), and not names like Manina04 (ESP32 boards).`)]),
    // Windows asks on the PC too. With Windows Settings open, the PC is listed twice under the same name (its own
    // Bluetooth beside Manina's keyboard): the server closes Settings as the window opens, and it is to stay closed.
    ...(v.mac?.windows && step("pair")?.mark !== "done"
      ? [
          st.dim(`      Windows asks on this PC too: click the “Add a device” notification and accept, within 30 seconds.`),
          st.dim(`      Keep Windows Settings closed while pairing: while it is open, the iPhone lists this PC twice.`),
        ]
      : []),
    `2  ${mark(step("assistive")?.mark, "Settings → Accessibility → Touch → AssistiveTouch on")}`,
    `3  ${mark(s.mirroring || v.reached ? "done" : "todo", `Same Wi-Fi as ${here(v.mac)}`)}`,
    `4  ${mark(mirroring?.mark, `Control Centre → Screen Mirroring → ${st.name(s.receiver)}`)}`,
    ...(not.length && !s.mirroring ? [st.dim(`      not ${not.join(" · ")}`)] : []),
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
  if (status.paired && status.keyboard && status.mirroring) return out.print(status, `iphone:${status.name} is already paired and mirroring (Screen Mirroring → “${status.receiver}”).`), 0
  const tty = redrawn(process.stderr)
  const st = styleFor(colors(process.stderr))
  const retry = `manina iphone pair${name ? " " + name : ""}`
  const notes: string[] = []
  const note = (text?: string) => text && !notes.includes(text) && notes.push(text)
  if (pairing.advice) note(pairing.advice)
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
    // Still waiting: the window stays open (up to ten minutes), and closes soon after this command stops. A server
    // from before the hold says 404, and closes it at three minutes as it did.
    await api.post("/iphone/pair/hold", { phone: `iphone:${status.name}`, ...found, qr: qr() }).catch(() => {})
    const list = await api.get<DeviceList>("/devices")
    mac = list.mac
    otherPhones = list.devices.flatMap((d) => (d.iphone && d.iphone.name !== status.name ? [{ receiver: d.iphone.receiver, name: d.iphone.name, keyboard: d.iphone.keyboard }] : []))
    status = list.devices.find((d) => d.iphone?.name === status.name)?.iphone ?? (await api.get<IPhoneStatus>("/iphone?" + new URLSearchParams({ phone: `iphone:${status.name}` })))
  }
  // The server asks the network for this receiver's name as the window opens: the steps wait for its answer.
  if (tty && !out.json) process.stderr.write(st.dim("Looking for this computer's name on the network…") + "\r")
  await Bun.sleep(1800)
  if (tty && !out.json) process.stderr.write("\x1b[2K")
  await poll().catch(() => {})
  const listedFirst = status.receiver
  // The same steps on the iPhone, from a QR code: served on this computer's LAN address only, while this command
  // waits. Not with a server on another computer: the iPhone is to reach that one, not this one.
  let served: ReturnType<typeof Bun.serve> | undefined
  // The address the receiver is announced on, so that the page loading means the iPhone reaches what it mirrors to.
  const host = remoteEndpoint() ? undefined : (iphoneHost()?.lanAddress() ?? (await lanHost().catch(() => undefined)))
  if (host) {
    const made = new PairPage(pageState(status, mac, bluetoothName(mac)), () => note(REACHED))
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
    const block = render({ status, mac, otherPhones, notes, retry, clock: tty }, st).reduce((n, line) => n + Math.max(1, Math.ceil(Bun.stringWidth(shown(line)) / width)), 0)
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
  for (;;) {
    if (status.receiver !== listedFirst) note(`${here(mac) === "this PC" ? "This PC" : "This Mac"} is now listed as ${st.name(status.receiver)} under Screen Mirroring: choose that.`)
    note(noteOf(status))
    // Windows: the server makes the receiver's firewall rule as the window opens, asking for an administrator.
    const wall = firewallNote(mac)
    if (wall === FIREWALL_MADE ? notes.includes(FIREWALL_ASKING) : wall) note(wall)
    if (!status.paired) for (const p of otherPhones.filter((p) => p.keyboard && !connectedBefore.has(p.name))) note(connectedAs(p.name, status.name))
    page?.show(pageState(status, mac, bluetoothName(mac)))
    if (qrAt && !page?.opened && status.keyboard && Date.now() - qrAt >= QR_HINT_MS) note(NOT_REACHED)
    const steps = connectSteps(status, mac)
    const now = currentStep(steps)
    if (now?.key !== waiting?.key) waiting = now ? { key: now.key, since: Date.now() } : undefined
    if (now && waiting && !waiting.told && Date.now() - waiting.since >= hintAfterMs(now)) {
      waiting.told = true
      note(hintFor({ status, mac, otherPhones, connectedBefore: [...connectedBefore], retry }, st))
    }
    if (now?.key === "mirroring" && waiting && checked === "no" && Date.now() - waiting.since > MIRROR_CHECK_MS) {
      checked = "checking"
      const since = waiting.since
      void mirrorFacts(status.receiver, Boolean(mac?.windows)).then((facts) => {
        checked = "done"
        found = factWords(facts)
        if (!status.mirroring) note(mirrorDiagnosis(facts, Math.round((Date.now() - since) / 1000)).join("\n"))
      })
    }
    const pane = (now?.pane ? now : steps.find((step) => step.key === "accessibility" && step.mark === "warn" && now?.key === "pair"))?.pane
    if (pane && !opened.has(pane)) {
      opened.add(pane)
      await api.post("/mac/settings", { pane }).catch(() => {})
    }
    const view: PairView = { status, mac, otherPhones, connectedBefore: [...connectedBefore], notes, retry, clock: tty, reached: page?.opened }
    const done = allDone(steps)
    const over = now?.mark === "fail" || status.pairingSeconds === 0
    // Piped, the last line goes to stdout below: it is not said twice.
    screen.draw(tty || !(done || over) ? render(view, st) : render(view, st).slice(0, -1 - noteLines(notes, st).length))
    if (done) return out.print(status, doneLine(view, tty, Boolean(process.stdout.isTTY))), 0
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
  const said = turnedAway(status)
    ? `Turned away: its pointer did not show on the mirrored picture. Turn AssistiveTouch on (Settings → Accessibility → Touch), then run \`${retry}\` again: it lets the iPhone in again.`
    : noBluetooth
      ? `The pairing window closed. ${noBluetooth.said}`
    : !status.paired && forgottenDevice(status)
      ? `The pairing window closed and no iPhone paired: ${status.stage}.`
    : !status.paired
      ? `The pairing window closed and no iPhone paired. Run \`${retry}\` to open it again, and while it waits tap “${bluetoothName(mac)}” under Settings → Bluetooth on the iPhone.`
      : !status.keyboard
        ? `Paired, but not connected over Bluetooth. Unlock the iPhone near ${here(mac)}, then run \`${retry}\` again.`
        : status.pointerSeen && status.phoneIp
          // A phone this computer knows (its device checked, its address kept) is let in after the window too.
          ? `The pairing window closed before mirroring. iphone:${status.name} is already known to ${here(mac)}, so there is no need to pair again: ${mirrorHint({ status, mac }, plain).replace(/^Bluetooth is connected, but the iPhone is not mirroring\. On the iPhone: /, "on the iPhone, ")}`
        : `The pairing window closed before mirroring, and the iPhone is not let in until it opens again: run \`${retry}\`, then ${mirrorHint({ status, mac }, plain).replace(/^Bluetooth is connected, but the iPhone is not mirroring\. On the iPhone: /, "on the iPhone: ")}`
  // With --json, a pairing that did not end mirroring is an error, with its code, as the exit status says.
  if (out.json) return out.fail(Object.assign(new Error(said), { code }), status)
  out.print(status, "✕ " + said)
  return 1
}
