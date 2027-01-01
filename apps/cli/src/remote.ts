import { Connection } from "@manina/client"
import type { DeviceList, Health } from "@manina/contracts"
import {
  addClient,
  agentOnboardingPrompt,
  findClient,
  fingerprint,
  fingerprintOfHash,
  readSeen,
  REMOTE_SCOPES,
  connectLocal,
  DEFAULT_ONBOARD_TTL_MINUTES,
  defaultExec,
  findTailscaleBin,
  generateOnboardLink,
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
  type RemoteClient,
  type RemoteConfig,
  type RemoteHostConfig,
  type RemoteScope,
  type ServerInfo,
} from "@manina/server"
import { parse, UsageError } from "./args.ts"
import { readLine, type Output } from "./output.ts"

export interface RemoteDeps {
  ensureLocal?: () => Promise<ServerInfo>
  exec?: ExecFn
  findTailscale?: () => string | undefined
  checkHealth?: (url: string, token: string) => Promise<Health>
  shorten?: (target: string, ttlMinutes: number) => Promise<{ url: string; shortened: boolean }>
  /** The phones this computer has now, as `--phone` names them ("iphone:fifteen", "android:SERIAL"). */
  phonesHere?: (info: ServerInfo) => Promise<string[]>
  /** The person's answer to a yes/no question in a terminal; undefined when there is none to ask (tests give their own). */
  confirm?: (question: string) => Promise<boolean | undefined>
}

const REMOTE_USAGE = [
  "manina remote setup [--https-port PORT] [--phone PHONE] [--ttl MINUTES] [--name NAME] [--host HOSTNAME --url URL]",
  "manina remote link [--ttl MINUTES] [--name NAME]",
  "manina remote status",
  "manina remote list",
  "manina remote allow [CLIENT] [--read]",
  "manina remote revoke CLIENT",
  "manina remote add [--name NAME] [--scope read|control]",
  "manina remote rotate [--ttl MINUTES]",
  "manina remote off",
  "manina remote connect URL TOKEN",
  "manina remote disconnect",
].join("\n  ")

async function defaultConfirm(question: string): Promise<boolean | undefined> {
  if (!process.stdin.isTTY) return undefined
  process.stderr.write(`${question} [y/N] `)
  const answer = await readLine()
  return /^y(es)?$/i.test(answer?.trim() ?? "")
}

/** A client as `manina remote list` and `allow` say it: `2 "laptop" (fingerprint 3FA-9C1, control)`. */
const describeClient = (client: RemoteClient) => `${client.id}${client.name ? ` "${client.name}"` : ""} (fingerprint ${fingerprintOfHash(client.tokenHash)}, ${client.scope})`

const clientJson = (client: RemoteClient, seen: Record<string, number> = {}) => ({
  id: client.id,
  name: client.name ?? null,
  scope: client.scope,
  fingerprint: fingerprintOfHash(client.tokenHash),
  createdAt: new Date(client.createdAt).toISOString(),
  lastSeen: seen[client.id] ? new Date(seen[client.id]!).toISOString() : null,
})

const SHARED_WARNING =
  "The shared remote token of an older version is still on: every client that has it can do all it could before, and none can be revoked alone. `manina remote rotate` turns it off and prints a link; each agent that opens it gets a token of its own (read-only until `manina remote allow`)."

/** Said once (on stderr) while the shared token is on; remote.json keeps that it was. */
function warnShared(out: Output, config: RemoteConfig): void {
  if (!config.host?.token || config.host.sharedWarned) return
  out.need(SHARED_WARNING)
  writeRemoteConfig({ ...config, host: { ...config.host, sharedWarned: true } })
}

function enabledHost(): { config: RemoteConfig; host: RemoteHostConfig } {
  const config = readRemoteConfig()
  if (!config.host?.enabled) throw new Error("remote access is not enabled: run `manina remote setup` first")
  return { config, host: config.host }
}

function clientNamed(host: RemoteHostConfig, ref: string): RemoteClient {
  const client = findClient(host.clients, ref)
  if (!client) throw new UsageError(`no remote client "${ref}": \`manina remote list\` names them (${host.clients?.map((c) => c.id).join(", ") || "none yet"})`)
  return client
}

