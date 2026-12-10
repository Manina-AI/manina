// `manina iphone pair`: one block that is redrawn in place while the phone pairs and starts mirroring. It names
// exactly what to choose on the iPhone (the Bluetooth name, and the receiver as the network lists it now), what
// not to choose beside it, and counts down the pairing window. Piped or with NO_COLOR: the same words without
// colour, the steps said once and each new status line once.
import { allDone, connectSteps, currentStep, ServerError, turnedAway, type ConnectStep, type Connection } from "@manina/client"
import { BLUETOOTH_NAME } from "@manina/core"
import type { DeviceList, IPhoneStatus, MacState, Pairing } from "@manina/contracts"
import { colors, paint, printable, type Output } from "./output.ts"
import { failedAs } from "./ran.ts"

/** How long one step may be waited on before the one next step is said under the block, in ms. */
export const HINT_MS = 20_000

/** How the block is drawn: colours and bold on a terminal, plain when piped. */
export interface Style {
  name: (text: string) => string
  good: (text: string) => string
  turn: (text: string) => string
  bad: (text: string) => string
  dim: (text: string) => string
  bold: (text: string) => string
}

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
  /** Said under the block, once each: the next step after a long wait, what the phone reported. */
  notes?: string[]
  /** The command that opens the window again. */
  retry: string
  /** The pairing window counts down in the status line (a terminal: it is redrawn every second). */
  clock?: boolean
}

const here = (mac?: MacState) => (mac?.windows ? "this PC" : "this Mac")

/** The name the iPhone lists this computer under in Settings > Bluetooth: the PC's, or the Mac's computer name. */
export const bluetoothName = (mac?: MacState) => mac?.windows?.name ?? mac?.bluetoothName ?? BLUETOOTH_NAME

/** The names an iPhone lists beside this phone's receiver that are not to be chosen, each with why. */
export function notThese(v: Pick<PairView, "status" | "mac" | "otherPhones">): string[] {
  const s = v.status
  const mine = new Set((v.otherPhones ?? []).map((p) => p.receiver))
  return [
    ...(v.otherPhones ?? []).filter((p) => p.receiver !== s.receiver).map((p) => [p.receiver, `iphone:${p.name}'s`]),
    ...(s.computerReceiver ? [[s.computerReceiver, `${here(v.mac)}'s own AirPlay`]] : []),
    ...(s.receiversAlike ?? []).filter((name) => !mine.has(name)).map((name) => [name, "another computer running Manina"]),
  ].map(([name, why]) => `“${name}” (${why})`)
}

/** The one next step when the phone is connected over Bluetooth and does not mirror. */
export function mirrorHint(v: Pick<PairView, "status" | "mac">, st: Style): string {
  const s = v.status
  const alike = s.receiversAlike?.length ? ` Another computer on this network also runs Manina (${s.receiversAlike.map((n) => `“${n}”`).join(", ")}): ${here(v.mac)} is ${st.name(s.receiver)}.` : ""
  return `Bluetooth is connected, but the iPhone is not mirroring. On the iPhone: Control Centre → Screen Mirroring → ${st.name(s.receiver)}. Not in the list? Put the iPhone on the same Wi-Fi as ${here(v.mac)}.${alike}`
}

/** An iPhone connected over Bluetooth as another of this computer's phones while this one waits to pair. */
export const connectedAs = (other: string, name: string) =>
  `An iPhone just connected as iphone:${other}, paired with this computer before. If that is this iPhone, use iphone:${other}; or run \`manina iphone forget ${other}\`, forget this computer under the iPhone's Settings → Bluetooth → My Devices, and run \`manina iphone pair ${name}\` again.`

