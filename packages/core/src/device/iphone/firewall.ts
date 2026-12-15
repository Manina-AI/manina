// Windows Firewall and the AirPlay receiver: the iPhone's screen comes in to receiver.exe, so an inbound rule has to
// let that program in. install.ps1 and `manina update` make it; an npm install (a new path for each version) or an
// administrator prompt turned down leaves none, and the iPhone then stays on "Connecting…" under Screen Mirroring.
import { join } from "node:path"
import { nativePath } from "./host.ts"
import { macos } from "./macos.ts"
import { windows } from "./windows.ts"

/** Where Windows Firewall stands for the receiver: a rule lets it in, Windows' administrator prompt is up, or neither. */
export type ReceiverFirewall = "allowed" | "asking" | "not_allowed"

const powershell = () => join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")

/** The receiver this program starts (Windows', unless another host's is named); undefined where there is none. */
export function receiverProgram(receiver = windows.receiver): string | undefined {
  try {
    return nativePath(receiver)
  } catch {
    return undefined
  }
}

/** Single-quoted for PowerShell, where the curly quotes close a string too. */
const quote = (text: string) => `'${text.replace(/['\u2018-\u201b]/g, "$&$&")}'`

/** The rule install.ps1 makes, as one line to run in PowerShell as administrator. */
export const receiverRuleCommand = (receiver: string, label = "Manina AirPlay receiver") =>
  `New-NetFirewallRule -DisplayName ${quote(label)} -Direction Inbound -Program ${quote(receiver)} -Action Allow -Profile Any -RemoteAddress LocalSubnet`

/**
 * The enabled inbound rules for `receiver` that apply on a network the PC is connected to now: a Block rule wins
 * (Windows makes one when its own prompt is turned down); no rule at all, and nothing lets it in. Undefined when it
 * could not be told.
 */
export async function receiverRule(receiver: string): Promise<"allowed" | "blocked" | "no_rule" | undefined> {
  const script = `
$ErrorActionPreference = 'SilentlyContinue'
$cats = @(Get-NetConnectionProfile | ForEach-Object { "$($_.NetworkCategory)" -replace 'DomainAuthenticated', 'Domain' })
$rules = @(Get-NetFirewallApplicationFilter -Program ${quote(receiver)} | Get-NetFirewallRule | Where-Object {
  $p = "$($_.Profile)"
  $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and ($p -eq 'Any' -or @($cats | Where-Object { $p -match $_ }).Count -gt 0)
})
if ($rules | Where-Object { $_.Action -eq 'Block' }) { 'blocked' } elseif ($rules | Where-Object { $_.Action -eq 'Allow' }) { 'allowed' } else { 'no_rule' }
`
  try {
    const run = Bun.spawn([powershell(), "-NoProfile", "-NonInteractive", "-Command", script], { stdout: "pipe", stderr: "ignore", windowsHide: true })
    const timer = setTimeout(() => run.kill(), 20_000)
    const said = (await new Response(run.stdout).text()).trim()
    clearTimeout(timer)
    return said === "allowed" || said === "blocked" || said === "no_rule" ? said : undefined
  } catch {
    return undefined
  }
}

/**
 * Makes the rule that lets the iPhone's screen in to `receiver`, as install.ps1 and `manina update` make it, and
 * takes out the Block rules for it. Needs an administrator: Windows asks (its own prompt). Whether it was made.
 */
export async function allowReceiverRule(receiver: string, version: string): Promise<boolean> {
  const make = [
    `Get-NetFirewallApplicationFilter -Program ${quote(receiver)} -ErrorAction SilentlyContinue | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } | Remove-NetFirewallRule`,
    `${receiverRuleCommand(receiver, `Manina AirPlay receiver ${version}`)} -ErrorAction Stop | Out-Null`,
  ].join("; ")
  const encoded = Buffer.from(make, "utf16le").toString("base64")
  const elevated = `try { $p = Start-Process ${quote(powershell())} -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ErrorAction Stop -ArgumentList '-NoProfile', '-EncodedCommand', '${encoded}'; if ($p -and $p.ExitCode -eq 0) { exit 0 } else { exit 1 } } catch { exit 1 }`
  try {
    const run = Bun.spawn([powershell(), "-NoProfile", "-NonInteractive", "-Command", elevated], { stdout: "ignore", stderr: "ignore", windowsHide: true })
    return (await run.exited) === 0
  } catch {
    return false
  }
}

// The Mac's application firewall (System Settings → Network → Firewall). When it is on, it lets a program take
// incoming connections when it is in its list as allowed, or signed with a certificate Apple issued while
// "automatically allow downloaded signed software" is on. The receiver is signed for no one in particular (ad hoc),
// and has a new path with each version: macOS asks once for each, "accept incoming network connections?", for a
// program called "receiver". Answered Deny, it is listed as blocked and the iPhone's screen does not come in. Not in
// the list at all, it was let in on a real Mac (an iPhone 13 Pro mirrored), and then listed as Allow by itself.

