import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { configDir } from "./paths.ts"

/** manina.json in the config dir: which provider plans and which one looks at the screen. */
export interface Config {
  /** Provider id that writes the plan, or "none". Default: the actor's own planner, else any saved one. */
  planner?: string
  /** Provider id that picks each action from the screen. Default: Manina when signed in. */
  actor?: string
}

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