const READ_ONLY_NOTE = "New clients are read-only (they see the phones, the screen and the runs): `manina remote allow` gives one control once its fingerprint matches what it shows."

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
 * The link a remote agent is given for `onboard` (shortened unless `direct`), the message to paste to it, and the
 * fields that say both in --json.
 */
async function shareLink(url: string, onboard: RemoteHostConfig["onboard"] & {}, ttl: number, direct: boolean, shorten: NonNullable<RemoteDeps["shorten"]>) {
  const directLink = onboardLinkUrl(url, onboard.code)
  const { url: link } = direct ? { url: directLink } : await shorten(directLink, ttl)
  const prompt = agentOnboardingPrompt(link)
  return { link, prompt, fields: { onboardUrl: link, directOnboardUrl: directLink, onboardExpiresAt: new Date(onboard.expiresAt).toISOString(), prompt } }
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
      const usage = "manina remote setup [--https-port PORT] [--phone PHONE] [--ttl MINUTES] [--name NAME] [--direct] [--host HOSTNAME --url URL]"
      const a = parse(rest, { "https-port": "value", host: "value", url: "value", phone: "value", ttl: "value", name: "value", direct: true }, usage)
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
      const onboard = generateOnboardLink(ttl, a.value("name")?.trim())

      let hostConfig: RemoteHostConfig
      // The clients there are keep their tokens, and the shared token of an older version stays until `rotate`.
      const kept = { ...(existing.host?.token ? { token: existing.host.token, sharedWarned: existing.host.sharedWarned } : {}), ...(existing.host?.clients ? { clients: existing.host.clients } : {}) }
      const common = { enabled: true, ...kept, localPort: info.port, ...(phones ? { phones } : {}), onboard }
      if (manualHost && manualUrl) {
        const url = normalizeUrl(manualUrl)
        hostConfig = { ...common, hosts: [...new Set([normalizeHost(manualHost), normalizeHost(new URL(url).hostname)])], url, via: "manual" }
      } else {
        const status = await tailscaleStatus(exec, findTailscale)
        if (!status.ok) {
          return out.printFailed(
            { ok: false, reason: status.reason, detail: status.detail, next: status.next },
            `Tailscale is not ready: ${status.detail}\nNext: ${status.next}`,
          )
        }
        const served = await tailscaleServeOn(status.bin, status.dnsName, info.port, httpsPort, exec)
        if (!served.ok) {
          return out.printFailed(
            { ok: false, detail: served.detail, next: served.next, ...(served.needsEnableUrl ? { enableUrl: served.needsEnableUrl } : {}) },
            `Could not start Tailscale Serve: ${served.detail}\nNext: ${served.next}`,
          )
        }
        const hosts = [...new Set([normalizeHost(status.dnsName), ...status.ips.map(normalizeHost)])]
        hostConfig = { ...common, hosts, url: normalizeUrl(served.url), via: "tailscale", httpsPort }
      }

      writeRemoteConfig({ ...existing, host: hostConfig })
      warnShared(out, readRemoteConfig())
      const { link, prompt, fields } = await shareLink(hostConfig.url, onboard, ttl, direct, shorten)
      const lines = [
        `Remote access is on (${hostConfig.via}).`,
        `  URL:    ${hostConfig.url}`,
        `  Local:  http://127.0.0.1:${info.port}`,
        ...(hostConfig.phones?.length
          ? [`  Phones: ${hostConfig.phones.join(", ")}`]
          : ["  Phones: all (--phone limits it)"]),
        `  Link:   ${link} (expires in ${ttl} min, works once)`,
        "",
        READ_ONLY_NOTE,
        "",
        "Paste this message to your remote agent (no raw token in chat):",
        "",
        prompt,
      ]
      out.print(
        {
          ok: true,
          url: hostConfig.url,
          hosts: hostConfig.hosts,
          phones: hostConfig.phones ?? null,
          via: hostConfig.via,
          localPort: info.port,
          ...fields,
        },
        lines.join("\n"),
      )
      return 0
    }

    case "link":
    case "rotate": {
      // `rotate` is `link` with a new token, which the running server takes at once.
      const rotate = sub === "rotate"
      const usage = `manina remote ${sub} [--ttl MINUTES] [--name NAME] [--direct]`
      const a = parse(rest, { ttl: "value", name: "value", direct: true }, usage)
      if (a.rest.length) throw new UsageError(usage)
      const ttl = parseTtl(a.value("ttl"))
      const direct = a.flag("direct")
      const { config: existing, host: before } = enabledHost()
      // A link to a server that is not running is a dead end for the agent: start it, as setup does.
      const info = await ensureLocal()
      if (before.localPort && info.port !== before.localPort) {
        throw new Error(`the server is on port ${info.port} now, not ${before.localPort}: run \`manina remote setup\` again`)
      }
      if (!rotate) warnShared(out, existing)
      const onboard = generateOnboardLink(ttl, a.value("name")?.trim())
      // `rotate` turns the shared token of an older version off: its clients get a 401 from their next request.
      const { token: shared, sharedWarned: _warned, ...kept } = readRemoteConfig().host ?? before
      const host: RemoteHostConfig = rotate ? { ...kept, onboard } : { ...kept, ...(shared ? { token: shared, sharedWarned: true } : {}), onboard }
      writeRemoteConfig({ ...readRemoteConfig(), host })
      const { link, prompt, fields } = await shareLink(host.url, onboard, ttl, direct, shorten)
      out.print(
        rotate ? { ok: true, url: host.url, sharedTokenRemoved: Boolean(shared), ...fields } : { ok: true, ...fields },
        [
          ...(rotate
            ? [
                shared
                  ? "The shared remote token is off (from the next request): an agent that used it gets a token of its own from the link below."
                  : "There was no shared remote token (each client has its own: `manina remote revoke CLIENT` cuts one off). A fresh link:",
                `  URL:  ${host.url}`,
                `  Link: ${link} (expires in ${ttl} min, works once)`,
              ]
            : [`Fresh temporary onboarding link created (expires in ${ttl} min, works once):`, `  ${link}`]),
          "",
          READ_ONLY_NOTE,
          "",
          "Paste this message to your remote agent:",
          "",
          prompt,
        ].join("\n"),
      )
      return 0
    }

    case "list":
    case "clients": {
      if (rest.length) throw new UsageError("manina remote list")
      const config = readRemoteConfig()
      const host = config.host?.enabled ? config.host : undefined
      warnShared(out, config)
      const seen = readSeen()
      const clients = host?.clients ?? []
      const lines = !host
        ? ["Remote access is off (`manina remote setup`)."]
        : [
            clients.length ? "Remote clients:" : "No remote clients yet (`manina remote link` prints a link for one).",
            ...clients.map((c) => `  ${describeClient(c)}${seen[c.id] ? `, last seen ${new Date(seen[c.id]!).toLocaleString()}` : ", not seen yet"}`),
            ...(host.token ? ["", "  Shared token of an older version: on (`manina remote rotate` turns it off)"] : []),
          ]
      out.print({ enabled: Boolean(host), clients: clients.map((c) => clientJson(c, seen)), sharedToken: Boolean(host?.token) }, lines.join("\n"))
      return 0
    }

    case "allow": {
      const usage = "manina remote allow [CLIENT] [--read]"
      const a = parse(rest, { read: true }, usage)
      if (a.rest.length > 1) throw new UsageError(usage)
      const scope: RemoteScope = a.flag("read") ? "read" : "control"
      const { config, host } = enabledHost()
      let picked: RemoteClient[]
      if (a.rest[0]) picked = [clientNamed(host, a.rest[0])]
      else {
        // No client named: each read-only one is asked about, in a terminal.
        const waiting = (host.clients ?? []).filter((c) => c.scope === "read")
        if (scope === "read" || !waiting.length) throw new UsageError(waiting.length ? usage : "no read-only remote client to allow (`manina remote list`)")
        picked = []
        for (const client of waiting) {
          const yes = await (deps.confirm ?? defaultConfirm)(`Give client ${describeClient(client)} control (taps, typing, apps, runs)? Check that the agent shows the same fingerprint.`)
          if (yes === undefined) throw new UsageError(`no terminal to ask in: name the client, \`manina remote allow ${client.id}\``)
          if (yes) picked.push(client)
        }
      }
      const ids = new Set(picked.map((c) => c.id))
      writeRemoteConfig({ ...config, host: { ...host, clients: host.clients!.map((c) => (ids.has(c.id) ? { ...c, scope } : c)) } })
      const changed = picked.map((c) => ({ ...c, scope }))
      out.print(
        { ok: true, clients: changed.map((c) => clientJson(c)) },
        changed.length ? changed.map((c) => `Client ${describeClient(c)} from its next request.`).join("\n") : "No client changed.",
      )
      return 0
    }

    case "revoke": {
      if (rest.length !== 1) throw new UsageError("manina remote revoke CLIENT")
      const { config, host } = enabledHost()
      const client = clientNamed(host, rest[0]!)
      writeRemoteConfig({ ...config, host: { ...host, clients: host.clients!.filter((c) => c.id !== client.id) } })
      out.print({ ok: true, revoked: clientJson(client) }, `Client ${describeClient(client)} revoked: its next request gets 401.`)
      return 0
    }

    case "add": {
      const usage = "manina remote add [--name NAME] [--scope read|control]"
      const a = parse(rest, { name: "value", scope: "value" }, usage)
      if (a.rest.length) throw new UsageError(usage)
      const scope = (a.value("scope") ?? "read") as RemoteScope
      if (!REMOTE_SCOPES.includes(scope)) throw new UsageError(`--scope is read or control (got "${scope}")`)
      const { config, host } = enabledHost()
      const made = addClient(host, { name: a.value("name")?.trim(), scope })
      writeRemoteConfig({ ...config, host: made.host })
      out.print(
        { ok: true, url: host.url, token: made.token, client: clientJson(made.client) },
        [
          `Client ${describeClient(made.client)} added. Give it these two, not in a chat that keeps them:`,
          `  URL:   ${host.url}`,
          `  Token: ${made.token}`,
          `On its computer: manina remote connect ${host.url} TOKEN (it prints the same fingerprint).`,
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

    case "connect": {
      if (rest.length !== 2) throw new UsageError("manina remote connect URL TOKEN")
      const url = normalizeUrl(rest[0]!)
      const token = rest[1]!.trim()
      if (!token) throw new UsageError("manina remote connect URL TOKEN")
      const health = await checkHealth(url, token)
      const existing = readRemoteConfig()
      writeRemoteConfig({ ...existing, client: { url, token } })
      out.print(
        { ok: true, url, version: health.version, fingerprint: fingerprint(token) },
        `Connected to remote Manina ${health.version} at ${url} (fingerprint ${fingerprint(token)}: the owner sees the same in \`manina remote list\`).\nAll manina commands now use this server (\`manina remote disconnect\` returns to local).`,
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
      warnShared(out, config)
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
      const server = host ? await running() : undefined
      const serverUp = host ? Boolean(server) : undefined
      // Requests go to the port saved at setup, whoever listens there.
      const portMoved = Boolean(server && host?.localPort && server.port !== host.localPort)
      const lines: string[] = []
      if (host) {
        lines.push(`Host (serving this computer's phones): ON (${host.via})`)
        lines.push(`  URL:    ${host.url}`)
        lines.push(`  Hosts:  ${host.hosts.join(", ")}`)
        if (!serverUp) lines.push("  Server: not running, so remote agents get no answer (`manina remote link` starts it)")
        if (portMoved) lines.push(`  Server: on port ${server!.port}, but remote requests go to port ${host.localPort}: run \`manina remote off\`, then \`manina remote setup\` for a new token`)
        if (host.phones?.length) lines.push(`  Phones: ${host.phones.join(", ")}`)
        const clients = host.clients ?? []
        lines.push(`  Clients: ${clients.length ? clients.map(describeClient).join("; ") : "none yet"} (\`manina remote list\`)`)
        if (host.token) lines.push("  Shared token of an older version: on (`manina remote rotate` turns it off)")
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
                clients: (host.clients ?? []).map((c) => clientJson(c, readSeen())),
                sharedToken: Boolean(host.token),
                serverRunning: serverUp,
                ...(portMoved ? { serverPort: server!.port, forwardedPort: host.localPort } : {}),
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
