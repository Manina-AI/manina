// What every interface says about connecting a phone, in the same words: an iPhone's three checks (Bluetooth,
// keyboard and pointer, mirroring) with the one thing to do next, the steps to connect one from a Mac, and the few
// words for the phone under the input box. The terminal interface, the page and `manina iphone pair` draw these.

import { overWifi, USB_DEBUGGING, WIFI_AGAIN, WINDOWS_DRIVER, type DeviceInfo, type DeviceList, type IPhoneStatus, type MacState, type SettingsPane } from "@manina/contracts"

/** A step done, the one being waited on now, one still to come, one to see to beside the others, or one that failed. */
export type Mark = "done" | "now" | "todo" | "warn" | "fail"

export interface ConnectStep {
  /** What the step is, the same across polls: the session times how long the one waited on has been so. */
  key: "bluetooth" | "accessibility" | "pair" | "assistive" | "mirroring"
  where: "Mac" | "PC" | "iPhone"
  /** What to do there, with the exact menu path. */
  what: string
  mark: Mark
  /** Said beside it, dimmed: what may help that cannot be seen from here. */
  aside?: string
  /** A paired iPhone should reconnect without another tap on Pair. */
  reconnect?: boolean
  /** Mirroring chosen before Bluetooth, on a first pairing: Zoom is set on the way to it. */
  first?: boolean
  /** The most common cause, said when the step has been waited on for a while. */
  stuck?: string
  /** The System Settings pane that is where this is done. */
  pane?: SettingsPane
}

/** An iPhone's three links, each up or not, and the one thing to do next when one is not. */
export interface Checks {
  bluetooth: boolean
  keyboard: boolean
  mirroring: boolean
  next?: string
}

/** The phone under the input box: what it is called and whether it is ready, or what it lacks. */
export interface PhoneSummary {
  text: string
  ready: boolean
  /** There is a phone at all. */
  any: boolean
}

/** How long the step waited on is let be before its most common cause is said, in ms. */
export const hintAfterMs = (step: ConnectStep) => step.key === "mirroring" && !step.first ? 5_000 : 20_000

/** The Bluetooth helper is older than this Manina (`HELPER_OUTDATED` in the core). */
const outdated = (bluetooth: string) => bluetooth.startsWith("the Bluetooth helper is older")

/**
 * Windows could not advertise the keyboard (the helper's "could not advertise: Aborted" and the like). The helper
 * tries again by itself, so starting it again does not help; turning Bluetooth off and on does (the helper advertises
 * again when it comes back on), and restarting the PC when that does not.
 */
export const notAdvertised = (bluetooth: string) => /could not (?:publish|advertise)|advertising stopped/.test(bluetooth)

/** A PC with no Bluetooth, or one that cannot act as a keyboard (the helper's words): nothing on the PC changes that. */
export const noKeyboardRadio = (bluetooth: string) => /no Bluetooth adapter|cannot act as a keyboard/.test(bluetooth)
/** What to do on such a PC: Windows sees no adapter when it is only turned off or has no driver, so that is looked at first. */
export const keyboardRadioNext = (bluetooth: string) =>
  `${/no Bluetooth adapter/.test(bluetooth)
    ? "Windows finds no Bluetooth on this PC. Look in Device Manager → Bluetooth first: turned off there or in the BIOS, or without its driver, it is not found. If this PC has none"
    : "this PC's Bluetooth cannot be a keyboard for an iPhone. What works instead"}: an Android phone over USB (no Bluetooth needed), or the iPhone on another Mac or PC that has Bluetooth, used from here (\`manina remote setup\` there). A USB Bluetooth 5 adapter, with any built-in one turned off in Device Manager, may work too: the ASUS USB-BT500 is reported to (not tried by us), cheap 4.0 ones sold with a CSR chip are not`

/** The phone was turned away: its pointer did not show on its mirrored picture, so its device was refused. */
export const turnedAway = (s: Pick<IPhoneStatus, "paired" | "stage">) => !s.paired && s.stage.startsWith("turned away")

/**
 * A first pairing, until the phone's touch or pointer was checked: Zoom, then mirroring, then Bluetooth. Bluetooth is
 * last because the check starts by itself as soon as both are there, and turns away a phone that Zoom or AssistiveTouch
 * is not yet on for. A phone paired before links again by itself, and only has to mirror.
 */
