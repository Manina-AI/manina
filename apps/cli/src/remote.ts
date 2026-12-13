import { Connection } from "@manina/client"
import type { DeviceList, Health } from "@manina/contracts"
import {
  agentOnboardingPrompt,
  connectLocal,
  DEFAULT_ONBOARD_TTL_MINUTES,
  defaultExec,
  findTailscaleBin,
  generateOnboardLink,
  generateRemoteToken,
  normalizeHost,
  normalizeUrl,
  matchesAllowedPhone,
  onboardLinkUrl,
  phoneSpec,
  readRemoteConfig,
  remoteEndpoint,
  running,
  shortenOnboardUrl,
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
  shorten?: (target: string, ttlMinutes: number) => Promise<{ url: string; shortened: boolean }>
  /** The phones this computer has now, as `--phone` names them ("iphone:fifteen", "android:SERIAL"). */
  phonesHere?: (info: ServerInfo) => Promise<string[]>
}

const REMOTE_USAGE = [
  "manina remote setup [--https-port PORT] [--phone PHONE] [--ttl MINUTES] [--host HOSTNAME --url URL]",
  "manina remote link [--ttl MINUTES]",
  "manina remote status",
  "manina remote rotate [--ttl MINUTES]",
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

async function defaultPhonesHere(info: ServerInfo): Promise<string[]> {
  const local = new Connection({ url: `http://127.0.0.1:${info.port}`, token: info.token }, statsHeaders())
  const [list, iphones] = await Promise.all([
    local.get<DeviceList>("/devices", AbortSignal.timeout(15000)),
    local.get<{ phones: { name: string }[] }>("/iphones", AbortSignal.timeout(15000)).catch(() => ({ phones: [] })),
  ])
  const named = list.devices.map((d) => (d.platform === "iphone" ? `iphone:${d.iphone?.name ?? "main"}` : `${d.platform}:${d.id}`))
  return [...new Set([...named, ...iphones.phones.map((p) => `iphone:${p.name}`)])]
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

function parseTtl(value: string | undefined): number {
  if (value === undefined) return DEFAULT_ONBOARD_TTL_MINUTES
  const minutes = Number(value)
  if (!Number.isFinite(minutes) || minutes <= 0) throw new UsageError("--ttl must be a positive number of minutes")
  return minutes
}

function parsePhones(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined
  const phones = value
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
  if (!phones.length) throw new UsageError("--phone must name at least one phone (e.g. iphone:15pro)")
  return [...new Set(phones.map(phoneSpec))]
}

/**
 * `manina remote` — expose this computer's Manina server to a remote agent over Tailscale (`setup`, `link`,
 * `status`, `rotate`, `off`), or point this computer's CLI at a remote Manina server (`connect`, `disconnect`).
 */
export async function remoteCommand(out: Output, args: string[], deps: RemoteDeps = {}): Promise<number> {
  const [sub = "status", ...rest] = args
  const ensureLocal = deps.ensureLocal ?? defaultEnsureLocal
  const exec = deps.exec ?? defaultExec
  const findTailscale = deps.findTailscale ?? (() => findTailscaleBin())
  const checkHealth = deps.checkHealth ?? defaultCheckHealth
  const shorten = deps.shorten ?? ((target: string, ttlMinutes: number) => shortenOnboardUrl(target, ttlMinutes))

  switch (sub) {
    case "setup":
    case "on": {
      const usage = "manina remote setup [--https-port PORT] [--phone PHONE] [--ttl MINUTES] [--direct] [--host HOSTNAME --url URL]"
      const a = parse(rest, { "https-port": "value", host: "value", url: "value", phone: "value", ttl: "value", direct: true }, usage)
      if (a.rest.length) throw new UsageError(usage)
      const httpsPort = parsePort(a.value("https-port"), "--https-port") ?? 443
      const ttl = parseTtl(a.value("ttl"))
      const direct = a.flag("direct")
      const phones = parsePhones(a.value("phone"))
      const manualHost = a.value("host")?.trim()
      const manualUrl = a.value("url")?.trim()
      if ((manualHost && !manualUrl) || (!manualHost && manualUrl)) {
        throw new UsageError("use --host and --url together for manual reverse-proxy setup, or omit both for Tailscale")
      }

      const info = await ensureLocal()
      if (phones) {
        // A name this computer does not have would leave the remote agent with no phone and no word why.
        const here = await (deps.phonesHere ?? defaultPhonesHere)(info)
        const unknown = phones.filter((p) => !matchesAllowedPhone(p, here))
        if (unknown.length) {
          throw new UsageError(`no phone ${unknown.map((p) => `"${p}"`).join(", ")} on this computer: it has ${here.join(", ") || "none now"} (see \`manina devices\`)`)
        }
      }
      const existing = readRemoteConfig()
      const token = existing.host?.token || generateRemoteToken()
      const onboard = generateOnboardLink(ttl)

      let hostConfig: RemoteHostConfig
      if (manualHost && manualUrl) {
        const url = normalizeUrl(manualUrl)
        const host = normalizeHost(manualHost)
        const urlHost = normalizeHost(new URL(url).hostname)
        const hosts = [...new Set([host, urlHost])]
        hostConfig = {
          enabled: true,
          token,
          hosts,
          url,
          via: "manual",
          localPort: info.port,
          ...(phones ? { phones } : {}),
          onboard,
        }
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
          ...(phones ? { phones } : {}),
          onboard,
        }
      }

      writeRemoteConfig({ ...existing, host: hostConfig })
      const directLink = onboardLinkUrl(hostConfig.url, onboard.code)
      const { url: shareLink } = direct ? { url: directLink } : await shorten(directLink, ttl)
      const prompt = agentOnboardingPrompt(shareLink)
      const lines = [
        `Remote access is on (${hostConfig.via}).`,
        `  URL:    ${hostConfig.url}`,
        `  Local:  http://127.0.0.1:${info.port}`,
        ...(hostConfig.phones?.length ? [`  Phones: ${hostConfig.phones.join(", ")}`] : []),
        `  Link:   ${shareLink} (expires in ${ttl} min)`,
        "",
        "Paste this message to your remote agent (no raw token in chat):",
        "",
        prompt,
      ]
      out.print(
        {
          ok: true,
          url: hostConfig.url,
          token: hostConfig.token,
          hosts: hostConfig.hosts,
          phones: hostConfig.phones ?? null,
          via: hostConfig.via,
          localPort: info.port,
          onboardUrl: shareLink,
          directOnboardUrl: directLink,
          onboardExpiresAt: new Date(onboard.expiresAt).toISOString(),
          prompt,
        },
        lines.join("\n"),
      )
      return 0
    }

    case "link": {
      const usage = "manina remote link [--ttl MINUTES] [--direct]"
      const a = parse(rest, { ttl: "value", direct: true }, usage)
      if (a.rest.length) throw new UsageError(usage)
      const ttl = parseTtl(a.value("ttl"))
      const direct = a.flag("direct")
      const existing = readRemoteConfig()
      if (!existing.host?.enabled) {
        throw new Error("remote access is not enabled: run `manina remote setup` first")
      }
      const onboard = generateOnboardLink(ttl)
      const host: RemoteHostConfig = { ...existing.host, onboard }
      writeRemoteConfig({ ...existing, host })
      const directLink = onboardLinkUrl(host.url, onboard.code)
      const { url: shareLink } = direct ? { url: directLink } : await shorten(directLink, ttl)
      const prompt = agentOnboardingPrompt(shareLink)
      out.print(
        {
          ok: true,
          onboardUrl: shareLink,
          directOnboardUrl: directLink,
          onboardExpiresAt: new Date(onboard.expiresAt).toISOString(),
          prompt,
        },
        [
          `Fresh temporary onboarding link created (expires in ${ttl} min):`,
          `  ${shareLink}`,
          "",
          "Paste this message to your remote agent:",
          "",
          prompt,
        ].join("\n"),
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
      const usage = "manina remote rotate [--ttl MINUTES] [--direct]"
      const a = parse(rest, { ttl: "value", direct: true }, usage)
      if (a.rest.length) throw new UsageError(usage)
      const ttl = parseTtl(a.value("ttl"))
      const direct = a.flag("direct")
      const existing = readRemoteConfig()
      if (!existing.host?.enabled) {
        throw new Error("remote access is not enabled: run `manina remote setup` first")
      }
      const token = generateRemoteToken()
      const onboard = generateOnboardLink(ttl)
      const host: RemoteHostConfig = { ...existing.host, token, onboard }
      writeRemoteConfig({ ...existing, host })
      const directLink = onboardLinkUrl(host.url, onboard.code)
      const { url: shareLink } = direct ? { url: directLink } : await shorten(directLink, ttl)
      const prompt = agentOnboardingPrompt(shareLink)
      out.print(
        {
          ok: true,
          url: host.url,
          token,
          onboardUrl: shareLink,
          directOnboardUrl: directLink,
          onboardExpiresAt: new Date(onboard.expiresAt).toISOString(),
          prompt,
        },
        [
          "Remote token rotated (effective immediately on the running server).",
          `  URL:  ${host.url}`,
          `  Link: ${shareLink} (expires in ${ttl} min)`,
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
      const activeOnboard = host?.onboard && host.onboard.expiresAt > Date.now() ? host.onboard : undefined
      const link = host && activeOnboard ? onboardLinkUrl(host.url, activeOnboard.code) : undefined
      const lines: string[] = []
      if (host) {
        lines.push(`Host (serving this computer's phones): ON (${host.via})`)
        lines.push(`  URL:    ${host.url}`)
        lines.push(`  Hosts:  ${host.hosts.join(", ")}`)
        if (host.phones?.length) lines.push(`  Phones: ${host.phones.join(", ")}`)
        if (link && activeOnboard) {
          const minsLeft = Math.max(1, Math.ceil((activeOnboard.expiresAt - Date.now()) / 60_000))
          lines.push(`  Link:   ${link} (~${minsLeft} min left)`)
        } else {
          lines.push("  Link:   expired (`manina remote link` mints a fresh temporary onboarding link)")
        }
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
          host: host
            ? {
                enabled: true,
                url: host.url,
                hosts: host.hosts,
                phones: host.phones ?? null,
                via: host.via,
                onboardUrl: link ?? null,
                onboardExpiresAt: activeOnboard ? new Date(activeOnboard.expiresAt).toISOString() : null,
              }
            : { enabled: false },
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
