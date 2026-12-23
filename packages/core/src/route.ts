// The taps that follow one another in an app the same way every time (a tab, then a button on it), remembered from runs that
// ended done, so that the next run makes them without asking the model at each: about a second a tap, and no call.
//
// Nothing is tapped blind. A tap is remembered as "in this app, right after that step, this step was here", with the
// strip of the screen it was made on, and made again only where the same step follows the same step and that strip
// looks the same now. Anything else (a badge beside it, another page, a new version of the app) asks the model, as
// without this. A tap that does nothing, or a run that does not end done, forgets the ones it used.

import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { deflateSync, inflateSync } from "node:zlib"
import { writePrivate } from "./paths.ts"
import { grayFromPng } from "./pixels.ts"
import type { Shot } from "./shot.ts"

/** The strip kept: the whole width at WIDTH px, and ROWS px of height around the tap (about 6% of a phone's screen). */
const WIDTH = 270
const ROWS = 32
/** The strip is compared by squares this wide, so that a small thing changed is not lost in the whole. */
const SQUARES = 10
/** A pixel this many levels off is another one, and a square with this share of them has changed. */
const LEVELS = 40
const CHANGED = 0.2
/** Of what is around the tap, the share that must stand out from its background: a blank strip looks like any other. */
const DETAIL = 0.02
/** Taps kept, the ones used longest ago dropped first (about 2 KB each). */
const KEPT = 300

interface Entry {
  x: number
  y: number
  /** The strip's pixels, deflated, in base64. */
  strip: string
  used: number
}

/** A tap made in a run, to be remembered when the run ends done: a point on the upload, as the model gives it. */
export interface Tapped {
  key: string
  shot: Shot
  x: number
  y: number
}

/** What a tap is remembered by: the phone's kind and screen, the app, the step before and the step. Hashed: no words are kept. */
export function routeKey(phone: string, shot: Shot, app: string, before: string, line: string): string {
  return createHash("sha256").update(JSON.stringify([phone, shot.frameWidth, shot.frameHeight, routeWords(app), routeWords(before), routeWords(line)])).digest("hex").slice(0, 24)
}

/** A step's words without its number and how it is written. */
export const routeWords = (line: string): string =>
  line.normalize("NFKC").replace(/^\s*\d+[.)、]\s*/, "").replace(/["'“”‘’「」.。]/g, "").replace(/\s+/g, " ").trim().toLowerCase()

export class Routes {
  private entries?: Record<string, Entry>

  constructor(private file: string, private now: () => number = Date.now) {}

  private all(): Record<string, Entry> {
    if (this.entries) return this.entries
    try {
      const kept = JSON.parse(readFileSync(this.file, "utf8")) as { version?: unknown; taps?: Record<string, Entry> }
      this.entries = kept.version === 1 && kept.taps ? kept.taps : {}
    } catch {
      this.entries = {}
    }
    return this.entries
  }

  /** Where the tap remembered as `key` goes on this screen, when its strip looks as it did; else nothing. */
  async find(key: string, shot: Shot): Promise<{ x: number; y: number } | undefined> {
    const entry = this.all()[key]
    if (!entry) return undefined
    try {
      const was = inflateSync(Buffer.from(entry.strip, "base64"))
      if (!sameStrip(was, stripOf(await gray(shot), entry.y / shot.height))) return undefined
      entry.used = this.now()
      return { x: entry.x, y: entry.y }
    } catch {
      return undefined
    }
  }

  /** Remember the taps of a run that ended done. */
  async keep(taps: Tapped[]): Promise<void> {
    if (!taps.length) return
    const all = this.all()
    for (const { key, shot, x, y } of taps) {
      const strip = stripOf(await gray(shot), y / shot.height)
      if (detail(strip, x / shot.width) < DETAIL) continue
      all[key] = { x: Math.round(x), y: Math.round(y), strip: deflateSync(strip).toString("base64"), used: this.now() }
    }
    this.write(Object.fromEntries(Object.entries(all).sort((a, b) => b[1].used - a[1].used).slice(0, KEPT)))
  }

  forget(keys: string[]): void {
    const all = this.all()
    const gone = keys.filter((key) => key in all)
    if (!gone.length) return
    for (const key of gone) delete all[key]
    this.write(all)
  }

  private write(entries: Record<string, Entry>): void {
    this.entries = entries
    // What cannot be written is asked of the model again next time: no run fails over it.
    try {
      writePrivate(this.file, JSON.stringify({ version: 1, taps: entries }))
    } catch {}
  }
}

/** The upload at WIDTH px, in gray. */
async function gray(shot: Shot) {
  const height = Math.round((shot.height * WIDTH) / shot.width)
  return grayFromPng(await new Bun.Image(Buffer.from(shot.base64, "base64")).resize(WIDTH, height, { fit: "fill" }).png({ compressionLevel: 0 }).bytes())
}

/** ROWS rows around `y` (a share of the height), moved to stay on the screen. */
function stripOf(picture: { width: number; height: number; data: Uint8Array }, y: number): Uint8Array {
  const top = Math.max(0, Math.min(picture.height - ROWS, Math.round(y * picture.height) - ROWS / 2))
  return picture.data.subarray(top * picture.width, (top + ROWS) * picture.width)
}

const squareOf = (x: number) => Math.min(SQUARES - 1, Math.floor((x % WIDTH) / (WIDTH / SQUARES)))

/** Whether every square of the strip looks as it did. */
function sameStrip(was: Uint8Array, now: Uint8Array): boolean {
  if (was.length !== now.length) return false
  const off = new Array<number>(SQUARES).fill(0)
  for (let i = 0; i < now.length; i++) if (Math.abs(was[i]! - now[i]!) > LEVELS) off[squareOf(i)]!++
  return off.every((count) => count <= (CHANGED * now.length) / SQUARES)
}

/** The share of the pixels around the tap (its square and the ones beside it) that stand out from the most of them. */
function detail(strip: Uint8Array, x: number): number {
  const at = Math.floor(x * SQUARES)
  const near = strip.filter((_, i) => Math.abs(squareOf(i) - at) <= 1)
  const middle = [...near].sort((a, b) => a - b)[near.length >> 1]!
  return near.filter((level) => Math.abs(level - middle) > LEVELS).length / near.length
}