export const firstPairing = (s: Pick<IPhoneStatus, "paired" | "pointerSeen"> | undefined) => !s?.paired || s.pointerSeen === false

/** A new pairing attempt failed or the Mac cleared the previous pairing. */
const retryOnMac = (s: IPhoneStatus) => /forgotten this Mac|pair again on the iPhone|^Bluetooth pairing failed/.test(s.stage)

/** The pointer picker filters out a Mac's ordinary Bluetooth entry on our test iPhone. */
export const macPicker = "If the Mac appears twice, before tapping either row open Settings → Accessibility → Touch → AssistiveTouch → Devices → Bluetooth Devices. Choose the keyboard there only if you can identify a single match."

/** A saved pairing can outlive the one on the phone. Only the iPhone shows the unsupported-device alert. */
export function macPairingHelp(s: IPhoneStatus, mac?: MacState): string | undefined {
  if (mac?.windows || !mac?.bluetoothName || s.keyboard || !s.advertising || s.bluetooth !== "powered on") return
  const name = mac.bluetoothName
  if (retryOnMac(s))
    return `In Settings → Bluetooth, tap the same entry again and choose Pair. ${macPicker} Confirm only a request from this Mac.`
  // Tapping the Mac's row once paired never connects: iOS says this Mac is not supported and forgets the pairing
  // (reproduced on our test iPhone, twice), so the next step was a new pairing.
  if (s.paired) return macReconnect(`“${name}”`)
}

/**
 * A paired iPhone that is not connected to a Mac: this Mac reaches for it by itself. Its row under Settings →
 * Bluetooth is not to be tapped: iOS answers that this Mac is not supported and forgets the pairing.
 */
export const macReconnect = (name: string) =>
  `Keep the iPhone unlocked near this Mac: it reconnects by itself. Do not tap ${name} in Settings → Bluetooth: iOS answers that this Mac is not supported and forgets the pairing. If ${name} is no longer under My Devices there, pair again.`

/**
 * On a Mac, beside the advertised name: what else the iPhone may list Manina's keyboard as, and the row that is
 * not it. On our test iPhone a Mac's keyboard it had never reached was listed as Manina; one it had reached before was
 * listed under the Mac's computer name, and so was the Mac's own Bluetooth, which iOS said is not supported (Manina
 * heard nothing).
 */
export const macOwnRow = (mac?: MacState) => {
  const name = mac?.bluetoothName ? `“${mac.bluetoothName}”` : "this Mac's computer name"
  return `${name} if this iPhone reached it before. ${macPicker} Already tried one? One is this Mac's own Bluetooth (iOS says it is not supported): tap the other only if you know which it is. Once paired, tap neither again. If only “Mac” appears, pause other nearby copies of Manina and reopen Bluetooth before choosing`
}

/** What the iPhone is called in a few words: "iPhone", or "iPhone work" for iphone:work beside others. */
export function iphoneLabel(device: Pick<DeviceInfo, "id">): string {
  return device.id === "iphone" ? "iPhone" : `iPhone ${device.id.slice("iphone:".length)}`
}

/** Windows: what keeps the iPhone's screen out at the firewall, said beside the step to mirror. */
const firewallAside = (firewall?: "allowed" | "asking" | "not_allowed") =>
  firewall === "asking"
    ? "first Yes on Windows' administrator prompt on this PC: it lets the iPhone's screen in"
    : firewall === "not_allowed"
      ? "Windows Firewall keeps the screen out: run `manina iphone pair` and choose Yes on Windows' administrator prompt"
      : undefined

/** The name the iPhone shows this computer's keyboard under in its Bluetooth settings: as advertised by the server. */
export const listedAs = (s?: IPhoneStatus, mac?: MacState, fallback = "Manina") => mac?.windows?.name ?? s?.keyboardName ?? fallback

export const windowsRow = (name: string) => name.toLowerCase() === "manina"
  ? "If several entries match this PC, pause other nearby copies of Manina and reopen Bluetooth."
  : `Choose only “${name}”. Skip any “Manina” rows in Bluetooth.`

/** The app the server was started from as System Settings lists it: its bundle's name when known ("Visual Studio Code", not "vscode"). */
export const appName = (mac: MacState | undefined) => mac?.appPath?.split("/").pop()?.replace(/\.app$/, "") || mac?.app || "your terminal"

