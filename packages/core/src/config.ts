import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { DEFAULT_MODE, MODES, type Config, type Mode } from "@manina/contracts"
import { configDir } from "./paths.ts"

export { DEFAULT_MODE, MODES, type Config, type Mode }

const file = () => join(configDir(), "manina.json")

export function readConfig(): Config {
  try {
    return JSON.parse(readFileSync(file(), "utf8"))
  } catch {
    return {}
  }
}

export function writeConfig(config: Config): void {
  writeFileSync(file(), JSON.stringify(config, null, 2) + "\n", { mode: 0o600 })
}
