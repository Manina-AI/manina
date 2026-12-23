// Telling the developers about a run: a new issue on GitHub, filled in from the run and opened in the person's
// browser. Nothing is sent from here: the person reads all of it there, changes what they like and submits it.

import type { FeedbackDraft, RunResult } from "@manina/contracts"
import { clip, describeRun, runEnding } from "./answers.ts"

const NEW_ISSUE = "https://github.com/Manina-AI/manina/issues/new"
/** The longest address made: browsers and GitHub take about this much. */
const LONGEST = 7000

/** The words under an ending that was not done, before the command that sends them on. */
export const FEEDBACK_ASK = "Not what you expected? Tell the developers"
/** The same under a done: a wrong done is the one that most needs telling. */
export const FEEDBACK_ASK_DONE = "Wrong result? Tell the developers"

/**
 * The line under an ending (not one the person stopped), with the command that tells the developers. In the
 * interface `/feedback` alone is about the task that just ended; a command run later names it by its id.
 */
export function feedbackHint(result: RunResult, command = "manina feedback"): string | undefined {
  if (result.status === "stopped") return undefined
  return `${result.status === "done" ? FEEDBACK_ASK_DONE : FEEDBACK_ASK}: ${command}${command.startsWith("/") ? "" : " " + result.id.slice(0, 8)}`
}

/** What feedback sends, in a few lines, for the person to read before it goes. */
export function draftLines(d: FeedbackDraft): string {
  if (d.connection)
    return [
      `  your words: ${d.words ? `"${d.words}"` : "(none)"}`,
      `  the state of the phones ${d.phones ? "now (paired, mirroring, Bluetooth)" : "(not known: Manina's server is not running)"}`,
      `  ${d.logLines} lines of the server's log about the connection (Bluetooth and mirroring; none of a run)`,
      `  ${d.connection.crashes ? `how Manina's own programs crashed lately (${d.connection.crashes})` : "no crash of Manina's own programs"}`,
      "  no picture; names, addresses and Bluetooth identities are taken out",
      `  ${d.about}`,
    ].join("\n")
  return [
    `  your words: ${d.words ? `"${d.words}"` : "(none)"}`,
    d.run ? `  run ${d.run.id.slice(0, 8)}: "${clip(d.run.goal, 60)}", ${d.run.status}, ${d.run.steps} steps, ${d.run.notes} notes` : "  no run (there is none on this computer yet)",
    `  ${d.logLines} lines of the server's log of that run`,
    `  ${d.screenshot ? "a picture of the run's last screen" : "no picture"}`,
    ...(d.phones ? ["  the state of the phones now (paired, mirroring, Bluetooth; no names or addresses)"] : []),
    `  ${d.about}`,
  ].join("\n")
}

/** What is said about this computer with a run: Manina's version, the OS, who acts and plans; and the person's own words. */
export interface FeedbackAbout {
  version: string
  os: string
  actor?: string
  planner?: string
  words?: string
}

/** The address of a new issue, filled in with the run (the last one, or none) and what is said of this computer. */
export function feedbackUrl(run: RunResult | undefined, about: FeedbackAbout): string {
  const ending = run && runEnding(run)
  const reason = ending?.reason && clip(ending.reason, 60)
  const title = !run ? "Feedback" : run.status === "done" ? "Feedback on a run that ended done" : `Run did not finish: ${ending!.word}${reason ? " · " + reason : ""}`
  const head = [
    about.words?.trim() || "(What went wrong, or what you expected instead:)",
    "",
    `- Manina ${about.version} on ${about.os}`,
    ...(run ? [`- Phone: ${run.phone}`] : []),
    `- Actor: ${about.actor || "default"} · planner: ${about.planner || "default"}`,
    ...(run
      ? [
          `- Ended: ${ending!.word}${ending!.reason ? " · " + ending!.reason : ""}${run.failure ? ` (failure code: ${run.failure})` : ""}`,
          `- ${run.steps.length} ${run.steps.length === 1 ? "step" : "steps"} · ${run.seconds.toFixed(0)}s · run ${run.id}`,
        ]
      : []),
  ].join("\n")
  const address = (body: string) => `${NEW_ISSUE}?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}&labels=feedback`
  if (!run) return address(head)
  // The run as `manina history show` prints it, without the name the person gave their iPhone (the model is above).
  const lines = describeRun({ ...run, local: undefined }).split("\n")
  const last = lines.length - 1
  const first = last - run.steps.length
  const told = (kept: number, cut = Infinity) => {
    const left = run.steps.length - kept
    const shown = left === 0 ? lines : [...lines.slice(0, first + Math.ceil(kept / 2)), `… ${left} steps left out …`, ...lines.slice(last - Math.floor(kept / 2))]
    const text = shown.join("\n")
    const part = text.length > cut ? text.slice(0, cut) + "\n… (cut)" : text
    return address(`${head}\n\nThis issue is public: delete anything private from the goal, plan and steps below before you submit it.\n\n\`\`\`\n${part}\n\`\`\``)
  }
  // Step lines are left out from the middle until it is short enough, then the rest is cut at the end.
  for (let kept = run.steps.length; kept >= 0; kept--) {
    const url = told(kept)
    if (url.length <= LONGEST) return url
  }
  let cut = lines.join("\n").length
  while (cut > 0 && told(0, cut).length > LONGEST) cut = Math.floor(cut * 0.9)
  return told(0, cut)
}