/** A Mac: what keeps the iPhone's screen out (Local Network privacy, the firewall), said beside the step to mirror. */
const macAside = (s: IPhoneStatus | undefined, mac: MacState | undefined) =>
  s?.localNetwork === "denied"
    ? `first System Settings → Privacy & Security → Local Network → turn on ${appName(mac)}: without it macOS keeps this Mac's receiver off the Wi-Fi`
    : mac?.firewall === "asking"
      ? "first enter your password on this Mac's prompt: it lets the iPhone's screen in through the firewall"
      : mac?.firewall === "not_allowed"
        ? "this Mac's firewall keeps the screen out: run `manina iphone pair` and enter your password on the Mac's prompt"
        : mac?.firewall === "block_all"
          ? "this Mac's firewall blocks all incoming connections: System Settings → Network → Firewall → Options → turn off “Block all incoming connections”"
          : undefined

/** The steps to connect an iPhone to this computer; `s` is the iPhone's status, when the server holds one yet. */
export function connectSteps(s: IPhoneStatus | undefined, mac: MacState | undefined): ConnectStep[] {
  const app = mac?.app ?? "your terminal"
  // A Windows PC is listed on the iPhone under its own name, and turns Bluetooth on in its Settings.
  const pc = mac?.windows
  const where = pc ? "PC" : "Mac"
  const here = pc ? "this PC" : "this Mac"
  const name = listedAs(s, mac)
  const steps: ConnectStep[] = []
  const bt = s?.bluetooth ?? "starting"
  const btOn = bt === "powered on"
  // Whom macOS asks about Bluetooth for: the app the server was started from, or Manina itself.
  const bluetoothApp = s?.bluetoothOwn ? "Manina" : app
  steps.push(
    pc && btOn && s && !s.paired && !s.keyboard && s.advertising === false
      ? { key: "bluetooth", where, what: "wait for the Bluetooth keyboard to appear", mark: "now", aside: "keep Windows Settings closed", stuck: "Still waiting? Turn Bluetooth off and on in Quick Settings, then close Windows Settings." }
      : btOn
      ? { key: "bluetooth", where, what: "Bluetooth on, permission given", mark: "done" }
      : bt === "powered off"
        ? pc
          ? { key: "bluetooth", where, what: "Settings → Bluetooth & devices → turn Bluetooth on", mark: "now" }
          : { key: "bluetooth", where, what: "Control Centre → Bluetooth → turn it on", mark: "now", pane: "bluetooth" }
        : bt === "permission denied"
          ? { key: "bluetooth", where: "Mac", what: `System Settings → Privacy & Security → Bluetooth → turn on ${bluetoothApp}`, mark: "now", pane: "bluetooth-privacy", stuck: "Turned it on and it still says so? Run `manina serve --stop`, then open manina again." }
          : pc && notAdvertised(bt)
            ? { key: "bluetooth", where, what: "Settings → Bluetooth & devices → turn Bluetooth off, then on again", mark: "now", aside: bt, stuck: "Still says so? Restart this PC." }
          : pc && noKeyboardRadio(bt)
            ? { key: "bluetooth", where, what: keyboardRadioNext(bt), mark: "fail", aside: bt }
          : outdated(bt)
            ? { key: "bluetooth", where, what: "install Manina again: its Bluetooth helper is older than this Manina", mark: "fail" }
            : {
                key: "bluetooth",
                where,
                what: "Bluetooth on, permission given",
                mark: "now",
                // Unknown on a Mac: macOS may be asking right now whether the app may use Bluetooth.
                aside: bt === "unknown" && !pc ? `checking — if the Mac asks whether ${bluetoothApp} may use Bluetooth, click Allow` : bt === "starting" || bt === "unknown" || bt === "resetting" ? "checking" : bt,
                stuck: `${bt === "unknown" && !pc ? `If the Mac asks whether ${bluetoothApp} may use Bluetooth, click Allow. ` : ""}Bluetooth does not start? Run \`manina serve --stop\`, then open manina again.`,
              },
  )
  // The Mac's own prompt comes while a phone pairs: it is clicked for the person when the app may click.
  if (mac?.accessibility !== undefined && !s?.keyboard) {
    steps.push(
      mac.accessibility
        ? { key: "accessibility", where: "Mac", what: `${app} may click Connect for you (Accessibility)`, mark: "done" }
        : { key: "accessibility", where: "Mac", what: `System Settings → Privacy & Security → Accessibility → turn on ${app}`, mark: "warn", aside: "or click Connect when the Mac asks", pane: "accessibility" },
    )
  }
  const away = s !== undefined && turnedAway(s)
  const help = s && macPairingHelp(s, mac)
  const pair: ConnectStep = away
    ? { key: "pair", where: "iPhone", what: "its pointer did not show on the mirrored picture, so it was turned away", mark: "fail", aside: "turn AssistiveTouch on, then /connect" }
    : s?.keyboard
      ? { key: "pair", where: "iPhone", what: `Settings → Bluetooth → ${name} → Pair`, mark: "done" }
      : s?.paired && (pc || !retryOnMac(s))
        ? { key: "pair", where: "iPhone", reconnect: true, what: `unlock it and keep it near ${here}: it reconnects by itself`, mark: "todo", stuck: help ?? (pc ? `Still not connected? On the iPhone, Settings → Bluetooth: ${name} should say Connected; tap it if not.` : macReconnect(mac?.bluetoothName ? `“${mac.bluetoothName}”` : name)) }
        : {
            key: "pair",
            where: "iPhone",
            what: `Settings → Bluetooth → ${name} → Pair`,
            mark: "todo",
            aside: [
              pc ? `${windowsRow(name)} Keep Windows Settings closed to avoid a second listing. Tap Pair on the iPhone. Not listed, or nothing happens when you tap it? Go back, open Bluetooth again and tap it again` : `or ${macOwnRow(mac)}; an iPhone on this Mac's Apple Account connects by itself, with no tap; not listed? go back and open Bluetooth again`,
              // An iPhone that was paired with this computer before hides it from Settings → Bluetooth while the old
              // entry is under AssistiveTouch's devices: said from the start, not after the wait.
              ...(s?.pairedBefore ? [`not listed? forget ${name} first under Accessibility → Touch → AssistiveTouch → Devices → Bluetooth Devices`] : []),
            ].join("; "),
            stuck: help ?? (!s?.pairingSeconds
              ? "The time to pair is over: /connect opens it again."
              : mac?.accessibility === false
                ? "The Mac asks too: click Connect on its prompt."
                : pc
                  ? `${name} not listed, or tapping it fails at once? Go back, open Settings → Bluetooth again (the iPhone near ${here}), and tap ${name} again: an old entry for ${here} no longer works.`
                  : `${name} not listed? Go back and open Settings → Bluetooth again on the iPhone, near ${here}: a page opened before Manina started may not list it.`),
          }
  const first = firstPairing(s)
  if (!first) steps.push(pair)
  const seen = s?.pointerSeen ?? Boolean(s?.keyboard && s.mirroring)
  steps.push({
    key: "assistive",
    where: "iPhone",
    what: "Settings → Accessibility → Zoom on at 1.0×, before mirroring",
    mark: seen ? "done" : s && (s.keyboard || first) ? "warn" : "todo",
    ...(seen ? {} : { aside: "check 1.0× on the iPhone itself, set Maximum Zoom Level to its lowest, turn on Show While Mirroring and hide Zoom Controller. Use AssistiveTouch for the pointer fallback" }),
  })
  const receiver = s?.receiver ?? "Manina"
  const why = s?.otherPicture ? `the picture on it now is iphone:${s.otherPicture}'s` : s?.mirroringLost === "catching_up" ? "its picture is coming back after the server started again: wait for it" : s?.mirroringLost === "no_picture" ? "no picture arrives: Stop Mirroring, then choose it again" : s?.mirroringLost === "restart" ? "the server restarted: choose it again" : s?.mirroringLost === "stopped" ? "mirroring stopped: choose it again" : undefined
  steps.push({
    key: "mirroring",
    where: "iPhone",
    what: `Control Centre → Screen Mirroring → ${receiver}`,
    mark: s?.mirroring ? "done" : "todo",
    ...(s?.mirroring ? {} : { aside: (pc ? firewallAside(pc.firewall) : macAside(s, mac)) ?? why ?? `on the same Wi-Fi as ${here}` }),
    ...(!s?.mirroring && !pc && s?.localNetwork === "denied" ? { pane: "local-network" as const } : {}),
    ...(first && !s?.keyboard ? { first } : {}),
    stuck: s && !s.paired && !s.pairingSeconds
      ? "The time to pair is over: /connect opens it again."
      : `${receiver} not listed? Check that both devices are on the same Wi-Fi, then reopen Screen Mirroring.`,
  })
  if (first) steps.push(pair)
  // The one waited on now: the first of Bluetooth, pairing and mirroring not done; nothing after one that failed.
  if (!steps.some((step) => step.mark === "now" || step.mark === "fail")) {
    const now = steps.find((step) => (step.key === "pair" || step.key === "mirroring") && step.mark === "todo")
    if (now) now.mark = "now"
  }
  return steps
}

