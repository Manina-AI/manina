// What the interface prints first, once, into the scrollback: the name in the site's rainbow, the version and the
// phone. One narrower than the name gets it on one line.
//
// The character from manina.ai is kept for /hi (Hello), which /help does not list. A terminal without colour gets
// it in lines.

import { truncateToWidth, type Component } from "@earendil-works/pi-tui"
import type { Setup } from "@manina/client"
import { bold, colorDepth, dim, gray, hue, rainbow, rule, signal } from "../theme.ts"
import { MASCOT } from "./mascot-art.ts"

/** The name drawn in pixels is 27 cells wide: narrower than this, it goes on one line. */
export const SPLASH_COLUMNS = 32
const ART = { full: MASCOT.full, "256": MASCOT.x256, "16": MASCOT.mono, none: MASCOT.mono }[colorDepth()]

/** A blink: shut for a moment every few seconds, with a half-shut frame each way. */
export const BLINK: { frame: keyof typeof MASCOT.full; ms: number }[] = [
  { frame: "open", ms: 3200 },
  { frame: "half", ms: 70 },
  { frame: "shut", ms: 110 },
  { frame: "half", ms: 70 },
  { frame: "open", ms: 1800 },
  { frame: "half", ms: 70 },
  { frame: "shut", ms: 110 },
  { frame: "half", ms: 70 },
]

// "Manina" drawn in pixels, two to a cell (▀ ▄ █): six pixels tall, so three rows.
const GLYPHS: Record<string, string[]> = {
  M: ["#...#", "##.##", "#.#.#", "#...#", "#...#", "#...#"],
  a: ["....", "....", ".###", "#..#", "#..#", ".###"],
  n: ["....", "....", "###.", "#..#", "#..#", "#..#"],
  i: ["#", ".", "#", "#", "#", "#"],
}

/** The pixels of `word`, a column of space between letters. */
function pixels(word: string): boolean[][] {
  const rows = Array.from({ length: 6 }, () => [] as boolean[])
  ;[...word].forEach((letter, n) => GLYPHS[letter]!.forEach((line, y) => rows[y]!.push(...(n ? [false] : []), ...[...line].map((p) => p === "#"))))
  return rows
}

/** The name, in the rainbow from left to right: three rows. */
export function wordmark(word = "Manina"): string[] {
  const px = pixels(word)
  const colors = rainbow(px[0]!.length)
  const cell = (top?: boolean, bottom?: boolean) => (top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " ")
  return [0, 2, 4].map((y) => px[y]!.map((top, x) => hue(colors[x]!)(cell(top, px[y + 1]![x]))).join(""))
}

/** The name on one line, for a narrow terminal: each letter a step along the rainbow. */
export function wordmarkLine(word = "Manina"): string {
  const colors = rainbow(word.length)
  return bold([...word].map((letter, n) => hue(colors[n]!)(letter)).join(""))
}

/** The header. Until the server has said, it looks for a phone; what the server said first is what stays. */
export class Header implements Component {
  setup?: Setup
  constructor(private version: string) {}
  render(width: number): string[] {
    const phone = this.setup?.phone
    const found = phone !== undefined && phone !== "no phone" && !phone.includes(":")
    const where =
      dim(`v${this.version}`) +
      rule("  ·  ") +
      (phone === undefined ? dim("looking for a phone…") : `${found ? signal("good")("●") : hue(gray.soft)("○")} ${found ? phone : dim(phone)}`)
    const next = this.setup && !this.setup.connected ? `${signal("turn")("▌")} Nothing is connected yet: ${bold("/login")}` : `${dim("Type a goal, or")} ${bold("/help")}`
    const name = width < SPLASH_COLUMNS ? [wordmarkLine()] : [...wordmark(), dim("The first opencode for phone use"), ""]
    return ["", ...name, where, next].map((row) => (row ? truncateToWidth("  " + row, width) : ""))
  }
  invalidate() {}
}

/** /hi: the character, blinking, says hello for a moment. */
export function hello(frame: keyof typeof MASCOT.full, width: number): string[] {
  // Beside the drawing (seven rows) from its third row, so nothing is centred: half a row would be lost.
  const words = ["", "", `${bold("Hi, I am")} ${wordmarkLine()}${bold(".")}`, dim("Give me a goal and I will do it on your phone.")]
  return ART[frame].map((row, n) => truncateToWidth(`  ${row}${words[n] ? "   " + words[n] : ""}`, width))
}
