// Chinese through a hardware keyboard: what to key, and which candidate of the keyboard's bar to take.
//
// Measured on an iPhone with the system pinyin keyboard: the whole phrase keyed at once gives the best first
// candidate; a number key does not pick one; a candidate that covers only the start of the phrase leaves the
// rest composing with a new bar. So the rest is always read from the screen: every commit is a candidate
// whose text is the next characters wanted, and nothing is guessed.

import { pinyin } from "pinyin-pro"
import type { Gray } from "../../pixels.ts"
import type { Token } from "../view.ts"

const HAN = "㐀-䶿一-鿿"
const han = new RegExp(`[${HAN}]`)
/** The pinyin keyboard gives ASCII punctuation from a hardware keyboard; the full-width marks are keyed as these. */
const MARKS: Record<string, string> = Object.fromEntries([..."，。？！：；（）、“”‘’《》…—"].map((mark, i) => [mark, ",.?!:;(),\"\"''<>.-"[i]!]))
/** Characters keyed before the bar is read: a longer run of syllables is rarely one candidate. */
export const PIECES = 8

export type Run = ["han" | "latin" | "plain", string]

/**
 * The text as runs, and the characters no keyboard here can make: an accented letter, an emoji, a control
 * character, a Chinese character with no pinyin known. "latin": a run of ASCII letters, which a pinyin keyboard
 * would compose, so it needs the English one; "plain": other ASCII, a tab and a new line, which go in as they
 * are. Full-width punctuation becomes its ASCII mark.
 */
export function runs(text: string): { pieces: Run[]; dropped: string[] } {
  const pieces: Run[] = []
  const dropped: string[] = []
  const plain = [...text].map((c) => MARKS[c] ?? c).join("")
  for (const piece of plain.match(new RegExp(`[${HAN}]+|[A-Za-z]+|[^${HAN}A-Za-z]`, "gu")) ?? []) {
    if (han.test(piece)) {
      const chars = [...piece]
      dropped.push(...chars.filter((char) => !/^[a-z]+$/.test(letters(char))))
      for (let i = 0; i < chars.length; i += PIECES) pieces.push(["han", chars.slice(i, i + PIECES).join("")])
    } else if (/^[A-Za-z]+$/.test(piece)) pieces.push(["latin", piece])
    else if (/^[\x20-\x7e\n\t]$/.test(piece)) {
      const last = pieces.at(-1)
      if (last?.[0] === "plain") last[1] += piece
      else pieces.push(["plain", piece])
    } else dropped.push(piece)
  }
  return { pieces, dropped }
}

/** The keys for Chinese characters: toneless pinyin, ü as v, syllables run together. */
export function letters(text: string): string {
  return pinyin(text, { toneType: "none", type: "array", v: true }).join("")
}

/** The on-screen keyboard's language from what is written on it; undefined when no keyboard is read. */
export function keyboardLanguage(tokens: Token[]): "pinyin" | "english" | "other" | undefined {
  const words = new Set(tokens.filter((t) => t.top > 0.6).map((t) => t.text.toLowerCase()))
  if (["空格", "拼", "换行", "拼音"].some((word) => words.has(word))) return "pinyin"
  if (["空白", "改行", "かな"].some((word) => words.has(word))) return "other" // Japanese
  // The English space bar says "space" in some apps and nothing in others: letter keys with no other
  // language's marks are English.
  return [..."qwertyuiopasdfghjklzxcvbnm"].filter((key) => words.has(key)).length >= 5 ? "english" : undefined
}

/** The candidate bar, left to right: the line of text just above the keyboard's top row of letters. */
export function candidates(tokens: Token[]): Token[] {
  const topRow = tokens.filter((t) => "qwertyuiop".includes(t.text.toLowerCase()) && t.text.length === 1 && t.top > 0.4)
  if (topRow.length < 4) return []
  const keys = topRow.map((t) => t.top).sort((a, b) => a - b)[Math.floor(topRow.length / 2)]!
  return tokens
    .filter((t) => keys - t.top >= 0.03 && keys - t.top <= 0.085 && han.test(t.text))
    .sort((a, b) => a.left - b.left)
}

