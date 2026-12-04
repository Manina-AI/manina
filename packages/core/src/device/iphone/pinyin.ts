// Chinese through a hardware keyboard: what to key, and which candidate of the keyboard's bar to take.
//
// Measured on an iPhone with the system pinyin keyboard: the whole phrase keyed at once gives the best first
// candidate; a number key does not pick one; a candidate that covers only the start of the phrase leaves the
// rest composing with a new bar. So the rest is always read from the screen: every commit is a candidate
// whose text is the next characters wanted, and nothing is guessed.

import { pinyin } from "pinyin-pro"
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

/**
 * The on-screen keyboard's language from what is written on it; undefined when no keyboard of letters is read:
 * none is up, or one with nothing to read on it, such as Emoji.
 */
export function keyboardLanguage(tokens: Token[]): "pinyin" | "english" | "other" | undefined {
  const words = new Set(tokens.filter((t) => t.top > 0.6).map((t) => t.text.toLowerCase()))
  if (["空白", "改行", "かな"].some((word) => words.has(word))) return "other" // Japanese
  // Pinyin and English both have the letter keys. Without them it is neither, whatever else is written there.
  if ([..."qwertyuiopasdfghjklzxcvbnm"].filter((key) => words.has(key)).length < 5) return undefined
  // The English space bar says "space" in some apps and nothing in others: letter keys with no other
  // language's marks are English.
  return ["空格", "拼", "换行", "拼音"].some((word) => words.has(word)) ? "pinyin" : "english"
}

/**
 * The candidate bar, left to right: the line of text just above the keyboard's top row of letters, one token per
 * candidate.
 */
export function candidates(tokens: Token[]): Token[] {
  const topRow = tokens.filter((t) => "qwertyuiop".includes(t.text.toLowerCase()) && t.text.length === 1 && t.top > 0.4)
  if (topRow.length < 4) return []
  const keys = topRow.map((t) => t.top).sort((a, b) => a - b)[Math.floor(topRow.length / 2)]!
  return tokens
    .filter((t) => keys - t.top >= 0.03 && keys - t.top <= 0.085)
    .flatMap(split)
    .filter((t) => han.test(t.text))
    .sort((a, b) => a.left - b.left)
}

/**
 * A token as the candidates in it. The helper gives each run between ASCII spaces its own box, but on the real
 * phone the whole bar once came as one text, 「我们命题啊 我们 women」: then it is cut at any space, and each part
 * gets the share of the box its characters take, a Latin letter half as wide as a Chinese character and the gap
 * between two candidates as wide as one.
 */
function split(token: Token): Token[] {
  const parts = token.text.split(/(\s+)/u).filter(Boolean)
  if (parts.length === 1) return [token]
  const width = (part: string) => (/^\s/u.test(part) ? 1 : [...part].reduce((sum, char) => sum + (char < "\x80" ? 0.55 : 1), 0))
  const total = parts.reduce((sum, part) => sum + width(part), 0)
  const span = token.right - token.left
  const out: Token[] = []
  let at = 0
  for (const part of parts) {
    const w = width(part)
    if (!/^\s/u.test(part)) out.push({ ...token, text: part, left: token.left + (span * at) / total, right: token.left + (span * (at + w)) / total })
    at += w
  }
  return out
}

/** The candidate to take for the characters still wanted: the longest that starts them, with its place in the bar. */
export function choose(bar: Token[], wanted: string): { index: number; token: Token } | undefined {
  let best: { index: number; token: Token } | undefined
  for (const [index, token] of bar.entries()) {
    if (wanted.startsWith(token.text) && (!best || token.text.length > best.token.text.length)) best = { index, token }
  }
  return best
}
