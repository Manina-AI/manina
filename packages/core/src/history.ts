import { appendFileSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { configDir, writePrivate } from "./paths.ts"
import type { RunResult } from "./run.ts"

// Every run is kept on this computer (runs.jsonl in the config dir), without its screenshots (the server keeps the
// last run's last screen apart, for feedback about it). Past RUNS_MAX bytes it keeps its last RUNS_KEEP runs, as many
// of them as fit in half of RUNS_MAX: it is read whole for the run history, and is not to grow over months.

const file = () => join(configDir(), "runs.jsonl")

/** How big runs.jsonl grows (4 MB) before it keeps only its last RUNS_KEEP runs (1,000), in 2 MB at most. */
export const RUNS_MAX = 4_000_000
export const RUNS_KEEP = 1000

export function saveRun(result: RunResult): void {
  appendFileSync(file(), JSON.stringify(result) + "\n", { mode: 0o600 })
  try {
    if (statSync(file()).size <= RUNS_MAX) return
    const lines = readFileSync(file(), "utf8").split("\n").filter(Boolean).slice(-RUNS_KEEP)
    let size = 0
    let from = lines.length
    while (from > 0 && size + Buffer.byteLength(lines[from - 1]!) + 1 <= RUNS_MAX / 2) size += Buffer.byteLength(lines[--from]!) + 1
    writePrivate(file(), lines.slice(from).map((line) => line + "\n").join(""))
  } catch {} // a record too long is no reason to fail a run
}

/** The runs, newest first: all of them, or the last `limit`. */
export function listRuns(limit?: number): RunResult[] {
  let text = ""
  try {
    text = readFileSync(file(), "utf8")
  } catch {
    return []
  }
  const runs: RunResult[] = []
  const lines = text.split("\n")
  for (let i = lines.length - 1; i >= 0 && (limit === undefined || runs.length < limit); i--) {
    try {
      if (lines[i]) runs.push(JSON.parse(lines[i]!))
    } catch {}
  }
  return runs
}