/** The step waited on now, or the one that failed. */
export const currentStep = (steps: ConnectStep[]) => steps.find((step) => step.mark === "now" || step.mark === "fail")

/** The live guide advances by itself. Keep the prerequisite for mirroring beside it until the pointer is seen. */
export function guideSteps(steps: ConnectStep[], mac?: MacState): ConnectStep[] {
  const now = currentStep(steps)
  // Zoom is said beside both: once Bluetooth connects, a phone without it is turned away.
  const shown = steps.filter((step) => step === now || (step.key === "assistive" && step.mark === "warn" && (!now || now.key === "mirroring" || (now.key === "pair" && now.mark === "now"))))
  if (now?.key !== "pair" || now.mark !== "now" || !now.aside || mac?.windows || mac?.accessibility === undefined) return shown
  const aside = mac.accessibility ? "Manina clicks Connect on the Mac when it can; if its prompt stays, click Connect" : "click Connect on the Mac when asked"
  return shown.map((step) => (step === now ? { ...now, aside } : step))
}

/** Whether every step that can be seen is done: the iPhone is ready. */
export const allDone = (steps: ConnectStep[]) => steps.every((step) => step.mark === "done" || step.key === "accessibility")

/** "on the iPhone, Settings → …": a step as the thing to do next. */
const doNext = (step: ConnectStep) => `on the ${step.where}, ${step.what}${step.aside ? ` (${step.aside})` : ""}`

