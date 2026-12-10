import { chmodSync, lstatSync, writeFileSync } from "node:fs"
import { allDone, connectSteps, currentStep, ServerError, STUCK_MS, turnedAway, type ConnectStep, type Connection } from "@manina/client"
import { BLUETOOTH_NAME, codingAgent, stat, THIS_COMPUTER } from "@manina/core"
import type { DeviceList, IPhoneStatus, Pairing, PointerMeasured } from "@manina/contracts"
import { hint, parse, UsageError } from "./args.ts"
import { mirrorAgain, mirroringOff } from "./doctor.ts"
import type { Output } from "./output.ts"
import { failedAs } from "./ran.ts"

const USAGE = `manina iphone pair [NAME]     let an iPhone pair with this computer and start mirroring (three minutes), step by step; one
                              turned away is let in again. NAME: what it is called (up to 20 letters, digits and -;
                              the first is main unless named), --phone iphone:NAME
manina iphone rename OLD NEW  call iphone:OLD iphone:NEW from now on; it keeps its pairing, settings and receiver
manina iphone status [NAME]   every iPhone, or the one named
manina iphone shot FILE [--phone iphone:NAME]       the mirrored screen now, as a JPEG
manina iphone input [--phone iphone:NAME] COMMAND   one keyboard or pointer command: click, move DX DY, home, key cmd+space, type TEXT, ...
manina iphone forget [NAME]   let that iPhone in no more until it pairs again (with several, NAME says which)
manina iphone pointer [NAME] [X0 WIDTH HEIGHT | default | measure]
                              how far the pointer travels on each iPhone, and where that comes from (Manina measures
                              it by itself); set it by hand, go back to measuring (default), or measure it now`

/** "iphone:NAME" for a name given, or nothing: the only iPhone. */
const named = (name?: string) => (name === undefined ? undefined : `iphone:${name}`)

const SUBCOMMANDS = ["pair", "status", "rename", "shot", "input", "forget", "pointer"]

const FROM: Record<string, string> = {
  env: "from the environment",
  saved: "set by hand with manina iphone pointer",
  measured: "measured on this iPhone",
  default: "an iPhone 15 Pro Max's: not measured on this iPhone yet",
}

/** Where a phone's pointer travel comes from, and what its last measurement came to when it says more. */
function travelLine(p: NonNullable<IPhoneStatus["pointer"]>): string {
  const note = p.note && !(p.from === "measured" && p.note.startsWith("measured")) ? `; ${p.note}` : ""
  return `${p.travel.join(" ")}  (${FROM[p.from] ?? p.from}${note})`
}

function describe(s: IPhoneStatus): string {
  // Another phone's picture on this one's receiver: what to choose on each is the stage.
  // Off on a paired phone: what brings it back, as doctor says it (waiting alone does not).
  const mirroring = s.otherPicture ? `another iPhone's picture: ${s.stage}` : s.mirroring ? `on${s.model ? ` (${s.model})` : ""}` : s.paired ? `${mirroringOff(s)}\n            → ${mirrorAgain(s)}` : "off"
  return [
    `Bluetooth   ${s.bluetooth}${s.advertising ? `, visible as ${BLUETOOTH_NAME}` : ""}`,
    `iPhone      ${s.paired ? "paired" : "not paired"}${s.keyboard ? ", listening to the keyboard and pointer" : s.paired ? ", not connected" : ""}${s.keyboard || !s.stage || s.otherPicture ? "" : ` (${s.stage})`}`,
    `Mirroring   ${mirroring}`,
    // Renamed, it still mirrors to the receiver it had: the one to choose under Screen Mirroring.
    ...(s.receiver && s.receiver !== `Manina ${s.name}` && !(s.receiver === "Manina" && s.name === "main") ? [`Receiver    ${s.receiver} (choose it under Screen Mirroring)`] : []),
    // A note from the check that the pointer reaches this phone, which turned nothing away (several phones).
    ...(s.keyboard && s.mirroring && s.stage.startsWith("the pointer of") ? [`Pointer     ${s.stage}`] : []),
    ...(s.pointer ? [`Travel      ${travelLine(s.pointer)}`] : []),
    ...(s.pairingSeconds ? [`Pairing     open for another ${s.pairingSeconds} s`] : []),
  ].join("\n")
}

/**
 * Tries to set a plain file of this account's (not a link, a pipe or another's file) to 0600. Only an extra once the
 * picture is written: whatever stands in the way of it (the name gone, as a pipe's may be once it is read) is let be.
 */
function privateFile(file: string): void {
  try {
    const found = lstatSync(file)
    if (found.isFile() && found.uid === process.getuid?.()) chmodSync(file, 0o600)
  } catch {}
}

/** Every iPhone's status; from a server from before several iPhones (no `/iphones`), its one iPhone's. */
async function allIphones(api: Connection): Promise<IPhoneStatus[]> {
  try {
    return (await api.get<{ phones: IPhoneStatus[] }>("/iphones")).phones
  } catch (error) {
    if (error instanceof ServerError && error.status === 404) return [await api.get<IPhoneStatus>("/iphone")]
    throw error
  }
}

