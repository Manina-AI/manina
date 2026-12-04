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
/** Characters keyed at most before the bar is read: a longer run of syllables is rarely one candidate. */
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
      // In even parts: a run of nine is five and four, not eight and one character keyed alone.
      const size = Math.ceil(chars.length / Math.ceil(chars.length / PIECES))
      for (let i = 0; i < chars.length; i += size) pieces.push(["han", chars.slice(i, i + size).join("")])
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
export const FIRST = 0.08

/**
 * The on-screen keyboard's language from what is written on it. "unknown": some keyboard, but not one read for
 * sure (handwriting and Emoji have no letter keys; a pinyin keyboard read with four letters is not English);
 * undefined: nothing of a keyboard is read for sure, as when none is up (ASCII alone then goes in as it is, as
 * it always did).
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
  if (chinese || marked(["手写", "常用"])) return "unknown"
  // Fewer letter keys read, but the English space bar's own word.
  return letters >= 3 && words.has("space") ? "english" : undefined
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

/** The words of the bar, in order: a box read as one text gives each of its words. */
export const words = (bar: Token[]): string[] => bar.flatMap((t) => t.text.trim().split(/\s+/u)).filter(Boolean)

/**
 * What to take from the bar for the characters still wanted: the longest candidate that starts them, and its
 * place in the bar (0: the first). The first is taken by keys only when its box starts at the bar's left edge
 * (an emoji OCR does not read may sit before it). When OCR read part of the bar as one text, where each candidate
 * is is not known: then only the first candidate of a box at the left edge is taken, and nothing else.
 * Undefined: nothing can be taken for sure.
 */
export function pick(bar: Token[], wanted: string): { token: Token; text: string; index: number; first: boolean } | undefined {
  const first = bar[0]
  if (!first) return undefined
  if (bar.some(merged)) {
    const text = first.text.trim().split(/\s+/u)[0]!
    return first.left < FIRST && han.test(text) && wanted.startsWith(text) ? { token: first, text, index: 0, first: true } : undefined
  }
  let best: Token | undefined
  for (const token of bar) if (han.test(token.text) && wanted.startsWith(token.text) && (!best || token.text.length > best.text.length)) best = token
  if (!best) return undefined
  const index = bar.indexOf(best)
  return { token: best, text: best.text, index, first: index === 0 && first.left < FIRST }
}

/** The share of a box's pixels that differ between two pictures of the same size. */
function boxChange(before: Gray, after: Gray, box: Token): number {
  if (before.width !== after.width || before.height !== after.height) return 1
  const w = before.width
  const [left, right] = [Math.floor(box.left * w), Math.ceil(box.right * w)]
  const [top, bottom] = [Math.floor(box.top * before.height), Math.ceil(box.bottom * before.height)]
  let changed = 0
  let all = 0
  for (let y = Math.max(0, top); y < Math.min(before.height, bottom); y++)
    for (let x = Math.max(0, left); x < Math.min(w, right); x++, all++) if (Math.abs(before.data[y * w + x]! - after.data[y * w + x]!) > 14) changed++
  return all ? changed / all : 0
}

/**
 * Whether the highlight that Right moves along the bar is on the box at `index`: between the picture the bar
 * was read on and one taken after the presses, that box changed, and no other did but the first (which a
 * highlight may have left). Anything else, as a bar that changed or moved, is not.
 */
export function lit(before: Gray, after: Gray, bar: Token[], index: number): boolean {
  const change = bar.map((box) => boxChange(before, after, box))
  return change[index]! >= 0.15 && change.every((part, i) => i === index || i === 0 || part < 0.05)
}

/**
 * Whether the bar on the picture taken right before a click still has `target` where it was read: the box at
 * its place reads as it, or nothing is read there (the pointer or a highlight hides it) and the rest of the bar
 * is as it was, on the same line. A picture with no keyboard or bar on it has nothing to click.
 */
export function inPlace(bar: Token[], seen: Token[], target: Token): boolean {
  const now = candidates(seen)
  if (!now.length) return false
  const there = now.filter((t) => t.left < target.right && target.left < t.right)
  if (there.length) return there.length === 1 && there[0]!.text === target.text && Math.abs(there[0]!.top - target.top) < 0.01
  // Read above or below its place: it moved off the pointer.
  if (seen.some((t) => t.text === target.text && t.left < target.right && target.left < t.right && Math.abs(t.top - target.top) < 0.1)) return false
  const rest = bar.filter((t) => t !== target)
  return rest.length > 0 && now.length === rest.length && now.every((t, i) => t.text === rest[i]!.text && Math.abs(t.top - rest[i]!.top) < 0.01)
}

/**
 * Traditional characters OCR may read for the simplified ones the keyboard gives (視 for 视): the same character
 * to the post-check, not another one.
 */
const VARIANTS: Record<string, string> = Object.fromEntries(
  [
    ..."視视說说這这們们個个時时會会來来對对開开關关門门問问間间見见現现發发號号東东車车點点長长書书話话語语認认識识讓让還还進进過过運运動动機机電电腦脑網网頁页園园國国學学氣气熱热鬧闹買买賣卖錢钱飯饭館馆場场" +
      "歡欢樂乐愛爱親亲聽听寫写讀读問问題题應应該该為为麼么嗎吗沒没從从後后與与幾几條条張张區区縣县廣广營营業业實实際际頭头風风雲云陽阳陰阴雙双邊边區区" +
      "請请謝谢對对錯错難难聲声體体醫医藥药飛飞鳥鸟魚鱼馬马龍龙華华萬万無无雜杂經经驗验總总結结節节級级紅红綠绿藍蓝黃黄",
  ]
    .join("")
    .match(/../gu)!
    .map((pair) => [pair[0]!, pair[1]!]),
)

