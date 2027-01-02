import type { FeedbackDraft, RunResult } from "@manina/contracts"
import { clip } from "./answers.ts"

export const FEEDBACK_ISSUE_URL = "https://github.com/Manina-AI/manina/issues/new?labels=feedback"
/** The words under an ending that was not done, before the command that sends them on. */
export const FEEDBACK_ASK = "Not what you expected? Tell the developers"
/** What the page's form says under a done. In text a done ends without a line about feedback. */
export const FEEDBACK_ASK_DONE = "Wrong result? Tell the developers"

/**
 * The line under an ending that was not done (nor stopped by the person), with the command that tells the developers. In the
 * interface `/feedback` alone is about the task that just ended; a command run later names it by its id.
 */
export function feedbackHint(result: RunResult, command = "manina feedback"): string | undefined {
  if (result.status === "stopped" || result.status === "done") return undefined
  return `${FEEDBACK_ASK}: ${command}${command.startsWith("/") ? "" : " " + result.id.slice(0, 8)}`
}

/** What feedback sends, in a few lines, for the person to read before it goes. */
export function draftLines(d: FeedbackDraft): string {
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

/** An explicit request to open a public issue never includes private text in the URL. */
export function feedbackUrl(_run: RunResult | undefined, _about: FeedbackAbout): string {
  return FEEDBACK_ISSUE_URL
}
