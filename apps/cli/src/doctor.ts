import { appName, credit, keyboardRadioNext, noKeyboardRadio, ServerError, turnedAway, usd, type Connection } from "@manina/client"
import { CREDIT_HELP, overWifi, USB_DEBUGGING, WIFI_AGAIN, WINDOWS_DRIVER } from "@manina/contracts"
import type { Account, AndroidStatus, AuthState, DeviceInfo, DeviceList, Health, IPhoneStatus, LiveRuns, MacState, Screen } from "@manina/contracts"
import type { FailureCode, Props, Way } from "@manina/core"
import { ADB_NOT_FOUND, ADB_SERVER_FAILED, ADB_TWO_VERSIONS, CHECK_RESULTS, configDir, DOCTOR_CHECKS, HELPER_OUTDATED, isOldBond, listedName, MACOS_MIN, stat, THIS_COMPUTER, VERSION } from "@manina/core"
import { compiled, remoteEndpoint } from "@manina/server"
import { networkInterfaces } from "node:os"
import { join } from "node:path"
import { creditRead } from "./command-context.ts"
import { colors, paint, printable, type Output } from "./output.ts"
import { fold } from "./fold.ts"
import { failedAs } from "./ran.ts"
import { FIX } from "./start.ts"
import { checkLatest, newerRelease, updateCheckOn, type Newer } from "./update.ts"

