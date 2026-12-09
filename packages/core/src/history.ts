import { appendFileSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { configDir } from "./paths.ts"
import type { RunResult } from "./run.ts"

// Every run is kept on this computer (runs.jsonl in the config dir), without its screenshots (the server keeps the
// last run's last screen apart, for feedback about it).

const file = () => join(configDir(), "runs.jsonl")

export function saveRun(result: RunResult): void {
  appendFileSync(file(), JSON.stringify(result) + "\n", { mode: 0o600 })
}

/** Every run, newest first. */
export function listRuns(): RunResult[] {
  let text = ""
  try {
    text = readFileSync(file(), "utf8")
  } catch {
    return []
  }
  const runs: RunResult[] = []
  for (const line of text.split("\n")) {
    try {
      if (line) runs.push(JSON.parse(line))
    } catch {}
  }
  return runs.reverse()
}
