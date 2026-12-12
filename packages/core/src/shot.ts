import { grayFromPng, type Gray } from "./pixels.ts"

/** The model is evaluated on 540-wide JPEGs; more only adds upload time. */
export const UPLOAD_MAX_WIDTH = 540
/** Keeps one request under the site's 2 MB proxy limit. */
const UPLOAD_MAX_BASE64 = 1_900_000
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
  let [width, height] = [frameWidth, frameHeight]
  if (width > UPLOAD_MAX_WIDTH) {
    height = Math.max(1, Math.round((height * UPLOAD_MAX_WIDTH) / width))
    width = UPLOAD_MAX_WIDTH
  }
  let base64 = ""
  for (const quality of [85, 75, 65, 55]) {
    base64 = await new Bun.Image(frame).resize(width, height, { fit: "fill" }).jpeg({ quality }).toBase64()
    if (base64.length <= UPLOAD_MAX_BASE64) break
  }
  const thumb = grayFromPng(await new Bun.Image(frame).resize(THUMB_W, THUMB_H, { fit: "fill" }).png().bytes())
  return { base64, width, height, frameWidth, frameHeight, thumb }
}

/** The small gray picture a Shot keeps, of a frame alone: for a second look a moment later, without the upload. */
export async function frameThumb(frame: Uint8Array): Promise<Gray> {
  return grayFromPng(await new Bun.Image(frame).resize(THUMB_W, THUMB_H, { fit: "fill" }).png().bytes())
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
 * Whether something plays on the screen (a video, an animation): at least half a percent of it changed between two
 * looks a moment apart, with nothing done (a text cursor blinking is less).
 */
export function playing(before: Gray, after: Gray): boolean {
  const [a, b] = [before.data, after.data]
  if (a.length !== b.length || a.length === 0) return false
  const start = Math.ceil((a.length / before.width) * 0.04) * before.width
  let count = 0
  for (let i = start; i < a.length; i++) if (Math.abs(a[i]! - b[i]!) > 12) count++
  return count >= 0.005 * (a.length - start)
}
