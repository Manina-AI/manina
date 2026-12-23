// `manina feedback`: tell the developers about a run. It sends them the person's words with the run as this
// computer keeps it, the server's log lines of that run and its last screen, once the person has seen what goes
// and said so. `--connection`: about a phone that does not connect, with no run (connection.ts of the server; `--github`: a GitHub issue filled in, opened in the browser for the person to submit).

import { draftLines, feedbackUrl } from "@manina/client"
import type { RunResult } from "@manina/contracts"
import { listRuns, readConfig, VERSION } from "@manina/core"
import type { Connection } from "@manina/client"
import type { DeviceList } from "@manina/contracts"
import { deleteFeedback, draftConnection, draftFeedback, phonesSummary, running, sendFeedback, systemWords, type FeedbackBody } from "@manina/server"
import { parse, UsageError } from "./args.ts"
import { openBrowser, type Output } from "./output.ts"

export { systemWords }

const USAGE = 'manina feedback [RUN_ID] ["what went wrong"] [--contact EMAIL] [--no-screenshot] [--show] [--yes] [--github [--no-open]] | --connection ["what went wrong"] [--contact EMAIL] [--show] [--yes] | --delete ID'

/** Enter (true) or Esc (false), read as one key from the terminal. */
function enterOrEsc(): Promise<boolean> {
  const stdin = process.stdin
  return new Promise((resolve) => {
    const done = (yes: boolean) => {
      stdin.off("data", key)
      stdin.setRawMode(false)
      stdin.pause()
      resolve(yes)
    }
    const key = (data: Buffer) => {
      const k = data.toString()
      if (k === "\r" || k === "\n") done(true)
      else if (k.startsWith("\x1b") || k === "\x03" || k === "n" || k === "q") done(false)
    }
    stdin.setRawMode(true)
    stdin.resume()
    stdin.on("data", key)
  })
}

/** The GitHub issue of before, filled in and opened in the browser. */
function github(out: Output, run: RunResult | undefined, words: string, open: boolean, opener: (url: string) => void, why?: string): void {
  const config = readConfig()
  const url = feedbackUrl(run, { version: VERSION, os: systemWords(), actor: config.actor, planner: config.planner, words })
  const opening = open && !out.json && Boolean(process.stdout.isTTY)
  if (opening) opener(url)
  const about = run ? `run ${run.id.slice(0, 8)} (${run.goal.length > 40 ? run.goal.slice(0, 39) + "…" : run.goal})` : "Manina (there is no run on this computer yet)"
  out.print(
    { url, run: run?.id ?? null, sent: false },
    `${why ? why + ": " : ""}${opening ? "opened in your browser" : "open this address"}: a new GitHub issue about ${about}, filled in.\nRead it, delete anything private, and press Submit there: nothing is sent until you do.\n\n${url}`,
  )
}

export async function feedback(out: Output, args: string[], connectTo?: () => Promise<Connection>, open: (url: string) => void = openBrowser): Promise<void> {
  const a = parse(args, { "no-open": true, github: true, show: true, yes: true, "no-screenshot": true, contact: "value", delete: "value", connection: true }, USAGE)
  const gone = a.value("delete")
  if (gone) {
    if (a.rest.length) throw new UsageError(USAGE)
    if (!(await deleteFeedback(gone))) throw new Error(`no feedback has the id ${gone}`)
    return out.print({ deleted: gone }, `Deleted feedback ${gone}.`)
  }
  const contact = a.value("contact")
  if (a.flag("connection")) {
    if (a.flag("github")) throw new UsageError(USAGE)
    const list = await phonesNow(connectTo)
    return send(out, draftConnection({ words: a.rest.join(" "), contact, ...(list ? { phones: phonesSummary(list, undefined, {}) } : {}) }), a, (why) => github(out, undefined, a.rest.join(" "), !a.flag("no-open"), open, why))
  }
  const runs = listRuns()
  // An id first, when one run's id starts with it (or "latest"); then what the person says went wrong. Something
  // shaped like an id that names no run is a mistyped id, not words.
  const [first = "", ...more] = a.rest
  const idLike = /^[0-9a-f-]{4,}$/i.test(first)
  const named = first === "latest" ? runs.slice(0, 1) : idLike ? runs.filter((r) => r.id.startsWith(first.toLowerCase())) : []
  if (idLike && named.length === 0) throw new UsageError(`no run has an id that starts with "${first}": \`manina history\` lists them (put words in quotes)`)
  if (named.length > 1) throw new UsageError(`several runs have an id that starts with "${first}": give more of it`)
  const run = named[0] ?? runs[0]
  const words = (first === "latest" || named[0] ? more : a.rest).join(" ")
  if (a.flag("github")) return github(out, run, words, !a.flag("no-open"), open)

  if (!run && !words.trim()) throw new UsageError('there is no run on this computer yet: say what went wrong, manina feedback "WORDS"')
  const list = await phonesNow(connectTo)
  const draft = draftFeedback(run, { words, contact, screenshot: !a.flag("no-screenshot"), ...(list ? { phones: phonesSummary(list, undefined, {}) } : {}) })
  return send(out, draft, a, (why) => github(out, run, words, !a.flag("no-open"), open, why), run)
}

/** The phones as the running server sees them (none is started for this): what goes wrong before any run is there. */
async function phonesNow(connectTo?: () => Promise<Connection>): Promise<DeviceList | undefined> {
  return connectTo && (await running()) ? await connectTo().then((api) => api.get<DeviceList>("/devices")).catch(() => undefined) : undefined
}

/** Show what goes, and send it once the person says so (`--yes`); `elsewhere`: Manina does not take it, a GitHub issue does. */
async function send(out: Output, { body, draft }: ReturnType<typeof draftFeedback>, a: { flag(name: "show" | "yes"): boolean }, elsewhere: (why: string) => void, run?: RunResult): Promise<void> {
  if (a.flag("show")) return out.print(shown(body), JSON.stringify(shown(body), null, 2))
  const asking = !out.json && Boolean(process.stdin.isTTY && process.stdout.isTTY)
  if (!a.flag("yes")) {
    if (!asking) return out.print({ sent: false, draft }, `Would send to the developers:\n${draftLines(draft)}\n--yes sends it; --show prints all of it.`)
    out.say(`This goes to the developers:\n${draftLines(draft)}\nEnter sends it, Esc cancels (--show prints all of it first).`)
    if (!(await enterOrEsc())) return out.print({ sent: false, draft }, "Not sent.")
  }
  const sent = await sendFeedback(body, run)
  if (sent.via === "github") return elsewhere(sent.why)
  if (sent.via === "report") return out.print({ sent: true, ...sent }, `Sent to the developers with your Manina account: ${sent.id}. Thank you.`)
  out.print({ sent: true, ...sent }, `Sent to the developers: ${sent.id}. Thank you.\n\`manina feedback --delete ${sent.id}\` deletes it.`)
}

/** Said where a phone does not connect: the command that shows and sends why, for the person to agree to. */
export const CONNECTION_FEEDBACK = "Still not connecting? `manina feedback --connection` shows the details that say why, and sends them to the developers once the person agrees."

/** All that is sent, with the picture said by its size. */
function shown(body: FeedbackBody): Record<string, unknown> {
  return { ...body, ...(body.details ? { details: JSON.parse(body.details) } : {}), ...(body.image ? { image: `(a JPEG picture, ${Math.round((body.image.length * 3) / 4 / 1024)} KB)` } : {}) }
}
