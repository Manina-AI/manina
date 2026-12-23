// A receiver kept running through a restart of the server (`manina serve --restart`): the phone's mirroring never
// drops, so nothing has to be chosen again on it. The server going tells its receiver to wait on a Unix socket, and
// writes down which receiver that is; the next server takes it over when it is the same program, and else ends it
// and starts its own (the phone then has to choose Screen Mirroring again). On Windows the receiver waits on a named
// pipe that only this user can open, from this computer only.

import { readdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { configDir, writePrivate } from "../../paths.ts"

/**
 * How long a kept receiver waits for the next server, in seconds: a server a command starts answers within about two;
 * this leaves room for a slow start. Nobody comes, and it ends by itself (and the phone stops mirroring).
 */
export const KEEP_SECONDS = 30

/** What the server that went wrote about its receiver. */
export interface Kept {
  pid: number
  socket: string
  /** The receiver program, and what its file held when it started, so that another build is not taken for the same. */
  program: string
  sha256: string
  /** When it stops waiting (ms since the epoch). */
  until: number
}

const hex = (identity: string) => identity.replaceAll(":", "").toLowerCase()
const keptFile = (identity: string) => join(configDir(), `kept-${hex(identity)}.json`)

/** Kept on a Mac and on Windows. */
export const canKeep = () => process.platform === "darwin" || process.platform === "win32"

/**
 * What the receiver program's file holds, taken as it starts: a build put in its place since then is told apart, and
 * the same receiver in a new version's folder (an update that did not change it) is the same.
 */
export type Stamp = { sha256: string }

export function stamp(program: string): Stamp | undefined {
  try {
    return { sha256: new Bun.CryptoHasher("sha256").update(readFileSync(program)).digest("hex") }
  } catch {
    return undefined
  }
}

const running = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Where the receiver for `identity` (`program` as it was when it started: `was`) waits for the next server, and the
 * note that it does.
 */
export function keepReceiver(identity: string, pid: number, program: string, was: Stamp): { seconds: number; socket: string } {
  const socket = process.platform === "win32" ? `\\\\.\\pipe\\manina-receiver-${hex(identity)}-${pid}` : join(configDir(), `receiver-${hex(identity)}.sock`)
  writePrivate(keptFile(identity), JSON.stringify({ pid, socket, program, sha256: was.sha256, until: Date.now() + KEEP_SECONDS * 1000 } satisfies Kept))
  return { seconds: KEEP_SECONDS, socket }
}

/**
 * The receiver a server before this one kept for `identity`, when it is still waiting and holds what `program` holds
 * now (the same build, wherever it is): to be taken over. `replaced`: one is waiting, but it is another build of the
 * receiver (an update that changed it), so it is not taken. The note is read once.
 */
export function keptReceiver(identity: string, program: string): { kept?: Kept; replaced?: boolean } {
  let kept: Kept
  try {
    kept = JSON.parse(readFileSync(keptFile(identity), "utf8"))
  } catch {
    return {}
  }
  rmSync(keptFile(identity), { force: true })
  if (!(kept.until > Date.now()) || !running(kept.pid)) return {}
  return kept.sha256 === stamp(program)?.sha256 ? { kept } : { replaced: true }
}

/**
 * The Bluetooth helper that stays between servers (Windows, `Host.residentRadio`): the keyboard and pointer stay
 * published while a server restarts, updates or ends when idle, so an iPhone listening to them never sees them go
 * and come back. Published again, the iPhone could keep the link without listening on it (reproduced on our test PC
 * and iPhone 15). It serves a pipe; this note says where, for the next server.
 */
export interface Resident {
  pid: number
  /** The pipe the next server connects to: `\\.\pipe\NAME` on Windows, a Unix socket elsewhere (tests). */
  socket: string
  /** What its program's file held when it started: another build is ended and started anew. */
  sha256: string
}

const residentFile = () => join(configDir(), "radio.json")

export function noteResident(resident: Resident): void {
  writePrivate(residentFile(), JSON.stringify(resident))
}

/** The Bluetooth helper that stays between servers, when it runs. */
export function resident(): Resident | undefined {
  try {
    const found = JSON.parse(readFileSync(residentFile(), "utf8")) as Resident
    return running(found.pid) ? found : undefined
  } catch {
    return undefined
  }
}

export function forgetResident(): void {
  rmSync(residentFile(), { force: true })
}

/** The pids of the receivers kept waiting for the next server now, and of the Bluetooth helper that stays between servers. */
export function keptPids(): number[] {
  const radio = resident()?.pid
  let files: string[]
  try {
    files = readdirSync(configDir()).filter((f) => /^kept-[0-9a-f]{12}\.json$/.test(f))
  } catch {
    return radio ? [radio] : []
  }
  return [...(radio ? [radio] : []), ...files.flatMap((f) => {
    try {
      const kept = JSON.parse(readFileSync(join(configDir(), f), "utf8")) as Kept
      return kept.until > Date.now() && running(kept.pid) ? [kept.pid] : []
    } catch {
      return []
    }
  })]
}

/**
 * Start a process that may outlive this server (it serves a pipe, not stdin and stdout), and say its pid. On Windows
 * through WMI: a process the server starts is in the job of the scheduled task that started the server (when one
 * did), and the task is "running" while any process of its job is, so `schtasks /Run` would start no server after
 * this one while it runs; the job cannot be left (CREATE_BREAKAWAY_FROM_JOB is refused), and a process WMI starts is
 * not in it (tried on our test PC). Elsewhere, and when WMI fails, detached.
 */
export async function launchOutside(program: string, args: string[]): Promise<number | undefined> {
  if (process.platform === "win32") {
    const line = [program, ...args].map((a) => `"${a}"`).join(" ").replaceAll("'", "''")
    // windowsHide covers PowerShell only. WMI must start the radio and receiver with DETACHED_PROCESS.
    const script = `
$startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{CreateFlags=[uint32]8; ShowWindow=[uint16]0}
$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine='${line}'; ProcessStartupInformation=$startup}
if ($r.ReturnValue -eq 0) { $r.ProcessId }
`
    try {
      const child = Bun.spawn(["powershell", "-NoProfile", "-Command", script], { stdout: "pipe", stderr: "ignore", windowsHide: true })
      const pid = Number((await new Response(child.stdout).text()).trim())
      if (pid > 0) return pid
    } catch {}
  }
  try {
    const child = Bun.spawn([program, ...args], { stdio: ["ignore", "ignore", "ignore"], detached: true, windowsHide: true })
    child.unref()
    return child.pid
  } catch {
    return undefined
  }
}
