import type { Connection } from "@manina/client"
import { USB_DEBUGGING, WIFI_AGAIN, type AndroidStatus } from "@manina/contracts"
import { createHash } from "node:crypto"
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { ADB_NOT_FOUND, adbProgram, adbSaid, coded, configDir, ownPlatformTools, PLATFORM_TOOLS } from "@manina/core"
import { UsageError } from "./args.ts"
import type { Output } from "./output.ts"
import { received } from "./progress.ts"

const USAGE = `manina android [status] [--phone android:SERIAL]   how the phone is driven: input allowed, video stream or screenshots
manina android setup                  adb not installed: download Google's platform-tools (adb) for Manina, then the steps on the phone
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

/** Runs this computer's adb (no server is asked): what it wrote out and on its errors, and its exit code. */
export async function adbRun(args: string[]): Promise<{ out: string; err: string; code: number }> {
  const program = adbProgram()
  if (!program) throw coded(new Error(ADB_NOT_FOUND), "adb_not_found", "android.adb")
  let child
  try {
    child = Bun.spawn([program, ...args], { stdout: "pipe", stderr: "pipe", windowsHide: true })
  } catch {
    throw coded(new Error(ADB_NOT_FOUND), "adb_not_found", "android.adb")
  }
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  return { out, err, code }
}

/** Runs adb here (pairing needs no server); what it said, and whether it worked by its own words. */
async function adbHere(args: string[]): Promise<{ ok: boolean; said: string }> {
  const { out, err, code } = await adbRun(args)
  const said = (out + err).trim()
  // adb says "failed" or "cannot" with exit code 0 for pair and connect.
  return { ok: code === 0 && !/fail|cannot|unable|error/i.test(said), said }
}

export async function android(api: () => Promise<Connection>, out: Output, args: string[], phone?: string): Promise<number> {
  const [sub = "status", ...rest] = args
  if (sub === "setup") {
    if (rest.length) throw new UsageError(USAGE)
    return setup(out)
  }
  if (sub === "status") {
    if (rest.length) throw new UsageError(USAGE)
    const status = await (await api()).get<AndroidStatus>(`/android${phone ? `?phone=${encodeURIComponent(phone)}` : ""}`)
    return status.input ? (out.print(status, describeAndroid(status)), 0) : out.printFailed(status, describeAndroid(status))
  }
  if (sub === "pair" || sub === "connect") {
    const [address, code] = rest
    if (!address || !/^[^:\s]+:\d+$/.test(address) || (sub === "pair" ? !code || rest.length !== 2 : rest.length !== 1)) throw new UsageError(USAGE)
    const done = await adbHere(sub === "pair" ? ["pair", address, code!] : ["connect", address])
    if (!done.ok) {
      const hint =
        sub === "pair" ? " — on the phone, tap Pair device with pairing code again and use the new code and port it shows (both change each time it opens)"
        : /failed to authenticate|unauthorized/i.test(done.said) ? ` — unlock the phone, allow USB debugging on its prompt, and run \`manina android connect ${address}\` again`
        : ` — ${WIFI_AGAIN}`
      throw coded(new Error(`adb ${sub} ${address}: ${done.said}${hint}`), adbSaid(done.said) ?? "adb_failed", "android.adb", { adb: sub })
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

/** What to do on the phone once this computer has adb. */
const PHONE_STEPS = `Next: ${USB_DEBUGGING}; plug the phone in with a USB cable that carries data, unlock it and tap Allow on "Allow USB debugging?" (tick Always allow from this computer). Then \`manina doctor\`.`

/** The zip of platform-tools for this computer, unpacked into a new folder `into` (Windows' and macOS's tar open a zip; Linux's needs unzip). */
async function unzip(zip: string, into: string): Promise<void> {
  const argv =
    process.platform === "win32" ? [join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), "-xf", zip, "-C", into]
    : process.platform === "darwin" ? ["tar", "-xf", zip, "-C", into]
    : ["unzip", "-q", zip, "-d", into]
  let child
  try {
    child = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe", windowsHide: true })
  } catch {
    throw new Error(`could not unpack platform-tools: ${argv[0]} is not installed${process.platform === "linux" ? " (install unzip, or your distribution's adb package)" : ""}`)
  }
  const [err, code] = await Promise.all([new Response(child.stderr).text(), child.exited])
  if (code !== 0) throw new Error(`could not unpack platform-tools: ${err.trim()}`)
}

/**
 * `manina android setup`: Google's platform-tools, pinned to one release and checked against its SHA-256, into
 * Manina's own folder, where every adb command of Manina's finds it. adb already on the PATH is used as it is.
 */
async function setup(out: Output): Promise<number> {
  const have = adbProgram()
  if (have) {
    out.print({ adb: have, downloaded: false }, `adb is here already (${have}).\n${PHONE_STEPS}`)
    return 0
  }
  const os = process.platform === "win32" ? "win" : process.platform === "darwin" ? "darwin" : "linux"
  const url = PLATFORM_TOOLS.url.replace("{os}", os)
  out.say(`adb comes in Google's Android SDK Platform-Tools; using them means you accept Google's terms: ${PLATFORM_TOOLS.license}`)
  const progress = out.progress(`Downloading platform-tools ${PLATFORM_TOOLS.version}`)
  let bytes: Buffer
  try {
    const res = await fetch(url, { headers: { "User-Agent": "manina" } })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    bytes = await received(res, progress)
  } catch (error) {
    throw coded(new Error(`could not download ${url}: ${(error as Error).message}. Or install platform-tools yourself and put adb on the PATH (developer.android.com/tools/adb)`), "adb_not_found", "android.adb")
  }
  if (createHash("sha256").update(bytes).digest("hex") !== PLATFORM_TOOLS.sha256[os]) throw coded(new Error(`${url} is not the file Manina expects (its SHA-256 differs): nothing was installed`), "adb_not_found", "android.adb")
  out.status("Installing platform-tools…")
  const stage = mkdtempSync(join(configDir(), "platform-tools-"))
  try {
    const zip = join(stage, "platform-tools.zip")
    writeFileSync(zip, bytes)
    await unzip(zip, stage)
    rmSync(ownPlatformTools(), { recursive: true, force: true })
    renameSync(join(stage, "platform-tools"), ownPlatformTools())
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
  const program = adbProgram()
  const version = program && Bun.spawnSync([program, "version"], { windowsHide: true })
  if (!version || version.exitCode !== 0) throw coded(new Error(`platform-tools were unpacked into ${ownPlatformTools()}, but adb does not run there`), "adb_not_found", "android.adb")
  out.print({ adb: program, downloaded: true, version: PLATFORM_TOOLS.version }, `adb is ready: ${program}\n${PHONE_STEPS}`)
  return 0
}
