// A slide to a value (a progress bar to 1:17, a slider to 37%), read back after it is let go: the value the screen
// shows then, which of its numbers the slide moved, and how far the knob is to go once more when it stopped short.

import type { Token } from "./device/view.ts"

/** What a slide is to reach: a time in seconds (m:ss or h:mm:ss) or a percent. */
export interface SlideTarget {
  kind: "time" | "percent"
  value: number
}

/** A number of the target's kind read on the screen, at the middle of its piece of text (0..1 of the screen). */
export interface Reading {
  value: number
  x: number
  y: number
}

const TIME = /(?<![\d:])(?:(\d{1,2}):)?(\d{1,2}):([0-5]\d)(?![\d:])/g
const PERCENT = /(?<![\d.])(\d{1,3}(?:\.\d+)?)\s*%/g

const seconds = (m: RegExpExecArray) => (m[1] ? Number(m[1]) * 3600 : 0) + Number(m[2]) * 60 + Number(m[3])

/** The value the first of `texts` that names one asks for ("Drag the progress bar to 1:17", "Set it to 37%"). */
export function slideTarget(...texts: string[]): SlideTarget | undefined {
  for (const text of texts) {
    const time = [...text.matchAll(TIME)].pop()
    if (time) return { kind: "time", value: seconds(time) }
    const percent = [...text.matchAll(PERCENT)].pop()
    if (percent && Number(percent[1]) <= 100) return { kind: "percent", value: Number(percent[1]) }
  }
  return undefined
}

/** Every number of `kind` on the screen ("0:12 / 1:33" is two). */
export function readings(tokens: Token[], kind: SlideTarget["kind"]): Reading[] {
  const out: Reading[] = []
  for (const t of tokens) {
    const [x, y] = [(t.left + t.right) / 2, (t.top + t.bottom) / 2]
    for (const m of t.text.matchAll(kind === "time" ? TIME : PERCENT)) out.push({ value: kind === "time" ? seconds(m) : Number(m[1]), x, y })
  }
  return out
}

/** Two readings this near (share of the screen) are taken for the same number shown before and after. */
const SAME_PLACE = 0.06

/**
 * The number the slide moved: one read at about the same place before and after it, with another value (a video's
 * length beside it stays as it was). Of several, the one now nearest the target. None when nothing moved.
 */
export function moved(before: Reading[], after: Reading[], target: SlideTarget): { from: number; to: number } | undefined {
  let best: { from: number; to: number } | undefined
  for (const a of after) {
    const b = before.find((b) => Math.hypot(b.x - a.x, b.y - a.y) < SAME_PLACE)
    if (!b || b.value === a.value) continue
    if (!best || Math.abs(a.value - target.value) < Math.abs(best.to - target.value)) best = { from: b.value, to: a.value }
  }
  return best
}

/**
 * The move that brings a knob from `now` to the target, from how far the last move went: that one was `travel`
 * (pixels, x and y) and moved the value from `was` to `now`. The pointer goes short on a long move by the same share
 * each time, so a move measured in it is right in it too.
 */
export function correction(travel: { x: number; y: number }, was: number, now: number, target: number): { x: number; y: number } | undefined {
  if (now === was) return undefined
  const share = (target - now) / (now - was)
  // More than the whole first move again, or back past where it started: the reading is not of this knob.
  if (!(share > -1 && share <= 1)) return undefined
  return { x: travel.x * share, y: travel.y * share }
}
