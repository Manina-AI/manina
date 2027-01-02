import { chmodSync, lstatSync, writeFileSync } from "node:fs"
import { ServerError, type Connection } from "@manina/client"
import { BLUETOOTH_NAME, codingAgent, iphoneName, listedName, THIS_COMPUTER } from "@manina/core"
import type { IPhoneStatus, PointerMeasured } from "@manina/contracts"
import { hint, parse, UsageError } from "./args.ts"
import { mirrorAgain, mirroringOff } from "./doctor.ts"
import { older } from "./live.ts"
import { readLine, unusableLine, type Output } from "./output.ts"
import { pair } from "./pair.ts"
import { TAP_HINT } from "./phone.ts"
import { phoneUsed } from "./tasks.ts"
import { record, RECORD_USAGE } from "./record.ts"

const USAGE = `manina iphone pair [NAME]     let an iPhone pair with this computer and start mirroring (up to 30 minutes), step by step; one
                              turned away is let in again. NAME: what it is called (up to 20 letters, digits and -;
                              the first is main unless named), --phone iphone:NAME
manina iphone rename OLD NEW  call iphone:OLD iphone:NEW from now on; it keeps its pairing, settings and receiver
manina iphone confirm-zoom [NAME]   confirm you checked the physical display at 1.0×
manina iphone status [NAME]   every iPhone, or the one named
manina iphone shot FILE [--phone iphone:NAME]       the mirrored screen now, as a JPEG
manina iphone input [--phone iphone:NAME] COMMAND   one keyboard or pointer command: click, move DX DY, home, key cmd+space, type TEXT, ...
manina iphone record OUT.mp4 [--native | --capture] [--seconds N] [--usb UDID]   record the screen to an mp4 (native: iOS's own Screen Recording; --capture: the mirror at 5 fps)
manina iphone touch [--phone iphone:NAME] [--side left|right] FINGER X Y | FINGER up ...
                              live touch with two fingers on their own (1 and 2; X Y are 0..1 of the mirrored frame): one
                              can stay down and drag while the other taps; JSON lines on stdin with -. --side: which side
                              of a landscape picture the top of the phone is on (the picture alone does not tell)
manina iphone forget [NAME]   remove a pairing. Without NAME, confirm the only paired phone in a terminal
manina iphone pointer [NAME] [X0 WIDTH HEIGHT | default | measure]
                              how far the pointer travels on each iPhone, and where that comes from (Manina measures
                              it by itself); set it by hand, go back to measuring (default), or measure it now
manina iphone awake [NAME] [MINUTES | off]
                              keep the iPhone from locking for MINUTES after it was last used while it mirrors (10 unless
                              set; the pointer moves one unit and back every 20 s), or never (off)`

/** "iphone:NAME" for a name given, or nothing: the only iPhone. */
const named = (name?: string) => (name === undefined ? undefined : `iphone:${name}`)

const SUBCOMMANDS = ["pair", "status", "confirm-zoom", "rename", "shot", "input", "touch", "record", "forget", "pointer", "awake"]

const FROM: Record<string, string> = {
  env: "from the environment",
  saved: "set by hand with manina iphone pointer",
  measured: "measured on this iPhone",
  default: "the default, an iPhone 15 Pro Max's (half of it from a PC): not measured on this iPhone",
}

/** Where a phone's pointer travel comes from, and what its last measurement came to when it says more. */
function travelLine(p: NonNullable<IPhoneStatus["pointer"]>): string {
  const note = p.note && !(p.from === "measured" && p.note.startsWith("measured")) ? `; ${p.note}` : ""
  return `${p.travel.join(" ")}  (${FROM[p.from] ?? p.from}${note})`
}

/** What to do about a phone whose pointer travel is not measured yet: its taps aim with another iPhone's. */
const measureFirst = (name: string) =>
  `not measured yet: taps aim with another iPhone's travel and may land off. On the iPhone, go to the Home Screen, then run \`manina iphone pointer ${name} measure\` (a task or a tap also tries to measure it first, by itself)`

/** How long the phone is kept from locking after its last use, as `iphone status` says it. */
const awakeLine = (minutes: number) => (minutes ? `kept from locking for ${minutes} min after its last use, while it mirrors` : "off: it locks as set on the iPhone (Auto-Lock)")

