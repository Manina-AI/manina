// Another Manina on this computer: a server left running (another version, another config directory) with its
// Bluetooth radio and AirPlay receiver. Its radio holds the Bluetooth name, so a new phone never lists this one,
// and its receiver is a second "Manina" under Screen Mirroring. Found by the processes' command lines.

import { resident } from "./keep.ts"

/** A Manina process that is not this server's. */
export interface OtherManina {
  pid: number
  /** Its parent's pid: whether it was a server's own helper. */
  ppid?: number
  what: "server" | "radio" | "video" | "receiver"
  /** The program's path, and its version when the path names one (`…/versions/0.2.6/…`). */
  path: string
  version?: string
  /** A receiver's identity ("02:…"): which phone it is for. */
  identity?: string
  /** The server that started this helper or receiver, when it is still its parent (`holdingIphone`). */
  server?: number
  /** A radio left between servers (`radio --pipe X`): X, the pipe name on Windows, the socket path elsewhere. */
  pipe?: string
}

/**
 * What a command line is, when it is Manina's. A server run from a checkout, `bun run apps/cli/src/index.ts serve`,
 * has no "manina" on its command line (only in the folder it runs in).
 */
export function kind(command: string): OtherManina["what"] | undefined {
  // A process started through WMI (`launchOutside`, Windows) has every argument quoted.
  command = command.replaceAll('"', "")
  if (/manina-helper(\.exe)?\s+radio\b/i.test(command)) return "radio"
  if (/manina-helper(\.exe)?\s+video\b/i.test(command)) return "video"
  // receiver NAME IDENTITY KEYFILE …: the identity is "02:xx:xx:xx:xx:xx".
  if (/(^|[\\/])receiver(\.exe)?\s.*\s02(:[0-9a-f]{2}){5}\s/i.test(command)) return "receiver"
  if (/(^|[\\/])manina(\.exe)?\s+serve\b(?!.*--(stop|ensure|restart))/i.test(command) || /(manina.*|apps[\\/]cli[\\/]src)[\\/]index\.ts\s+serve\b(?!.*--(stop|ensure|restart))/i.test(command)) return "server"
  return undefined
}

/**
 * The Manina processes in `ps -axo pid=,ppid=,command=` (or the same three columns from Windows) that are not
 * `self`, an ancestor wrapper that started `self` (such as a scheduled task's shell or `bun run`), nor a descendant
 * started by `self`.
 */
export function otherManinas(listing: string, self: number): OtherManina[] {
  const rows: { pid: number; ppid: number; command: string }[] = []
  const parent = new Map<number, number>()
  for (const line of listing.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line)
    if (!match) continue
    const pid = Number(match[1])
    const ppid = Number(match[2])
    rows.push({ pid, ppid, command: match[3]!.trim() })
    parent.set(pid, ppid)
  }
  const ownTree = new Set<number>([self])
  for (let cur = parent.get(self); cur !== undefined && !ownTree.has(cur); cur = parent.get(cur)) ownTree.add(cur)
  const startedBySelf = (pid: number): boolean => {
    const seen = new Set<number>()
    for (let cur: number | undefined = pid; cur !== undefined && !seen.has(cur); cur = parent.get(cur)) {
      if (cur === self) return true
      seen.add(cur)
    }
    return false
  }
  const found: OtherManina[] = []
  for (const { pid, ppid, command } of rows) {
    if (ownTree.has(pid) || startedBySelf(pid)) continue
    const what = kind(command)
    if (!what) continue
    const path = (/^"([^"]+)"/.exec(command)?.[1] ?? command.split(/\s+/)[0])!
    const version = /[\\/]versions[\\/](\d+\.\d+\.\d+[^\\/]*)[\\/]/.exec(command)?.[1]
    const identity = what === "receiver" ? /\s(02(?::[0-9a-f]{2}){5})\s/i.exec(command.replaceAll('"', ""))?.[1]?.toLowerCase() : undefined
    const pipe = what === "radio" ? /\sradio\s+--pipe\s+(\S+)/i.exec(command.replaceAll('"', ""))?.[1] : undefined
    found.push({ pid, ppid, what, path, ...(version ? { version } : {}), ...(identity ? { identity } : {}), ...(pipe ? { pipe } : {}) })
  }
  return found
}

/** The command that lists this computer's processes as `otherManinas` reads them. */
const LIST =
  process.platform === "win32"
    ? ["powershell", "-NoProfile", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.CommandLine)\" }"]
    : ["/bin/ps", "-axo", "pid=,ppid=,command="]

/**
 * A listing is used again for this long: /others is asked every second while pairing waits, and on Windows one
 * listing (PowerShell) takes about a second.
 */
const FRESH_MS = 3000
let last: { at: number; text: string } | undefined
let pending: Promise<string> | undefined
const fresh = () => (last && Date.now() - last.at < FRESH_MS ? last.text : undefined)
const keep = (text: string) => ((last = { at: Date.now(), text }), text)

/** The processes of this computer now, without holding the event loop; empty when they cannot be listed. */
async function read(): Promise<string> {
  try {
    const child = Bun.spawn(LIST, { stdout: "pipe", stderr: "ignore", windowsHide: true })
    const text = await new Response(child.stdout).text()
    await child.exited
    return keep(text)
  } catch {
    return ""
  }
}

