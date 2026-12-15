// When an iPhone is connected over Bluetooth and no picture has come for MIRROR_CHECK_MS, `manina iphone pair`
// looks at what can keep the picture away on this computer, and says step by step what it found, instead of
// waiting out the window with one general hint. Only on the computer the server runs on: a remote server's
// network is not this one's.
import { browseAirPlay, iphoneHost } from "@manina/core"

/** How long Bluetooth may be connected with no picture before the checks are made, in ms. */
export const MIRROR_CHECK_MS = 10_000

/** What was found on this computer. A check that could not be made is left out. */
export interface MirrorFacts {
  windows: boolean
  /** The name to choose under Screen Mirroring. */
  receiver: string
  /**
   * Whether this computer's own look at the network (Bonjour, UDP 5353) found the receiver under that name; left
   * out when it found no receiver at all (the look itself did not get through).
   */
  listed?: boolean
  /** This computer's IPv4 address on the local network, with the interface when known. */
  addresses: { name: string; address: string }[]
  /** Windows: the network's name and category (Public, Private, DomainAuthenticated). */
  network?: { name?: string; category?: string }
  /** Windows: the receiver program, and whether Windows Firewall lets it in on the network it is on now. */
  receiverPath?: string
  firewall?: "allowed" | "blocked" | "no_rule"
  /** Mac: the firewall blocks all incoming connections. */
  blockAll?: boolean
  /** Mac: the firewall is turned off. */
  firewallOff?: boolean
}

/** One check, as a line: ✓ found right, ✕ found wrong, · nothing to check here (what to do on the iPhone). */
export interface Check {
  mark: "ok" | "bad" | "do"
  text: string
}

/**
 * Windows Firewall for the running receiver on the network the PC is on now: a Block rule for it wins over any
 * Allow rule (Windows makes one when its own prompt is turned down); no rule at all for it, and nothing lets it in.
 */
const WINDOWS_CHECK = `
$ErrorActionPreference = 'SilentlyContinue'
$p = Get-NetConnectionProfile | Select-Object -First 1
$cat = "$($p.NetworkCategory)" -replace 'DomainAuthenticated', 'Domain'
$ip = (Get-NetIPAddress -InterfaceAlias $p.InterfaceAlias -AddressFamily IPv4 | Select-Object -First 1).IPAddress
$exe = (Get-Process receiver | Select-Object -First 1).Path
$state = ''
if ($exe) {
  $rules = Get-NetFirewallApplicationFilter -Program $exe | Get-NetFirewallRule | Where-Object { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and ("$($_.Profile)" -eq 'Any' -or "$($_.Profile)" -match $cat) }
  $state = if ($rules | Where-Object { $_.Action -eq 'Block' }) { 'blocked' } elseif ($rules | Where-Object { $_.Action -eq 'Allow' }) { 'allowed' } else { 'no_rule' }
}
@{ name = "$($p.Name)"; category = "$($p.NetworkCategory)"; alias = "$($p.InterfaceAlias)"; ip = "$ip"; exe = "$exe"; firewall = $state } | ConvertTo-Json -Compress
`

async function windowsFacts(): Promise<Partial<MirrorFacts>> {
  try {
    const run = Bun.spawn(["powershell", "-NoProfile", "-NonInteractive", "-Command", WINDOWS_CHECK], { stdout: "pipe", stderr: "ignore", windowsHide: true })
    const timer = setTimeout(() => run.kill(), 15_000)
    const text = await new Response(run.stdout).text()
    clearTimeout(timer)
    const found = JSON.parse(text.trim()) as { name?: string; category?: string; alias?: string; ip?: string; exe?: string; firewall?: string }
    return {
      addresses: found.ip ? [{ name: found.alias ?? "", address: found.ip }] : [],
      network: { ...(found.name ? { name: found.name } : {}), ...(found.category ? { category: found.category } : {}) },
      ...(found.exe ? { receiverPath: found.exe } : {}),
      ...(found.firewall === "allowed" || found.firewall === "blocked" || found.firewall === "no_rule" ? { firewall: found.firewall } : {}),
    }
  } catch {
    return {}
  }
}

function macFacts(): Partial<MirrorFacts> {
  const ask = (flag: string) => {
    try {
      const run = Bun.spawnSync(["/usr/libexec/ApplicationFirewall/socketfilterfw", flag], { stderr: "ignore" })
      const text = run.stdout.toString()
      return run.exitCode === 0 && text.trim() ? text : undefined
    } catch {
      return undefined
    }
  }
  const all = ask("--getblockall")
  const state = ask("--getglobalstate")
  return {
    ...(all ? { blockAll: /enabled|set to block all/i.test(all) && !/disabled/i.test(all) } : {}),
    ...(state ? { firewallOff: /disabled|State = 0/i.test(state) } : {}),
  }
}

/**
 * The facts as the words the usage stats take (POST /iphone/pair/hold): whether the receiver was found on the
 * network, and the firewall in front of it (on a Mac, "allowed" is a firewall that is on and does not block all).
 */
