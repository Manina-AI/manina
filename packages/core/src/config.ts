import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { ProviderConfig } from "./models.ts"
import { configDir } from "./paths.ts"

/** manina.json in the config dir: which model plans, which one looks at the screen, and providers of your own. */
export interface Config {
  /** "provider/model" that writes the plan, "manina", or "none". Default: the actor's own planner, else DeepSeek when connected. */
  planner?: string
  /** "provider/model" that picks each action from the screen, "manina" or "typesafe". Default: Manina when signed in, else TypeSafe when connected. */
  actor?: string
  /**
   * Before a step that publishes, sends, pays or deletes: "ask" (the default) asks the person, and ends an
   * unattended run with the step left for them; "auto" does it like any other step.
   */
  final?: "ask" | "auto"
  /** Providers that are not in the catalogue: an API root and its models. */
  provider?: Record<string, ProviderConfig>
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
