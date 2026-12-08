// How a person's words are read by every client: what answers a task's question, what is safe to show, and how
// a task's progress is told. The command line, the terminal interface and the page in a browser go by these.

import type { Progress, RunResult } from "@manina/contracts"
import { OUTCOME_WORD, stepWords } from "./faceplate.ts"

/**
 * Text for a person, made safe to print: no control characters that move the cursor or repaint the terminal.
 * What a model wrote, what was on the phone's screen and what a provider answered all end up in what is said.
 */
export function printable(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "")
}

/** What a typed line says to a question: yes, no, or neither (it was not an answer). Enter is a yes. */
export function readAnswer(line: string): boolean | undefined {
  const said = line.trim().toLowerCase()
  if (said === "" || /^y(es)?$/.test(said)) return true
  if (/^no?$/.test(said)) return false
  return undefined
}

/**
 * What a typed line says to the question before a step that publishes, sends, pays or deletes: yes only when
 * it is the code shown with that question. A y typed ahead, before the question was there, cannot be it.
 */
export function readFinal(line: string, code: string): boolean | undefined {
  const said = line.trim().toLowerCase()
  if (said === code) return true
  if (said === "" || /^no?$/.test(said)) return false
  return undefined
}

/** A code to type for one question: four digits, new each time. */
export const confirmCode = () => String(crypto.getRandomValues(new Uint16Array(1))[0]! % 9000 + 1000)

/** A line that comes sooner than this after a question was shown was typed before it: nobody reads that fast. */
export const TYPED_BEFORE_MS = 400

/** Text set in under the line before it, each of its lines. */
export const indent = (text: string) => "   " + text.replaceAll("\n", "\n   ")

const stepLine = (s: Progress["steps"][number]) => {
  const words = stepWords(s)
  return `${String(s.n).padStart(2)} ${words.did}${words.for ? "  for: " + words.for : ""}`
}

/** How far a run is, for a person. */
export function describeProgress(p: Progress): string {
  const now = { planning: "planning", acting: "looking at the screen and acting", asking: "waiting for your answer: " + (p.asking?.question ?? ""), ended: `${p.status}${p.text && p.text !== p.status ? " · " + p.text : ""}` }[p.phase]
  return [
      `${p.id.slice(0, 8)} · ${p.phone} · ${p.goal}`,
      ...p.messages.map((text) => indent("you: " + text)),
      ...(p.plan ? ["plan:", indent(p.plan)] : []),
      ...p.steps.map(stepLine),
      `${p.phase === "ended" ? "ended" : "now"}: ${now} · ${p.steps.length} steps · ${p.seconds.toFixed(0)}s`,
  ].join("\n")
}


/** When a run started, on this computer's clock: "2026-12-08 15:16". */
export function localTime(at: string): string {
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return at.slice(0, 16)
  const two = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`
}

/** How a run ended, in words: the status, then what it said of itself when it did not finish. */
export function runEnding(r: RunResult): { word: string; reason?: string } {
  const word = OUTCOME_WORD[r.status] ?? r.status
  // A step limit says all there is in its word and its count of steps.
  const said = r.status !== "done" && r.status !== "max_steps" && r.text && r.text !== r.status ? printable(r.text).replace(/\s+/g, " ").trim() : ""
  return { word, ...(said ? { reason: said } : {}) }
}

/** One run in the list of past runs: the start of its id, when, how it ended, and the goal, with why it stopped short. */
export function historyLine(r: RunResult): string {
  const { word, reason } = runEnding(r)
  const short = reason && reason.length > 80 ? reason.slice(0, 79) + "…" : reason
  return `${r.id.slice(0, 8)}  ${localTime(r.at)}  ${word.padEnd(11)} ${String(r.steps.length).padStart(2)} steps ${r.seconds.toFixed(0).padStart(4)}s  ${r.local ? `[${r.local}] ` : ""}${printable(r.goal)}${short ? `  · ${short}` : ""}`
}

/** One past run, told for a person: the goal, when and where, what was sent, the plan, each step, and how it ended. */
export function describeRun(r: RunResult): string {
  const { word, reason } = runEnding(r)
  return [
    `${r.id.slice(0, 8)} · ${localTime(r.at)} · ${r.local ?? r.phone}`,
    `goal: ${printable(r.goal)}`,
    ...(r.messages ?? []).map((text) => indent("you: " + printable(text))),
    ...(r.plan ? ["plan:", indent(printable(r.plan))] : []),
    ...r.steps.map((s) => printable(stepLine(s))),
    `ended: ${word} · ${r.steps.length} steps · ${r.seconds.toFixed(0)}s${reason ? " · " + reason : ""}`,
  ].join("\n")
}
