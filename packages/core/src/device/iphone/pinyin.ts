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
 * The on-screen keyboard's language from what is written on it. Pinyin: a Chinese mark on its keys (空格 on the
 * space bar), with any number of letter keys read. "unknown": handwriting or Emoji, read by their own marks;
 * undefined: nothing of a keyboard is read for sure, as when none is up (ASCII alone then goes in as it is, as
 * it always did).
 */
export function keyboardLanguage(tokens: Token[]): "pinyin" | "english" | "other" | "unknown" | undefined {
  const words = new Set(tokens.filter((t) => t.top > 0.6).map((t) => t.text.toLowerCase()))
  const letters = [..."qwertyuiopasdfghjklzxcvbnm"].filter((key) => words.has(key)).length
  const marked = (marks: string[]) => marks.some((word) => words.has(word))
  if (marked(["空白", "改行", "かな"])) return "other" // Japanese
  if (marked(["手写", "常用"])) return "unknown"
  if (marked(["空格", "拼", "换行", "拼音"])) return "pinyin"
  // The English space bar says "space" in some apps and nothing in others: letter keys with no other
  // language's marks are English. Fewer letter keys read, but the English space bar's own word.
  return letters >= LETTERS || (letters >= 3 && words.has("space")) ? "english" : undefined
}

/**
 * What tells one keyboard from another: its language and every word read on its keys, the space bar's label
 * with them (English "space", German "Leerzeichen"). Undefined when nothing is read there (Emoji): such a
 * keyboard cannot be told from another.
 */
export function keyboardMark(tokens: Token[]): string | undefined {
  const words = [...new Set(tokens.filter((t) => t.top > 0.6).map((t) => t.text))].sort()
  return words.length ? `${keyboardLanguage(tokens)}: ${words.join(" ")}` : undefined
}

/**
 * How many Ctrl+Space presses go round the keyboards, from the marks read after each (the first: before any).
 * Known only when the last keyboard is told apart (`keyboardMark`) and was read before, and every keyboard read
 * since then repeats the one read that many presses before it. Undefined: not known to have come round.
 */