export function factWords(f: MirrorFacts): { announced: "yes" | "no" | "unknown"; firewall: "allowed" | "blocked" | "no_rule" | "block_all" | "off" | "unknown" } {
  const announced = f.listed === undefined ? "unknown" : f.listed ? "yes" : "no"
  if (f.windows) return { announced, firewall: f.firewall ?? "unknown" }
  return { announced, firewall: f.blockAll ? "block_all" : f.firewallOff ? "off" : f.blockAll === false ? "allowed" : "unknown" }
}

/** Look at this computer for what keeps the picture of the iPhone mirroring to `receiver` away. */
export async function mirrorFacts(receiver: string, windows = process.platform === "win32"): Promise<MirrorFacts> {
  // From the address the receiver is announced on: asked from no address in particular, a Mac asks a VPN or a bridge.
  const lan = windows ? undefined : iphoneHost()?.lanAddress()
  const [receivers, more] = await Promise.all([browseAirPlay(2000, lan).catch(() => []), windows ? windowsFacts() : Promise.resolve(macFacts())])
  return {
    windows,
    receiver,
    ...(receivers.length ? { listed: receivers.some((r) => r.name === receiver) } : {}),
    addresses: lan ? [{ name: "", address: lan }] : [],
    ...more,
  }
}

/** What was found, as the steps to take, the first that is wrong first. */
export function mirrorChecks(f: MirrorFacts): Check[] {
  const here = f.windows ? "this PC" : "this Mac"
  const checks: Check[] = []
  const on = f.addresses.map((a) => (a.name ? `${a.address} (${a.name})` : a.address)).join(", ")
  const network = f.network?.name ? `, on the network “${f.network.name}”` : ""
  checks.push(
    f.addresses.length
      ? { mark: "do", text: `Same Wi-Fi: ${here} is at ${on}${network}. On the iPhone, Settings → Wi-Fi must show the same network (not mobile data, not a guest network that keeps devices apart).` }
      : { mark: "bad", text: `${f.windows ? "This PC" : "This Mac"} has no address on a local network: connect it to the Wi-Fi the iPhone is on.` },
  )
  if (f.listed === false)
    checks.push({ mark: "bad", text: `${f.windows ? "This PC" : "This Mac"}'s own look at the network (Bonjour, UDP 5353) did not find “${f.receiver}”: the receiver is not announced. Stop other AirPlay or Bonjour programs on ${here}, then run \`manina serve --stop\` and pair again.` })
  else if (f.listed) checks.push({ mark: "ok", text: `“${f.receiver}” is announced on ${here}'s network (Bonjour, UDP 5353).` })
  if (f.windows) {
    const where = f.network?.category ? ` on this ${f.network.category} network` : ""
    const rule = f.receiverPath
      ? `New-NetFirewallRule -DisplayName 'Manina AirPlay receiver' -Direction Inbound -Program '${f.receiverPath}' -Action Allow -Profile Any -RemoteAddress LocalSubnet`
      : undefined
    if (f.firewall === "allowed") checks.push({ mark: "ok", text: `Windows Firewall lets the receiver in${where} (UDP 5353 and its TCP port).` })
    else if (f.firewall === "blocked")
      checks.push({ mark: "bad", text: `Windows Firewall blocks the receiver${where}: in “Windows Defender Firewall with Advanced Security” → Inbound Rules, delete the Block rules for receiver.exe${rule ? `, then in PowerShell as administrator: ${rule}` : ""}.` })
    else if (f.firewall === "no_rule")
      checks.push({ mark: "bad", text: `No Windows Firewall rule lets the receiver in${where}, so the iPhone cannot reach UDP 5353 or its TCP port${rule ? `: in PowerShell as administrator, ${rule}` : ": install Manina again for its rule"}.` })
  } else if (f.blockAll) {
    checks.push({ mark: "bad", text: "The Mac's firewall blocks all incoming connections: System Settings → Network → Firewall → Options, turn off “Block all incoming connections”." })
  } else if (f.blockAll === false) checks.push({ mark: "ok", text: "The Mac's firewall does not block all incoming connections." })
  checks.push({ mark: "do", text: `On the iPhone: Control Centre → Screen Mirroring → “${f.receiver}”. If the iPhone mirrors to something else now, stop that first.` })
  const wrong = checks.filter((c) => c.mark === "bad")
  return [...wrong, ...checks.filter((c) => c.mark !== "bad")]
}

/** The steps as lines under the block. */
export function mirrorDiagnosis(f: MirrorFacts, seconds: number): string[] {
  const marks = { ok: "✓", bad: "✕", do: "·" }
  return [`No picture ${seconds} s after Bluetooth connected. Checked on ${f.windows ? "this PC" : "this Mac"}:`, ...mirrorChecks(f).map((c, i) => `  ${i + 1}. ${marks[c.mark]} ${c.text}`)]
}
