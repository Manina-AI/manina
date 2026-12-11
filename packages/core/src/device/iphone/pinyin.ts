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

/** The on-screen keyboard's language from what is written on it; undefined when no keyboard is read. */
export function keyboardLanguage(tokens: Token[]): "pinyin" | "english" | "other" | undefined {
  const words = new Set(tokens.filter((t) => t.top > 0.6).map((t) => t.text.toLowerCase()))
  // The emoji keyboard is one of the sources Ctrl+Space goes through. Its key back to the last keyboard says that
  // one's name ("拼音", "あいう"): read as the pinyin keyboard, letters were typed into it and nothing came (on the
  // real phone, WeChat's field, "the keyboard could not be brought to Simplified Pinyin").
  // Its search field is the top of it, higher than a keyboard's keys start.
  if (tokens.some((t) => t.top > 0.45 && /emoji|表情符号/i.test(t.text))) return "other"
  if (pinyinKeys(tokens)) return "pinyin"
  if (["空白", "改行", "かな"].some((word) => words.has(word))) return "other" // Japanese
  // The English space bar says "space" in some apps and nothing in others: letter keys with no other
  // language's marks are English.
  if ([..."qwertyuiopasdfghjklzxcvbnm"].filter((key) => words.has(key)).length < 5) return undefined
  // Letter keys under a bar of Chinese words: pinyin, where no key says so (on the real phone, an app whose Return
  // key is its own send arrow, and the small grey 拼 of the space bar not read: the keyboard was taken for English,
  // changed seven times and given up on).
  return candidates(tokens).length >= 2 ? "pinyin" : "english"
}

/**
 * The pinyin keyboard told by its own keys: the space bar's 空格, the return key's 换行, the 拼 in its corner. Read
 * from the bar of candidates alone, it may be text of the page standing just above the keys.
 */
export function pinyinKeys(tokens: Token[]): boolean {
  const words = new Set(tokens.filter((t) => t.top > 0.6).map((t) => t.text.toLowerCase()))
  return ["空格", "拼", "换行", "拼音"].some((word) => words.has(word))
}

/** The top of the keyboard's top row of letters; undefined when no such row is read. */
export function keysTop(tokens: Token[]): number | undefined {
  // The keys of the top row, read one by one or several as one word ("yuiop", "we"): the line with the most of them.
  const row = tokens.filter((t) => /^[qwertyuiop]+$/i.test(t.text) && t.top > 0.4)
  let keys = 0
  let most = 0
  for (const t of row) {
    const letters = row.filter((o) => Math.abs(o.top - t.top) < 0.012).reduce((n, o) => n + o.text.length, 0)
    if (letters > most) [most, keys] = [letters, t.top]
  }
  return most < 4 ? undefined : keys
}

/** The candidate bar, left to right: the line of text just above the keyboard's top row of letters. */
export function candidates(tokens: Token[]): Token[] {
  const keys = keysTop(tokens)
  if (keys === undefined) return []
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
 * One character, wanted by itself, in a bar of candidates of one character each: OCR reads those standing close as
 * one word ("玥悦约月"), so the character is looked for in every word, and taken at its own place in it.
 */
export function chooseChar(bar: Token[], char: string): { index: number; token: Token } | undefined {
  for (const [index, token] of bar.entries()) {
    const chars = [...token.text]
    const at = chars.indexOf(char)
    if (at < 0) continue
    const width = (token.right - token.left) / chars.length
    return { index: index + at, token: { ...token, text: char, left: token.left + at * width, right: token.left + (at + 1) * width } }
  }
  return undefined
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