/**
 * Text as the post-check compares it: full-width forms as their ASCII ones, the traditional characters above as
 * simplified, Latin letters in lower case, and no spaces, apostrophes (pinyin keeps syllables apart with them) or
 * caret bars.
 */
export function norm(text: string): string {
  return [...text.normalize("NFKC").toLowerCase()]
    .map((c) => VARIANTS[c] ?? MARKS[c] ?? c)
    .join("")
    .replace(/[\s'|]/gu, "")
}

/** The field typed into: the line of text where the pinyin was composing, and what stood around the pinyin. */
export interface Field {
  top: number
  bottom: number
  left: number
  before: string
  after: string
}

/** The boxes on the same line as `top`..`bottom` (a field's text that OCR cut in two is one line), left to right. */
function line(tokens: Token[], top: number, bottom: number): Token[] {
  const middle = (top + bottom) / 2
  const slack = Math.max(0.6 * (bottom - top), 0.008)
  return tokens.filter((t) => Math.abs((t.top + t.bottom) / 2 - middle) < slack).sort((a, b) => a.left - b.left)
}

/**
 * The field being typed into, found by its pinyin: the one box above the bar that holds `keys`, the letters
 * keyed, while they compose. Undefined when none or more than one does: the post-check then cannot tell.
 */
export function composing(tokens: Token[], keys: string): Field | undefined {
  const top = keysTop(tokens)
  if (top === undefined) return undefined
  const boxes = tokens.filter((t) => top - t.top > 0.095 && norm(t.text).includes(keys))
  if (boxes.length !== 1) return undefined
  const box = boxes[0]!
  const row = line(tokens, box.top, box.bottom)
  const at = row.indexOf(box)
  const text = norm(row.map((t) => t.text).join(""))
  const start = norm(row.slice(0, at).map((t) => t.text).join("")).length + norm(box.text).indexOf(keys)
  return { top: box.top, bottom: box.bottom, left: row[0]!.left, before: text.slice(0, start), after: text.slice(start + keys.length) }
}

/** A candidate taken: its text, and the other words of the bar it was taken from. */
export interface Taken {
  text: string
  others: string[]
}

/**
 * What the field shows after the candidates in `taken` were taken there, compared on its own line only (a list
 * of suggestions under it, or a title, is not looked at).
 * - "ok": the characters wanted, where the pinyin was.
 * - "wrong": seen for sure to be wrong, with what to delete to put it right. Another word of the bar where a
 *   candidate should be, or pinyin letters left where the characters should be (`composing`: still composing).
 * - "unclear": anything else, as a field not found, a line that moved or wrapped, OCR that reads it otherwise.
 * `next`: the letters of the next part, composing after this one when the field is read with them.
 */
export function check(
  field: Field,
  tokens: Token[],
  taken: Taken[],
  next = "",
): { verdict: "ok" | "unclear" } | { verdict: "wrong"; erase?: number; composing: boolean } {
  const row = line(tokens, field.top, field.bottom)
  if (!row.length || Math.abs(row[0]!.left - field.left) > 0.05) return { verdict: "unclear" }
  const text = norm(row.map((t) => t.text).join(""))
  let at: number
  if (text.startsWith(field.before)) at = field.before.length
  else {
    const tail = field.before.slice(-4)
    const found = text.indexOf(tail)
    if (!tail || found < 0 || text.indexOf(tail, found + 1) >= 0) return { verdict: "unclear" }
    at = found + tail.length
  }
  const wanted = taken.map((t) => t.text).join("")
  const rest = text.slice(at)
  // Pinyin of this part where its characters should be, after what did go in: still composing.
  // (`done`: how much of `rest` is the characters wanted.) Two letters at least, after no more characters than
  // were still wanted.
  const stray = (here: string, done: number, keys: string) => {
    const found = /^([^a-z]*?)([a-z]{2,})/.exec(here)
    if (!found || [...found[1]!].length > [...wanted.slice(done)].length || next.startsWith(found[2]!) || !keys.includes(found[2]!)) return undefined
    return { verdict: "wrong" as const, erase: [...rest.slice(0, done) + found[1]].length, composing: true }
  }
  let done = 0
  for (const { text: word, others } of taken) {
    const here = rest.slice(done)
    if (here.startsWith(norm(word))) {
      done += norm(word).length
      continue
    }
    const left = stray(here, done, letters(wanted.slice(done)))
    if (left) return left
    const other = others.find((o) => !norm(word).startsWith(norm(o)) && here.startsWith(norm(o)))
    // Another word of the same length: as many characters went in as were wanted, and those are deleted.
    if (other) return { verdict: "wrong", erase: [...other].length === [...word].length ? [...wanted].length : undefined, composing: false }
    return { verdict: "unclear" }
  }
  const after = rest.slice(done)
  if (field.after && after.startsWith(field.after)) return { verdict: "ok" }
  return stray(after, done, letters(wanted)) ?? { verdict: "ok" }
}
