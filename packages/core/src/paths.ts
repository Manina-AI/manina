import { mkdirSync } from "node:fs"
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