/** One thing `manina doctor` looked at: whether it is fine, what it saw, and when it is not, what to do next. */
export interface Check {
  name: "server" | "phone" | "bluetooth" | "iphone" | "mirroring" | "pointer" | "input" | "stream" | "screen" | "account" | "version"
  ok: boolean
  /** An unavailable feature that still allows the person to use the phone directly. */
  optional?: boolean
  /** A task is driving the phone now: nothing is broken, it is in use. */
  busy?: boolean
  saw: string
  /** `saw` in a few words, for a person when the check is fine. Not in the JSON. */
  brief?: string
  next?: string
  code?: FailureCode
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * What doctor says for a phone turned away for its pointer (`turnedAway`: the check that its pointer shows on the
 * mirrored picture failed, the device went on the refusal list in iphone.json and its pairing was dropped with it). From the picture alone, AssistiveTouch being off
 * cannot be told from a screen that hid the pointer or from another device having the keyboard, so these are the
 * checks to make, most likely first; then what lets the device in again.
 */
const pointerRefusedCheck = (): Check => ({
  name: "pointer",
  ok: false,
  saw: `the Bluetooth pointer did not show on the mirrored picture when it was checked, so ${THIS_COMPUTER} turned the phone away`,
  next:
    "on the iPhone, check, most likely first: " +
    "1) AssistiveTouch is on (Settings → Accessibility → Touch → AssistiveTouch; turn off Always Show Menu there to hide the floating dot while connected): without it an iPhone shows no pointer; " +
    "2) the screen is still: a playing video, a game or an animation can hide the pointer, so go to the Home Screen; " +
    "3) no other device on the same Apple Account has the Manina keyboard: turn its Bluetooth off. " +
    "Then run `manina iphone pair` (or /connect in `manina`): it lets the phone in again and opens the window to pair",
})

/** The first failed check, for the usage stats: which one, and for some of them which way it failed. */
function failureOf(c: Check): FailureCode {
  if (c.name === "phone" && c.saw === NO_ADB.saw) return "adb_not_found"
  if (c.name === "phone" && c.saw === ADB_SERVER.saw) return "adb_server_failed"
  if (c.name === "phone" && c.saw === OTHER_ADB.saw) return "adb_version_mismatch"
  if (c.name === "phone" && / is (unauthorized|no permissions)$/.test(c.saw)) return "unauthorized"
  if (c.name === "phone" && / is offline$/.test(c.saw)) return "offline"
  if (c.name === "phone") return c.saw.startsWith("several") ? "several_phones" : c.saw.startsWith("could not list") ? "server_refused" : "no_phone"
  if (c.name === "iphone") return c.saw.startsWith("not paired") ? "not_paired" : c.saw.startsWith("paired, not connected") ? "bluetooth_not_connected" : "phone_error"
  if (c.name === "bluetooth") return c.saw === HELPER_OUTDATED_SAW ? "helper_missing" : process.platform === "win32" && noKeyboardRadio(c.saw) ? "bluetooth_unsupported" : "bluetooth_not_connected"
  if (c.name === "pointer" && c.saw.includes(UNMEASURED)) return "uncalibrated"
  if (c.name === "mirroring") return c.saw.startsWith("the picture on") ? "other_device" : "not_mirroring"
  if (c.name === "account") return c.code ?? "account_unavailable"
  const by: Partial<Record<Check["name"], FailureCode>> = { server: "server_unreachable", pointer: "pointer_unseen", input: "phone_error", screen: "screenshot_failed" }
  return by[c.name] ?? "other"
}
const HELPER_OUTDATED_SAW = "the Bluetooth helper is older than this Manina"
const UNMEASURED = "pointer travel not measured on this iPhone"

/**
 * Whether this manina is the newest release, GitHub asked now (briefly: its answer from the last day otherwise). A
 * newer one is a note with the step that gets it, not a failure. Nothing when releases are not looked for.
 */
export async function versionCheck(o: Parameters<typeof newerRelease>[0] & { timeout?: number } = {}): Promise<{ check: Check; newer?: Newer } | undefined> {
  if (!updateCheckOn(o.env ?? process.env, o.compiled ?? compiled)) return undefined
  const answered = await checkLatest({ ...o, timeout: o.timeout ?? 3_000 })
  const newer = newerRelease(o)
  if (newer) return { check: { name: "version", ok: false, optional: true, saw: `manina ${newer.latest} is out (you have ${VERSION})`, next: newer.step }, newer }
  return { check: { name: "version", ok: true, saw: answered ? `${VERSION}, the newest` : `${VERSION}; could not ask GitHub for the newest` } }
}

/** This Mac's macOS (sw_vers), or nothing on another system or when it cannot be read. */
function macosVersion(): string | undefined {
  if (process.platform !== "darwin") return undefined
  const found = Bun.spawnSync(["/usr/bin/sw_vers", "-productVersion"], { stdout: "pipe", stderr: "ignore" })
  return (found.exitCode === 0 && found.stdout.toString().trim()) || undefined
}

/** On a Mac, its macOS against the oldest Manina runs on (MACOS_MIN): one line of the version check. */
export function macosCheck(productVersion = macosVersion()): Check | undefined {
  if (!productVersion) return undefined
  if (Number.parseInt(productVersion, 10) >= MACOS_MIN) return { name: "version", ok: true, saw: `macOS ${productVersion} (Manina needs macOS ${MACOS_MIN} or later)`, brief: `macOS ${productVersion}` }
  return {
    name: "version",
    ok: false,
    saw: `Manina needs macOS ${MACOS_MIN} or later; this Mac has macOS ${productVersion}`,
    next: "update macOS: System Preferences → Software Update",
  }
}

/** What is in the way of using the phone, one check at a time, each failure with the next thing to do. */
export async function doctor(out: Output, connectTo: (way?: Way) => Promise<Connection>, chosen?: string, version = () => versionCheck()): Promise<number> {
  const [checks, latest] = await Promise.all([diagnose(connectTo, chosen), version()])
  const macos = macosCheck()
  if (macos) checks.push(macos)
  if (latest) checks.push(latest.check)
  const failed = checks.some((c) => !c.ok && !c.optional)
  const phoneReady = !checks.some((c) => c.name !== "account" && !c.ok && !c.optional)
  stat("doctor_ended", doctorStat(checks, !failed))
  // The report, with the mark of each check in its color where the stream takes colors: the rest stays plain.
  // For a person, a check that is fine is one short line, and what wraps stands under itself.
  const report = (on: boolean, columns = Infinity) =>
    [
      ...checks.map((c) => {
        const mark = c.busy ? paint("turn", "busy", on) : c.ok ? paint("good", "ok  ", on) : c.optional ? paint("turn", "note", on) : paint("bad", "FAIL", on)
        const saw = out.person ? printable((c.ok && !c.busy && c.brief) || c.saw).split("\n").flatMap((line) => fold(line, columns - 17)) : [printable(c.saw)]
        return [`${mark}  ${c.name.padEnd(10)} ${saw.join("\n" + " ".repeat(17))}`, ...(c.next ? fold(`→ ${printable(c.next)}`, columns - 17, 2).map((row) => " ".repeat(17) + row) : [])].join("\n")
      }),
      "",
      failed
        ? phoneReady
          ? "Phone checks passed. Direct commands still work. Skydive uses a separate ChatGPT sign-in (`manina skydive check`)."
          : `Fix the first FAIL, then run \`manina doctor\` again.${checks.some((c) => c.name === "account" && !c.ok) ? "" : " Not clear what to do? `manina doctor --ask` has Manina's model look into it."}`
        : checks.some((c) => c.busy)
          ? "Nothing is broken: a task is using the phone (see above)."
          : 'Ready. Run `manina` and type a goal, or `manina run "GOAL"`.',
    ].flatMap((part, n) => (out.person && n > checks.length ? fold(part, columns) : part)).join("\n")
  const first = checks.find((c) => !c.ok && !c.optional)
  if (first) failedAs(failureOf(first))
  // For an agent, which reads the JSON: the newer release and what gets it, to tell the person.
  const newer = latest?.newer
  const data = { ready: !failed, phoneReady, checks: checks.map(({ brief: _, ...c }) => c), ...(newer && { update: { latest: newer.latest, current: newer.current, command: newer.command } }) }
  if (out.json) return failed ? out.fail(report(false), data) : (out.print(data, ""), 0)
  // A report that found something in the way: said where a failure is, and as it is, its first check too.
  if (failed) console.error(report(colors(process.stderr), process.stderr.columns))
  else console.log(report(colors(process.stdout), process.stdout.columns))
  return failed ? 1 : 0
}

export async function diagnose(connectTo: (way?: Way) => Promise<Connection>, chosen?: string): Promise<Check[]> {
  const checks: Check[] = []
  let api: Connection
  try {
    api = await connectTo()
    const health = await api.get<Health>("/health").catch(() => undefined)
    const hours = health?.started ? (Date.now() - health.started) / 3_600_000 : 0
    const since = !health?.started ? "" : hours < 1 ? ` for ${Math.max(1, Math.round(hours * 60))} min` : ` for ${Math.round(hours)} h`
    checks.push({ name: "server", ok: true, saw: `running${since}${health?.idle ? `; ends itself after ${health.idle} min unused` : ""}`, brief: `running${since}` })
    // Another Manina on that computer holds the Bluetooth name and shows a second receiver (an older server has no /others).
    const others = await api.get<{ said?: string; stop?: string }>("/others").catch(() => undefined)
    if (others?.said) checks.push({ name: "server", ok: false, saw: others.said.split("\n").slice(0, -1).join("\n"), next: `stop it: ${others.stop}` })
  } catch (error) {
    checks.push({ name: "server", ok: false, saw: message(error), next: `read ${join(configDir(), "server.log")}; \`manina serve --stop\`, then any command starts it again` })
    return checks
  }

  let list: DeviceList
  try {
    list = await api.get<DeviceList>("/devices")
  } catch (error) {
    checks.push({ name: "phone", ok: false, saw: `could not list devices: ${message(error)}`, next: "run `manina devices` to see the phones this computer reaches" })
    return checks
  }
  // An iPhone is listed as --phone takes it: "iphone" for the only one, "iphone:NAME" beside others. One named that
  // is the only one is that one, and the server says whether the name is right.
  // iphone:any (and iphone:all) stand for a choice among the iPhones: each of them is checked.
  const among = chosen === "iphone:any" || chosen === "iphone:all"
  const named = chosen?.startsWith("iphone:") && !among ? chosen : undefined
  let devices = list.devices.filter((d) =>
    among ? d.platform === "iphone" : !chosen || chosen === d.platform || (d.platform === "iphone" ? chosen === d.id : chosen.toLowerCase() === `${d.platform}:${d.id}`.toLowerCase()),
  )
  if (named && !devices.length) devices = list.devices.filter((d) => d.id === "iphone")
  /** What --phone takes for a phone listed. */
  const spec = (d: DeviceInfo) => (d.platform === "iphone" ? (named ?? d.id) : `${d.platform}:${d.id}`)
  if ((chosen === "android" || chosen === "iphone") && devices.length > 1) {
    const kind = chosen === "android" ? "Android phones" : "iPhones"
    checks.push({ name: "phone", ok: false, saw: `several ${kind}`, next: `name one: ${devices.map((d) => `--phone ${spec(d)}`).join(", ")}` })
    return checks
  }
  const ready = devices.filter((d) => d.state === "device")
  const iphones = devices.filter((d) => d.platform === "iphone")
  // The network of the computer the server runs on, when that is this one: a remote server's is not known here.
  const lan = iphones.length && !remoteEndpoint() ? localAddresses() : undefined
  for (const iphone of iphones) {
    // With several, each check says which iPhone it is about.
    const which = (check: Check) => (iphones.length > 1 ? { ...check, saw: `${spec(iphone)}: ${check.saw}` } : check)
    try {
      checks.push(...iphoneChecks(await api.get<IPhoneStatus>("/iphone?" + new URLSearchParams({ phone: spec(iphone) })), lan, list.mac).map(which))
    } catch (error) {
      checks.push(which({ name: "iphone", ok: false, saw: message(error), next: "check the connection with `manina iphone status`" }))
    }
  }
  // An Android phone not ready: what it lacks, and the step that gives it.
  for (const d of devices.filter((d) => d.platform === "android" && d.state !== "device")) checks.push(androidNotReady(d))
  const adbMissing = list.problems.some((p) => p.startsWith(`android: ${ADB_NOT_FOUND}`))
  // adb there but its server not started, or another adb stopping it: that, before anything about the phone.
  const adbTrouble = adbProblem(list.problems)
  if (adbTrouble && (!chosen || chosen.startsWith("android") || !devices.length)) checks.push(adbTrouble)
  if (adbTrouble === ADB_SERVER && !devices.length) {
    // The phone could not be looked for: the step is the server's, not "no phone".
  } else if (chosen && !devices.length) {
    checks.push(
      chosen.startsWith("android") && adbMissing
        ? NO_ADB
        : { name: "phone", ok: false, saw: `${chosen} was not found`, next: chosen.startsWith("android") ? ANDROID_STEPS : chosen.startsWith("simulator") ? simulatorStep(list.problems) : "check the phone name and connection with `manina devices`" },
    )
  } else if (devices.length === 0) {
    // Where no iPhone can be driven, an Android phone is the only way: its steps, from adb on.
    if (!list.mac) checks.push(adbMissing ? NO_ADB : { name: "phone", ok: false, saw: ["no phone found", ...list.problems].join("; "), next: ANDROID_STEPS })
    else checks.push({ name: "phone", ok: false, saw: ["no phone found", ...list.problems].join("; "), next: `an iPhone: ${FIX.iphone}. An Android phone: ${adbMissing ? `${FIX.adb} (adb is not installed), then ` : ""}${ANDROID_STEPS}` })
  }

  // An Android phone that is ready: whether it takes input from here (Xiaomi phones refuse it until a setting is on),
  // and whether its screen comes as video or as slower screenshots.
  for (const d of ready.filter((d) => d.platform === "android")) {
    try {
      checks.push(...androidChecks(await api.get<AndroidStatus>(`/android?phone=${encodeURIComponent(`android:${d.id}`)}`)))
    } catch (error) {
      checks.push({ name: "input", ok: false, saw: `android:${d.id}: ${message(error)}`, next: "run `manina doctor` again in ten seconds; if it says the same, look at the phone" })
    }
  }

  // One look at each phone that is ready, with its text read: the picture and the text reader both work.
  for (const d of ready) {
    const phone = spec(d)
    try {
      const screen = await api.get<Screen>(`/phones/screen?text=1&phone=${encodeURIComponent(phone)}`)
      checks.push({ name: "screen", ok: true, saw: `${phone}: ${screen.width} x ${screen.height}, ${screen.text?.length ?? 0} pieces of text read` })
    } catch (error) {
      // Holding the iPhone first checks that its pointer shows on the picture. When that check failed here, the
      // status says whether the phone was turned away for it.
      if (d.platform === "iphone" && error instanceof ServerError && error.code === "other_device") {
        const refused = await api.get<IPhoneStatus>("/iphone?" + new URLSearchParams({ phone })).then(turnedAway, () => false)
        if (refused) {
          checks.push(pointerRefusedCheck())
          continue
        }
      }
      const said = message(error)
      // Several iPhones, and this one's pointer did not show on a picture not known to be its own: nothing was turned away.
      if (d.platform === "iphone" && error instanceof ServerError && error.code === "other_device" && said.startsWith("the pointer of iphone:")) {
        checks.push({ name: "pointer", ok: false, saw: `${phone}: ${said}`, next: "on each iPhone, check that it mirrors to its own name (Control Centre → Screen Mirroring → Manina NAME) and that AssistiveTouch is on; then run `manina doctor` again" })
        continue
      }
      // A phone paired before: its pointer was hidden (a sheet, a moving screen), and its pairing is kept.
      if (d.platform === "iphone" && error instanceof ServerError && error.code === "pointer_unseen" && said.startsWith("the pointer of iphone:")) {
        // Nothing changed on the picture while the pointer moved: no AssistiveTouch button, so that comes first.
        const off = said.includes("Turn AssistiveTouch on first")
        checks.push({
          name: "pointer",
          ok: false,
          saw: `${phone}: ${said}`,
          next: off
            ? "on the iPhone, Settings → Accessibility → Touch → AssistiveTouch on (turn off Always Show Menu there to hide the floating dot while connected), then run `manina doctor` again; it is on: close what is over the iPhone's screen (or go to the Home Screen)"
            : "close what is over the iPhone's screen (or go to the Home Screen; turning off Settings → Accessibility → Touch → AssistiveTouch → Always Show Menu hides the floating dot while connected) and run `manina doctor` again; still so: on the iPhone, Settings → Accessibility → Touch → AssistiveTouch on",
        })
        continue
      }
      // A task (or a quick command) holds the phone: nothing is broken, and a person who thinks the task is stuck
      // is told which one it is and how to end it.
      if (error instanceof ServerError && error.code === "busy") {
        checks.push(await busyCheck(api, phone, said))
        continue
      }
      const readerMissing = error instanceof ServerError && error.stage === "iphone.ocr" && (error.code === "unsupported" || error.code === "helper_missing")
      checks.push({
        name: "screen",
        ok: false,
        optional: readerMissing,
        saw: `${phone}: ${said}`,
        next: readerMissing
          ? "the screen commands still work without --text: look at the picture instead"
          : "run `manina doctor` again in ten seconds; if it says the same, look at the phone",
      })
    }
  }

  checks.push(await accountCheck(api))
  return checks
}

/** The phone `phone` is in use: the task on it, by the start of its id and its goal, and how to follow or end it. */
async function busyCheck(api: Connection, phone: string, said: string): Promise<Check> {
  const runs = await api.get<LiveRuns>("/runs").then((r) => r.runs, () => [])
  const own = runs.filter((r) => r.local === phone)
  const [run, ...more] = own.length ? own : runs
  if (!run) return { name: "screen", ok: true, busy: true, saw: `${phone}: busy: ${said.replace(/:.*$/, "")}`, next: "wait a few seconds, then run `manina doctor` again" }
  if (more.length) return { name: "screen", ok: true, busy: true, saw: `${phone}: busy: ${runs.length} tasks are running`, next: "`manina runs` lists them; `manina stop --run ID` ends one, from any terminal" }
  return {
    name: "screen",
    ok: true,
    busy: true,
    saw: `${phone}: busy: task ${run.id.slice(0, 8)} is running (${run.goal}), ${run.steps} steps so far`,
    next: "`manina ask` says how far it is; `manina stop` ends it, from any terminal",
  }
}

/** The steps that make an Android phone seen by adb. */
const ANDROID_STEPS = `${USB_DEBUGGING}; plug it in with a USB cable that carries data, unlock it and tap Allow on "Allow USB debugging?"${process.platform === "win32" ? `; ${WINDOWS_DRIVER}` : ""}; or ${WIFI_AGAIN}`

const NO_ADB: Check = {
  name: "phone",
  ok: false,
  saw: "adb is not installed: an Android phone is driven through it",
  next: `run \`manina android setup\` (it downloads Google's platform-tools for Manina); then ${ANDROID_STEPS}`,
}

const ADB_SERVER: Check = { name: "phone", ok: false, saw: "adb could not start its server, so no Android phone could be looked for", next: ADB_SERVER_FAILED }
const OTHER_ADB: Check = { name: "phone", ok: false, saw: "another adb of a different version keeps stopping this one's server (the phone's link drops each time)", next: ADB_TWO_VERSIONS }

/** What the server's list says went wrong with adb itself, as a check: its server not started, or another adb in the way. */
export function adbProblem(problems: string[]): Check | undefined {
  if (problems.some((p) => p.startsWith("android: ") && p.includes(ADB_TWO_VERSIONS))) return OTHER_ADB
  if (problems.some((p) => p.startsWith("android: ") && p.includes(ADB_SERVER_FAILED))) return ADB_SERVER
  return undefined
}

/** An Android phone adb lists, not ready: what it lacks and what gives it. */
/** A simulator asked for and not listed: why simctl did not run, when the server said so; else boot one. */
function simulatorStep(problems: string[]): string {
  return problems.find((p) => p.startsWith("simulator: "))?.slice("simulator: ".length) ?? "boot one in Xcode or with `xcrun simctl boot NAME`, then see `manina devices`"
}

function androidNotReady(d: DeviceInfo): Check {
  const saw = `android:${d.id} is ${d.state ?? "not ready"}`
  if (d.state === "unauthorized") return { name: "phone", ok: false, saw, next: `unlock the phone and ${FIX.unauthorized}; no prompt: unplug it and plug it in again (or Developer options → Revoke USB debugging authorizations, then plug it in)` }
  if (d.state === "no permissions") return { name: "phone", ok: false, saw, next: "this computer may not open the phone's USB port: add the udev rules for Android phones (the android-udev-rules package), then plug it in again" }
  return { name: "phone", ok: false, saw, next: overWifi(d.id) ? WIFI_AGAIN : "unplug the phone and plug it in again, with USB debugging on" }
}

/** An Android phone: input from this computer, and the stream. */
export function androidChecks(s: AndroidStatus): Check[] {
  return [
    s.input
      ? { name: "input", ok: true, saw: `${s.phone}: takes taps and keys${s.touchscreen ? " (through a touch screen of its own)" : ""}` }
      : { name: "input", ok: false, saw: `${s.phone}: refuses taps and keys from this computer`, next: s.help },
    s.screen === "stream"
      ? { name: "stream", ok: true, saw: `${s.phone}: the screen arrives as video` }
      : { name: "stream", ok: false, optional: true, saw: `${s.phone}: screenshots`, next: s.note },
  ]
}

/** Interfaces that are not a Wi-Fi or a wired network the iPhone can be on: VPNs, virtual machines, containers, AirDrop. */
const VIRTUAL = /^(utun|ipsec|ppp|bridge|vboxnet|vmnet|docker|awdl|llw|anpi|ap\d|vEthernet|VirtualBox|VMware|Tailscale|ZeroTier)/i

/**
 * This computer's IPv4 addresses on a local network (Wi-Fi or Ethernet, private addresses only): the iPhone mirrors
 * only from the same network, so none at all is a reason for no picture.
 */
export function localAddresses(nets: ReturnType<typeof networkInterfaces> = networkInterfaces()): string[] {
  const found: string[] = []
  for (const [name, list] of Object.entries(nets)) {
    if (VIRTUAL.test(name)) continue
    for (const a of list ?? []) {
      if (a.family !== "IPv4" || a.internal) continue
      const [x, y] = a.address.split(".").map(Number) as [number, number]
      if (x === 10 || (x === 172 && y >= 16 && y < 32) || (x === 192 && y === 168)) found.push(a.address)
    }
  }
  return found
}

/**
 * Said with the step to pair: an iPhone that paired this computer before can keep it under AssistiveTouch's
 * Bluetooth Devices, and then leaves it out of Settings → Bluetooth even after it was forgotten there (reproduced on
 * our test iPhone with a Windows PC: it appeared at once once forgotten there).
 */
const NOT_LISTED = "; not listed there: forget it first under Settings → Accessibility → Touch → AssistiveTouch → Devices → Bluetooth Devices"

/**
 * The iPhone's three links: Bluetooth on this computer, the phone listening to it, and its screen arriving. `lan`:
 * this computer's addresses on a local network, when the server runs here (undefined when not known).
 */
export function iphoneChecks(s: IPhoneStatus, lan?: string[], mac?: MacState): Check[] {
  const checks: Check[] = []
  const firewall = mac?.windows?.firewall
  const app = appName(mac)
  const on = s.bluetooth === "powered on"
  const outdated = s.bluetooth === HELPER_OUTDATED
  checks.push({ name: "bluetooth", ok: on, saw: outdated ? HELPER_OUTDATED_SAW : s.bluetooth, ...(on ? {} : { next: outdated ? "build it again (./native/build.sh) or install Manina again, then restart the server (`manina serve --stop`)" : process.platform === "win32" && noKeyboardRadio(s.bluetooth) ? keyboardRadioNext(s.bluetooth) : process.platform === "win32" ? "on this PC, turn Bluetooth on: Settings → Bluetooth & devices" : "on this Mac, turn Bluetooth on: Control Centre → Bluetooth (and allow Manina in System Settings → Privacy & Security → Bluetooth)" }) })
  // Not paired because the phone was turned away for its pointer: the pointer, not pairing, is what to see to first.
  if (turnedAway(s)) checks.push(pointerRefusedCheck())
  else if (!s.paired && isOldBond(s.stage)) {
    // Windows held a pairing the iPhone lost: said plainly, with what was done about it.
    checks.push({ name: "iphone", ok: false, saw: `not paired with ${THIS_COMPUTER}: ${s.stage}`, next: `run \`manina iphone pair\`, then on the iPhone: Settings → Accessibility → Zoom on at 1.0×, Control Centre → Screen Mirroring → ${s.receiver}, and Settings → Bluetooth → ${s.keyboardName ?? listedName()} → Pair${NOT_LISTED}` })
  } else if (!s.paired) {
    checks.push({ name: "iphone", ok: false, saw: `not paired with ${THIS_COMPUTER}`, next: `run \`manina\` and type /connect (or \`manina iphone pair\`), then on the iPhone: Settings → Accessibility → Zoom on at 1.0×, Control Centre → Screen Mirroring → ${s.receiver}, and Settings → Bluetooth → ${s.keyboardName ?? listedName()} → Pair${NOT_LISTED}` })
  } else if (!s.keyboard && s.inputLost) {
    // Connected over Bluetooth, but what was sent did not move the pointer on the picture (the server tries a new helper itself).
    checks.push({ name: "iphone", ok: false, saw: `paired, but its pointer does not move: ${s.stage}`, next: "on the iPhone, turn Bluetooth off and on (Settings → Bluetooth), or restart the server with `manina serve --restart`" })
  } else if (!s.keyboard) {
    const another = s.mirroring || s.stage.includes("not let in")
      ? `; pairing an additional iPhone instead? Run \`manina iphone pair <name>\` and use \`--phone iphone:<name>\` so iphone:${s.name} stays paired`
      : ""
    checks.push({ name: "iphone", ok: false, saw: `paired, not connected${s.stage ? ` (${s.stage})` : ""}`, next: `it links again by itself once the iPhone is unlocked near ${THIS_COMPUTER}: ask the person to unlock it, then run \`manina doctor\` once more (running it again and again does not link it)${another}` })
  } else checks.push({ name: "iphone", ok: true, saw: s.touch === "available" ? "paired, listening to the keyboard and touch screen" : "paired, listening to the keyboard and pointer" })
  checks.push(
    s.mirroring
      ? { name: "mirroring", ok: true, saw: `on${s.model ? ` (${s.model})` : ""}` }
      : s.otherPicture
        ? // Nothing was turned away for it: the right name is to be chosen on each phone.
          { name: "mirroring", ok: false, saw: `the picture on "${s.receiver}" is the iPhone "${s.otherPicture}"`, next: `on the iPhone "${s.otherPicture}": Control Centre → Screen Mirroring → ${s.otherReceiver ?? (s.otherPicture === "main" ? "Manina" : `Manina ${s.otherPicture}`)}; on this one: Control Centre → Screen Mirroring → ${s.receiver}` }
        : firewall === "not_allowed" || firewall === "asking"
          ? { name: "mirroring", ok: false, saw: `${mirroringOff(s)}: Windows Firewall does not let the iPhone's screen in to the receiver`, next: firewall === "asking" ? "choose Yes on Windows' administrator prompt on this PC: it makes the receiver's rule" : "run `manina iphone pair` and choose Yes on Windows' administrator prompt (or install Manina again: its installer makes the rule)" }
        : s.localNetwork === "denied" && !mac?.windows
          ? { name: "mirroring", ok: false, saw: `${mirroringOff(s)}: macOS keeps ${app} off the local network, so the iPhone does not list "${s.receiver}"`, next: `System Settings → Privacy & Security → Local Network → turn on ${app} (or start Manina from Terminal), then \`manina serve --stop\` and \`manina iphone pair\`` }
        : !mac?.windows && (mac?.firewall === "not_allowed" || mac?.firewall === "asking" || mac?.firewall === "block_all")
          ? { name: "mirroring", ok: false, saw: `${mirroringOff(s)}: ${mac.firewall === "block_all" ? "this Mac's firewall blocks all incoming connections" : "this Mac's firewall does not let the iPhone's screen in to the receiver"}`, next: mac.firewall === "block_all" ? "System Settings → Network → Firewall → Options → turn off “Block all incoming connections”" : mac.firewall === "asking" ? "enter your password on this Mac's prompt: it lets the receiver in" : "run `manina iphone pair` and enter your password on the Mac's prompt: it lets the receiver in through the firewall" }
        : lan && !lan.length
          ? { name: "mirroring", ok: false, saw: `${mirroringOff(s)}, and ${THIS_COMPUTER} is on no Wi-Fi or local network`, next: `connect ${THIS_COMPUTER} to the Wi-Fi the iPhone is on, then ${mirrorAgain(s)}` }
          : { name: "mirroring", ok: false, saw: mirroringOff(s), next: `${mirrorAgain(s)}. The iPhone must be on the same Wi-Fi as ${THIS_COMPUTER}${lan ? ` (${THIS_COMPUTER} is at ${lan.join(", ")})` : ""}: on the iPhone, Settings → Wi-Fi` },
  )
  // Paired, the travel still another iPhone's: taps may land off (each is corrected on the picture), so a note, not a FAIL.
  if (s.keyboard && s.touch) {
    const setup = "Settings → Accessibility → Zoom on at 1.0×, with Maximum Zoom Level at its lowest, Show While Mirroring on and Zoom Controller hidden"
    const pointer = "Turn on AssistiveTouch under Accessibility → Touch for the pointer."
    if (s.zoomPending) checks.push({ name: "input", ok: false, saw: "input paused for a physical display check",
      next: `Check the iPhone itself. If magnified, choose Zoom Out. Once at 1.0×, run manina iphone confirm-zoom ${s.name}` })
    else checks.push({ name: "input", ok: true, saw: s.touch === "available"
      ? `touch subscribed. Use ${setup}. Check the phone itself for magnification. If magnified, choose Zoom Out. The first model tap checks for a response.`
      : s.touch === "fallback"
        ? `pointer selected after no visible response to touch. ${pointer} To retry touch, use ${setup} and pair again.`
        : `pointer only. ${pointer} For touch, use ${setup}. For an old pairing, forget the computer in Bluetooth settings and pair again.`,
      ...(s.touch === "available" && { brief: "takes touch" }) })
  }
  if (s.paired && s.touch !== "available" && s.pointer?.from === "default") {
    checks.push({ name: "pointer", ok: false, optional: true, saw: `${UNMEASURED}${s.pointer.note ? `: ${s.pointer.note}` : ""}`, next: `on the iPhone, go to the Home Screen, then run \`manina iphone pointer ${s.name} measure\`` })
  }
  return checks
}

/** Why an iPhone's picture is not coming, as far as this Mac can tell. */
export const mirroringOff = (s: IPhoneStatus) =>
  s.mirroringLost === "catching_up" ? "coming back: the server started again and is catching up with the picture (`manina wait --ready`)" : s.mirroringLost === "no_picture" ? "off: the iPhone mirrors here, but no picture arrives" : s.mirroringLost === "restart" ? "off: the server restarted since it last mirrored" : s.mirroringLost === "stopped" ? "off: it mirrored and stopped" : "off: there is no picture"

/** What brings an iPhone's picture back: its receiver chosen on the phone, which a locked phone cannot do. */
export const mirrorAgain = (s: IPhoneStatus) =>
  s.mirroringLost === "no_picture"
    ? `on the iPhone: Control Centre → Screen Mirroring → Stop Mirroring, then choose ${s.receiver ?? "Manina"} again`
    : `on the iPhone: Control Centre → Screen Mirroring → ${s.receiver ?? "Manina"} (needed again after a server restart other than manina serve --restart; if the phone is locked or asleep, wake and unlock it first)`

async function accountCheck(api: Connection): Promise<Check> {
  const next = "sign in with `manina login` (eligible new accounts get $0.10 signup credit). Agents should wait for sign-in before acting."
  let state: AuthState
  try {
    state = await api.get<AuthState>("/auth")
  } catch (error) {
    return { name: "account", ok: false, saw: message(error), next: "run `manina doctor` again in ten seconds" }
  }

  // Match resolveBrain's defaults. An unrelated Manina balance says nothing about another provider.
  const connected = (id: string) => state.providers.some((p) => p.id === id && p.connected)
  const actor = state.config?.actor ?? (!connected("manina") && connected("typesafe") ? "typesafe" : "manina")
  const planner = state.config?.planner ?? (actor === "manina" ? "manina" : "none")
  for (const model of [actor, planner]) {
    if (model === "none") continue
    const provider = model.split("/")[0]!
    if (connected(provider)) continue
    if (provider === "manina") return { name: "account", ok: false, code: "signed_out", saw: "not signed in to Manina for the selected model", next }
    return { name: "account", ok: false, code: "model_not_connected", saw: `${provider} is not connected`, next: "check the selected models with `manina model`" }
  }
  if (actor !== "manina" && planner !== "manina") return { name: "account", ok: true, saw: `connected for ${actor}` }

  try {
    const account = await api.get<Account>("/account")
    creditRead(account)
    const { text, status, price } = credit(account)
    const saw = `signed in to Manina, ${text}`
    if (account.renewal) return { name: "account", ok: false, saw: `${saw}, but ${account.renewal}`, next: "then run `manina doctor` again" }
    if (status === "unavailable") return { name: "account", ok: false, saw, next: "check the balance again with `manina auth`" }
    if (actor !== "manina") {
      if (!account.balanceMicroUsd && !account.freeCredit?.remainingMicroUsd) return { name: "account", ok: false, code: "out_of_credit", saw: `${saw} · no credit for planning`, next: CREDIT_HELP }
      return { name: "account", ok: true, saw: `${saw} · planning cost varies with the request` }
    }
    const cost = `one Step or Find (${usd(price)})`
    if (status === "insufficient") return { name: "account", ok: false, code: "out_of_credit", saw: `${saw} · insufficient for ${cost}`, next: CREDIT_HELP }
    return { name: "account", ok: true, saw: `${saw} · enough for ${cost}. Planning is billed separately.`, brief: saw }
  } catch (error) {
    // The sign-in ran out: only then is signing in what helps.
    if (error instanceof ServerError && error.code === "signed_out") return { name: "account", ok: false, code: "signed_out", saw: "signed out of Manina", next }
    // An older Google or Apple sign-in that cannot reach Google to be renewed: the message says to sign in again, which
    // helps where the network does not.
    const said = message(error)
    if (/run `manina login` once/.test(said)) return { name: "account", ok: false, saw: `signed in to Manina, balance unknown: ${said}`, next: "run `manina login` once, then `manina doctor` again; the direct commands still work" }
    // Offline, or the account service did not answer: the balance is not known, and the sign-in is not the problem.
    return { name: "account", ok: false, saw: `signed in to Manina, balance unknown: ${said}`, next: "check this computer's network, then run `manina doctor` again; the direct commands still work" }
  }
}

/** How each check of a doctor came out, for the usage stats: the worst of its lines, "none" when it did not run. */
export function doctorStat(checks: Check[], ready: boolean): Props<"doctor_ended"> {
  const rank = { none: 0, ok: 1, warn: 2, fail: 3 } as const
  const out: Record<string, (typeof CHECK_RESULTS)[number]> = Object.fromEntries(DOCTOR_CHECKS.map((name) => [name, "none"]))
  for (const c of checks) {
    const result = c.ok ? "ok" : c.optional ? "warn" : "fail"
    if (rank[result] > rank[out[c.name] ?? "none"]) out[c.name] = result
  }
  // The common version field carries the CLI release, even when the version check failed.
  const { version, ...rest } = out
  return { ready, ...rest, version_check: version! }
}