/** An iPhone's three checks, and the one thing to do next. */
export function iphoneChecks(s: IPhoneStatus, mac?: MacState): Checks {
  const checks = { bluetooth: s.bluetooth === "powered on", keyboard: s.keyboard, mirroring: s.mirroring }
  if (checks.bluetooth && checks.keyboard && checks.mirroring) return checks
  let next: string
  if (turnedAway(s)) next = "/connect lets it in again: its pointer did not show on the picture (turn AssistiveTouch on first)"
  else if (!s.paired && !s.pairingSeconds) next = `/connect, then on the iPhone, turn Zoom on at 1.0× (Settings → Accessibility), choose Control Centre → Screen Mirroring → ${s.receiver}, then Settings → Bluetooth → ${listedAs(s, mac)} → Pair`
  else {
    const step = currentStep(connectSteps(s, mac).filter((step) => step.key !== "accessibility"))
    next = !step ? "wait a moment" : step.first ? `on the iPhone, turn Zoom on at 1.0× (Settings → Accessibility), then ${step.what}${step.aside ? ` (${step.aside})` : ""}` : doNext(step)
  }
  return { ...checks, next }
}

/** The checks as two lines of text: the three marks, and under them what to do next. */
export function checksText(label: string, checks: Checks, mark = (ok: boolean) => (ok ? "✓" : "✗")): string[] {
  const row = `${label.padEnd(7)} ${mark(checks.bluetooth)} Bluetooth   ${mark(checks.keyboard)} Keyboard & pointer   ${mark(checks.mirroring)} Mirroring`
  return checks.next ? [row, `${" ".repeat(Math.max(7, label.length) + 1)}Next: ${checks.next}`] : [row]
}

/** What an iPhone lacks, in a word or two, for the line under the input box. */
function lacks(s: IPhoneStatus): string {
  if (outdated(s.bluetooth)) return "helper out of date"
  if (s.bluetooth === "powered off") return "Bluetooth off"
  if (s.bluetooth === "permission denied") return "Bluetooth not allowed"
  if (noKeyboardRadio(s.bluetooth)) return "Bluetooth can't be a keyboard"
  if (s.bluetooth !== "powered on") return "Bluetooth starting"
  if (turnedAway(s)) return "turned away"
  if (!s.paired) return s.pairingSeconds ? "pairing" : "not paired"
  if (!s.keyboard) return "not connected"
  if (s.otherPicture) return "another iPhone's picture"
  return "not mirroring"
}