/** The same, waited for: only where the caller cannot wait (a receiver about to start), and a fresh one is used. */
function readNow(): string {
  try {
    return fresh() ?? keep(Bun.spawnSync(LIST, { stderr: "ignore", windowsHide: true }).stdout.toString())
  } catch {
    return ""
  }
}

/** Every other Manina running on this computer now (or a few seconds ago). */
export async function runningManinas(self = process.pid): Promise<OtherManina[]> {
  const text = fresh() ?? (await (pending ??= read().finally(() => (pending = undefined))))
  // This computer's own Bluetooth helper that stays between servers (Windows) is no other Manina's.
  const radio = resident()?.pid
  return otherManinas(text, self).filter((o) => o.pid !== radio)
}

/** The same, listed now rather than a few seconds ago: whether processes that were asked to end have. */
export async function maninasNow(self = process.pid): Promise<OtherManina[]> {
  return otherManinas(await read(), self)
}

/**
 * The versions (`…/versions/0.2.6/…`) that a process on this computer runs from now, any of Manina's (a server, an
 * agent's `manina mcp`, a helper): what an update must not remove. Empty when the processes cannot be listed.
 */
export async function versionsRunning(): Promise<string[]> {
  return [...new Set([...(await read()).matchAll(/[\\/]versions[\\/](\d+\.\d+\.\d+[^\\/\s"]*)[\\/]/g)].map((m) => m[1]!))]
}

/**
 * The Bluetooth helpers of other servers running now, for a server about to start its own: two helpers advertising
 * the same name make the iPhone's links drop without listening. None under `bun test` (a developer's own Manina
 * would answer for the test's).
 */
export async function otherRadios(self = process.pid): Promise<OtherManina[]> {
  if (process.env.NODE_ENV === "test") return []
  return (await maninasNow(self)).filter((o) => o.what === "radio")
}

/** How many `manina mcp` run on this computer now: each is an agent's session, open whether or not it is asking. */
export async function agentSessions(): Promise<number> {
  return (await read()).split(/\r?\n/).filter((line) => /(^|[\\/])manina(\.exe)?"?\s+mcp\b/i.test(line)).length
}

/**
 * Of `others`, what holds an iPhone's way in: a Bluetooth radio (it holds this computer's Bluetooth name) or an
 * AirPlay receiver (a second "Manina" under Screen Mirroring). Each says the server that started it. A server with
 * neither holds nothing an iPhone uses (one that only drives simulators or Android phones, or has no iPhone yet: it
 * starts its radio only for one), so it is left out: on a Mac shared by several servers, a server of another config
 * dir that runs a simulator no longer keeps an iPhone from pairing here. A video helper is left out too: it only
 * decodes a screen, and a server driving an Android phone runs one as well.
 */
export function holdingIphone(others: OtherManina[]): OtherManina[] {
  const byPid = new Map(others.map((o) => [o.pid, o]))
  const serverOf = (o: OtherManina): number | undefined => {
    const seen = new Set<number>()
    for (let up = o.ppid === undefined ? undefined : byPid.get(o.ppid); up && !seen.has(up.pid); up = up.ppid === undefined ? undefined : byPid.get(up.ppid)) {
      if (up.what === "server") return up.pid
      seen.add(up.pid)
    }
    return undefined
  }
  return others.filter((o) => o.what === "radio" || o.what === "receiver").map((o) => {
    const server = serverOf(o)
    return server === undefined ? o : { ...o, server }
  })
}

/** What to end for them: the server each belongs to (else it starts its helper again), or the process itself. */
const ends = (others: OtherManina[]): number[] => [...new Set(others.map((o) => o.server ?? o.pid))]

/** The one command that stops them. */
export const stopCommand = (others: OtherManina[]): string =>
  process.platform === "win32" ? `taskkill /F ${ends(others).map((pid) => `/PID ${pid}`).join(" ")}` : `kill ${ends(others).join(" ")}`

/** What was found and how to stop it, in one message: refused to pair while it runs. */
export function describeOthers(others: OtherManina[], computer: string): string {
  const what = { server: "manina serve", radio: "its Bluetooth radio", video: "its video helper", receiver: "its AirPlay receiver" }
  const lines = others.map((o) => `  pid ${o.pid}  ${what[o.what]}${o.version ? ` ${o.version}` : ""}${o.server ? ` (of manina serve pid ${o.server})` : ""}  ${o.path}`)
  return [
    `another Manina is running on ${computer} (another version or config): it holds the Bluetooth name, so the iPhone cannot see this one, and adds a second "Manina" under Screen Mirroring.`,
    ...lines,
    `Stop it, then pair again:  ${stopCommand(others)}`,
  ].join("\n")
}

/**
 * End the receivers of `identity` that are not this server's (left by a server before it), and wait a moment for
 * them to go, so that this one is announced under its own name. Not under `bun test`.
 */
export function endStaleReceivers(identity: string, self = process.pid): void {
  if (process.env.NODE_ENV === "test") return
  const found = otherManinas(readNow(), self).filter((o) => o.what === "receiver" && o.identity === identity.toLowerCase())
  if (!found.length) return
  const alive = (pid: number) => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  }
  for (const o of found) {
    try {
      process.kill(o.pid)
    } catch {}
  }
  for (let i = 0; i < 20 && found.some((o) => alive(o.pid)); i++) Bun.sleepSync(100)
  last = undefined
}
