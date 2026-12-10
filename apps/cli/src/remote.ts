import { Connection } from "@manina/client"
import type { Health } from "@manina/contracts"
import {
  agentOnboardingPrompt,
  connectLocal,
  defaultExec,
  findTailscaleBin,
  generateRemoteToken,
  normalizeHost,
  normalizeUrl,
  readRemoteConfig,
  remoteEndpoint,
  running,
  statsHeaders,
  tailscaleServeOff,
  tailscaleServeOn,
  tailscaleStatus,
  writeRemoteConfig,
  type ExecFn,
  type RemoteHostConfig,
  type ServerInfo,
} from "@manina/server"
import { parse, UsageError } from "./args.ts"
import type { Output } from "./output.ts"

export interface RemoteDeps {
  ensureLocal?: () => Promise<ServerInfo>
  exec?: ExecFn
  findTailscale?: () => string | undefined
  checkHealth?: (url: string, token: string) => Promise<Health>
}

const REMOTE_USAGE = [
  "manina remote setup [--https-port PORT] [--host HOSTNAME --url URL]",
  "manina remote status",
  "manina remote rotate",
  "manina remote off",
  "manina remote connect URL TOKEN",
  "manina remote disconnect",
].join("\n  ")

async function defaultEnsureLocal(): Promise<ServerInfo> {
  await connectLocal()
  const info = await running()
  if (!info) throw new Error("the local manina server did not start")
  return info
}

async function defaultCheckHealth(url: string, token: string): Promise<Health> {
  return await new Connection({ url, token }, statsHeaders()).get<Health>("/health", AbortSignal.timeout(5000))
}

function parsePort(value: string | undefined, flagName: string): number | undefined {
  if (value === undefined) return undefined
  if (!/^\d+$/.test(value)) throw new UsageError(`${flagName} must be a port number (1-65535)`)
  const port = Number(value)
  if (port < 1 || port > 65535) throw new UsageError(`${flagName} must be between 1 and 65535`)
  return port
}

/**
 * `manina remote` — expose this computer's Manina server to a remote agent over Tailscale (`setup`, `status`,
 * `rotate`, `off`), or point this computer's CLI at a remote Manina server (`connect`, `disconnect`).
 */