export async function iphone(api: Connection, out: Output, args: string[]): Promise<number> {
  const [sub = "status", ...rest] = args
  if ((sub === "status" || sub === "pair" || sub === "forget") && rest.length > 1) throw new UsageError(USAGE)
  if (sub === "rename") {
    if (rest.length !== 2) throw new UsageError(USAGE)
    const status = await api.post<IPhoneStatus>("/iphone/rename", { phone: named(rest[0]), name: rest[1] })
    const was = rest[0]!.toLowerCase()
    const said =
      status.name === was
        ? `iphone:${was} is already called so.`
        : `iphone:${was} is now iphone:${status.name}. Its picture still comes to "${status.receiver}" under Screen Mirroring: nothing to choose again on the phone.`
    return out.print(status, said), 0
  }
  if (sub === "pointer") {
    // NAME, then the three numbers (X0 is negative, so these are no options), `default` or `measure`; neither: what it is.
    const word = (value?: string) => value === "default" || value === "measure"
    const withName = rest.length === 2 || rest.length === 4 || (rest.length === 1 && !word(rest[0]))
    const [name, values] = withName ? [rest[0], rest.slice(1)] : [undefined, rest]
    if (values.length && values.length !== 3 && !(values.length === 1 && word(values[0]))) throw new UsageError(USAGE)
    const phone = named(name)
    const line = (s: IPhoneStatus) => (s.pointer ? `iphone:${s.name}  ${travelLine(s.pointer)}` : "unknown: the server is older than this command")
    if (!values.length && !phone) {
      // Every iPhone, each with where its numbers come from.
      const phones = await allIphones(api)
      if (phones.length === 1) return out.print(phones[0]!.pointer ?? {}, line(phones[0]!)), 0
      return out.print({ phones: phones.map((s) => ({ name: s.name, pointer: s.pointer ?? null })) }, phones.map(line).join("\n")), 0
    }
    let status: IPhoneStatus & { measured?: PointerMeasured }
    if (!values.length) status = await api.get<IPhoneStatus>("/iphone?" + new URLSearchParams({ phone: phone! }))
    else {
      const travel = values[0] === "default" ? null : values[0] === "measure" ? "measure" : values.map(Number)
      if (Array.isArray(travel) && !travel.every(Number.isInteger)) throw new UsageError(USAGE)
      status = await api.post<IPhoneStatus & { measured?: PointerMeasured }>("/iphone/pointer", { phone, travel })
    }
    const m = status.measured
    if (m) {
      const offs = (off: number[]) => off.map((units) => (units < 0 ? "unseen" : String(units))).join(" ")
      const said = [
        line(status),
        `measured in ${m.seconds} s; first aim off by ${offs(m.off)} units at the four test places (with ${m.before.travel.join(" ")} before: ${offs(m.before.off)})`,
        ...(status.pointer?.from !== "measured" ? [`in use: ${FROM[status.pointer?.from ?? ""] ?? "another"}, which comes before what is measured`] : []),
      ]
      return out.print({ ...(status.pointer ?? {}), measured: m }, said.join("\n")), 0
    }
    return out.print(status.pointer ?? {}, line(status)), 0
  }
  if (sub === "status") {
    if (rest.length) {
      const status = await api.get<IPhoneStatus>("/iphone?" + new URLSearchParams({ phone: named(rest[0])! }))
      return out.print(status, describe(status)), 0
    }
    const phones = await allIphones(api)
    // One iPhone is said as it always was; several, each under the name --phone takes for it.
    if (phones.length === 1) out.print(phones[0], describe(phones[0]!))
    else out.print({ phones }, phones.map((s) => `iphone:${s.name}\n${describe(s).replace(/^/gm, "  ")}`).join("\n\n"))
  } else if (sub === "pair") return pair(api, out, rest[0])
  else if (sub === "forget") {
    const status = await api.post<IPhoneStatus>("/iphone/forget", { phone: named(rest[0]) })
    out.print(status, `Forgotten. To remove the pairing itself, forget ${BLUETOOTH_NAME} in the iPhone's Bluetooth settings and the iPhone in ${THIS_COMPUTER}'s.`)
  } else if (sub === "shot") {
    const a = parse(rest, { phone: "value" }, USAGE)
    const [file] = a.rest
    const phone = a.value("phone")
    if (a.rest.length !== 1 || phone === "") throw new UsageError(`${a.rest.length ? "iphone shot takes one FILE" : "iphone shot needs the FILE to write the picture to"}: manina iphone shot FILE [--phone iphone:NAME]`)
    const picture = await api.bytes("/iphone/frame" + (phone ? "?" + new URLSearchParams({ phone }) : ""))
    // A picture of someone's phone. Written where it is told, as it always was (through a link, into a pipe): a new
    // file is created 0600, and it tries to set an existing plain file of this account's to 0600 after writing.
    writeFileSync(file!, picture, { mode: 0o600 })
    privateFile(file!)
    stat("phone_used", { via: "phone", agent: codingAgent(), acted: false })
    out.print({ file, bytes: picture.length }, `Wrote ${file}`)
  } else if (sub === "input") {
    // --phone only before the command: what follows is sent as it is, flags and all.
    const at = rest[0] === "--phone" ? 2 : rest[0]?.startsWith("--phone=") ? 1 : 0
    const phone = at === 2 ? rest[1] : at === 1 ? rest[0]!.slice("--phone=".length) : undefined
    if (rest.length <= at || phone === "") throw new UsageError(USAGE)
    await api.post("/iphone/input", { line: rest.slice(at).join(" "), phone })
    out.print({ ok: true }, "ok")
  } else throw new UsageError(`unknown iphone command "${sub}"${hint(sub, SUBCOMMANDS, "iphone ")}\n${USAGE}`)
  return 0
}

