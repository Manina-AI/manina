import { ServerError, turnedAway, type Connection } from "@manina/client"
import type { Account, AndroidStatus, AuthState, DeviceInfo, DeviceList, IPhoneStatus, Screen } from "@manina/contracts"
import type { Way } from "@manina/core"
import { configDir, HELPER_OUTDATED } from "@manina/core"
import { join } from "node:path"
import { colors, paint, printable, type Output } from "./output.ts"

/** One thing `manina doctor` looked at: whether it is fine, what it saw, and when it is not, what to do next. */
export interface Check {
  name: "server" | "phone" | "bluetooth" | "iphone" | "mirroring" | "pointer" | "input" | "stream" | "screen" | "account"
  ok: boolean
  /** An unavailable feature that still allows the person to use the phone directly. */
  optional?: boolean
  saw: string
  next?: string
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * Whether this Mac turned the iPhone it was paired with away because its pointer did not show on the mirrored
 * picture: the driver's check failed, the device went on the refusal list in iphone.json and the pairing was
 * dropped with it (`checkNote` in the driver's phone.ts, read as `missing` in the server's phones.ts does). A
 * check that failed without a refusal (the Bluetooth device changed while it looked) leaves neither.
 */
export const pointerRefused = (s: IPhoneStatus) => turnedAway(s)

/**
 * What doctor says for a phone turned away for its pointer. From the picture alone, AssistiveTouch being off
 * cannot be told from a screen that hid the pointer or from another device having the keyboard, so these are the
 * checks to make, most likely first; then what lets the device in again.
 */
export const pointerRefusedCheck = (): Check => ({
  name: "pointer",
  ok: false,
  saw: "the Bluetooth pointer did not show on the mirrored picture when it was checked, so this Mac turned the phone away",
  next:
    "the person checks, most likely first: " +
    "1) AssistiveTouch is on (Settings > Accessibility > Touch > AssistiveTouch): without it an iPhone shows no pointer; " +
    "2) the screen is still: a playing video, a game or an animation can hide the pointer, so go to the Home Screen; " +
    "3) no other device on the same Apple Account has the Manina keyboard: turn its Bluetooth off. " +
    "Then `manina iphone pair` (or /connect in `manina`): it lets the phone in again and opens the window to pair",
})

/** `text` in lines of `width` characters at most, broken between words: a word longer than that has its own line. */
export function wrapped(text: string, width: number): string[] {
  const lines: string[] = []
  for (const word of text.split(" ")) {
    const last = lines.at(-1)
    if (last !== undefined && last.length + 1 + word.length <= width) lines[lines.length - 1] = last + " " + word
    else lines.push(word)
  }
  return lines
}

/** What is in the way of using the phone, one check at a time, each failure with the next thing to do. */
export async function doctor(out: Output, connectTo: (way?: Way) => Promise<Connection>, chosen?: string): Promise<number> {
  const checks = await diagnose(connectTo, chosen)
  const failed = checks.some((c) => !c.ok && !c.optional)
  // The report, with the mark of each check in its color where the stream takes colors: the rest stays plain.
  const report = (on: boolean, columns?: number) =>
    [
      ...checks.map((c) => {
        const mark = c.ok ? paint("good", "ok  ", on) : c.optional ? paint("turn", "note", on) : paint("bad", "FAIL", on)
        return `${mark}  ${printable(`${c.name.padEnd(10)} ${c.saw}`)}${c.next ? `\n${" ".repeat(17)}→ ${wrapped(printable(c.next), columns ? columns - 19 : Infinity).join("\n" + " ".repeat(19))}` : ""}`
      }),
      "",
      failed ? "Fix the first FAIL, then run `manina doctor` again." : "The phone is ready for `manina screen`, `tap` and the rest.",
    ].join("\n")
  const data = { ready: !failed, checks }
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
    checks.push({ name: "server", ok: true, saw: "running" })
  } catch (error) {
    checks.push({ name: "server", ok: false, saw: message(error), next: `read ${join(configDir(), "server.log")}; \`manina serve --stop\`, then any command starts it again` })
    return checks
  }

