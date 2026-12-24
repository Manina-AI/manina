// A scheduled task of this Windows account that keeps Manina's server: when there is one, a command that finds no
// server starts that task, not a server of its own, so the PC never runs two servers fighting for one Bluetooth radio.

/** A scheduled task that starts Manina's server, and whether it is running now. */
export interface ServerTask {
  /** Its full name, as `schtasks /TN` takes it ("\ManinaServe"). */
  name: string
  running: boolean
}

/**
 * Each task outside \Microsoft\ with what it runs: its command, and the text of a .cmd, .bat or .ps1 it runs
 * (the server is often started from such a script). One JSON array.
 */
const LIST = `
$found = foreach ($t in Get-ScheduledTask | Where-Object { $_.TaskPath -notlike '\\Microsoft\\*' }) {
  $text = foreach ($a in $t.Actions) {
    "$($a.Execute) $($a.Arguments)"
    foreach ($part in @($a.Execute) + ("$($a.Arguments)" -split '\\s+')) {
      $file = "$part".Trim('"')
      if ($file -match '\\.(cmd|bat|ps1)$' -and (Test-Path -LiteralPath $file)) { Get-Content -LiteralPath $file -Raw }
    }
  }
  [pscustomobject]@{ name = $t.TaskPath + $t.TaskName; state = "$($t.State)"; text = ($text -join "\`n") }
}
ConvertTo-Json -Compress -InputObject @($found)
`

/**
 * A line that starts Manina's server: `manina serve …` (also the installed `manina.cmd`), or `… manina … index.ts
 * serve …` from a checkout.
 */
export const startsServer = (line: string): boolean =>
  !/\bserve\s+--(stop|ensure|idle)\b/i.test(line) && (/(^|[\\/\s"'])manina(\.exe|\.cmd)?"?\s+serve\b/i.test(line) || /manina.*[\\/]index\.ts"?\s+serve\b/i.test(line))

/** The first task in `listing` (LIST's output) that starts Manina's server and is not disabled. */
export function serverTaskIn(listing: string): ServerTask | undefined {
  let tasks: { name: string; state: string; text: string }[]
  try {
    tasks = JSON.parse(listing || "[]")
  } catch {
    return undefined
  }
  const task = tasks.find((t) => t.state !== "Disabled" && (t.text ?? "").split(/\r?\n/).some(startsServer))
  return task && { name: task.name, running: task.state === "Running" }
}

/** This account's scheduled task that starts Manina's server, on Windows; it takes about a second to look. */
export function serverTask(): ServerTask | undefined {
  if (process.platform !== "win32") return undefined
  try {
    const done = Bun.spawnSync(["powershell", "-NoProfile", "-Command", LIST], { stderr: "ignore", windowsHide: true })
    return serverTaskIn(done.stdout.toString())
  } catch {
    return undefined
  }
}

/** Start the task (it is not running). Throws with what schtasks said when it cannot. */
export function runTask(task: ServerTask): void {
  const done = Bun.spawnSync(["schtasks", "/Run", "/TN", task.name], { stdout: "pipe", stderr: "pipe", windowsHide: true })
  if (done.exitCode !== 0) throw new Error(`the scheduled task ${task.name} that starts the Manina server could not be started: ${(done.stdout.toString() + done.stderr.toString()).trim()}`)
}

/**
 * A command run over ssh with no terminal, on Windows: a server it started would run outside the desktop session,
 * next to the one the PC starts there, and the two would fight for the Bluetooth radio. MANINA_START_SERVER=1 lets it.
 */
export function sshWithoutTerminal(env: Record<string, string | undefined> = process.env, terminal = Boolean(process.stdin.isTTY)): boolean {
  return process.platform === "win32" && Boolean(env.SSH_CONNECTION || env.SSH_CLIENT) && !terminal && env.MANINA_START_SERVER !== "1"
}
