// How a task is set out for a person, the same in the terminal interface and in the page in a browser: the plan as
// numbered rows, one action as verb, target and time, the ending as a mark and a word.

import type { RunStatus, Step } from "@manina/contracts"
import { printable } from "./answers.ts"

/** The mark of each ending: a shape of its own, so that it reads without colour. */
export const OUTCOME_MARK: Record<RunStatus, string> = { done: "■", needs: "◆", error: "✕", stopped: "□", max_steps: "▲" }

/** Seconds as 00:31; an hour or more as 1:02:03. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  const two = (n: number) => String(n).padStart(2, "0")
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`
}

/** A plan's lines as rows: the number each line starts with (else its place), and the words after it. */
export function planRows(plan: string): { n: string; text: string }[] {
  return plan
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, at) => {
      const numbered = /^(\d+)[.)、]\s*(.*)$/.exec(line)
      return { n: String(numbered ? Number(numbered[1]) : at + 1).padStart(2, "0"), text: numbered ? numbered[2]! : line }
    })
}

/** One action in columns: its number, the verb, what it was done to, and how long looking and acting took. */
export function stepParts(step: Step): { n: string; verb: string; target: string; time: string } {
  // The text is the plan step being worked on, and often names the value already (Open "Settings", value Settings).
  const { text, value } = step
  const named = value && (text === value || [`"${value}"`, `“${value}”`, `「${value}」`, `'${value}'`].some((quoted) => text?.includes(quoted)))
  const target = [text, value && !named ? `"${value}"` : "", step.by === "you" ? "(you)" : ""].filter(Boolean).join(" ")
  return { n: String(step.n).padStart(2, "0"), verb: printable(step.op.toLowerCase()), target: printable(target), time: ((step.capture_ms + step.act_ms) / 1000).toFixed(1) + "s" }
}
