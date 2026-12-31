import { grayFromPng, type Gray } from "./pixels.ts"

/**
 * What the model is sent: a phone screen 540 px wide, a landscape one (a computer, a phone turned) scaled to at most 960
 * x 540; the model was trained and evaluated on such JPEGs, and more only adds upload time. A JPEG of this size and of at
 * most PASSTHROUGH bytes reaches the model as it is (any other is decoded and encoded again on the way). q75 on a phone
 * and q80 on a landscape screen (small toolbar text) found the same element as q85 for 24 of 24 targets on our test
 * screens, 23% smaller.
 */
export const UPLOAD_MAX_WIDTH = 540
const LANDSCAPE_MAX_WIDTH = 960
const PASSTHROUGH = 200_000
/** Keeps one request under the site's 2 MB proxy limit. */
export const UPLOAD_MAX_BASE64 = 1_900_000
const THUMB_W = 90
const THUMB_H = 195

/**
 * One frame: the upload (base64 JPEG and its size, the coordinates answers come back in), the frame's own
 * size (device pixels for taps) and a small gray thumbnail to tell whether the screen changed.
 */
export interface Shot {
  base64: string
  width: number
  height: number
  frameWidth: number
  frameHeight: number
  thumb: Gray
}

/** Decode a PNG or JPEG frame. */
export async function makeShot(frame: Uint8Array): Promise<Shot> {
  const { width: frameWidth, height: frameHeight } = await new Bun.Image(frame).metadata()
  const [width, height] = uploadSize(frameWidth, frameHeight)
  const thumbing = new Bun.Image(frame).resize(THUMB_W, THUMB_H, { fit: "fill" }).png().bytes()
  let base64 = ""
  for (const quality of [frameWidth > frameHeight ? 80 : 75, 70, 60, 50]) {
    base64 = await new Bun.Image(frame).resize(width, height, { fit: "fill" }).jpeg({ quality }).toBase64()
    if (base64.length * 0.75 <= PASSTHROUGH || (quality <= 70 && base64.length <= UPLOAD_MAX_BASE64)) break
  }
  const thumb = grayFromPng(await thumbing)
  return { base64, width, height, frameWidth, frameHeight, thumb }
}

/** The size a frame is sent to the model at: 540 wide for a portrait one, min(1, 540/h, 960/w) of a landscape one. */
export function uploadSize(frameWidth: number, frameHeight: number): [width: number, height: number] {
  const scale = frameWidth > frameHeight ? Math.min(1, UPLOAD_MAX_WIDTH / frameHeight, LANDSCAPE_MAX_WIDTH / frameWidth) : Math.min(1, UPLOAD_MAX_WIDTH / frameWidth)
  return [Math.max(1, Math.round(frameWidth * scale)), Math.max(1, Math.round(frameHeight * scale))]
}

/** The small gray picture a Shot keeps, of a frame alone: for a second look a moment later, without the upload. */
export async function frameThumb(frame: Uint8Array): Promise<Gray> {
  return grayFromPng(await new Bun.Image(frame).resize(THUMB_W, THUMB_H, { fit: "fill" }).png({ compressionLevel: 0 }).bytes())
}

/** Map a point in the upload to device pixels. */
export function toDevice(shot: Shot, x: number, y: number): [number, number] {
  return [Math.round((x * shot.frameWidth) / shot.width), Math.round((y * shot.frameHeight) / shot.height)]
}

/**
 * Whether the screen changed: thumbnail pixels that moved by more than 24 levels, skipping the status bar
 * (top 4%, its clock ticks). Measured on a calculator: one digit typed = 0.3-1.2% of pixels, unchanged =
 * 0.00%; 0.1% is the line.
 */
export function screenChanged(before: Shot, after: Shot): boolean {
  return screenMoved(before, after) > 0.001
}

/**
 * Whether the screen changed other than at its right edge, where a list's scroll bar shows for a moment after a swipe,
 * also one that moved nothing (on our test simulator, a General page swiped at its end: 1.2% changed, all of it the bar).
 */
export function changedBesideBar(before: Shot, after: Shot): boolean {
  const [a, b] = [before.thumb.data, after.thumb.data]
  if (a.length !== b.length || a.length === 0) return true
  const width = before.thumb.width
  const bar = Math.ceil(width * 0.06)
  const start = Math.ceil(before.thumb.height * 0.04) * width
  let count = 0
  let total = 0
  for (let i = start; i < a.length; i++) {
    if (i % width >= width - bar) continue
    total++
    if (Math.abs(a[i]! - b[i]!) > 24) count++
  }
  return count / Math.max(total, 1) > 0.001
}

/** The share of the screen that differs between two shots, as `screenChanged` counts it; 1 when they can't be compared. */
export function screenMoved(before: Shot, after: Shot): number {
  const [a, b] = [before.thumb.data, after.thumb.data]
  if (a.length !== b.length || a.length === 0) return 1
  const start = Math.ceil((a.length / THUMB_W) * 0.04) * THUMB_W
  let count = 0
  for (let i = start; i < a.length; i++) if (Math.abs(a[i]! - b[i]!) > 24) count++
  return count / (a.length - start)
}

/**
 * How much two looks show a different place, for a view that scrolls or a camera that follows: their difference
 * under the best small slide (a shake, a step of a few pixels), over the difference of the later one from itself
 * slid a third of the way across, which is what another place looks like. Near 0: the same place, whatever flickers,
 * flies or shakes on it; toward 1: somewhere else.
 */