export async function remoteCommand(out: Output, args: string[], deps: RemoteDeps = {}): Promise<number> {
  const [sub = "status", ...rest] = args
  const ensureLocal = deps.ensureLocal ?? defaultEnsureLocal
  const exec = deps.exec ?? defaultExec
  const findTailscale = deps.findTailscale ?? (() => findTailscaleBin())
  const checkHealth = deps.checkHealth ?? defaultCheckHealth

  switch (sub) {
    case "setup":
    case "on": {
      const usage = "manina remote setup [--https-port PORT] [--host HOSTNAME] [--url URL]"
      const a = parse(rest, { "https-port": "value", host: "value", url: "value" }, usage)
      if (a.rest.length) throw new UsageError(usage)
      const httpsPort = parsePort(a.value("https-port"), "--https-port") ?? 443
      const manualHost = a.value("host")?.trim()
      const manualUrl = a.value("url")?.trim()
      if ((manualHost && !manualUrl) || (!manualHost && manualUrl)) {
        throw new UsageError("use --host and --url together for manual reverse-proxy setup, or omit both for Tailscale")
      }

      const info = await ensureLocal()
      const existing = readRemoteConfig()
      const token = existing.host?.token || generateRemoteToken()

      let hostConfig: RemoteHostConfig
      if (manualHost && manualUrl) {
        const url = normalizeUrl(manualUrl)
        const host = normalizeHost(manualHost)
        const urlHost = normalizeHost(new URL(url).hostname)
        const hosts = [...new Set([host, urlHost])]
        hostConfig = { enabled: true, token, hosts, url, via: "manual", localPort: info.port }
      } else {
        const status = await tailscaleStatus(exec, findTailscale)
        if (!status.ok) {
          out.print(
            { ok: false, reason: status.reason, detail: status.detail, next: status.next },
            `Tailscale is not ready: ${status.detail}\nNext: ${status.next}`,
          )
          return 1
        }
        const served = await tailscaleServeOn(status.bin, status.dnsName, info.port, httpsPort, exec)
        if (!served.ok) {
          out.print(
            { ok: false, detail: served.detail, next: served.next, ...(served.needsEnableUrl ? { enableUrl: served.needsEnableUrl } : {}) },
            `Could not start Tailscale Serve: ${served.detail}\nNext: ${served.next}`,
          )
          return 1
        }
        const hosts = [...new Set([normalizeHost(status.dnsName), ...status.ips.map(normalizeHost)])]
        hostConfig = {
          enabled: true,
          token,
          hosts,
          url: normalizeUrl(served.url),
          via: "tailscale",
          httpsPort,
          localPort: info.port,
        }
      }

      writeRemoteConfig({ ...existing, host: hostConfig })
      const prompt = agentOnboardingPrompt(hostConfig.url, hostConfig.token)
      const lines = [
        `Remote access is on (${hostConfig.via}).`,
        `  URL:   ${hostConfig.url}`,
        `  Local: http://127.0.0.1:${info.port}`,
        `  Token: ${hostConfig.token}`,
        "",
        "Paste this message to your remote agent:",
        "",
        prompt,
      ]
      out.print(
        {
          ok: true,
          url: hostConfig.url,
          token: hostConfig.token,
          hosts: hostConfig.hosts,
          via: hostConfig.via,
          localPort: info.port,
          prompt,
        },
        lines.join("\n"),
      )
      return 0
    }

    case "off": {
      if (rest.length) throw new UsageError("manina remote off")
      const existing = readRemoteConfig()
      let tailscaleStopped = false
      if (existing.host?.via === "tailscale") {
        const bin = findTailscale()
        if (bin) tailscaleStopped = await tailscaleServeOff(bin, existing.host.httpsPort ?? 443, exec)
      }
      const hadHost = Boolean(existing.host?.enabled)
      writeRemoteConfig({ ...existing, host: undefined })
      out.print(
        { ok: true, wasEnabled: hadHost, tailscaleStopped },
        hadHost
          ? `Remote access is off.${tailscaleStopped ? " Tailscale Serve mapping removed." : ""}`
          : "Remote access was already off.",
      )
      return 0
    }

    case "rotate": {
      if (rest.length) throw new UsageError("manina remote rotate")
      const existing = readRemoteConfig()
      if (!existing.host?.enabled) {
        throw new Error("remote access is not enabled: run `manina remote setup` first")
      }
      const token = generateRemoteToken()
      const host: RemoteHostConfig = { ...existing.host, token }
      writeRemoteConfig({ ...existing, host })
      const prompt = agentOnboardingPrompt(host.url, token)
      out.print(
        { ok: true, url: host.url, token, prompt },
        [
          "Remote token rotated (effective immediately on the running server).",
          `  URL:   ${host.url}`,
          `  Token: ${token}`,
          "",
          "Paste this message to your remote agent:",
          "",
          prompt,
        ].join("\n"),
      )
      return 0
    }

    case "connect": {
      if (rest.length !== 2) throw new UsageError("manina remote connect URL TOKEN")
      const url = normalizeUrl(rest[0]!)
      const token = rest[1]!.trim()
      if (!token) throw new UsageError("manina remote connect URL TOKEN")
      const health = await checkHealth(url, token)
      const existing = readRemoteConfig()
      writeRemoteConfig({ ...existing, client: { url, token } })
      out.print(
        { ok: true, url, version: health.version },
        `Connected to remote Manina ${health.version} at ${url}.\nAll manina commands now use this server (\`manina remote disconnect\` returns to local).`,
      )
      return 0
    }

    case "disconnect": {
      if (rest.length) throw new UsageError("manina remote disconnect")
      const existing = readRemoteConfig()
      const had = Boolean(existing.client)
      writeRemoteConfig({ ...existing, client: undefined })
      out.print(
        { ok: true, wasConnected: had },
        had ? "Disconnected from remote server. Commands now use this computer's local Manina server." : "No saved remote server was connected.",
      )
      return 0
    }

    case "status": {
      if (rest.length) throw new UsageError("manina remote status")
      const config = readRemoteConfig()
      const host = config.host?.enabled ? config.host : undefined
      const client = remoteEndpoint()
      let clientHealth: Health | undefined
      let clientError: string | undefined
      if (client) {
        try {
          clientHealth = await checkHealth(client.endpoint.url, client.endpoint.token)
        } catch (error) {
          clientError = (error as Error).message
        }
      }
      const prompt = host ? agentOnboardingPrompt(host.url, host.token) : undefined
      const lines: string[] = []
      if (host) {
        lines.push(`Host (serving this computer's phones): ON (${host.via})`)
        lines.push(`  URL:   ${host.url}`)
        lines.push(`  Hosts: ${host.hosts.join(", ")}`)
        lines.push(`  Token: ${host.token}`)
        lines.push("")
        lines.push("Paste this message to your remote agent:")
        lines.push("")
        lines.push(prompt!)
      } else {
        lines.push("Host (serving this computer's phones): off (`manina remote setup` enables it over Tailscale)")
      }
      lines.push("")
      if (client) {
        const reach = clientHealth ? `reachable (manina ${clientHealth.version})` : `unreachable (${clientError})`
        lines.push(`Client (sending commands to a remote server): ${client.endpoint.url} [${client.source}] — ${reach}`)
      } else {
        lines.push("Client: local (127.0.0.1)")
      }
      out.print(
        {
          host: host ? { enabled: true, url: host.url, hosts: host.hosts, via: host.via, token: host.token, prompt } : { enabled: false },
          client: client
            ? {
                connected: true,
                source: client.source,
                url: client.endpoint.url,
                reachable: Boolean(clientHealth),
                ...(clientHealth ? { version: clientHealth.version } : { error: clientError }),
              }
            : { connected: false },
        },
        lines.join("\n"),
      )
      return 0
    }

    default:
      throw new UsageError(`unknown remote command "${sub}"\n  ${REMOTE_USAGE}`)
  }
}
