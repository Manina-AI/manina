import type { Connection } from "@manina/client"
import type { AndroidStatus } from "@manina/contracts"
import { ADB_NOT_FOUND, adbSaid, coded } from "@manina/core"
import { UsageError } from "./args.ts"
import type { Output } from "./output.ts"

const USAGE = `manina android [status] [--phone android:SERIAL]   how the phone is driven: input allowed, video stream or screenshots
manina android pair HOST:PORT CODE    Wi-Fi, Android 11 or later: pair with the code from Wireless debugging > Pair device with pairing code
manina android connect HOST:PORT      Wi-Fi: connect to a phone paired before (or after \`adb tcpip 5555\` over a cable)
manina android disconnect [HOST:PORT] Wi-Fi: disconnect one Wi-Fi phone, or all when none is named`

export function describeAndroid(s: AndroidStatus): string {
  return [
    `Phone      ${s.name} (${s.phone}, Android API ${s.sdk})`,
    `Input      ${s.input ? "taken" : `refused: ${s.help}`}`,
    `Screen     ${s.screen === "stream" ? "video stream" : `screenshots${s.note ? ` (${s.note})` : ""}`}`,
    `Touches    ${s.screen !== "stream" ? "adb input" : s.touchscreen ? "a touch screen of the phone's own, like a finger's" : "injected"}`,
  ].join("\n")
}

/** Runs adb here (pairing needs no server); what it said, and whether it worked by its own words. */
async function adbHere(args: string[]): Promise<{ ok: boolean; said: string }> {
  let child
  try {
    child = Bun.spawn(["adb", ...args], { stdout: "pipe", stderr: "pipe", windowsHide: true })
  } catch {
    throw coded(new Error(ADB_NOT_FOUND), "adb_not_found", "android.adb")
  }
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  const said = (out + err).trim()
  // adb says "failed" or "cannot" with exit code 0 for pair and connect.
  return { ok: code === 0 && !/fail|cannot|unable|error/i.test(said), said }
}

export async function android(api: () => Promise<Connection>, out: Output, args: string[], phone?: string): Promise<number> {
  const [sub = "status", ...rest] = args
  if (sub === "status") {
    if (rest.length) throw new UsageError(USAGE)
    const status = await (await api()).get<AndroidStatus>(`/android${phone ? `?phone=${encodeURIComponent(phone)}` : ""}`)
    out.print(status, describeAndroid(status))
    return status.input ? 0 : 1
  }
  if (sub === "pair" || sub === "connect") {
    const [address, code] = rest
    if (!address || !/^[^:\s]+:\d+$/.test(address) || (sub === "pair" ? !code || rest.length !== 2 : rest.length !== 1)) throw new UsageError(USAGE)
    const done = await adbHere(sub === "pair" ? ["pair", address, code!] : ["connect", address])
    if (!done.ok) {
      const authHint = sub === "connect" && /failed to authenticate|unauthorized/i.test(done.said)
        ? ` — unlock the phone, allow USB debugging on its prompt, and run \`manina android connect ${address}\` again`
        : ""
      throw coded(new Error(`adb ${sub} ${address}: ${done.said}${authHint}`), adbSaid(done.said) ?? "adb_failed", "android.adb", { adb: sub })
    }
    const next = sub === "pair" ? "Paired. Now `manina android connect IP:PORT` with the address and port shown on the Wireless debugging page (not the pairing port)." : `Connected: use it with --phone android:${address}.`
    out.print({ ok: true, said: done.said }, next)
    return 0
  }
  if (sub === "disconnect") {
    const [address] = rest
    if (rest.length > 1 || (address !== undefined && !/^[^:\s]+:\d+$/.test(address))) throw new UsageError(USAGE)
    const done = await adbHere(address ? ["disconnect", address] : ["disconnect"])
    if (!done.ok) throw coded(new Error(`adb disconnect${address ? " " + address : ""}: ${done.said}`), "adb_failed", "android.adb", { adb: "disconnect" })
    out.print({ ok: true, said: done.said }, done.said || (address ? `Disconnected ${address}.` : "Disconnected."))
    return 0
  }
  throw new UsageError(USAGE)
}
