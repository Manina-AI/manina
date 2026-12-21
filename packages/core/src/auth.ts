import { existsSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { configDir, writePrivate } from "./paths.ts"

/**
 * A saved way into one provider, in the usual auth.json shapes: an API key, or for the
 * Manina account the session the sign-in page handed over (ID tokens are fetched from `refresh` as needed;
 * the last one is kept in `access`, running out at `expires`, so a server started again need not fetch one).
 */
export type Credential =
  | { type: "api_key"; key?: string; env?: Record<string, string> }
  | { type: "oauth"; refresh: string; access: string; expires: number; [key: string]: unknown }

/** The Manina account's session: an oauth credential with where the account lives. */
export interface AccountCredential {
  type: "oauth"
  refresh: string
  access: string
  expires: number
  env: Env
  email?: string
  firebaseApiKey: string
  /** "manina" when `refresh` is the site's own session token (email or GitHub sign-in); absent for Firebase. */
  tokenKind?: "manina"
  [key: string]: unknown
}

/** Where an account lives: the site (sign-in page) and the API behind it. */
export interface Env {
  name: string
  site: string
  api: string
}

const file = () => join(configDir(), "auth.json")

/** Every saved credential by provider id. Kept in auth.json (0600) in the config dir. */
export function credentials(): Record<string, Credential> {
  let saved: Record<string, Credential> = {}
  try {
    saved = JSON.parse(readFileSync(file(), "utf8"))
  } catch {}
  if (!saved.manina) {
    const old = legacySession()
    if (old) saved.manina = old
  }
  return saved
}

export function credential(provider: string): Credential | undefined {
  return credentials()[provider]
}

/** The signed-in Manina account, if there is one. */
export function account(): AccountCredential | undefined {
  const saved = credentials().manina
  return saved?.type === "oauth" && saved.refresh && saved.firebaseApiKey !== undefined ? (saved as unknown as AccountCredential) : undefined
}

export function saveCredential(provider: string, value: Credential): void {
  write({ ...credentials(), [provider]: value })
}

/** Forget one provider; true when there was something to forget. */
export function removeCredential(provider: string): boolean {
  const all = credentials()
  if (!Object.hasOwn(all, provider)) return false
  delete all[provider]
  write(all)
  if (provider === "manina") rmSync(join(configDir(), "session.json"), { force: true })
  return true
}

function write(all: Record<string, Credential>): void {
  writePrivate(file(), JSON.stringify(all, null, 2))
}

/** The account 0.1 kept in session.json: read once so an upgrade stays signed in. */
function legacySession(): Credential | undefined {
  const path = join(configDir(), "session.json")
  if (!existsSync(path)) return undefined
  try {
    const s = JSON.parse(readFileSync(path, "utf8"))
    if (!s.refresh_token) return undefined
    const account: AccountCredential = { type: "oauth", refresh: s.refresh_token, access: "", expires: 0, env: s.env, email: s.email, firebaseApiKey: s.firebase_api_key }
    return account
  } catch {
    return undefined
  }
}