  let list: DeviceList
  try {
    list = await api.get<DeviceList>("/devices")
  } catch (error) {
    checks.push({ name: "phone", ok: false, saw: `could not list devices: ${message(error)}`, next: "check the device list with `manina devices`" })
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
    checks.push({ name: "phone", ok: false, saw: `several ${kind}`, next: `choose one with --phone ${chosen === "android" ? "android:SERIAL" : "iphone:NAME"} from \`manina devices\`` })
    return checks
  }
  const ready = devices.filter((d) => d.state === "device")
  const iphones = devices.filter((d) => d.platform === "iphone")
  for (const iphone of iphones) {
    // With several, each check says which iPhone it is about.
    const which = (check: Check) => (iphones.length > 1 ? { ...check, saw: `${spec(iphone)}: ${check.saw}` } : check)
    try {
      checks.push(...iphoneChecks(await api.get<IPhoneStatus>("/iphone?" + new URLSearchParams({ phone: spec(iphone) }))).map(which))
    } catch (error) {
      checks.push(which({ name: "iphone", ok: false, saw: message(error), next: "check the connection with `manina iphone status`" }))
    }
  }
  for (const d of devices.filter((d) => d.platform === "android" && d.state !== "device")) {
    checks.push({ name: "phone", ok: false, saw: `${d.id} is ${d.state ?? "not ready"}`, next: d.state === "unauthorized" ? "ask the person to unlock the phone and tap Allow on the USB debugging prompt" : "plug it in again with USB debugging on" })
  }
  if (chosen && !devices.length) {
    checks.push({ name: "phone", ok: false, saw: `${chosen} was not found`, next: "check the phone name and connection with `manina devices`" })
  } else if (devices.length === 0) {
    checks.push({ name: "phone", ok: false, saw: ["no phone found", ...list.problems].join("; "), next: "on a Mac, the person pairs an iPhone with `manina iphone pair`; an Android phone needs a USB cable and USB debugging" })
  }

  // An Android phone that is ready: whether it takes input from here (Xiaomi phones refuse it until a setting is on),
  // and whether its screen comes as video or as slower screenshots.
  for (const d of ready.filter((d) => d.platform === "android")) {
    try {
      checks.push(...androidChecks(await api.get<AndroidStatus>(`/android?phone=${encodeURIComponent(`android:${d.id}`)}`)))
    } catch (error) {
      checks.push({ name: "input", ok: false, saw: `android:${d.id}: ${message(error)}`, next: "run `manina doctor` again in ten seconds; if it says the same, ask the person to look at the phone" })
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
        const refused = await api.get<IPhoneStatus>("/iphone?" + new URLSearchParams({ phone })).then(pointerRefused, () => false)
        if (refused) {
          checks.push(pointerRefusedCheck())
          continue
        }
      }
      const said = message(error)
      // Several iPhones, and this one's pointer did not show on a picture not known to be its own: nothing was turned away.
      if (d.platform === "iphone" && error instanceof ServerError && error.code === "other_device" && said.startsWith("the pointer of iphone:")) {
        checks.push({ name: "pointer", ok: false, saw: `${phone}: ${said}`, next: "the person checks that each iPhone mirrors to its own name (Screen Mirroring > Manina NAME) and that AssistiveTouch is on; then `manina doctor` again" })
        continue
      }
      // A phone paired before: its pointer was hidden (a sheet, a moving screen), and its pairing is kept.
      if (d.platform === "iphone" && error instanceof ServerError && error.code === "pointer_unseen" && said.startsWith("the pointer of iphone:")) {
        checks.push({ name: "pointer", ok: false, saw: `${phone}: ${said}`, next: "close what is over the iPhone's screen (or go to the Home Screen) and run `manina doctor` again; still so: the person checks that AssistiveTouch is on" })
        continue
      }
      const readerMissing = error instanceof ServerError && error.stage === "iphone.ocr" && (error.code === "unsupported" || error.code === "helper_missing")
      checks.push({
        name: "screen",
        ok: false,
        optional: readerMissing,
        saw: `${phone}: ${said}`,
        next: /using this phone/.test(said)
          ? "wait for it to finish (`manina runs` lists runs), then try again"
          : readerMissing
            ? "the screen commands still work without --text: look at the picture instead"
            : "run `manina doctor` again in ten seconds; if it says the same, ask the person to look at the phone",
      })
    }
  }

  checks.push(await accountCheck(api))
  return checks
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