function describe(s: IPhoneStatus): string {
  // Another phone's picture on this one's receiver: what to choose on each is the stage.
  // Off on a paired phone: what brings it back, as doctor says it (waiting alone does not).
  const mirroring = s.otherPicture ? `another iPhone's picture: ${s.stage}` : s.mirroring ? `on${s.model ? ` (${s.model})` : ""}` : s.paired ? `${mirroringOff(s)}\n            → ${mirrorAgain(s)}` : "off"
  return [
    `Bluetooth   ${s.bluetooth}${s.advertising ? `, visible as ${s.keyboardName ?? listedName()}` : ""}`,
    `iPhone      ${s.paired ? "paired" : "not paired"}${s.keyboard ? `, listening to the keyboard and ${s.touch === "available" ? "touch screen" : "pointer"}` : s.inputLost ? ", input not confirmed" : s.paired ? ", not connected" : ""}${s.keyboard || !s.stage || s.otherPicture ? "" : ` (${s.stage})`}`,
    `Mirroring   ${mirroring}`,
    // Renamed, it still mirrors to the receiver it had: the one to choose under Screen Mirroring.
    ...(s.receiver && s.receiver !== `Manina ${s.name}` && !(s.receiver === "Manina" && s.name === "main") ? [`Receiver    ${s.receiver} (choose it under Screen Mirroring)`] : []),
    // A note from the check that the pointer reaches this phone, which turned nothing away (several phones).
    ...(s.keyboard && s.mirroring && s.stage.startsWith("the pointer of") ? [`Pointer     ${s.stage}`] : []),
    ...(s.touch === "available" ? ["Input       Bluetooth touch requires Zoom at 1.0× with Zoom Controller hidden"] : s.pointer ? [`Travel      ${travelLine(s.pointer)}`, ...(s.pointer.from === "default" ? [`            → ${measureFirst(s.name)}`] : [])] : []),
    ...(s.zoomPending ? [`Paused      Check 1.0× on the iPhone itself, then run manina iphone confirm-zoom ${s.name}`] : []),
    ...(s.awake !== undefined ? [`Awake       ${awakeLine(s.awake)}`] : []),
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

/** Said after `iphone input`: raw keys and pointer moves went to the phone, and the way through the model. */
export const RAW_HINT = 'That went to the iPhone as raw keys or pointer moves, without Manina\'s model. To act on the screen: manina find "WHAT" --tap for one control, or manina run "GOAL" with the rest of the goal (it opens apps, taps, types and scrolls itself).'

const nameRequired = "Run manina iphone status --json to check the name, then manina iphone forget NAME to remove that pairing."

async function forgetPhone(api: Connection, out: Output, name: string | undefined, prompt: typeof readLine | null) {
  if (name === undefined ? out.json || !prompt : !name.trim()) throw new UsageError(nameRequired)
  const chosen = name === undefined ? undefined : iphoneName(name)
  // Never retry by name. A replacement server must recognize the original confirmation.
  const target = await api.post<{ name: string; id: string }>("/iphone/forget/prepare", chosen ? { phone: named(chosen) } : {}).catch((error) => {
    if (error instanceof ServerError && error.status === 404) throw new UsageError("Update the server before forgetting an iPhone.")
    throw error
  })
  if (typeof target?.id !== "string" || !target.id.trim() || typeof target.name !== "string" ||
      iphoneName(target.name) !== target.name || (chosen && chosen !== target.name)) {
    throw new UsageError("Could not verify the iPhone pairing.")
  }
  if (!chosen) {
    const answer = `forget ${target.name}`
    out.need(`Remove the Bluetooth pairing for iphone:${target.name}? This can disconnect other Bluetooth services. Type "${answer}" within 60 seconds or press Enter to cancel.`)
    if (await prompt?.() !== answer) throw new UsageError("Cancelled. No pairing removed.")
  }
  return api.post<IPhoneStatus>("/iphone/forget/commit", { name: target.name, id: target.id })
}

const terminalPrompt = () => process.stdin.isTTY && process.stderr.isTTY && process.stdout.isTTY && codingAgent() === "none" ? readLine : null

export async function iphone(api: Connection, out: Output, args: string[], prompt = terminalPrompt()): Promise<number> {
  const [sub = "status", ...rest] = args
  if ((sub === "status" || sub === "pair" || sub === "forget") && rest.length > 1) throw new UsageError(USAGE)
  if (sub === "confirm-zoom") {
    if (rest.length > 1) throw new UsageError(USAGE)
    await api.post("/iphone/confirm-zoom", { phone: named(rest[0]) })
    return out.print({ ok: true }, "Physical display check confirmed. Check the current screen before acting."), 0
  }
  if (sub === "awake") {
    // [NAME] [MINUTES|off]: a word that is no number and not "off" is a name.
    const value = (word?: string) => word !== undefined && (word === "off" || /^\d+$/.test(word))
    const [name, setting] = rest.length === 2 ? [rest[0], rest[1]] : rest.length === 1 && !value(rest[0]) ? [rest[0], undefined] : [undefined, rest[0]]
    if (rest.length > 2 || (setting !== undefined && !value(setting))) throw new UsageError(USAGE)
    const minutes = setting === undefined ? undefined : setting === "off" ? 0 : Number(setting)
    if (minutes !== undefined && minutes > 240) throw new UsageError(USAGE)
    const status =
      minutes === undefined
        ? await api.get<IPhoneStatus>("/iphone?" + new URLSearchParams(name ? { phone: named(name)! } : {}))
        : await api.post<IPhoneStatus>("/iphone/awake", { phone: named(name), minutes })
    if (status.awake === undefined) throw new Error("the server is older than this command: run `manina serve --restart`")
    return out.print({ name: status.name, awake: status.awake }, `iphone:${status.name}  ${awakeLine(status.awake)}`), 0
  }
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
      if (travel === "measure") out.say(`Measuring the pointer on ${phone ?? "the iPhone"}: leave the iPhone as it is (10 to 60 s, longer when its picture comes late)…`)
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
    const status = await forgetPhone(api, out, rest[0], prompt)
    const keyboard = status.keyboardName ?? BLUETOOTH_NAME
    const shown = status.computerReceiver && status.computerReceiver !== keyboard ? `${status.computerReceiver} (or ${keyboard})` : keyboard
    // The helper asks the computer to forget the pairing. A Mac can still list it in Bluetooth settings. An
    // iPhone on the Mac's Apple Account keeps its pairing whatever is removed (it lists the Mac under Other Devices
    // only, with no ⓘ to forget it, and bonds again at once when the Mac removes it: on our test 13 Pro), and
    // `manina iphone pair` takes it back as it is.
    const mac = process.platform === "win32" ? "" : ` (and the iPhone in ${THIS_COMPUTER}'s if still listed). An iPhone on ${THIS_COMPUTER}'s Apple Account lists ${THIS_COMPUTER} under Other Devices only and keeps its pairing: nothing to remove there, \`manina iphone pair\` takes it back`
    out.print(status, `Forgotten. To remove the pairing itself, forget ${shown} under My Devices in the iPhone's Bluetooth settings${mac}.`)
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
    phoneUsed(false, "iphone")
    // Read off a picture, the next tap would be at a place: how to act on it through the model is said here too.
    const next = out.aside ? (unusableLine() ?? TAP_HINT) : undefined
    out.print({ file, bytes: picture.length, ...(next && { next }) }, `Wrote ${file}${next ? `\n${next}` : ""}`)
  } else if (sub === "record") {
    await record(api, out, rest)
  } else if (sub === "input") {
    // --phone only before the command: what follows is sent as it is, flags and all.
    const at = rest[0] === "--phone" ? 2 : rest[0]?.startsWith("--phone=") ? 1 : 0
    const phone = at === 2 ? rest[1] : at === 1 ? rest[0]!.slice("--phone=".length) : undefined
    if (rest.length <= at || phone === "") throw new UsageError(USAGE)
    await api.post("/iphone/input", { line: rest.slice(at).join(" "), phone })
    // Raw keys and pointer moves, for setup: the answer stays "ok" for scripts, and an agent hears the model's way.
    out.print({ ok: true }, "ok")
    if (out.aside) out.say(RAW_HINT)
  } else if (sub === "touch") {
    const at = rest[0] === "--phone" ? 2 : rest[0]?.startsWith("--phone=") ? 1 : 0
    const phone = at === 2 ? rest[1] : at === 1 ? rest[0]!.slice("--phone=".length) : undefined
    let words = rest.slice(at)
    let side: string | undefined
    if (words[0] === "--side") [side, words] = [words[1], words.slice(2)]
    else if (words[0]?.startsWith("--side=")) [side, words] = [words[0].slice("--side=".length), words.slice(1)]
    if (!words.length || phone === "" || (side !== undefined && side !== "left" && side !== "right")) throw new UsageError(USAGE)
    if (words[0] === "-") {
      // One update per line, as {"fingers":[{"id":1,"x":0.2,"y":0.7}]}, sent as it comes: a client's live stream.
      try {
        for await (const line of console) {
          if (!line.trim()) continue
          const { fingers } = JSON.parse(line) as { fingers: unknown }
          const answer = await api.post("/iphone/touch", { fingers, phone, side }).catch(older)
          out.print(answer, JSON.stringify(answer))
        }
      } catch (error) {
        // A line that cannot be read or sent ends the stream: both fingers are lifted first, so none stays down behind it.
        await api.post("/iphone/touch", { fingers: [{ id: 1, up: true }, { id: 2, up: true }], phone, side }).catch(() => {})
        throw error
      }
      return 0
    }
    const fingers: ({ id: number; up: true } | { id: number; x: number; y: number })[] = []
    for (let i = 0; i < words.length; ) {
      const id = Number(words[i])
      if (words[i + 1] === "up") fingers.push({ id, up: true }), (i += 2)
      else fingers.push({ id, x: Number(words[i + 1]), y: Number(words[i + 2]) }), (i += 3)
    }
    out.print(await api.post("/iphone/touch", { fingers, phone, side }).catch(older), "ok")
  } else throw new UsageError(`unknown iphone command "${sub}"${hint(sub, SUBCOMMANDS, "iphone ")}\n${USAGE}`)
  return 0
}
