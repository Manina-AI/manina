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

/** How far down the screen the keyboard's top row of letters is; undefined when fewer than four of its keys are read. */
function keysTop(tokens: Token[]): number | undefined {
  const topRow = tokens.filter((t) => "qwertyuiop".includes(t.text.toLowerCase()) && t.text.length === 1 && t.top > 0.4)
  if (topRow.length < 4) return undefined
  return topRow.map((t) => t.top).sort((a, b) => a - b)[Math.floor(topRow.length / 2)]!
}

/** The names `listed` takes a keyboard by: its whole row on the list, as OCR reads it. */
const LISTED: Record<"pinyin" | "english", RegExp> = {
  pinyin: /^简体拼音$/u,
  english: /^English(\s*[(（][A-Za-z ]+[)）])?$/u,
}

/**
 * Whether the list of keyboards Ctrl+Space shows for a moment says `want` is the one chosen; false whenever that
 * is not certain. Measured on an iPhone (iOS 26): the keyboard changes at once, and the list stays over the page
 * for about 1.7 s, one row per keyboard (简体拼音, English (US), 表情符号, 日本語ローマ字), the chosen one in a
 * lighter or darker pill. OCR may split a row (English | （US）) or miss part of it, never the space bar's faint
 * 拼 alone. It is certain only when all of these hold on `now`, a look after the press, against `before`, a
 * picture of the same size from before it:
 * - the keyboard's keys are read, and nothing read on them says another keyboard;
 * - a row whose whole text is `want`'s name (a page's 拼音练习 or 简体拼音练习 is not);
 * - it is one of three rows at least, left-aligned, evenly spaced, with no gap: the list's own rows;
 * - every one of those rows is newly drawn since `before` (a page's own label was already there);
 * - that row alone is in a pill: beside the rows' edge its shade differs from the list's margin further left,
 *   where every other row's is the margin's own, and from the other rows' shade there.
 */
export function listed(want: "pinyin" | "english", tokens: Token[], now: Gray, before: Gray | undefined): boolean {
  const keys = keysTop(tokens)
  if (keys === undefined || !before || before.width !== now.width || before.height !== now.height) return false
  const language = keyboardLanguage(tokens)
  if (language === "other" || (want === "english" && language === "pinyin")) return false
  const above = tokens.filter((t) => t.top > 0.05 && t.bottom < keys - 0.07)
  const middle = (t: Token) => (t.top + t.bottom) / 2
  // A row's text: its first box and those right after it on its line (OCR splits English | （US）).
  const row = (first: Token) => {
    let text = first.text.trim()
    let right = first.right
    for (const next of [...above].filter((t) => t.left > first.left && Math.abs(middle(t) - middle(first)) < 0.01).sort((a, b) => a.left - b.left)) {
      if (next.left - right > 0.03) break
      text += next.text.trim()
      right = next.right
    }
    return text
  }
  for (const chosen of above.filter((t) => LISTED[want].test(row(t)))) {
    // The column it is in: boxes starting where it starts, one row's height apart, with no row missing.
    const column = above.filter((t) => Math.abs(t.left - chosen.left) < 0.015)
    const near = column.filter((t) => t !== chosen).map((t) => Math.abs(t.top - chosen.top)).filter((d) => d >= 0.03 && d <= 0.09)
    if (!near.length) continue
    const pitch = Math.min(...near)
    const at = (top: number) => column.filter((t) => Math.abs(t.top - top) < 0.006)
    const rows = [chosen]
    for (const step of [-1, 1]) {
      for (let top = chosen.top + step * pitch; ; top += step * pitch) {
        const found = at(top)
        if (found.length !== 1) break
        rows.push(found[0]!)
      }
    }
    if (rows.length < 3) continue
    if (!rows.every((t) => drawn(before, now, t))) continue
    // The list's rows start at one edge: beside it, inside the pill when the row has it, and further left, the
    // list's own margin. The list is of frosted glass, so the page behind shades each row a little differently.
    const edge = Math.min(...rows.map((t) => t.left))
    const lift = rows.map((t) => shade(now, t, edge - 0.022, edge - 0.008) - shade(now, t, edge - 0.049, edge - 0.044))
    const lit = rows.filter((_, i) => Math.abs(lift[i]!) > 12)
    if (lit.length !== 1 || lit[0] !== chosen || lift.some((l, i) => rows[i] !== chosen && Math.abs(l) > 6)) continue
    // And the pill sets it apart from the others too.
    const others = rows.filter((t) => t !== chosen).map((t) => shade(now, t, edge - 0.022, edge - 0.008)).sort((a, b) => a - b)
    if (Math.abs(shade(now, chosen, edge - 0.022, edge - 0.008) - others[(others.length - 1) >> 1]!) > 12) return true
  }
  return false
}

/** Whether the pixels of a box changed between two pictures: a tenth of them at least. */
function drawn(before: Gray, now: Gray, box: Token): boolean {
  const { width: w, height: h } = now
  let all = 0
  let changed = 0
  for (let y = Math.max(0, Math.floor(box.top * h)); y < Math.min(h, Math.ceil(box.bottom * h)); y++)
    for (let x = Math.max(0, Math.floor(box.left * w)); x < Math.min(w, Math.ceil(box.right * w)); x++) {
      all++
      if (Math.abs(now.data[y * w + x]! - before.data[y * w + x]!) > 24) changed++
    }
  return all > 0 && changed >= all / 10
}

/** The shade of a row from `from` to `to` across the screen, in the middle of its height. */
function shade(gray: Gray, box: Token, from: number, to: number): number {
  const { width: w, height: h, data } = gray
  const values: number[] = []
  const middle = (box.top + box.bottom) / 2
  for (let y = Math.max(0, Math.floor((middle - 0.004) * h)); y <= Math.min(h - 1, Math.ceil((middle + 0.004) * h)); y++)
    for (let x = Math.max(0, Math.floor(from * w)); x <= Math.min(w - 1, Math.ceil(to * w)); x++) values.push(data[y * w + x]!)
  return values.sort((a, b) => a - b)[values.length >> 1] ?? 0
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