/** The iPhone's three links: Bluetooth on this Mac, the phone listening to it, and its screen arriving. */
export function iphoneChecks(s: IPhoneStatus): Check[] {
  const checks: Check[] = []
  const on = s.bluetooth === "powered on"
  const outdated = s.bluetooth === HELPER_OUTDATED
  checks.push({ name: "bluetooth", ok: on, saw: outdated ? "the Bluetooth helper is older than this Manina" : s.bluetooth, ...(on ? {} : { next: outdated ? "build it again (./native/build.sh) or install Manina again, then restart the server (`manina serve --stop`)" : "turn Bluetooth on in this Mac's Control Centre (and allow Manina to use it in System Settings > Privacy & Security > Bluetooth)" }) })
  // Not paired because the phone was turned away for its pointer: the pointer, not pairing, is what to see to first.
  if (pointerRefused(s)) checks.push(pointerRefusedCheck())
  else if (!s.paired) {
    checks.push({ name: "iphone", ok: false, saw: "not paired with this Mac", next: "the person runs `manina iphone pair` and follows it on the phone (it lets a phone pair for three minutes: say so before starting it)" })
  } else if (!s.keyboard) {
    checks.push({ name: "iphone", ok: false, saw: `paired, not connected${s.stage ? ` (${s.stage})` : ""}`, next: "wait ten seconds and run `manina doctor` again; still not connected: ask the person to unlock the phone and keep it near the Mac" })
  } else checks.push({ name: "iphone", ok: true, saw: "paired, listening to the keyboard and pointer" })
  checks.push(
    s.mirroring
      ? { name: "mirroring", ok: true, saw: `on${s.model ? ` (${s.model})` : ""}` }
      : s.otherPicture
        ? // Nothing was turned away for it: the person chooses the right name on each phone.
          { name: "mirroring", ok: false, saw: `the picture on "${s.receiver}" is the iPhone "${s.otherPicture}"`, next: `ask the person to choose, under Screen Mirroring, ${s.otherReceiver ?? (s.otherPicture === "main" ? "Manina" : `Manina ${s.otherPicture}`)} on the iPhone "${s.otherPicture}" and ${s.receiver} on this one` }
        : {
            name: "mirroring",
            ok: false,
            saw: s.mirroringLost === "restart" ? "off: the server restarted since it last mirrored" : s.mirroringLost === "stopped" ? "off: it mirrored and stopped" : "off: there is no picture",
            next: `ask the person to open Control Centre on the iPhone and choose Screen Mirroring > ${s.receiver ?? "Manina"} (needed again after every server restart)`,
          },
  )
  return checks
}

async function accountCheck(api: Connection): Promise<Check> {
  const optional = true
  const next = "only `manina run` and `manina find` need it: the person signs in with `manina login`"
  try {
    const state = await api.get<AuthState>("/auth")
    if (!state.providers.some((p) => p.id === "manina" && p.connected)) return { name: "account", ok: false, optional, saw: "not signed in to Manina", next }
    const account = await api.get<Account>("/account")
    const left = (account.balanceMicroUsd ?? 0) + (account.freeCredit?.remainingMicroUsd ?? 0)
    const usd = `$${(left / 1e6).toFixed(2)} left`
    return left > 0
      ? { name: "account", ok: true, saw: `signed in to Manina, ${usd}` }
      : { name: "account", ok: false, optional, saw: `signed in to Manina, ${usd}`, next: "`manina run` cannot spend more: the direct commands still work" }
  } catch (error) {
    return { name: "account", ok: false, optional, saw: message(error), next }
  }
}
