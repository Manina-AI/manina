// server.log, on this computer only: what the server writes to its console goes there (the command that starts it,
// or the login service, opened it). It is turned over when it grows past LOG_MAX: its lines go to server.log.1 (the
// one before to .2, and so on, LOG_KEEP kept), and the file goes on, empty, under the same name. It is copied and
// emptied, not renamed: the server writes to it through a handle opened for appending, which goes on at its new end.

import { copyFileSync, existsSync, renameSync, rmSync, statSync, truncateSync } from "node:fs"
import type { Step } from "@manina/contracts"

/** How big server.log grows before it is turned over (5 MB), and how many turned-over files are kept (3). */
export const LOG_MAX = 5_000_000
export const LOG_KEEP = 3

/** Turn the log over when it is bigger than `max`. Whether it was. Nothing is thrown: a log is no reason to stop. */
export function rotateLog(path: string, max = LOG_MAX, keep = LOG_KEEP): boolean {
  try {
    if (!existsSync(path) || statSync(path).size <= max) return false
    rmSync(`${path}.${keep}`, { force: true })
    for (let n = keep - 1; n >= 1; n--) if (existsSync(`${path}.${n}`)) renameSync(`${path}.${n}`, `${path}.${n + 1}`)
    copyFileSync(path, `${path}.1`)
    truncateSync(path, 0)
    return true
  } catch {
    return false
  }
}

/**
 * A step of a run, as server.log says it: its number, op, what it was for and where on the screen it went
 * (thousandths of the picture). A step that types says how many characters, never what: the text may be private.
 */
export function stepWords(step: Step): string {
  const typed = step.op === "TYPE"
  const words = [`step ${step.n} ${step.op}`]
  if (typed) words.push(step.value === undefined ? "(text not chosen)" : `(${[...step.value].length} characters)`)
  else if (step.text) words.push(JSON.stringify(step.text))
  if (step.at) words.push(`at ${step.at.x},${step.at.y}`)
  if (step.by === "you") words.push("by you")
  if (step.failed) words.push("failed")
  return words.join(" ")
}
