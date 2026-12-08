// `manina feedback`: tell the developers about a run. It opens a new GitHub issue in the browser, filled in with
// the run from this computer's history; nothing is sent from here, the person submits it there.

import { arch, release } from "node:os"
import { feedbackUrl } from "@manina/client"
import { listRuns, readConfig, VERSION } from "@manina/core"
import { parse, UsageError } from "./args.ts"
import { openBrowser, type Output } from "./output.ts"

const USAGE = 'manina feedback [RUN_ID] ["what went wrong"] [--no-open]'

/** This computer's OS, as feedback says it. */
export function systemWords(): string {
  return `${{ darwin: "macOS", win32: "Windows", linux: "Linux" }[process.platform as string] ?? process.platform} (${process.platform} ${release()}, ${arch()})`
}

export function feedback(out: Output, args: string[], open: (url: string) => void = openBrowser): void {
  const a = parse(args, { "no-open": true }, USAGE)
  const runs = listRuns()
  // An id first, when one run's id starts with it (or "latest"); then what the person says went wrong.
  const [first = "", ...more] = a.rest
  const named = first === "latest" ? runs.slice(0, 1) : /^[0-9a-f-]{4,}$/i.test(first) ? runs.filter((r) => r.id.startsWith(first)) : []
  if (named.length > 1) throw new UsageError(`several runs have an id that starts with "${first}": give more of it`)
  const run = named[0] ?? runs[0]
  const config = readConfig()
  const url = feedbackUrl(run, { version: VERSION, os: systemWords(), actor: config.actor, planner: config.planner, words: (first === "latest" || named[0] ? more : a.rest).join(" ") })
  const opening = !a.flag("no-open") && !out.json && Boolean(process.stdout.isTTY)
  if (opening) open(url)
  const about = run ? `run ${run.id.slice(0, 8)} (${run.goal.length > 40 ? run.goal.slice(0, 39) + "…" : run.goal})` : "Manina (there is no run on this computer yet)"
  out.print(
    { url, run: run?.id ?? null },
    `${opening ? "Opened in your browser" : "Open this address"}: a new GitHub issue about ${about}, filled in.\nRead it, delete anything private, and press Submit there: nothing is sent until you do.\n\n${url}`,
  )
}
