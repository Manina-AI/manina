import { chmodSync, lstatSync, writeFileSync } from "node:fs"
import type { Connection } from "@manina/client"
import { codingAgent, stat } from "@manina/core"
import type { IPhoneStatus } from "@manina/contracts"
import { UsageError } from "./args.ts"
import type { Output } from "./output.ts"

const USAGE = `manina iphone pair            let an iPhone pair with this Mac and start mirroring (three minutes)
manina iphone status
manina iphone shot FILE       the mirrored screen now, as a JPEG
manina iphone input COMMAND   one keyboard or pointer command: click, move DX DY, home, key cmd+space, type TEXT, ...
manina iphone forget          let no phone in until the next pair`

function describe(s: IPhoneStatus): string {
  return [
    `Bluetooth   ${s.bluetooth}${s.advertising ? ", visible as Manina" : ""}`,
    `iPhone      ${s.paired ? "paired" : "not paired"}${s.keyboard ? ", listening to the keyboard and pointer" : s.paired ? ", not connected" : ""}${s.keyboard || !s.stage ? "" : ` (${s.stage})`}`,
    `Mirroring   ${s.mirroring ? `on${s.model ? ` (${s.model})` : ""}` : s.phoneIp ? `off (waiting for ${s.phoneIp})` : "off"}`,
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

export async function iphone(api: Connection, out: Output, args: string[]): Promise<number> {
  const [sub = "status", ...rest] = args
  if (sub === "status") {
    const status = await api.get<IPhoneStatus>("/iphone")
    out.print(status, describe(status))
  } else if (sub === "pair") {
    let status = await api.post<IPhoneStatus>("/iphone/pair")
    out.say(`For the next three minutes, on the iPhone:
  1. Settings > Bluetooth: choose Manina (it may show as this Mac's name) and tap Pair.
     This Mac's own prompt is confirmed for you when the terminal has Accessibility permission; else click Connect.
  2. Control Centre > Screen Mirroring > Manina.
  3. Settings > Accessibility > Touch > AssistiveTouch: on, so the pointer shows.`)
    let said = ""
    while (status.pairingSeconds > 0 && !(status.paired && status.keyboard && status.mirroring)) {
      await Bun.sleep(1000)
      status = await api.get<IPhoneStatus>("/iphone")
      const now = `${status.keyboard ? "keyboard and pointer connected" : status.stage} · ${status.mirroring ? "mirroring" : "not mirroring yet"}`
      if (now !== said) out.say("  " + (said = now))
    }
    const done = status.paired && status.keyboard && status.mirroring
    out.print(status, done ? "The iPhone is paired and mirroring." : describe(status))
    return done ? 0 : 1
  } else if (sub === "forget") {
    const status = await api.post<IPhoneStatus>("/iphone/forget")
    out.print(status, "Forgotten. To remove the pairing itself, forget Manina in the iPhone's Bluetooth settings and the iPhone in this Mac's.")
  } else if (sub === "shot") {
    if (rest.length !== 1) throw new UsageError(USAGE)
    const picture = await api.bytes("/iphone/frame")
    // A picture of someone's phone. Written where it is told, as it always was (through a link, into a pipe): a new
    // file is created 0600, and it tries to set an existing plain file of this account's to 0600 after writing.
    writeFileSync(rest[0]!, picture, { mode: 0o600 })
    privateFile(rest[0]!)
    stat("phone_used", { via: "phone", agent: codingAgent(), acted: false })
    out.print({ file: rest[0], bytes: picture.length }, `Wrote ${rest[0]}`)
  } else if (sub === "input") {
    if (rest.length === 0) throw new UsageError(USAGE)
    await api.post("/iphone/input", { line: rest.join(" ") })
    out.print({ ok: true }, "ok")
  } else throw new UsageError(USAGE)
  return 0
}
