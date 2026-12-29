import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { configDir } from "./paths.ts"

/**
 * The picture of each step of a run, kept on this computer for `manina storyboard --runs N`: the screen the step's
 * action was chosen on, `replay/RUN_ID/N.jpg` in the config dir. Sharing and optional flow compilation can use these pictures. Kept KEEP_DAYS days,
 * as one sitting's runs are looked back on (several runs and the commands between them, made into one replay);
 * `MANINA_NO_REPLAY=1` keeps none.
 */
export const KEEP_DAYS = 3
const dir = () => join(configDir(), "replay")
let pruned = false

export function keepStepShot(run: string, n: number, base64: string): void {
  if (process.env.MANINA_NO_REPLAY === "1" || process.env.NODE_ENV === "test") return
  try {
    if (!pruned) pruneReplays()
    const folder = join(dir(), run)
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    writeFileSync(join(folder, `${n}.jpg`), Buffer.from(base64, "base64"), { mode: 0o600 })
  } catch {}
}

/** The picture kept for step `n` of a run, or undefined. */
export function stepShot(run: string, n: number): string | undefined {
  const file = join(dir(), run, `${n}.jpg`)
  return existsSync(file) ? file : undefined
}

/** How many step pictures a run kept: more than its steps when a screen was read again before acting. */
export function stepShotCount(run: string): number {
  try {
    return readdirSync(join(dir(), run)).filter(name => /^\d+\.jpg$/.test(name)).length
  } catch {
    return 0
  }
}

/** Runs' pictures older than KEEP_DAYS days taken out. */
export function pruneReplays(now = Date.now()): void {
  pruned = true
  try {
    for (const name of readdirSync(dir())) {
      const folder = join(dir(), name)
      if (now - statSync(folder).mtimeMs > KEEP_DAYS * 86_400_000) rmSync(folder, { recursive: true, force: true })
    }
  } catch {}
}