const MARK: Record<ConnectStep["mark"], string> = { done: "✓", now: "◐", todo: "·", warn: "!", fail: "✕" }
const stepLine = (step: ConnectStep) => `  ${MARK[step.mark]} ${step.where}: ${step.what}${step.aside && step.mark !== "done" ? `  (${step.aside})` : ""}`

/**
 * Let an iPhone pair, and follow it there step by step as the terminal interface's /connect does: each step is said
 * again when it changes, and the most common cause when one is waited on for long. A phone that was turned away is
 * let in again first. System Settings opens where something is to be turned on or allowed on this Mac.
 */
async function pair(api: Connection, out: Output, name?: string): Promise<number> {
  const pairing = await api.post<Pairing>("/iphone/pair", { phone: named(name) })
  let status: IPhoneStatus = pairing
  if (status.paired && status.keyboard && status.mirroring) return out.print(status, `iphone:${status.name} is already paired and mirroring.`), 0
  if (pairing.advice) out.say(pairing.advice)
  if (pairing.again) out.say(`Letting iphone:${status.name} in again (its pointer did not show). Once it has paired, choose Screen Mirroring → ${status.receiver} on it again.`)
  out.say("Connect your iPhone (three minutes to pair):")
  let mac = await api.get<DeviceList>("/devices").then((list) => list.mac, () => undefined)
  const shown = new Map<string, string>()
  const opened = new Set<string>()
  let waited: { key: string; since: number; told?: boolean } | undefined
  for (;;) {
    const steps = connectSteps(status, mac)
    for (const step of steps) {
      const line = stepLine(step)
      if (shown.get(step.key) !== line) out.say(line)
      shown.set(step.key, line)
    }
    const now = currentStep(steps)
    if (now?.key !== waited?.key) waited = now ? { key: now.key, since: Date.now() } : undefined
    if (now?.stuck && waited && !waited.told && Date.now() - waited.since > STUCK_MS) {
      waited.told = true
      out.say(`    ${now.stuck.replace("/connect", "`manina iphone pair`")}`)
    }
    const pane = (now?.pane ? now : steps.find((step) => step.key === "accessibility" && step.mark === "warn" && now?.key === "pair"))?.pane
    if (pane && !opened.has(pane)) {
      opened.add(pane)
      await api.post("/mac/settings", { pane }).catch(() => {})
    }
    if (allDone(steps)) return out.print(status, "The iPhone is paired and mirroring."), 0
    if (now?.mark === "fail" || status.pairingSeconds === 0) break
    await Bun.sleep(1000)
    try {
      const list = await api.get<DeviceList>("/devices")
      mac = list.mac
      status = list.devices.find((d) => d.iphone?.name === status.name)?.iphone ?? (await api.get<IPhoneStatus>("/iphone?" + new URLSearchParams({ phone: `iphone:${status.name}` })))
    } catch (error) {
      // A new name that no phone paired as is let go when its window closes.
      if (!(error instanceof ServerError && error.code === "no_phone")) throw error
      status = { ...status, paired: false, keyboard: false, pairingSeconds: 0 }
    }
  }
  const retry = `manina iphone pair${name ? " " + name : ""}`
  failedAs(turnedAway(status) ? "pointer_unseen" : !status.paired ? "not_paired" : !status.keyboard ? "bluetooth_not_connected" : !status.mirroring ? "not_mirroring" : "other")
  if (turnedAway(status)) return out.print(status, `Turned away: its pointer did not show on the mirrored picture. Turn AssistiveTouch on (Settings → Accessibility → Touch), then run \`${retry}\` again: it lets the iPhone in again.`), 1
  const none = `No iPhone paired within three minutes. To try again, run \`${retry}\` and on the iPhone choose ${BLUETOOTH_NAME} under Settings → Bluetooth while it waits.`
  out.print(status, status.paired ? describe(status) : none)
  return 1
}
