import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { ProviderConfig } from "./models.ts"
import { configDir } from "./paths.ts"

/**
 * How much a run does without asking. "ask": it asks before a step the actor is unsure of, and before one that
 * publishes, sends, pays or deletes. "auto": it does the unsure ones, and the others when the goal itself asks for
 * such a step; else it asks. "always": it asks nothing. With nobody to ask, a step it would ask about is left for
 * the person and the run ends as "needs".
 */
export const MODES = ["ask", "auto", "always"] as const
export type Mode = (typeof MODES)[number]

/** manina.json in the config dir: which model plans, which one looks at the screen, and providers of your own. */
export interface Config {
  /** "provider/model" that writes the plan, "manina", or "none". Default: the actor's own planner, else DeepSeek when connected. */
  planner?: string
  /** "provider/model" that picks each action from the screen, "manina" or "typesafe". Default: Manina when signed in, else TypeSafe when connected. */
  actor?: string
  /** How much a run does without asking. Default: "ask". */
  mode?: Mode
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