/** Where it is, and the command that reads and changes it. */
export const MAC_FIREWALL = "/usr/libexec/ApplicationFirewall/socketfilterfw"

/**
 * What the Mac's firewall does with the receivers: `off`; `block_all`, it blocks all incoming connections (Options);
 * `allowed`, it lets them in; `blocked`, one is in its list as blocked (its prompt was answered Deny); `unlisted`, one
 * is not in its list and not signed so as to be let in (said for the stats: it was let in on a real Mac).
 */
export type MacFirewall = "off" | "block_all" | "allowed" | "blocked" | "unlisted"

const said = (...args: string[]) => {
  const run = Bun.spawnSync([MAC_FIREWALL, ...args], { stderr: "ignore" })
  return run.exitCode === 0 ? run.stdout.toString() : undefined
}

/** Signed with a certificate (not ad hoc, not unsigned): what "automatically allow downloaded signed software" covers. */
function signed(path: string): boolean {
  const run = Bun.spawnSync(["/usr/bin/codesign", "-dv", path], { stdout: "ignore", stderr: "pipe" })
  const text = run.stderr.toString()
  return run.exitCode === 0 && !/Signature=adhoc/.test(text) && /TeamIdentifier=(?!not set)/.test(text)
}

/** Each program in `--listapps`, by path: whether it is let in. */
export function firewallList(text: string): Map<string, boolean> {
  const list = new Map<string, boolean>()
  for (const [, path, rule] of text.matchAll(/^\s*\d+ : (.+?)\s*\n\s*\((Allow|Block) incoming connections\)/gm)) list.set(path!, rule === "Allow")
  return list
}

/** What the Mac's firewall does with these receivers; undefined when it could not be read. Reads only. */
export function macFirewall(receivers: string[]): MacFirewall | undefined {
  try {
    const state = said("--getglobalstate")
    if (!state) return undefined
    if (/State = 0|disabled/i.test(state)) return "off"
    const all = said("--getblockall") ?? ""
    if (/State = 2/.test(state) || (/enabled|set to block all/i.test(all) && !/disabled/i.test(all))) return "block_all"
    const list = firewallList(said("--listapps") ?? "")
    if (receivers.some((path) => list.get(path) === false)) return "blocked"
    const signedLetIn = /downloaded signed software ENABLED/i.test(said("--getallowsigned") ?? "")
    if (receivers.some((path) => !list.has(path) && !(signedLetIn && signed(path)))) return "unlisted"
    return "allowed"
  } catch {
    return undefined
  }
}

/**
 * The receivers this Mac runs now (one kept from before an update may run from the older version's place), and the
 * one this program starts.
 */
export function macReceivers(): string[] {
  const found = new Set<string>()
  try {
    const ps = Bun.spawnSync(["/bin/ps", "-x", "-o", "comm="], { stderr: "ignore" }).stdout.toString()
    for (const line of ps.split("\n")) if (line.trim().endsWith("/native/receiver")) found.add(line.trim())
  } catch {}
  try {
    found.add(nativePath(macos.receiver))
  } catch {}
  return [...found]
}

/** Single-quoted for a shell. */
const shellQuoted = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`

/** The command that lets a receiver in, for Terminal. */
export const macUnblockCommand = (receiver: string) => `sudo ${MAC_FIREWALL} --add ${shellQuoted(receiver)} --unblockapp ${shellQuoted(receiver)}`

/**
 * Lets the receivers in through the Mac's firewall: macOS asks for an administrator's password (its own prompt).
 * Whether the firewall lets them in afterwards.
 */
export async function allowOnMacFirewall(receivers: string[]): Promise<boolean> {
  const script = [
    "on run argv",
    `  set f to "${MAC_FIREWALL}"`,
    '  set cmd to "true"',
    "  repeat with p in argv",
    '    set cmd to cmd & " && " & f & " --add " & quoted form of (p as text) & " --unblockapp " & quoted form of (p as text)',
    "  end repeat",
    `  do shell script cmd with prompt "Manina lets the iPhone's screen in through this Mac's firewall." with administrator privileges`,
    "end run",
  ]
  try {
    const run = Bun.spawn(["/usr/bin/osascript", ...script.flatMap((line) => ["-e", line]), ...receivers], { stdin: "ignore", stdout: "ignore", stderr: "ignore" })
    if ((await run.exited) !== 0) return false
    return macFirewall(receivers) === "allowed"
  } catch {
    return false
  }
}
