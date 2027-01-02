import { ocr, textReader, type Token } from "./device/view.ts"
import { grayFromPng, pngOfRows } from "./pixels.ts"
import type { Shot } from "./shot.ts"

const clean = (s: string) => s.trim().replace(/^["'\u201c\u300c]|["'\u201d\u300d]$/g, "")
const label = (s: string) => clean(s).toLowerCase().replace(/[\s&]+/g, "")
// Windows' text reader gives a capital U as "IJ" at times (Software Update: "Software IJ pdate"); both sides read the same.
const ocrLabel = (s: string) => label(s.replace(/\bAirPIay\b/g, "AirPlay").replace(/(?<=[a-z])I(?=[a-z]|$)/g, "l")).replace(/ij/g, "u")
const mid = (word: Token) => (word.top + word.bottom) / 2

/** OCR can return either a line or individual words. Never join text from neighboring rows. */
function matches(words: Token[], target: string, normalize: (s: string) => string): Token[] {
  const wanted = normalize(target)
  if (!wanted) return []
  const found: Token[] = []
  const sorted = [...words].sort((a, b) => a.left - b.left)
  for (const first of sorted) {
    let span = first
    if (normalize(span.text) === wanted) found.push(span)
    for (const next of sorted) {
      if (!wanted.startsWith(normalize(span.text))) break
      if (next.left < span.right - 0.005 || Math.abs(mid(next) - mid(first)) > 0.009) continue
      if (next.left - span.right > 0.05) break
      span = { ...span, right: next.right, text: span.text + " " + next.text }
      if (normalize(span.text) === wanted) found.push(span)
    }
  }
  return found
}

/** A centered title or the first large heading, never a back link or a row below another title. */
export function hasTitle(words: Token[], title: string): boolean {
  if (label(title) === "airplayhandoff" && hasTitle(words, "AirPlay & Continuity") &&
      matches(words.filter(w => mid(w) > 0.15), "Handoff", ocrLabel).length) return true
  // Settings can label the row "Keyboard" and the page "Keyboards". Require a control
  // unique to the settings page so a plural list or a link in its parent cannot count.
  if (label(title) === "keyboard" && hasTitle(words, "Keyboards") &&
      matches(words.filter(w => mid(w) > 0.15), "Text Replacement", ocrLabel).length) return true
  const header = words.filter(w => mid(w) >= 0.05 && mid(w) < 0.32)
  // OCR can substitute a capital I after a lowercase letter for a lowercase l.
  const headings = matches(header, title, ocrLabel)
  // Some readers omit a thin final l. Only accept the isolated large heading, never a list row.
  if (title.length >= 6 && title.endsWith("l")) {
    headings.push(...matches(header, title.slice(0, -1), label).filter(t => t.left < 0.13 && t.top > 0.2))
  }
  return headings.some(t => {
    const centered = Math.abs((t.left + t.right) / 2 - 0.5) < 0.1
    // An isolated navigation arrow may be the only thing above a large heading.
    if (header.some(w => mid(w) < t.top && w.right > 0.16 && /\p{L}/u.test(w.text))) return false
    if (mid(t) < 0.15 && centered) return true
    if (t.left > 0.16 || t.bottom - t.top < 0.016) return false
    return !header.some(w => Math.abs(mid(w) - mid(t)) < 0.01 && w.left > t.right && w.left < 0.7)
  })
}

/**
 * Whether a title written in Latin letters cannot be looked for on this screen: the screen is in another script (a
 * Chinese phone), so its page names never spell the English ones in a goal. Such a title proves nothing either way.
 */
export function otherScript(words: Token[], title: string): boolean {
  if (!/[A-Za-z]/.test(title) || /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(title)) return false
  const han = words.filter(w => /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(w.text)).length
  const latin = words.filter(w => /[A-Za-z]{3,}/.test(w.text)).length
  return han > 0 && han > latin
}

/** A loading indicator beside Time Zone is not evidence of a city, even if the title is right. */
export function emptyTimeZone(words: Token[]): boolean {
  if (!hasTitle(words, "Date & Time") && !hasTitle(words, "\u65e5\u671f\u4e0e\u65f6\u95f4")) return false
  const rows = [...matches(words, "Time Zone", label), ...matches(words, "\u65f6\u533a", label)]
  return rows.some(row => row.left < 0.3 && !words.some(w =>
    w.left > row.right && Math.abs(mid(w) - mid(row)) < 0.012 && /\p{L}{2}/u.test(w.text)))
}

/**
 * Whether the screen is the iPhone's Settings app, read from its text only: its root list (two of its rows, a centered
 * title), or a page of it (the parent's name as the back link at the top left, with a title). Not the Home Screen,
 * where "Settings" is an icon label far from the top, and not Spotlight. Unsure is false.
 */
export function inSettings(words: Token[]): boolean {
  const top = words.filter(w => mid(w) < 0.14)
  const name = (w: Token) => /^(?:settings|\u8bbe\u7f6e)$/i.test(clean(w.text))
  const title = top.some(w => name(w) && Math.abs((w.left + w.right) / 2 - 0.5) < 0.12)
  const rows = ["General", "Control Center", "Display & Brightness", "Accessibility", "Privacy & Security", "\u901a\u7528", "\u63a7\u5236\u4e2d\u5fc3", "\u8f85\u52a9\u529f\u80fd"]
    .filter(row => matches(words.filter(w => mid(w) > 0.14 && w.left < 0.45), row, label).length > 0).length
  if (title && rows >= 2) return true
  const back = top.some(w => name(w) && w.left < 0.25 && (w.left + w.right) / 2 < 0.3)
  const heading = top.some(w => !name(w) && Math.abs((w.left + w.right) / 2 - 0.5) < 0.12 && /\p{L}{3}/u.test(w.text))
  return back && heading
}

/** Only explicit destinations. A label in a parent list does not establish a visit. */
export function destination(goal: string): string | undefined {
  const hop = /\s*,?\s+(?:and )?then\s+(?:(?:open|go to|tap)\s+)?(?!(?:stop|finish|end|leave|stay|wait|keep|read|tell|report|say|answer|return|go back)\b)([^.,\n]+)/iy
  const path = /\b(?:open|go to)\s+[^.\n]+?\s*(?:,?\s+(?:and )?then\s+|\s+>\s+)(?:(?:open|go to|tap)\s+)?(?!(?:stop|finish|end|leave|stay|wait|keep|read|tell|report|say|answer|return|go back)\b)([^.,\n]+)/i.exec(goal)
  // "Open Settings, then Accessibility, then Touch" ends on its last hop.
  let last = path?.[1]
  if (path) for (hop.lastIndex = path.index + path[0].length, last = path[1]; ;) {
    const next = hop.exec(goal)
    if (!next) break
    last = next[1]
  }
  const page = /\b(?:show|open|go to)\s+(?:the )?([^.,\n]+?)\s+page\b/i.exec(goal)
  const child = /(?:\u6253\u5f00|\u8fdb\u5165).+?(?:(?:\u7136\u540e|\u518d)\s*(?:\u6253\u5f00|\u8fdb\u5165|\u70b9\u51fb)|>\s*(?:(?:\u6253\u5f00|\u8fdb\u5165|\u70b9\u51fb)\s*)?)([^\u3002\uff0c,\n]+)/.exec(goal)
  // A chain "Settings > General > About" ends on its last place.
  const title = (last ?? page?.[1] ?? child?.[1])?.split(/\s*>\s*/).pop()
  if (!title) return
  const name = clean(title.replace(/^the /i, "").replace(/^.*\b(?:on|in) the /i, "")
    .replace(/ (?:and (?:stay|stop|leave)|without |page\b).*$/i, "")
    .replace(/ in Settings$/i, ""))
  if (!name || /\b(?:type|write|enter|enable|disable|toggle|turn|set|save|send|search|change|select|press|swipe|scroll|check|then)\b/i.test(name)) return
  if (/\b(?:button|menu item|back|it|them|there|wait|return|to see|to find|to show|to choose|to open)\b|\u8f93\u5165|\u6253\u5f00.*\u5f00\u5173/i.test(name)) return
  return name
}

/** Visits survive a rewritten plan. A new goal starts a new checklist. */
export class PageVisits {
  readonly pages: string[]
  private seen = new Set<string>()

  constructor(goal: string) {
    const tour = /\b(?:check|visit|review)\s+([^.;\n]+?)(?:,?\s+then (?:finish|end|stop) (?:on|at) (?:the )?([^.,\n]+?)(?: settings)?(?: page)?)?(?:[.]|$)/i.exec(goal)
    const list = tour?.[1]?.split(/,\s*(?:and )?|\s+and\s+/i).map(clean).filter(Boolean) ?? []
    const namedPages = /\b(?:pages?|tabs?|screens?|settings|visit)\b/i.test(goal) || !!tour?.[2]
    const commands = list.some(name => /^(?:tell|report|let|show|compare|say|verify|note|write|read)\b/i.test(name))
    this.pages = namedPages && list.length >= 2 && !commands ? list : []
    if (this.pages.length && tour?.[2]) this.pages.push(clean(tour[2]))
  }

  observe(words: Token[]): void {
    for (const page of this.pages) if (hasTitle(words, page)) this.seen.add(page)
  }

  get remaining(): string[] {
    return this.pages.filter(page => !this.seen.has(page))
  }

  /** A return to the parent is intentional. A tap on a completed sibling is not. */
  repeatsRow(words: Token[], target: string, y: number): boolean {
    if (!this.remaining.includes(target) || y < 0.15) return false
    return [...this.seen].some(page => !!rowAt(words, page, y))
  }

  history(previous: string): string {
    if (!this.seen.size) return previous
    const left = this.remaining
    const note = "Visited " + [...this.seen].join(", ") + (left.length ? ". Still to visit " + left.join(", ") + ". Scroll to find a missing row instead of reopening a visited page." : ".")
    return [previous, note].filter(Boolean).join("\n")
  }

  /** In a tour with explicit returns, each return needs its own observation of the parent. */
  route(lines: string[]): string[] | undefined {
    if (!this.pages.length) return
    const names = lines.map(line => clean(/^(?:tap|open|go back to|return to|back to)\s+(?:the )?(.+?)\.?$/i.exec(line)?.[1] ?? ""))
    if (names.length && names.every(Boolean) && this.remaining.every(page => names.some(name => label(name) === label(page)))) return names
  }
}

/** A query in the result area, not just on the keyboard or in the bottom search bar. */
export function searchArrived(goal: string, text: string, words: Token[]): boolean {
  if (!/\bsearch for\b/i.test(goal) || !/\b(?:results visible|show (?:the )?results|stop (?:at|on) (?:the )?results)\b/i.test(goal)) return false
  return !!text.trim() && goal.includes(text) && words.some(w => mid(w) > 0.1 && mid(w) < 0.5 && w.text.toLowerCase().includes(text.toLowerCase()))
}

export type Field = { left: number; top: number; right: number; bottom: number }

/** Require ink near black on a light field or near white on a dark field. Gray hints are not input. */
export async function fieldContains(shot: Shot, words: Token[], field: Field, text: string): Promise<boolean> {
  const inside = words.filter(w => w.left >= Math.max(0, field.left) && w.right <= Math.min(1, field.right) &&
    w.top >= 0 && w.bottom <= 1 && mid(w) >= field.top && mid(w) <= field.bottom)
  const candidates = matches(inside, text, s => s.trim())
  // A stray punctuation mark beside an existing word is no reason to append the word again.
  if (/^[\p{L}\p{N}]+$/u.test(text)) {
    candidates.push(...inside.filter(w => w.text !== text && w.text.split(/[^\p{L}\p{N}]+/u).includes(text)))
  }
  if (!candidates.length) return false
  const png = await new Bun.Image(Buffer.from(shot.base64, "base64")).png({ compressionLevel: 0 }).bytes()
  const { width, height, data } = grayFromPng(png)
  return candidates.some(t => {
    let dark = 0, light = 0, count = 0
    for (let y = Math.ceil(t.top * height); y < t.bottom * height; y++) {
      for (let x = Math.ceil(t.left * width); x < t.right * width; x++) {
        const gray = data[y * width + x]!
        if (gray < 85) dark++
        if (gray > 185) light++
        count++
      }
    }
    return count > 0 && Math.min(dark, light) > count * 0.045
  })
}

/** Anchor a tap to the original row. A highlight may change the background while the label stays put. */
export function rowAt(words: Token[], target: string, y: number): Token | undefined {
  const row = words.filter(w => Math.abs(mid(w) - y) < 0.024)
  const candidates = matches(row, target, ocrLabel)
  return candidates.length === 1 ? candidates[0] : undefined
}

/** Read only the narrow strip under the pointer on the frame that confirmed the aim. */
export async function rowUnchanged(frame: Uint8Array, row: Token, signal?: AbortSignal, read?: () => Promise<Token[]>): Promise<boolean> {
  let words: Token[]
  if (read) words = await read()
  else {
    const reader = textReader()
    if (!reader) return false
    const image = new Bun.Image(frame)
    const { width, height } = await image.metadata()
    if (width > 540) image.resize(540, Math.round(height * 540 / width), { fit: "fill" })
    const gray = grayFromPng(await image.png({ compressionLevel: 0 }).bytes())
    const readStrip = async (half: number) => {
      const start = Math.max(0, Math.floor((mid(row) - half) * gray.height))
      const end = Math.min(gray.height, Math.ceil((mid(row) + half) * gray.height))
      const strip = await ocr(reader, pngOfRows(gray, start, end), { signal, timeout: 1000 })
      const scale = (y: number) => (start + y * (end - start)) / gray.height
      return strip.map(w => ({ ...w, top: scale(w.top), bottom: scale(w.bottom) }))
    }
    words = await readStrip(0.036)
    // Windows can read nothing in a tight crop of a visible label. Give the reader more context
    // on the same frame, keeping the original label and position checks.
    if (!words.length && process.platform === "win32") words = await readStrip(0.06)
  }
  return sameRow(words, row)
}

/**
 * The row is read again where it was: its label, in the same row band as `rowAt`, starting where it did. The strip is
 * read on its own, so its boxes sit a little off the whole screen's: a label standing still on our test iPhone 15 was
 * read 0.014 lower and in two pieces ("Tou" "ch"), and a tighter bound refused every tap on it. A row scrolled away is
 * another label in the band, or none.
 */
export function sameRow(words: Token[], row: Token): boolean {
  const now = rowAt(words, row.text, mid(row))
  return !!now && Math.abs(now.left - row.left) < 0.06
}
