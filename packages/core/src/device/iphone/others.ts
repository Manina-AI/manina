// Another Manina on this computer: a server left running (another version, another config directory) with its
// Bluetooth radio and AirPlay receiver. Its radio holds the Bluetooth name, so a new phone never lists this one,
// and its receiver is a second "Manina" under Screen Mirroring. Found by the processes' command lines.

/** A Manina process that is not this server's. */
export interface OtherManina {
  pid: number
  what: "server" | "radio" | "video" | "receiver"
  /** The program's path, and its version when the path names one (`…/versions/0.2.6/…`). */
  path: string
  version?: string
  /** A receiver's identity ("02:…"): which phone it is for. */
  identity?: string
}

/** What a command line is, when it is Manina's. */
function kind(command: string): OtherManina["what"] | undefined {
  if (/manina-helper(\.exe)?"?\s+radio\b/i.test(command)) return "radio"
  if (/manina-helper(\.exe)?"?\s+video\b/i.test(command)) return "video"
  // receiver NAME IDENTITY KEYFILE …: the identity is "02:xx:xx:xx:xx:xx".
  if (/(^|[\\/])receiver(\.exe)?"?\s.*\s02(:[0-9a-f]{2}){5}\s/i.test(command)) return "receiver"
  if (/(^|[\\/])manina(\.exe)?"?\s+serve\b(?!.*--(stop|ensure))/i.test(command) || /manina.*[\\/]index\.ts"?\s+serve\b(?!.*--(stop|ensure))/i.test(command)) return "server"
  return undefined
}

/**
 * The Manina processes in `ps -axo pid=,ppid=,command=` (or the same three columns from Windows) that are not
 * `self` nor started by it.
 */
export function otherManinas(listing: string, self: number): OtherManina[] {
  const found: OtherManina[] = []
  for (const line of listing.split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line)
    if (!match) continue
    const [pid, ppid, command] = [Number(match[1]), Number(match[2]), match[3]!.trim()]
    if (pid === self || ppid === self) continue
    const what = kind(command)
    if (!what) continue
    const path = (/^"([^"]+)"/.exec(command)?.[1] ?? command.split(/\s+/)[0])!
    const version = /[\\/]versions[\\/](\d+\.\d+\.\d+[^\\/]*)[\\/]/.exec(command)?.[1]
    const identity = what === "receiver" ? /\s(02(?::[0-9a-f]{2}){5})\s/i.exec(command)?.[1]?.toLowerCase() : undefined
    found.push({ pid, what, path, ...(version ? { version } : {}), ...(identity ? { identity } : {}) })
  }
  return found
}

/** The processes of this computer, as `otherManinas` reads them; empty when they cannot be listed. */
function listing(): string {
  try {
    if (process.platform === "win32") {
      const script = "Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.CommandLine)\" }"
      return Bun.spawnSync(["powershell", "-NoProfile", "-Command", script], { stderr: "ignore", windowsHide: true }).stdout.toString()
    }
    return Bun.spawnSync(["/bin/ps", "-axo", "pid=,ppid=,command="], { stderr: "ignore" }).stdout.toString()
  } catch {
    return ""
  }
}

/** Every other Manina running on this computer now. */
export const runningManinas = (self = process.pid): OtherManina[] => otherManinas(listing(), self)

/** The one command that stops them. */
export const stopCommand = (others: OtherManina[]): string =>
  process.platform === "win32" ? `taskkill /F ${others.map((o) => `/PID ${o.pid}`).join(" ")}` : `kill ${others.map((o) => o.pid).join(" ")}`

/** What was found and how to stop it, in one message: refused to pair while it runs. */
export function describeOthers(others: OtherManina[], computer: string): string {
  const what = { server: "manina serve", radio: "its Bluetooth radio", video: "its video helper", receiver: "its AirPlay receiver" }
  const lines = others.map((o) => `  pid ${o.pid}  ${what[o.what]}${o.version ? ` ${o.version}` : ""}  ${o.path}`)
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
  const stale = () => runningManinas(self).filter((o) => o.what === "receiver" && o.identity === identity.toLowerCase())
  const found = stale()
  if (!found.length) return
  for (const o of found) {
    try {
      process.kill(o.pid)
    } catch {}
  }
  for (let i = 0; i < 20 && stale().length; i++) Bun.sleepSync(100)
}
