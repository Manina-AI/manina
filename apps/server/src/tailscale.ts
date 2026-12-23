import { existsSync } from "node:fs"

export interface ExecResult {
  exitCode: number
  stdout: string
  stderr: string
}

/** `timeoutMs`: the command is killed then, and what it printed so far is returned (with a non-zero exit). */
export type ExecFn = (command: string[], timeoutMs?: number) => Promise<ExecResult>

/** Default command runner using Bun.spawn. */
export async function defaultExec(command: string[], timeoutMs?: number): Promise<ExecResult> {
  const proc = Bun.spawn(command, { stdout: "pipe", stderr: "pipe", windowsHide: true, ...(timeoutMs ? { timeout: timeoutMs } : {}) })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { exitCode, stdout, stderr }
}

/** Candidate paths for the Tailscale CLI on macOS, Linux and Windows. */
export function findTailscaleBin(which: (name: string) => string | null = (name) => Bun.which(name), exists: (path: string) => boolean = existsSync): string | undefined {
  const onPath = which("tailscale")
  if (onPath) return onPath
  const candidates =
    process.platform === "darwin"
      ? ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"]
      : process.platform === "win32"
        ? ["C:\\Program Files\\Tailscale\\tailscale.exe"]
        : ["/usr/bin/tailscale", "/usr/local/bin/tailscale"]
  return candidates.find(exists)
}

export type TailscaleStatus =
  | { ok: true; bin: string; dnsName: string; ips: string[]; backendState: string }
  | { ok: false; reason: "not_installed" | "not_running" | "logged_out" | "no_dns_name"; detail: string; next: string }

/** Check whether Tailscale is installed, running, signed in, and has a MagicDNS name. */
export async function tailscaleStatus(
  exec: ExecFn = defaultExec,
  findBin: () => string | undefined = () => findTailscaleBin(),
): Promise<TailscaleStatus> {
  const bin = findBin()
  if (!bin) {
    return {
      ok: false,
      reason: "not_installed",
      detail: "tailscale CLI was not found on this computer",
      next: "Install Tailscale from https://tailscale.com/download, sign in, then run `manina remote setup` again.",
    }
  }
  let res: ExecResult
  try {
    res = await exec([bin, "status", "--json"])
  } catch (error) {
    return {
      ok: false,
      reason: "not_running",
      detail: (error as Error).message,
      next: "Start Tailscale and sign in (`tailscale up`), then run `manina remote setup` again.",
    }
  }
  if (res.exitCode !== 0) {
    const detail = (res.stderr || res.stdout).trim() || `tailscale status exited with ${res.exitCode}`
    const loggedOut = /logged out|needs login|not logged in/i.test(detail)
    return {
      ok: false,
      reason: loggedOut ? "logged_out" : "not_running",
      detail,
      next: loggedOut
        ? "Sign in to Tailscale (`tailscale up`), then run `manina remote setup` again."
        : "Start the Tailscale app or daemon, then run `manina remote setup` again.",
    }
  }
  let parsed: { BackendState?: string; Self?: { DNSName?: string; TailscaleIPs?: string[] } }
  try {
    parsed = JSON.parse(res.stdout)
  } catch {
    return {
      ok: false,
      reason: "not_running",
      detail: "could not parse `tailscale status --json` output",
      next: "Check `tailscale status`, then run `manina remote setup` again.",
    }
  }
  const state = parsed.BackendState ?? "Unknown"
  if (state !== "Running") {
    return {
      ok: false,
      reason: state === "NeedsLogin" || state === "NeedsMachineAuth" ? "logged_out" : "not_running",
      detail: `Tailscale state is ${state}`,
      next: "Sign in and connect Tailscale (`tailscale up`), then run `manina remote setup` again.",
    }
  }
  const dnsName = (parsed.Self?.DNSName ?? "").trim().replace(/\.$/, "")
  if (!dnsName) {
    return {
      ok: false,
      reason: "no_dns_name",
      detail: "this Tailscale node has no MagicDNS name (HTTPS Serve requires MagicDNS)",
      next: "Enable MagicDNS and HTTPS certificates in your Tailscale admin console (DNS tab), then run `manina remote setup` again.",
    }
  }
  return { ok: true, bin, dnsName, ips: parsed.Self?.TailscaleIPs ?? [], backendState: state }
}

export type TailscaleServeResult =
  | { ok: true; url: string }
  | { ok: false; needsEnableUrl?: string; detail: string; next: string }

/** Expose `http://127.0.0.1:<localPort>` on the user's tailnet over HTTPS via `tailscale serve`. */
export async function tailscaleServeOn(
  bin: string,
  dnsName: string,
  localPort: number,
  httpsPort = 443,
  exec: ExecFn = defaultExec,
): Promise<TailscaleServeResult> {
  const args = [bin, "serve", "--bg", ...(httpsPort === 443 ? [] : [`--https=${httpsPort}`]), `http://127.0.0.1:${localPort}`]
  // When Serve is not enabled on the tailnet, tailscale prints the link that enables it and waits until it is.
  const res = await exec(args, 15_000)
  if (res.exitCode === 0) {
    const url = httpsPort === 443 ? `https://${dnsName}` : `https://${dnsName}:${httpsPort}`
    return { ok: true, url }
  }
  const combined = `${res.stdout}\n${res.stderr}`.trim()
  const enableMatch = combined.match(/https:\/\/login\.tailscale\.com\/\S+/)
  if (enableMatch) {
    return {
      ok: false,
      needsEnableUrl: enableMatch[0],
      detail: "Tailscale Serve is not enabled on your tailnet yet",
      next: `Open ${enableMatch[0]} to enable Serve on your tailnet, then run \`manina remote setup\` again.`,
    }
  }
  return {
    ok: false,
    detail: combined || `tailscale serve exited with ${res.exitCode}`,
    next: "Check `tailscale serve status` and make sure HTTPS certificates are enabled in your Tailscale admin console.",
  }
}

/** Turn off the `tailscale serve` mapping for `httpsPort`. */
export async function tailscaleServeOff(
  bin: string,
  httpsPort = 443,
  exec: ExecFn = defaultExec,
): Promise<boolean> {
  const args = [bin, "serve", `--https=${httpsPort}`, "off"]
  const res = await exec(args).catch(() => ({ exitCode: 1, stdout: "", stderr: "" }))
  return res.exitCode === 0
}
