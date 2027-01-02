// `manina feedback`: tell the developers about a run. It sends them the person's words with the run as this
// computer keeps it, the server's log lines of that run and its last screen, once the person has seen what goes
// and said so (`--github`: a blank issue opened in the browser for the person to submit).

import { draftLines, FEEDBACK_ISSUE_URL } from "@manina/client"
import { FeedbackError, receiptId } from "@manina/contracts"
import { exportFeedbackLog, listRuns } from "@manina/core"
import type { Connection } from "@manina/client"
import type { DeviceList } from "@manina/contracts"
import { deleteFeedback, draftFeedback, phonesSummary, running, sendFeedback, type FeedbackBody } from "@manina/server"
import { parse, UsageError } from "./args.ts"
import { openBrowser, type Output } from "./output.ts"

export { systemWords } from "@manina/server"

const USAGE = 'manina feedback [RUN_ID] ["what went wrong"] [--contact EMAIL] [--no-screenshot] [--show] [--yes] [--github [--no-open]] | --delete ID | --export'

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

export async function feedback(out: Output, args: string[], connectTo?: () => Promise<Connection>, open: (url: string) => void = openBrowser): Promise<void> {
  const a = parse(args, { export: true, "no-open": true, github: true, show: true, yes: true, "no-screenshot": true, contact: "value", delete: "value" }, USAGE)
  if (a.flag("export")) {
    if (args.length !== 1) throw new UsageError(USAGE)
    const file = exportFeedbackLog()
    return out.print({ sent: false, file, support: "support@manina.ai" }, `Saved ${file} in the current folder. Review it and attach it to an email to support@manina.ai.`)
  }
  const gone = a.value("delete")
  if (gone) {
    if (a.flag("github") || a.rest.length || !receiptId.safeParse(gone).success) throw new UsageError(USAGE)
    if (!(await deleteFeedback(gone))) throw new Error("Feedback not found.")
    return out.print({ deleted: gone }, `Deleted feedback ${gone}.`)
  }
  if (a.flag("github")) {
    const url = FEEDBACK_ISSUE_URL
    if (!a.flag("show") && !a.flag("no-open") && !out.json && process.stdout.isTTY) open(url)
    return out.print({ sent: false, url }, `Nothing sent. This issue will be public. Leave out private information.\n${url}`)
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

  if (!run && !words.trim()) throw new UsageError('there is no run on this computer yet: say what went wrong, manina feedback "WORDS"')
  const contact = a.value("contact")
  // The phones as the running server sees them (none is started for this): what goes wrong before any run is there.
  const list = connectTo && (await running()) ? await connectTo().then((api) => api.get<DeviceList>("/devices")).catch(() => undefined) : undefined
  const { body, draft } = draftFeedback(run, { words, contact, screenshot: !a.flag("no-screenshot"), ...(list ? { phones: phonesSummary(list, undefined, {}) } : {}) })
  if (a.flag("show")) return out.print(shown(body), JSON.stringify(shown(body), null, 2))
  const asking = !out.json && Boolean(process.stdin.isTTY && process.stdout.isTTY)
  if (!a.flag("yes")) {
    if (!asking) return out.print({ sent: false, draft }, `Would send to the developers:\n${draftLines(draft)}\n--yes sends it; --show prints all of it.`)
    out.say(`This goes to the developers:\n${draftLines(draft)}\nEnter sends it, Esc cancels (--show prints all of it first).`)
    if (!(await enterOrEsc())) return out.print({ sent: false, draft }, "Not sent.")
  }
  const sent = await sendFeedback(body, run)
  if (sent.via !== "feedback" || sent.id !== body.feedback_id) throw new FeedbackError()
  out.print({ sent: true, ...sent }, `Sent to the developers: ${sent.id}. Thank you.\n\`manina feedback --delete ${sent.id}\` deletes it.`)
}

/** All that is sent, with the picture said by its size. */
function shown({ feedback_id, ...body }: FeedbackBody): Record<string, unknown> {
  return { ...body, ...(body.details ? { details: JSON.parse(body.details) } : {}), ...(body.image ? { image: `(a JPEG picture, ${Math.round((body.image.length * 3) / 4 / 1024)} KB)` } : {}) }
}