/** What the phone itself reported that is worth a line (another phone took the receiver, an address was refused). */
export const noteOf = (s: IPhoneStatus) => (/choose Screen Mirroring|not let in|the picture on|did not show/.test(s.stage) ? s.stage : undefined)

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`

/** The status line: what is waited for now, and the pairing window. */
export function statusLine(v: PairView, st: Style): string {
  const s = v.status
  const steps = connectSteps(s, v.mac)
  const now = currentStep(steps)
  if (allDone(steps)) return st.good(`✓ iphone:${s.name} is paired and mirroring${s.model ? ` (${s.model})` : ""}.`)
  if (now?.mark === "fail") return st.bad(`✕ ${now.what}`)
  const window = s.pairingSeconds && v.clock ? st.dim(`  ·  pairing open · ${clock(s.pairingSeconds)} left`) : ""
  if (!s.pairingSeconds && !s.paired) return st.bad(`✕ The pairing window closed. Run \`${v.retry}\` to open it again.`)
  const doing =
    now?.key === "bluetooth" ? `${now.where}: ${now.what}`
    : now?.key === "pair" ? (s.paired && !s.pairingSeconds ? now.what : "Waiting for the iPhone to pair over Bluetooth (step 1)")
    : now?.key === "mirroring" ? `Bluetooth connected · waiting for Screen Mirroring → ${st.name(s.receiver)} (step 4)`
    : "Waiting for the iPhone"
  return st.turn("◐ ") + doing + window
}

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
  for (const key of ["bluetooth", "accessibility"] as const) {
    const x = step(key)
    if (x && x.mark !== "done") lines.push(`   ${mark(x.mark, `${x.where}: ${x.what}${x.aside ? `  (${x.aside})` : ""}`)}`)
  }
  lines.push(
    ...phone,
    `1  ${mark(step("pair")?.mark, `Settings → Bluetooth → tap ${st.name(bluetooth)} → Pair`)}`,
    ...(step("pair")?.mark === "done" ? [] : [st.dim(`      ${bluetooth === BLUETOOTH_NAME ? "it may show as this Mac's name" : `${here(v.mac)}'s name`}, under Other Devices (My Devices if it paired before). Names like Manina04 are ESP32 boards, not ${here(v.mac)}.`)]),
    `2  ${mark(step("assistive")?.mark, "Settings → Accessibility → Touch → AssistiveTouch on")}`,
    `3  ${mark(s.mirroring ? "done" : "todo", `Same Wi-Fi as ${here(v.mac)}`)}`,
    `4  ${mark(mirroring?.mark, `Control Centre → Screen Mirroring → ${st.name(s.receiver)}`)}`,
    ...(not.length && !s.mirroring ? [st.dim(`      not ${not.join(" · ")}`)] : []),
    "",
    statusLine(v, st),
    ...(v.notes ?? []).map((note) => st.turn("! ") + note),
  )
  return lines
}

/** The block on stderr: redrawn in place on a terminal; piped, the steps once and each changed line once. */
class Screen {
  private rows = 0
  private said = new Set<string>()
  constructor(private tty: boolean, private quiet: boolean) {}

  draw(lines: string[]) {
    if (this.quiet) return
    if (!this.tty) {
      // The steps once; then only the status line and the notes, each when it is new.
      const tail = this.rows ? lines.lastIndexOf("") + 1 : 0
      for (const line of lines.slice(tail)) {
        if (line && this.said.has(line)) continue
        this.said.add(line)
        console.error(printable(line))
      }
      this.rows = 1
      return
    }
    const width = process.stderr.columns || 80
    const text = lines.map(printable)
    process.stderr.write((this.rows ? `\x1b[${this.rows}A\r` : "") + "\x1b[J" + text.join("\n") + "\n")
    this.rows = text.reduce((n, line) => n + Math.max(1, Math.ceil(Bun.stringWidth(line) / width)), 0)
  }
}

/**
 * Let an iPhone pair and follow it to mirroring. A phone that was turned away is let in again first. System
 * Settings opens where something is to be turned on or allowed on this Mac.
 */
export async function pair(api: Connection, out: Output, name?: string): Promise<number> {
  const pairing = await api.post<Pairing>("/iphone/pair", { phone: name === undefined ? undefined : `iphone:${name}` })
  let status: IPhoneStatus = pairing
  if (status.paired && status.keyboard && status.mirroring) return out.print(status, `iphone:${status.name} is already paired and mirroring (Screen Mirroring → “${status.receiver}”).`), 0
  const tty = Boolean(process.stderr.isTTY)
  const st = styleFor(colors(process.stderr))
  const screen = new Screen(tty, out.json)
  const retry = `manina iphone pair${name ? " " + name : ""}`
  const notes: string[] = []
  const note = (text?: string) => text && !notes.includes(text) && notes.push(text)
  if (pairing.advice) note(pairing.advice)
  if (pairing.again) note(`Letting iphone:${status.name} in again (its pointer did not show).`)
  let mac: MacState | undefined
  let otherPhones: PairView["otherPhones"] = []
  const poll = async () => {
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
  // Another of this computer's phones that connects while this one waits to pair is most likely this iPhone, paired
  // before under that name: its device is that phone's, and no new name's window takes it.
  const connectedBefore = new Set(otherPhones.filter((p) => p.keyboard).map((p) => p.name))
  const opened = new Set<string>()
  let waiting: { key: string; since: number; told?: boolean } | undefined
  for (;;) {
    if (status.receiver !== listedFirst) note(`${here(mac) === "this PC" ? "This PC" : "This Mac"} is now listed as ${st.name(status.receiver)} under Screen Mirroring: choose that.`)
    note(noteOf(status))
    if (!status.paired) for (const p of otherPhones.filter((p) => p.keyboard && !connectedBefore.has(p.name))) note(connectedAs(p.name, status.name))
    const steps = connectSteps(status, mac)
    const now = currentStep(steps)
    if (now?.key !== waiting?.key) waiting = now ? { key: now.key, since: Date.now() } : undefined
    if (now && waiting && !waiting.told && Date.now() - waiting.since > HINT_MS) {
      waiting.told = true
      note(now.key === "mirroring" ? mirrorHint({ status, mac }, st) : now.stuck?.replace("/connect", `\`${retry}\``))
    }
    const pane = (now?.pane ? now : steps.find((step) => step.key === "accessibility" && step.mark === "warn" && now?.key === "pair"))?.pane
    if (pane && !opened.has(pane)) {
      opened.add(pane)
      await api.post("/mac/settings", { pane }).catch(() => {})
    }
    const view: PairView = { status, mac, otherPhones, notes, retry, clock: tty }
    const done = allDone(steps)
    const over = now?.mark === "fail" || status.pairingSeconds === 0
    // Piped, the last line goes to stdout below: it is not said twice.
    screen.draw(tty || !(done || over) ? render(view, st) : render(view, st).slice(0, -1 - notes.length))
    if (done) return out.print(status, tty ? "" : statusLine(view, styleFor(false))), 0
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
  failedAs(turnedAway(status) ? "pointer_unseen" : !status.paired ? "not_paired" : !status.keyboard ? "bluetooth_not_connected" : !status.mirroring ? "not_mirroring" : "other")
  const plain = styleFor(false)
  const said = turnedAway(status)
    ? `Turned away: its pointer did not show on the mirrored picture. Turn AssistiveTouch on (Settings → Accessibility → Touch), then run \`${retry}\` again: it lets the iPhone in again.`
    : !status.paired
      ? `The pairing window closed and no iPhone paired. Run \`${retry}\` to open it again, and while it waits tap “${bluetoothName(mac)}” under Settings → Bluetooth on the iPhone.`
      : !status.keyboard
        ? `Paired, but not connected over Bluetooth. Unlock the iPhone near ${here(mac)}, then run \`${retry}\` again.`
        : `The pairing window closed before mirroring. ${mirrorHint({ status, mac }, plain).replace(/^Bluetooth is connected, but the iPhone is not mirroring\. /, "")} Run \`${retry}\` to open it again.`
  out.print(status, "✕ " + said)
  return 1
}
