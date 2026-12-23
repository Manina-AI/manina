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

/** Every reading of one character (乐: le, yue, yao, lao). */
export function readings(char: string): string[] {
  return pinyin(char, { toneType: "none", type: "array", multiple: true, v: true })
}

/** The on-screen keyboard's language from what is written on it; undefined when no keyboard is read. */
export function keyboardLanguage(tokens: Token[]): "pinyin" | "english" | "other" | undefined {
  const words = new Set(tokens.filter((t) => t.top > 0.6).map((t) => t.text.toLowerCase()))
  // The emoji keyboard is one of the sources Ctrl+Space goes through. Its key back to the last keyboard says that
  // one's name ("拼音", "あいう"): read as the pinyin keyboard, letters were typed into it and nothing came (on the
  // real phone, WeChat's field, "the keyboard could not be brought to Simplified Pinyin").
  // Its search field is the top of it, higher than a keyboard's keys start.
  if (tokens.some((t) => t.top > 0.45 && /emoji|表情符号/i.test(t.text))) return "other"
  // On a PC, no letter keys read: the emoji keyboard (its "Search Emoji" not read, only the 拼音 or ABC key back to
  // the last keyboard, which was then taken for pinyin), or no keyboard at all.
  if (pc && letterKeys(tokens) < 5) return pinyinKeys(tokens) || words.has("abc") ? "other" : undefined
  if (pinyinKeys(tokens)) return "pinyin"
  if (["空白", "改行", "かな"].some((word) => words.has(word))) return "other" // Japanese
  // The English space bar says "space" in some apps and nothing in others: letter keys with no other
  // language's marks are English.
  if (!pc && [..."qwertyuiopasdfghjklzxcvbnm"].filter((key) => words.has(key)).length < 5 && !threeRows(tokens)) return undefined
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

/**
 * The screen is read by a Windows PC's text recognition (`readByPc`): it misreads the keys' letters (o as 0, l as 丨,
 * several keys with marks between as one box), so the keyboard is found from all three rows of keys.
 */
let pc = false
export function readByPc(on: boolean): void {
  pc = on
}

const ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"]

/**
 * The letters a box of text holds as keys of the keyboard: a PC's text recognition reads o as 0, l as 丨 or |, and
 * the gaps between keys as marks ("q《W《e"), so those are read as the keys they stand for, and marks left out.
 * Empty when the box holds anything else (words with a space between, Chinese).
 */
function keyLetters(text: string): string {
  const plain = text.trim().toLowerCase().replace(/[丨|]/g, "l").replace(/0/g, "o")
  if (/\s/.test(plain) || han.test(plain)) return ""
  return plain.replace(/[^a-z]/g, "")
}

/** Each row of letter keys: the top of the line where most of its keys are read, and how many different ones. */
function letterRows(tokens: Token[]): { top: number; keys: number }[] {
  return ROWS.map((row) => {
    const boxes = tokens
      .filter((t) => t.top > 0.4)
      .map((t) => ({ top: t.top, keys: keyLetters(t.text) }))
      .filter((b) => b.keys && [...b.keys].every((k) => row.includes(k)))
    let best = { top: 0, keys: 0 }
    for (const b of boxes) {
      const keys = new Set(boxes.filter((o) => Math.abs(o.top - b.top) < 0.012).flatMap((o) => [...o.keys])).size
      if (keys > best.keys) best = { top: b.top, keys }
    }
    return best
  })
}

/** How many different letter keys the screen shows, read on their rows: 5 or more is a keyboard with letters. */
export function letterKeys(tokens: Token[]): number {
  return letterRows(tokens).reduce((n, row) => n + row.keys, 0)
}

/**
 * Keys read several to a box ("QWERT", "UIOP", "ASDFGH", "XCVBNM" on our test 13 Pro), on three rows of letters
 * one under another: a keyboard. Each of the three rows is needed, so a line of words made of one row's letters
 * ("your type", Spotlight's results over a keyboard) is not one.
 */
function threeRows(tokens: Token[]): boolean {
  const [top, middle, bottom] = letterRows(tokens) as [{ top: number; keys: number }, { top: number; keys: number }, { top: number; keys: number }]
  const pitch = (a: number, b: number) => b - a > 0.03 && b - a < 0.1
  return top.keys >= 3 && middle.keys >= 3 && bottom.keys >= 3 && pitch(top.top, middle.top) && pitch(middle.top, bottom.top)
}

/** The top of the keyboard's top row of letters; undefined when no such row is read. */
export function keysTop(tokens: Token[]): number | undefined {
  if (pc) return pcKeysTop(tokens)
  // The keys of the top row, read one by one or several as one word ("yuiop", "we"): the line with the most of them.
  // A word is one only when it is a stretch of the row itself: Spotlight's results over a dark keyboard, read as 4
  // keys, had a line of words made of its letters ("Your", "type"), the bar was looked for over that line, and pinyin
  // was taken for letters (our test 13 Pro).
  const row = tokens.filter((t) => t.text && "qwertyuiop".includes(t.text.toLowerCase()) && t.top > 0.4)
  let keys = 0
  let most = 0
  for (const t of row) {
    const letters = row.filter((o) => Math.abs(o.top - t.top) < 0.012).reduce((n, o) => n + o.text.length, 0)
    if (letters > most) [most, keys] = [letters, t.top]
  }
  return most < 4 ? undefined : keys
}

/**
 * `keysTop` on a PC: where the top row is misread too much, it is a row above the row of a s d f, as far up as the
 * row of z x c is down from that.
 */
function pcKeysTop(tokens: Token[]): number | undefined {
  const [top, middle, bottom] = letterRows(tokens) as [{ top: number; keys: number }, { top: number; keys: number }, { top: number; keys: number }]
  if (top.keys >= 4) return top.top
  if (middle.keys < 4) return undefined
  const pitch = bottom.keys >= 3 && bottom.top - middle.top > 0.04 && bottom.top - middle.top < 0.09 ? bottom.top - middle.top : 0.062
  return middle.top - pitch
}

/** The boxes OCR read on the candidate bar, left to right: the line of text just above the keyboard's top row of letters. */
export function barBoxes(tokens: Token[]): Token[] {
  const keys = keysTop(tokens)
  if (keys === undefined) return []
  return tokens
    .filter((t) => keys - t.top >= 0.03 && keys - t.top <= 0.085 && han.test(t.text))
    .sort((a, b) => a.left - b.left)
}

/** The candidate bar, left to right: its boxes, each split into the candidates it holds (`apart`). */
export function candidates(tokens: Token[]): Token[] {
  return barBoxes(tokens).flatMap(apart)
}

/**
 * The candidates in one box of the bar: OCR reads several that stand apart as one box with spaces between them (on
 * our test phone, "我们命题啊 我们 women" for three), so a box is split at its spaces, and each part is placed in it by
 * the width of its characters: a Han character as wide as the gap between two candidates, any other about half as
 * wide. Parts with no Han character in them (the pinyin, "women") are left out. A box with no space is one candidate.
 */
export function apart(box: Token): Token[] {
  const parts = box.text.trim().split(/\s+/u)
  if (parts.length < 2) return [box]
  const wide = (text: string) => [...text].reduce((n, c) => n + (han.test(c) ? 1 : 0.55), 0)
  const unit = (box.right - box.left) / (parts.reduce((n, part) => n + wide(part), 0) + parts.length - 1)
  let left = box.left
  const out: Token[] = []
  for (const part of parts) {
    const right = left + wide(part) * unit
    if (han.test(part)) out.push({ ...box, text: part, left, right })
    left = right + unit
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
