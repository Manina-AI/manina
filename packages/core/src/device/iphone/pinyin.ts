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

/** Letter keys read on the keyboard before it is taken for English or pinyin. */
const LETTERS = 5
/** A first candidate starts this near the bar's left edge: an emoji OCR does not read can sit before it. */
const FIRST = 0.08

/**
 * The on-screen keyboard's language from what is written on it. "unknown": some keyboard, but not one read for
 * sure (handwriting and Emoji have no letter keys; a pinyin keyboard read with four letters is not English);
 * undefined: nothing of a keyboard is read, as when none is up.
 */
export function keyboardLanguage(tokens: Token[]): "pinyin" | "english" | "other" | "unknown" | undefined {
  const words = new Set(tokens.filter((t) => t.top > 0.6).map((t) => t.text.toLowerCase()))
  const letters = [..."qwertyuiopasdfghjklzxcvbnm"].filter((key) => words.has(key)).length
  const marked = (marks: string[]) => marks.some((word) => words.has(word))
  if (marked(["空白", "改行", "かな"])) return "other" // Japanese
  const chinese = marked(["空格", "拼", "换行", "拼音"])
  // The English space bar says "space" in some apps and nothing in others: letter keys with no other
  // language's marks are English.
  if (letters >= LETTERS) return chinese ? "pinyin" : "english"
  return letters || chinese || marked(["手写", "常用"]) ? "unknown" : undefined
}

/** How far down the screen the keyboard's top row of letters is; undefined when it is not read. */
function keysTop(tokens: Token[]): number | undefined {
  const topRow = tokens.filter((t) => "qwertyuiop".includes(t.text.toLowerCase()) && t.text.length === 1 && t.top > 0.4)
  if (topRow.length < 4) return undefined
  return topRow.map((t) => t.top).sort((a, b) => a - b)[Math.floor(topRow.length / 2)]!
}

/**
 * The candidate bar, left to right: every box OCR gives on the line of text just above the keyboard's top row of
 * letters, Chinese or not, so a box's place is its place in the bar.
 */
export function candidates(tokens: Token[]): Token[] {
  const keys = keysTop(tokens)
  if (keys === undefined) return []
  return tokens.filter((t) => keys - t.top >= 0.03 && keys - t.top <= 0.085).sort((a, b) => a.left - b.left)
}

/** A box of the bar that holds more than one candidate: OCR read part of the bar as one text, spaces and all. */
export const merged = (token: Token): boolean => /\s/u.test(token.text.trim())

/**
 * What to take from the bar for the characters still wanted: the longest candidate that starts them, by keys
 * (Right and Return) when it is the first candidate and by a tap on its box otherwise. When OCR read part of the
 * bar as one text, where each candidate is is not known: then only the first candidate of a box at the bar's
 * left edge is taken, by keys, and anything else is not. Undefined: nothing can be taken for sure.
 */
export function pick(bar: Token[], wanted: string): { token: Token; text: string; keys: boolean } | undefined {
  const first = bar[0]
  if (!first) return undefined
  if (bar.some(merged)) {
    const text = first.text.trim().split(/\s+/u)[0]!
    return first.left < FIRST && han.test(text) && wanted.startsWith(text) ? { token: first, text, keys: true } : undefined
  }
  let best: Token | undefined
  for (const token of bar) if (han.test(token.text) && wanted.startsWith(token.text) && (!best || token.text.length > best.text.length)) best = token
  return best && { token: best, text: best.text, keys: best === first && first.left < FIRST }
}

/**
 * Whether the bar, read on the picture with the pointer on it at `x` (a fraction of the screen's width), still
 * has `target` there: the box under the pointer reads as it, or the pointer hides it and the rest of the bar
 * reads as before. A bar that changed may have put another word under the pointer.
 */
export function underPointer(bar: Token[], seen: Token[], target: Token, x: number): boolean {
  const under = seen.filter((t) => t.left <= x && x <= t.right)
  if (under.length) return under.length === 1 && under[0]!.text === target.text
  const rest = bar.filter((t) => t !== target).map((t) => t.text)
  return seen.length === rest.length && seen.every((t, i) => t.text === rest[i])
}

/**
 * Whether `text` went in at one place above the keyboard: a box there now reads as one before it (or as nothing:
 * an empty field, or its placeholder) with `text` put in, all of it and nothing more. Not whether `text` is
 * somewhere on the screen: it may have been there already, in a title. False when the keyboard is not read on
 * either screen.
 */
export function inserted(before: Token[], after: Token[], text: string): boolean {
  const field = (tokens: Token[]) => {
    const keys = keysTop(tokens)
    return keys === undefined ? undefined : tokens.filter((t) => keys - t.top > 0.095).map((t) => t.text.replace(/[\s|]/gu, "")).filter(Boolean)
  }
  const was = field(before)
  const now = field(after)
  if (!was || !now) return false
  const gone = [...was]
  const added: string[] = []
  for (const box of now) {
    const i = gone.indexOf(box)
    if (i >= 0) gone.splice(i, 1)
    else added.push(box)
  }
  return added.some((box) =>
    ["", ...gone].some((old) => box.length === old.length + text.length && [...Array(old.length + 1).keys()].some((i) => box === old.slice(0, i) + text + old.slice(i))),
  )
}