/** The candidate to take for the characters still wanted: the longest that starts them, with its place in the bar. */
export function choose(bar: Token[], wanted: string): { index: number; token: Token } | undefined {
  let best: { index: number; token: Token } | undefined
  for (const [index, token] of bar.entries()) {
    if (wanted.startsWith(token.text) && (!best || token.text.length > best.token.text.length)) best = { index, token }
  }
  return best
}

/**
 * How a box changed between two pictures of the same size: the share of its pixels that differ, and which way
 * they went (above 0: lighter, below: darker).
 */
function boxChange(before: Gray, after: Gray, box: Token): { share: number; way: number } {
  const w = before.width
  const [left, right] = [Math.floor(box.left * w), Math.ceil(box.right * w)]
  const [top, bottom] = [Math.floor(box.top * before.height), Math.ceil(box.bottom * before.height)]
  let changed = 0
  let all = 0
  let way = 0
  for (let y = Math.max(0, top); y < Math.min(before.height, bottom); y++)
    for (let x = Math.max(0, left); x < Math.min(w, right); x++, all++) {
      const delta = after.data[y * w + x]! - before.data[y * w + x]!
      if (Math.abs(delta) > 14) changed++, (way += delta)
    }
  return { share: all ? changed / all : 0, way }
}

/**
 * Whether the highlight that Right moves along the bar is on the box at `index`, between the picture the bar
 * was read on and one taken after the presses: on pictures of the same size, exactly one box took a change,
 * the one at `index`. The first box may change too, only the other way: the highlight left it. Anything else
 * is not: a screen that turned, a bar that changed or moved, a whole screen that dimmed.
 */
export function lit(before: Gray, after: Gray, bar: Token[], index: number): boolean {
  if (before.width !== after.width || before.height !== after.height) return false
  const change = bar.map((box) => boxChange(before, after, box))
  const target = change[index]!
  if (index === 0 || target.share < 0.15) return false
  return change.every(({ share, way }, i) => i === index || share < 0.05 || (i === 0 && Math.sign(way) === -Math.sign(target.way)))
}

/**
 * Whether a click at (`x`, `y`) (shares of the screen) lands on `target`, on the picture taken right before it:
 * the box of the bar across from `x` reads as the target, on its line, and holds the click point, across and
 * down. When no box is across from `x` (the pointer or a highlight hides it), the target must be read nowhere
 * else and the rest of the bar be just as it was, in the same places. A picture with no keyboard or bar on it
 * has nothing to click.
 */
export function inPlace(bar: Token[], seen: Token[], target: Token, [x, y]: [number, number]): boolean {
  const now = candidates(seen)
  if (!now.length) return false
  const same = (a: Token, b: Token) => a.text === b.text && Math.abs(a.top - b.top) < 0.01
  const there = now.filter((t) => t.left <= x && x <= t.right)
  if (there.length) return there.length === 1 && same(there[0]!, target) && there[0]!.top <= y && y <= there[0]!.bottom
  // Read in another place on the bar, or above or below its own: it moved off the pointer.
  if (now.some((t) => t.text === target.text)) return false
  if (seen.some((t) => t.text === target.text && t.left < target.right && target.left < t.right && Math.abs(t.top - target.top) < 0.1)) return false
  const rest = bar.filter((t) => t !== target)
  return rest.length > 0 && now.length === rest.length && now.every((t, i) => same(t, rest[i]!) && Math.abs(t.left - rest[i]!.left) < 0.01)
}

/**
 * The line of text that holds `text` above the keyboard, as where the field typed into is: the one box there
 * whose text ends with it (spaces and case aside). Undefined when none or more than one does.
 */
export function lineOf(tokens: Token[], text: string): { top: number; bottom: number } | undefined {
  const keys = tokens.filter((t) => "qwertyuiop".includes(t.text.toLowerCase()) && t.text.length === 1 && t.top > 0.4)
  const above = keys.length >= 4 ? Math.min(...keys.map((t) => t.top)) - 0.09 : 0.6
  const tail = text.replace(/\s/gu, "").toLowerCase().slice(-6)
  const boxes = tail ? tokens.filter((t) => t.top < above && t.text.replace(/\s/gu, "").toLowerCase().endsWith(tail)) : []
  return boxes.length === 1 ? { top: boxes[0]!.top, bottom: boxes[0]!.bottom } : undefined
}
