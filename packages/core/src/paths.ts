import { randomBytes } from "node:crypto"
import { closeSync, fchmodSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

/** Where this computer keeps credentials, history and locks: MANINA_CONFIG_DIR, or the user's config dir. */
export function configDir(): string {
  const dir = configDirPath()
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

/** Where the config dir is, without making it. */
export function configDirPath(): string {
  return process.env.MANINA_CONFIG_DIR || join(userConfigDir(), "manina")
}

function userConfigDir(): string {
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support")
  if (process.platform === "win32") return process.env.AppData || join(homedir(), "AppData", "Roaming")
  return process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
}

/**
 * Write `data` to `file` for this account alone: into a new file beside it, private from its first byte (0600
 * whatever the umask), which then takes the place of the one before (and of a link there, which is not followed).
 * The new file has a short name of its own, so a name as long as the filesystem allows still fits.
 */
export function writePrivate(file: string, data: string | Uint8Array): void {
  const fresh = join(dirname(file), `.manina-${randomBytes(6).toString("hex")}.tmp`)
  const fd = openSync(fresh, "wx", 0o600)
  try {
    try {
      fchmodSync(fd, 0o600)
      writeFileSync(fd, data)
    } finally {
      closeSync(fd)
    }
    renameSync(fresh, file)
  } catch (error) {
    rmSync(fresh, { force: true })
    throw error
  }
}
