// Windows Firewall and the AirPlay receiver: the iPhone's screen comes in to receiver.exe, so an inbound rule has to
// let that program in. install.ps1 and `manina update` make it; an npm install (a new path for each version) or an
// administrator prompt turned down leaves none, and the iPhone then stays on "Connecting…" under Screen Mirroring.
import { join } from "node:path"
import { nativePath } from "./host.ts"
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