/** Where a first task can go before a phone is connected: a booted iOS Simulator on a Mac, or a screenshot on the web. */
export const SCREENSHOT_TRY = "https://manina.ai/llm/screenshot-to-coordinates"
export function noPhoneYet(list?: DeviceList): string {
  const mac = Boolean(list?.mac) && !list?.mac?.windows
  const shot = `try the Phone-Use LLM on a screenshot at ${SCREENSHOT_TRY}`
  return mac ? `No phone at hand? Boot an iOS Simulator in Xcode: it is used by itself, no pairing. Or ${shot}` : `No phone at hand? ${shot[0]!.toUpperCase()}${shot.slice(1)}`
}

/**
 * The one next step for an Android phone, from what the server listed: adb to install, the phone's prompt to allow,
 * a phone to plug in again, or USB debugging to turn on.
 */
export function androidStep(list?: DeviceList): string {
  const android = list?.devices.filter((d) => d.platform === "android") ?? []
  if (list?.problems.some((p) => p.startsWith("android: adb not found"))) return "Android: run `manina android setup` to get adb, then turn on USB debugging and plug the phone in"
  if (android.some((d) => d.state === "unauthorized")) return "Android: unlock the phone and tap Allow on “Allow USB debugging?”"
  if (android.some((d) => d.state === "no permissions")) return "Android: this computer may not open the phone's USB port: add the udev rules for Android phones"
  const offline = android.filter((d) => d.state === "offline")
  if (offline.length) return `Android: ${offline.every((d) => overWifi(d.id)) ? WIFI_AGAIN : "unplug the phone and plug it in again"}`
  return `Android: ${USB_DEBUGGING}, and plug the phone in${list?.mac?.windows ? ` (${WINDOWS_DRIVER})` : ""}; or ${WIFI_AGAIN}`
}

/** Whether a phone listed can be used now. */
export const isReady = (device: DeviceInfo) => device.state === "device"

/** The --phone value of a phone listed. */
export const specOf = (device: DeviceInfo) => (device.platform === "iphone" ? device.id : `${device.platform}:${device.id}`)

/** Whether a phone listed is ready, or what it lacks, in a few words. */
export function phoneState(device: DeviceInfo): string {
  if (isReady(device)) return "ready"
  if (device.platform === "iphone" && device.iphone) return lacks(device.iphone)
  return device.platform !== "iphone" && device.state === "unauthorized" ? "allow USB debugging on it" : device.state ?? "not ready"
}

/** One phone in a few words: its name and "ready", or what it lacks. */
function summarize(device: DeviceInfo): PhoneSummary {
  const ready = isReady(device)
  const iphone = device.platform === "iphone"
  const label = iphone ? iphoneLabel(device) : device.name ?? (device.platform === "android" ? "Android" : "Simulator")
  if (ready) return { text: `${label} ready`, ready, any: true }
  return { text: `${label}: ${phoneState(device)}`, ready, any: true }
}

/**
 * The phone the line under the input box is about: the one chosen with /phone, else the first ready, else the
 * first iPhone, else the first phone. None: "no phone", and on a Mac how to connect one.
 */
export function phoneSummary(list: DeviceList | undefined, chosen = ""): PhoneSummary {
  const devices = list?.devices ?? []
  const named = chosen ? devices.find((d) => specOf(d) === chosen || d.phone === chosen || chosen === d.platform) : undefined
  if (chosen && !named) return { text: chosen, ready: false, any: devices.length > 0 }
  const device = named ?? devices.find(isReady) ?? devices.find((d) => d.platform === "iphone") ?? devices[0]
  if (device) return summarize(device)
  return { text: list?.mac ? "no phone: /connect" : "no phone", ready: false, any: false }
}

/** The iPhone the steps follow: the one pairing now, else the one named, else the first that is not ready. */
export function connecting(list: DeviceList | undefined, spec?: string): DeviceInfo | undefined {
  const iphones = (list?.devices ?? []).filter((d) => d.platform === "iphone")
  return (
    iphones.find((d) => (d.iphone?.pairingSeconds ?? 0) > 0) ??
    (spec ? iphones.find((d) => d.id === spec || d.iphone?.name === spec.replace(/^iphone:/, "")) : undefined) ??
    iphones.find((d) => !isReady(d)) ??
    iphones[0]
  )
}
