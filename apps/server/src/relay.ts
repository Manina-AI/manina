import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { configDir } from "@manina/core"
import { newKeyPair, randomId, type KeyPair } from "./relay-crypto.ts"
import { matchesAllowedPhone } from "./remote.ts"

/**
 * Remote access through a Manina relay (experimental, off unless MANINA_RELAY names a relay).
 *
 * This computer dials out to the relay and waits there in a room; a viewer reaches it through the same room. The relay
 * forwards encrypted bytes only (relay-crypto.ts). Who may do what is decided here, in relay.json, by the owner: a new
 * viewer waits until `manina relay approve`, starts read-only (`read`), gets `control` with `manina relay allow`, and
 * `manina relay revoke` ends it at once.
 */

/** What a relay client may do. `owner` (pairing, renaming, stopping the server) is never given through a relay. */
export type RelayScope = "read" | "control"

export interface RelayClient {
  id: string
  name: string
  /** The viewer's long-lived public key: it is the credential, nothing secret is kept for it here. */
  pub: string
  scope: RelayScope
  /** Phones it may reach ("iphone:NAME", "android:SERIAL"). */
  phones: string[]
  state: "pending" | "approved"
  /** The 6-digit code its first connection showed, to compare with the viewer's screen before approving. */
  code: string
  createdAt: number
  lastSeen?: number
  via: "relay"
}

export interface RelayPairing {
  id: string
  secret: string
  phones: string[]
  expiresAt: number
}

export interface RelayHostConfig {
  /** The relay's base URL (ws:// or wss://). */
  relay: string
  /** This computer's room at the relay. */
  room: string
  /** Proves to the relay that this computer holds the room (the relay keeps its hash). Not an end-to-end key. */
  roomKey: string
  key: KeyPair
  pairings: RelayPairing[]
  clients: RelayClient[]
}

export const relayFile = () => join(configDir(), "relay.json")

export function readRelayConfig(): RelayHostConfig | undefined {
  try {
    return JSON.parse(readFileSync(relayFile(), "utf8")) as RelayHostConfig
  } catch {
    return undefined
  }
}

export function writeRelayConfig(config: RelayHostConfig | undefined): void {
  if (!config) return rmSync(relayFile(), { force: true })
  writeFileSync(relayFile(), JSON.stringify(config, null, 2) + "\n", { mode: 0o600 })
}

/** The relay named by MANINA_RELAY, or none: remote access through a relay is off then. */
export function relayUrl(env = process.env): string | undefined {
  const url = env.MANINA_RELAY?.trim()
  if (!url || url === "0" || url === "off") return undefined
  return url.replace(/^http/, "ws").replace(/\/+$/, "")
}

export function ensureRelayConfig(relay: string): RelayHostConfig {
  const had = readRelayConfig()
  const config = had ?? { relay, room: randomId(15), roomKey: randomId(24), key: newKeyPair(), pairings: [], clients: [] }
  config.relay = relay
  if (!had || had.relay !== relay) writeRelayConfig(config)
  return config
}

export const PAIRING_TTL_MINUTES = 5

/** A one-time pairing, and the link a viewer opens (its QR code). The link's part after `#` never reaches a server. */
export function newPairing(config: RelayHostConfig, phones: string[], ttlMinutes = PAIRING_TTL_MINUTES): { pairing: RelayPairing; link: string } {
  const pairing: RelayPairing = { id: randomId(9), secret: randomId(16), phones, expiresAt: Date.now() + ttlMinutes * 60_000 }
  config.pairings = [...config.pairings.filter((p) => p.expiresAt > Date.now()), pairing]
  writeRelayConfig(config)
  return { pairing, link: pairingLink(config, pairing) }
}

export interface PairingInvite {
  r: string
  room: string
  k: string
  p: string
  s: string
  x: number
}

export function pairingLink(config: RelayHostConfig, pairing: RelayPairing): string {
  const invite: PairingInvite = { r: config.relay, room: config.room, k: config.key.pub, p: pairing.id, s: pairing.secret, x: pairing.expiresAt }
  return `https://manina.ai/remote#${Buffer.from(JSON.stringify(invite)).toString("base64url")}`
}

export function parsePairingLink(link: string): PairingInvite {
  const part = link.includes("#") ? link.slice(link.indexOf("#") + 1) : link
  const invite = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as PairingInvite
  if (!invite.r || !invite.room || !invite.k || !invite.p || !invite.s) throw new Error("not a Manina relay pairing link")
  return invite
}

/** Fingerprint of a public key as the owner reads it: 4 groups of 4 hex digits. */
export function keyFingerprint(pub: string): string {
  const hex = new Bun.CryptoHasher("sha256").update(Buffer.from(pub, "base64url")).digest("hex")
  return hex.slice(0, 16).match(/.{4}/g)!.join("-")
}

// What each scope may ask, as method + path patterns. Anything else is refused through a relay.
const VIEW: [string, RegExp][] = [
  ["GET", /^\/health$/],
  ["GET", /^\/docs$/],
  ["GET", /^\/devices$/],
  ["GET", /^\/phones\/screen$/],
  ["GET", /^\/runs$/],
  ["GET", /^\/runs\/[^/]+$/],
]
const CONTROL: [string, RegExp][] = [
  ...VIEW,
  ["POST", /^\/phones\/act$/],
  ["POST", /^\/find$/],
  ["POST", /^\/check$/],
  ["POST", /^\/runs$/],
  ["POST", /^\/runs\/[^/]+\/(message|answer|stop)$/],
]

export function relayAllows(scope: RelayScope, method: string, path: string): boolean {
  const rules = scope === "control" ? CONTROL : VIEW
  return rules.some(([m, re]) => m === method.toUpperCase() && re.test(path))
}

/**
 * The request as it is sent to this computer's server for a client limited to `phones`: the phone it names must be
 * one of them, and the only one is filled in when it names none. Undefined when the phone is not allowed.
 */
export function scopedRequest(phones: string[], method: string, pathAndQuery: string, body?: string): { path: string; body?: string } | undefined {
  const url = new URL(pathAndQuery, "http://127.0.0.1")
  const only = phones.length === 1 ? phones[0] : undefined
  if (method.toUpperCase() === "GET") {
    const asked = url.searchParams.get("phone")
    if (asked && !matchesAllowedPhone(asked, phones)) return undefined
    if (!asked && only && url.pathname === "/phones/screen") url.searchParams.set("phone", only)
    return { path: url.pathname + url.search, body }
  }
  // A run once started is reached by its id (and checked against its phone by the server); the rest name a phone.
  const named = ["/phones/act", "/find", "/check", "/runs"].includes(url.pathname)
  const parsed = (body ? JSON.parse(body) : {}) as { phone?: string }
  if (parsed.phone && !matchesAllowedPhone(parsed.phone, phones)) return undefined
  if (!named) return { path: url.pathname + url.search, body }
  if (!parsed.phone && only) parsed.phone = only
  return { path: url.pathname + url.search, body: JSON.stringify(parsed) }
}
