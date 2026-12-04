import { randomBytes } from "node:crypto"
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

/** Where this computer keeps credentials, history and locks: MANINA_CONFIG_DIR, or the user's config dir. */
export function configDir(): string {
  const dir = process.env.MANINA_CONFIG_DIR || join(userConfigDir(), "manina")
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

function userConfigDir(): string {
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support")
  if (process.platform === "win32") return process.env.AppData || join(homedir(), "AppData", "Roaming")
  return process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
}

/**
 * Write `data` to `file` for this account alone: into a new file beside it, private from its first byte, which
 * then takes the place of the one before (and of a link there, which is not followed).
 */
export function writePrivate(file: string, data: string | Uint8Array): void {
  const fresh = `${file}.${randomBytes(6).toString("hex")}.tmp`
  try {
    writeFileSync(fresh, data, { flag: "wx", mode: 0o600 })
    renameSync(fresh, file)
  } catch (error) {
    rmSync(fresh, { force: true })
    throw error
  }
}
