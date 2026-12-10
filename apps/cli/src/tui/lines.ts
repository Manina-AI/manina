// One line of what has happened, as it goes into the terminal's scrollback: set out by its kind, wrapped to the
// width, and set in from the left edge. A step is a card with its number, what it did in a colour of its own, the plan
// line it was for (wrapped inside the card when long) and how long it took; narrower than CARD_COLUMNS the card would
// crowd, so it is one line instead, its text cut before its time.
//
// Colour is a signal and nothing else: orange while Manina acts, yellow when it is the person's turn, green for
// done, red for what broke. Every state also has a mark or a word of its own, so it reads without colour.

import { truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui"
import { clock, OUTCOME_MARK, OUTCOME_WORD, planRows, stepParts, type Line } from "@manina/client"
import type { RunStatus, Step } from "@manina/contracts"
import { bold, dim, rule, signal, type Tone } from "../theme.ts"

export const CARD_COLUMNS = 80
const OUTCOME_TONE: Record<RunStatus, Tone | undefined> = { done: "good", needs: "turn", error: "bad", stopped: undefined, max_steps: "act" }
/** Which signal colours a verb: touching the screen, typing, moving it; anything else stays plain. */
const VERB_TONE: Record<string, Tone> = { TAP: "act", TYPE: "info", OPEN: "info", SWIPE_UP: "accent", SWIPE_DOWN: "accent", SWIPE_LEFT: "accent", SWIPE_RIGHT: "accent" }
/** A verb in the colour of its operation; a step the person did, or a value typed, as its own. */
const verbTone = (step: Step) => tinted(step.by === "you" ? undefined : step.value && step.op !== "OPEN" ? "info" : VERB_TONE[step.op])

const tinted = (tone: Tone | undefined) => (tone ? signal(tone) : (text: string) => text)
/** Spaces after `text` up to `cells` terminal cells (a CJK character takes two), and at least one. */
const pad = (text: string, cells: number) => text + " ".repeat(Math.max(1, cells - visibleWidth(text)))

/**
 * Text of one or more lines, wrapped to the width: `first` before its first row, `rest` before every other, so
 * what wraps stands under the text.
 */
export function wrap(text: string, width: number, first = "  ", rest = " ".repeat(visibleWidth(first)), style = (row: string) => row): string[] {
  const room = Math.max(1, width - visibleWidth(rest), width - visibleWidth(first))
  const rows = text.split("\n").flatMap((paragraph) => (paragraph ? wrapTextWithAnsi(paragraph, room) : [""]))
  return rows.map((row, n) => truncateToWidth((n ? rest : first) + style(row), width))
}

/** A step on one line, for a narrow terminal: what does not fit is cut from the text, never from the time. */
export function stepLine(step: Step, width: number): string {
  const s = stepParts(step)
  const time = " " + s.time
  const text = truncateToWidth(`  ${dim(s.n)}  ${verbTone(step)(s.text)}${s.aside ? dim("  " + s.aside) : ""}`, Math.max(1, width - visibleWidth(time)))
  return text + " ".repeat(Math.max(0, width - visibleWidth(text) - visibleWidth(time))) + dim(time)
}

export function stepCard(step: Step, width: number): string[] {
  if (width < CARD_COLUMNS) return [stepLine(step, width)]
  const s = stepParts(step)
  const outer = Math.min(width - 4, 96)
  // Inside the border and its one cell of padding each side: the number, the plan line (and what was done when it
  // does not say it), the time.
  const inner = outer - 4
  const time = "  " + s.time
  const lead = pad(s.n, 4)
  // A long line wraps under itself inside the card; the time stays on its first row.
  const room = Math.max(1, inner - visibleWidth(lead) - visibleWidth(time))
  const words = bold(verbTone(step)(s.text)) + (s.aside ? dim("  " + s.aside) : "")
  const rows = wrapTextWithAnsi(words, room).map((text, n) => {
    const row = (n ? " ".repeat(visibleWidth(lead)) : lead) + text
    const end = n ? "" : time
    return `  ${rule("│")} ${row}${" ".repeat(Math.max(0, inner - visibleWidth(row) - visibleWidth(end)))}${dim(end)} ${rule("│")}`
  })
  return [`  ${rule("╭" + "─".repeat(outer - 2) + "╮")}`, ...rows, `  ${rule("╰" + "─".repeat(outer - 2) + "╯")}`]
}

/** What and what it does in two columns: the second wraps under itself, and a first too wide takes a row of its own. */
export function table(rows: [string, string][], width: number): string[] {
  const most = Math.max(8, Math.floor((width - 4) * 0.45))
  const column = Math.max(0, ...rows.map(([what]) => visibleWidth(what)).filter((cells) => cells <= most))
  const under = " ".repeat(2 + column + 2)
  return rows.flatMap(([what, does]) => {
    if (!does) return wrap(what, width)
    if (visibleWidth(what) > column) return [...wrap(what, width), ...wrap(does, width, under, under, dim)]
    return wrap(does, width, "  " + what + " ".repeat(column - visibleWidth(what) + 2), under, dim)
  })
}

export function planBlock(plan: string, width: number, reason?: string): string[] {
  const head = "  " + dim("PLAN") + (reason && reason !== "plan" ? "  " + signal("act")(reason) : "")
  return [truncateToWidth(head, width), ...planRows(plan).flatMap((row) => wrap(row.text, width, `  ${dim(row.n)}  `, " ".repeat(4 + visibleWidth(row.n))))]
}

/** The rows a line takes, at a width. */
export function said(line: Line, width: number): string[] {
  if (line.kind === "goal") return wrap(line.text, width, "  " + dim("GOAL  "), "        ", bold)
  if (line.kind === "plan") {
    // "why:\n   1. …": why this plan was written, then its lines.
    const [why = "", ...rest] = line.text.split("\n")
    return planBlock(rest.join("\n"), width, why.replace(/:$/, ""))
  }
  if (line.kind === "step" && line.step) return stepCard(line.step, width)
  if (line.status) {
    // "ending · N steps · Ns · run ID", then what happened and what to do next: the mark and the word, the count,
    // the time and the id, then the sentence.
    const [first = "", ...rest] = line.text.split("\n")
    const [, steps = "", time = "", run = ""] = first.split(" · ")
    const head = `  ${tinted(OUTCOME_TONE[line.status])(OUTCOME_MARK[line.status])} ${bold(OUTCOME_WORD[line.status].toUpperCase())}${dim(`  ${steps} · ${clock(Number.parseInt(time) || 0)}${run ? " · " + run : ""}`)}`
    return [truncateToWidth(head, width), ...(rest.length ? wrap(rest.join("\n"), width) : [])]
  }
  if (line.kind === "you") return wrap(line.text, width, `  ${dim("›")} `)
  if (line.kind === "answer") return wrap(line.text, width, `  ${dim("=")} `)
  // What to type is said under the editor while it waits: here the question stays as it was asked.
  if (line.kind === "ask") return wrap(line.question ?? line.text, width, `  ${signal("turn")("▌")} `, "    ", bold)
  if (line.kind === "problem") return wrap(line.text, width, `  ${signal("bad")("✕")} `)
  if (line.table) return table(line.table, width)
  return wrap(line.text, width, "  ", "  ", dim)
}

/** A line printed into the scrollback, with a blank row above it unless it goes on from the one before. */
export class Said implements Component {
  private cached?: { width: number; rows: string[] }
  constructor(
    private line: Line,
    private gap: boolean,
  ) {}
  render(width: number): string[] {
    if (this.cached?.width !== width) this.cached = { width, rows: [...(this.gap ? [""] : []), ...said(this.line, width)] }
    return this.cached.rows
  }
  invalidate() {
    this.cached = undefined
  }
}

/** Whether `line` gets a blank row above it: not a step after a step, nor the answer to the command just above it. */
export function gapBefore(line: Line, before?: Line): boolean {
  if (!before) return true
  if (line.kind === "step" && before.kind === "step") return false
  return !(before.kind === "you" && before.text.startsWith("/"))
}