export function viewChanged(before: Gray, after: Gray): number {
  const [a, b, w, h] = [before.data, after.data, before.width, before.height]
  if (a.length !== b.length || !a.length) return 1
  const [top, mx, my] = [Math.ceil(h * 0.04), Math.round(w * 0.09), Math.round(h * 0.09)]
  let best = Infinity
  // Every third pixel each way: a ninth of the work, the same answer on pictures this small.
  for (let sy = -my; sy <= my; sy++) for (let sx = -mx; sx <= mx; sx++) {
    let [sum, count] = [0, 0]
    for (let y = Math.max(top, top + sy); y < Math.min(h, h + sy); y += 3) for (let x = Math.max(0, sx); x < Math.min(w, w + sx); x += 3) {
      sum += Math.abs(a[y * w + x]! - b[(y - sy) * w + x - sx]!)
      count++
    }
    best = Math.min(best, sum / Math.max(1, count))
  }
  let [self, count] = [0, 0]
  const [ox, oy] = [Math.round(w / 3), Math.round(h / 3)]
  for (let y = top; y < h; y += 3) for (let x = 0; x < w; x += 3) {
    self += Math.abs(b[y * w + x]! - b[(top + ((y - top + oy) % (h - top))) * w + ((x + ox) % w)]!)
    count++
  }
  return self > 0 ? best / (self / count) : 0
}

/**
 * Whether two frames differ only by distributed in-place micro-jiggle (e.g. Home Screen edit mode where icons wobble
 * ±1-2 px inside their cells while macro layout stands still): fine pixel edges change across >= 4 cells on >= 2 rows,
 * yet every macro cell conserves its mean luminance (no slide, scroll, modal or page transition).
 */
export function isMacroJiggle(before: Gray, after: Gray): boolean {
  const [a, b] = [before.data, after.data]
  const [w, h] = [before.width, before.height]
  if (w !== after.width || h !== after.height || a.length !== b.length || w < 18 || h < 26) return false
  const top = Math.ceil(h * 0.05)
  const cols = 9
  const rows = 13
  let totalFine = 0
  let totalArea = 0
  let totalMeanDiff = 0
  let jigglingCells = 0
  let rowMask = 0
  for (let cy = 0; cy < rows; cy++) {
    const y0 = top + Math.floor((cy * (h - top)) / rows)
    const y1 = Math.max(y0 + 1, top + Math.floor(((cy + 1) * (h - top)) / rows))
    for (let cx = 0; cx < cols; cx++) {
      const x0 = Math.floor((cx * w) / cols)
      const x1 = Math.max(x0 + 1, Math.floor(((cx + 1) * w) / cols))
      let sumA = 0
      let sumB = 0
      let fine = 0
      const area = (x1 - x0) * (y1 - y0)
      for (let y = y0; y < y1; y++) {
        const off = y * w
        for (let x = x0; x < x1; x++) {
          const va = a[off + x]!
          const vb = b[off + x]!
          sumA += va
          sumB += vb
          if (Math.abs(va - vb) > 12) fine++
        }
      }
      const meanDiff = Math.abs(sumA - sumB) / area
      if (meanDiff > 9.0) return false
      totalMeanDiff += meanDiff
      totalFine += fine
      totalArea += area
      if (fine >= 2) {
        jigglingCells++
        rowMask |= 1 << cy
      }
    }
  }
  const fineShare = totalFine / Math.max(1, totalArea)
  if (fineShare <= 0.001 || fineShare > 0.22) return false
  if (totalMeanDiff / (cols * rows) > 2.5 || jigglingCells < 4) return false
  let distinctRows = 0
  for (let m = rowMask; m > 0; m &= m - 1) distinctRows++
  return distinctRows >= 2
}

/**
 * Whether something plays on the screen (a video, an animation): at least half a percent of it changed between two
 * looks a moment apart, with nothing done (a text cursor blinking is less; in-place icon jiggle is macro-still).
 */
export function playing(before: Gray, after: Gray): boolean {
  const [a, b] = [before.data, after.data]
  if (a.length !== b.length || a.length === 0) return false
  if (isMacroJiggle(before, after)) return false
  const start = Math.ceil((a.length / before.width) * 0.04) * before.width
  let count = 0
  for (let i = start; i < a.length; i++) if (Math.abs(a[i]! - b[i]!) > 12) count++
  return count >= 0.005 * (a.length - start)
}

/**
 * A difference hash of a gray picture, or of its top 45% (`top45`), below the status bar: 8 rows of 9 cells, each
 * bit whether a cell is brighter than the one right of it. Two pictures of the same screen differ in few bits.
 */
export function dhash(gray: Gray, roi: "full" | "top45" = "full"): bigint {
  const top = Math.ceil(gray.height * 0.04)
  const bottom = roi === "top45" ? Math.max(top + 8, Math.floor(gray.height * 0.45)) : gray.height
  const cell = (cx: number, cy: number) => {
    const [x0, x1] = [Math.floor((cx * gray.width) / 9), Math.max(Math.floor((cx * gray.width) / 9) + 1, Math.floor(((cx + 1) * gray.width) / 9))]
    const [y0, y1] = [top + Math.floor((cy * (bottom - top)) / 8), Math.max(top + Math.floor((cy * (bottom - top)) / 8) + 1, top + Math.floor(((cy + 1) * (bottom - top)) / 8))]
    let sum = 0
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += gray.data[y * gray.width + x] ?? 0
    return sum / ((x1 - x0) * (y1 - y0))
  }
  let hash = 0n
  for (let y = 0; y < 8; y++) {
    const row = Array.from({ length: 9 }, (_, x) => cell(x, y))
    for (let x = 0; x < 8; x++) hash = (hash << 1n) | (row[x]! > row[x + 1]! ? 1n : 0n)
  }
  return hash
}

/** How many bits two hashes differ in. */
export function hamming(a: bigint, b: bigint): number {
  let x = a ^ b
  let n = 0
  while (x) {
    n += Number(x & 1n)
    x >>= 1n
  }
  return n
}