export function round(marks: (string | undefined)[]): number | undefined {
  const n = marks.length - 1
  if (marks[n] === undefined) return undefined
  for (let p = 1; p <= n; p++) {
    if (marks[n - p] !== marks[n]) continue
    let repeats = true
    for (let i = p; i <= n && repeats; i++) repeats = marks[i] === marks[i - p]
    // The same keyboard right after a press may be a press that was lost: believed once it repeats again.
    if (repeats && (p > 1 || n >= 2)) return p
  }
  return undefined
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
 * simplified, Latin letters in lower case, and no spaces or apostrophes (pinyin keeps syllables apart with them).
 */
export function norm(text: string): string {
  return [...text.normalize("NFKC").toLowerCase()]
    .map((c) => VARIANTS[c] ?? MARKS[c] ?? c)
    .join("")
    .replace(/[\s']/gu, "")
}

/** The field typed into: the line of text where the pinyin was composing, and what stood around the pinyin. */
export interface Field {
  top: number
  bottom: number
  left: number
  /** Where the box the pinyin was read in ends. */
  right: number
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
 * keyed, while they compose, once on its line. Undefined when none or more than one does, or the line holds the
 * letters twice (the same letters typed there before): where they compose is not known, and the post-check
 * cannot tell.
 */
export function composing(tokens: Token[], keys: string): Field | undefined {
  const top = keysTop(tokens)
  if (top === undefined) return undefined
  const boxes = tokens.filter((t) => top - t.top > 0.095 && norm(t.text).includes(keys))
  if (boxes.length !== 1) return undefined
  const box = boxes[0]!
  const row = line(tokens, box.top, box.bottom)
  const text = norm(row.map((t) => t.text).join(""))
  const start = text.indexOf(keys)
  if (text.indexOf(keys, start + 1) >= 0) return undefined
  return { top: box.top, bottom: box.bottom, left: row[0]!.left, right: box.right, before: text.slice(0, start), after: text.slice(start + keys.length) }
}

/** Whether a field that was empty but for the pinyin has nothing read on its line, with the keyboard still up. */
export function unread(tokens: Token[], field: Field): boolean {
  return !field.before && !field.after && !line(tokens, field.top, field.bottom).length && keysTop(tokens) !== undefined
}

/**
 * Whether nothing is drawn where the pinyin was but a caret: no more than 0.6% of the screen's width of columns
 * with ink. Text OCR did not read is drawn there, so it is not blank.
 */
export function blank(gray: Gray, field: Field): boolean {
  const { width: w, height: h, data } = gray
  const [left, right] = [Math.max(0, Math.floor(field.left * w)), Math.min(w, Math.ceil(field.right * w))]
  const [top, bottom] = [Math.max(0, Math.floor(field.top * h)), Math.min(h, Math.ceil(field.bottom * h))]
  if (right <= left || bottom <= top) return false
  const shades: number[] = []
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) shades.push(data[y * w + x]!)
  const ground = shades.sort((a, b) => a - b)[shades.length >> 1]!
  let inked = 0
  for (let x = left; x < right; x++) {
    for (let y = top; y < bottom; y++)
      if (Math.abs(data[y * w + x]! - ground) > 40) {
        inked++
        break
      }
  }
  return inked <= Math.max(2, Math.round(0.006 * w))
}

/** A candidate taken: its text, and the other words of the bar it was taken from. */
export interface Taken {
  text: string
  others: string[]
}

/** What the post-check says of a part: what to delete when it is wrong, and whether pinyin is left composing. */
export type Verdict = { verdict: "ok" | "unclear" } | { verdict: "wrong"; erase: number; composing: boolean }

/** Where `part` is once in `text` from `from` on, or -1. */
function once(text: string, part: string, from: number): number {
  const found = text.indexOf(part, from)
  return found >= 0 && text.indexOf(part, found + 1) < 0 ? found : -1
}

/**
 * What the field shows after the candidates in `taken` were taken there, compared on its own line only (a list
 * of suggestions under it, or a title, is not looked at). What went in is the whole text between what stood
 * before the pinyin and what stood after it, and it is compared whole:
 * - "ok": exactly the characters wanted (`next`: the letters of the next part, which may compose after them).
 * - "wrong": made only of what the keys could have put there, the characters of the bar's words and of the
 *   ones wanted, and pinyin of this part still composing, but not the characters wanted: another word of the
 *   bar, a longer one, what was wanted twice, a candidate with its pinyin left after it; or nothing at all, the
 *   text before and after the pinyin read side by side (for an empty field, see `blank`). `erase`: all the characters that went in, deleted before it is typed again.
 * - "unclear": anything else, as a field not found, a line that moved or wrapped, a character no key here gave
 *   (OCR read it otherwise), fewer characters than wanted (OCR may have missed one).
 */
export function check(field: Field, tokens: Token[], taken: Taken[], next = ""): Verdict {
  const unclear = { verdict: "unclear" } as const
  const row = line(tokens, field.top, field.bottom)
  if (!row.length || Math.abs(row[0]!.left - field.left) > 0.05) return unclear
  const text = norm(row.map((t) => t.text).join(""))
  const tail = field.before.slice(-4)
  const from = text.startsWith(field.before) ? field.before.length : tail && once(text, tail, 0) >= 0 ? once(text, tail, 0) + tail.length : -1
  if (from < 0) return unclear
  const head = field.after.slice(0, 4)
  const to = text.endsWith(field.after) && text.length - field.after.length >= from ? text.length - field.after.length : head ? once(text, head, from) : -1
  if (to < 0) return unclear
  const inserted = text.slice(from, to)
  const wanted = norm(taken.map((t) => t.text).join(""))
  const committed = inserted.replace(/[a-z]+$/u, "")
  const left = inserted.slice(committed.length) // letters still composing
  if (committed === wanted && next.startsWith(left)) return { verdict: "ok" }
  if (!committed && next.startsWith(left)) return { verdict: "wrong", erase: 0, composing: false } // nothing went in
  const typed = new Set([...wanted, ...taken.flatMap((t) => t.others.flatMap((word) => [...norm(word)]))])
  if (![...committed].every((c) => typed.has(c))) return unclear
  const erase = [...committed].length
  if (left && !next.startsWith(left)) return left.length >= 2 && letters(wanted).includes(left) ? { verdict: "wrong", erase, composing: true } : unclear
  return erase >= [...wanted].length ? { verdict: "wrong", erase, composing: false } : unclear
}
