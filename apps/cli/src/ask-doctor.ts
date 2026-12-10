// `manina doctor --ask` and /diagnose: the account's model finds out why the phone does not connect. It cannot see
// this computer: it names a check, this runs it and tells it what was found, and so on until it answers (eight
// checks at most, counted on Manina's side). The checks are the ones below and nothing else: all of them read,
// but for the one that opens the window to pair.

import { connecting, connectSteps, type Connection } from "@manina/client"
import type { DeviceList, Diagnosis, Pairing } from "@manina/contracts"
import { VERSION, type Way } from "@manina/core"
import { networkInterfaces, release } from "node:os"
import { diagnose } from "./doctor.ts"

type ConnectTo = (way?: Way) => Promise<Connection>

/** What goes to the model of a check's result, at most. */
const RESULT_CHARS = 6000

/** A check the model may ask for: what is said while it runs, and what it finds. */
const CHECKS: Record<string, { doing: string; run: (api: Connection, connectTo: ConnectTo, phone?: string) => Promise<string> }> = {
  checks: {
    doing: "running the checks of manina doctor",
    run: async (_api, connectTo, phone) =>
      (await diagnose(connectTo, phone)).map((c) => `${c.name}: ${c.busy ? "busy" : c.ok ? "ok" : c.optional ? "note" : "FAIL"}: ${c.saw}${c.next ? `\n  next: ${c.next}` : ""}`).join("\n"),
  },
  phones: {
    doing: "reading the phones",
    // Without what a phone is called, its serial and its address: the kind, the state and an iPhone's links.
    run: async (api, _connectTo, phone) => {
      const list = await api.get<DeviceList>("/devices")
      const phones = list.devices.map((d) => {
        const s = d.iphone
        // The phone the question is about, when one was named: the others are only beside it.
        return { ...(phone && list.devices.length > 1 ? { askedAbout: d.id === phone || d.id === `iphone:${phone}` } : {}), platform: d.platform, state: d.state, ...(s ? { iphone: { bluetooth: s.bluetooth, paired: s.paired, keyboard: s.keyboard, mirroring: s.mirroring, mirroringLost: s.mirroringLost, pointerSeen: s.pointerSeen, stage: s.stage, model: s.model, secondsLeftToPair: s.pairingSeconds, otherPhonesPicture: Boolean(s.otherPicture) } } : {}) }
      })
      return JSON.stringify({ phones, problems: list.problems, iphonesFromHere: Boolean(list.mac), ...(list.mac ? { terminal: list.mac.app, terminalMayClick: list.mac.accessibility, windows: Boolean(list.mac.windows) } : {}) }, null, 1)
    },
  },
  network: {
    doing: "reading this computer's network",
    run: async (api) => {
      const here = Object.entries(networkInterfaces()).flatMap(([name, list]) => (list ?? []).filter((a) => a.family === "IPv4" && !a.internal).map((a) => `${name}: ${a.address} (netmask ${a.netmask})`))
      const list = await api.get<DeviceList>("/devices").catch(() => undefined)
      const phones = (list?.devices ?? []).filter((d) => d.iphone).map((d) => `iPhone: ${d.iphone!.phoneIp ?? "address unknown (it is known only while it mirrors)"}`)
      return [`this computer:`, ...(here.length ? here : ["no network interface with an IPv4 address"]), ...phones].join("\n")
    },
  },
  system: {
    doing: "reading the system",
    run: async () =>
      [`os: ${process.platform} ${release()} (${process.arch})`, `manina: ${VERSION}`, `installed: ${process.env.MANINA_MANAGED_INSTALL_ROOT ? "by the installer" : "another way (npm, an archive or from source)"}`, `terminal: ${process.env.TERM_PROGRAM ?? "unknown"}`, `over ssh: ${process.env.SSH_CONNECTION ? "yes" : "no"}`].join("\n"),
  },
  open_pairing: {
    doing: "opening the window to pair",
    run: async (api, _connectTo, phone) => {
      const pairing = await api.post<Pairing>("/iphone/pair", { phone })
      const list = await api.get<DeviceList>("/devices")
      const steps = connectSteps(connecting(list, phone)?.iphone, list.mac)
      return [`the window to pair is open for three minutes${pairing.again ? "; the phone that was turned away is let in again" : ""}. The steps now:`, ...steps.map((s) => `[${s.mark}] ${s.where}: ${s.what}`)].join("\n")
    },
  },
}

/**
 * Ask the account's model why the phone does not connect, and give its answer. `problem`: what the person says is
 * wrong; `note`: told each check as it is run.
 */
export async function askDoctor(connectTo: ConnectTo, ask: { problem?: string; phone?: string; note?: (text: string) => void } = {}): Promise<string> {
  const api = await connectTo()
  const turns: { tool: string; result: string }[] = []
  for (;;) {
    const got = await api.post<Diagnosis>("/diagnose", { ...(ask.problem ? { problem: ask.problem.slice(0, 500) } : {}), turns })
    if ("answer" in got) return got.answer
    // Manina's side answers after eight; one more asked for is a fault there, not a loop here.
    if (turns.length >= 8) throw new Error("the model asked for more checks than it may: run `manina doctor` for what it found")
    const check = CHECKS[got.tool]
    ask.note?.(check ? check.doing : `skipping a check this Manina does not have (${got.tool})`)
    const result = check ? await check.run(api, connectTo, ask.phone).catch((error: Error) => `could not be read: ${error.message}`) : "this version of Manina cannot run that check"
    turns.push({ tool: got.tool.slice(0, 40), result: result.length > RESULT_CHARS ? result.slice(0, RESULT_CHARS - 2) + "\n…" : result })
  }
}
