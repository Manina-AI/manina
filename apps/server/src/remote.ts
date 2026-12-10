import { randomBytes } from "node:crypto"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { configDir } from "@manina/core"
import type { Endpoint } from "@manina/client"

/** Host-side remote access settings, kept in remote.json (0600) beside server.json. */
export interface RemoteHostConfig {
  enabled: boolean
  /** Persistent bearer token accepted alongside the local server.json token. */
  token: string
  /** Allowed Host header hostnames (lowercased, without trailing dot or port). */
  hosts: string[]
  /** Base URL remote clients reach this server at (e.g. https://my-mac.tail1234.ts.net). */
  url: string
  /** How the server is exposed: managed via `tailscale serve`, or a user-managed proxy/host. */
  via: "tailscale" | "manual"
  /** HTTPS port used by `tailscale serve` (443 by default). */
  httpsPort?: number
  /** Local 127.0.0.1 port to reuse across server restarts so `tailscale serve` stays pointed at it. */
  localPort?: number
}

/** Client-side saved remote server settings. */
export interface RemoteClientConfig {
  url: string
  token: string
}

/** Remote access configuration (host and/or client), stored in remote.json (0600). */
export interface RemoteConfig {
  host?: RemoteHostConfig
  client?: RemoteClientConfig
}

export const remoteFile = () => join(configDir(), "remote.json")

/** Normalize a hostname for Host header matching: lowercase, trimmed, no trailing dot. */
export function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, "")
}

/** Normalize a server base URL: trim whitespace and trailing slashes. */
export function normalizeUrl(url: string): string {
  const parsed = new URL(url.trim())
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`remote URL must start with http:// or https:// (got ${url})`)
  }
  return parsed.toString().replace(/\/+$/, "")
}

export function generateRemoteToken(): string {
  return randomBytes(24).toString("hex")
}

export function readRemoteConfig(): RemoteConfig {
  try {
    return JSON.parse(readFileSync(remoteFile(), "utf8")) as RemoteConfig
  } catch {
    return {}
  }
}

export function writeRemoteConfig(config: RemoteConfig): void {
  if (!config.host && !config.client) {
    rmSync(remoteFile(), { force: true })
    return
  }
  writeFileSync(remoteFile(), JSON.stringify(config, null, 2) + "\n", { mode: 0o600 })
}

/**
 * The remote server this CLI should talk to instead of starting a local one, if configured.
 * Precedence:
 * 1. `MANINA_LOCAL=1` forces local server.
 * 2. `MANINA_URL` (+ `MANINA_TOKEN`) environment variables.
 * 3. Saved `client` entry in remote.json (`manina remote connect`).
 */
export function remoteEndpoint(): { endpoint: Endpoint; source: "env" | "config" } | undefined {
  if (process.env.MANINA_LOCAL === "1" || process.env.MANINA_LOCAL === "true") return undefined
  const envUrl = process.env.MANINA_URL?.trim()
  if (envUrl) {
    const token = process.env.MANINA_TOKEN?.trim()
    if (!token) throw new Error("MANINA_URL is set without MANINA_TOKEN")
    return { endpoint: { url: normalizeUrl(envUrl), token }, source: "env" }
  }
  const saved = readRemoteConfig().client
  if (saved?.url && saved?.token) {
    return { endpoint: { url: normalizeUrl(saved.url), token: saved.token }, source: "config" }
  }
  return undefined
}

/**
 * A single ready-to-paste onboarding message for a remote agent on the same tailnet.
 * Covers both the `manina` CLI and direct HTTP API calls (in case the agent does not have `manina` installed yet).
 */
export function agentOnboardingPrompt(url: string, token: string): string {
  return [
    `You can control my phone through Manina at ${url} (Bearer token: ${token}).`,
    `Verify connection: curl -fsS -H "Authorization: Bearer ${token}" ${url}/devices`,
    `If you have the manina CLI, run: MANINA_URL=${url} MANINA_TOKEN=${token} manina devices (or save with: manina remote connect ${url} ${token}) and then use manina run "GOAL", manina screen, manina tap, etc.`,
    `Or call the HTTP API directly with Authorization: Bearer ${token}: GET /devices, GET /phones/screen?text=1, POST /phones/act, POST /runs, GET /runs/:id.`,
  ].join(" ")
}
