// How a person's words are read by every client: what answers a task's question, what is safe to show, and how
// a task's progress is told. The command line, the terminal interface and the page in a browser go by these.

import type { DeviceList, Progress, RunResult } from "@manina/contracts"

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

/** How a run ended, in one line: its status, steps and time, and what it said when that is more than its status. */
export function endLine(result: RunResult): string {
  const text = `${result.status} · ${result.steps.length} steps · ${result.seconds.toFixed(0)}s`
  return result.text && result.text !== result.status ? `${text} · ${result.text}` : text
}

/** The phones a server reaches, one per line, and what kept it from the others; what to do when there is none. */
export function deviceLines(found: DeviceList): string {
  const lines = found.devices.map((d) => `${d.platform.padEnd(8)} ${d.id.padEnd(20)} ${(d.state ?? "").padEnd(14)} ${d.name ?? ""}`)
  lines.push(...found.problems.map((p) => `(${p})`))
  return lines.join("\n") || "No phones. Plug in an Android phone with USB debugging on; for an iPhone, `manina iphone pair` on a Mac."
}

const stepLine = (s: Progress["steps"][number]) => `${String(s.n).padStart(2)} ${s.op.padEnd(11)} ${s.text ?? ""}${s.by === "you" ? "  (you)" : ""}`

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

