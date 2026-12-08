import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { coded } from "../stats.ts"
import { InputError } from "./iphone/hid.ts"
import { hasNative, iphoneHost, nativePath } from "./iphone/host.ts"

/**
 * The screen for whoever looks at it and decides themselves (a coding agent, a person at the command line),
 * instead of a model here. They are given one picture and answer in that picture's pixels.
 */

/** Models that read pictures take about this many pixels on the long side before they shrink the picture themselves. */
export const VIEW_MAX = 1560

/** The size of the picture shown for a frame of this size: the frame's own, or shrunk to VIEW_MAX on its long side. */
export function viewSize(frameWidth: number, frameHeight: number): [width: number, height: number] {
  const long = Math.max(frameWidth, frameHeight)
  if (long <= VIEW_MAX) return [frameWidth, frameHeight]
  return [Math.max(1, Math.round((frameWidth * VIEW_MAX) / long)), Math.max(1, Math.round((frameHeight * VIEW_MAX) / long))]
}

/** A place on the picture shown, as the place on the frame it was made from (what a Device taps). */
export function toFrame(x: number, y: number, frameWidth: number, frameHeight: number): [x: number, y: number] {
  const [width, height] = viewSize(frameWidth, frameHeight)
  if (!(x >= 0 && x < width && y >= 0 && y < height)) throw new OutsideError(x, y, width, height)
  return [Math.min(frameWidth - 1, Math.round((x * frameWidth) / width)), Math.min(frameHeight - 1, Math.round((y * frameHeight) / height))]
}

/** A place that is not on the picture. */
export class OutsideError extends InputError {
  constructor(x: number, y: number, width: number, height: number) {
    super(`${x},${y} is not on the screen: the picture is ${width} x ${height} (see \`manina screen\`)`)
  }
}

export interface View {
  /** A JPEG. */
  picture: Uint8Array
  width: number
  height: number
  frameWidth: number
  frameHeight: number
}

/** The picture shown for a frame. */
export async function makeView(frame: Uint8Array): Promise<View> {
  const { width: frameWidth, height: frameHeight } = await new Bun.Image(frame).metadata()
  const [width, height] = viewSize(frameWidth, frameHeight)
  const picture = await new Bun.Image(frame).resize(width, height, { fit: "fill" }).jpeg({ quality: 85 }).bytes()
  return { picture, width, height, frameWidth, frameHeight }
}

/** A piece of text on the picture: its middle (where to tap it) and its box, in the picture's pixels. */
export interface Seen {
  text: string
  x: number
  y: number
  left: number
  top: number
  right: number
  bottom: number
}

/** This computer has nothing that reads text off a picture: a Mac without its helper, or another computer. */
export class NoReaderError extends InputError {
  constructor(mac: boolean) {
    super("this computer cannot read the text on a picture (it needs the helper: ./native/build.sh, or a release for macOS or Windows); look at the picture instead")
    coded(this, mac ? "helper_missing" : "unsupported", "iphone.ocr")
  }
}

/** A piece of text read off a picture, with its box in 0..1 of the picture from the top left. */
export interface Token {
  text: string
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * The text on a picture, read by `program`'s `ocr` (the helper: the computer's own text recognition). It runs
 * beside everything else instead of holding it up, and is stopped after `timeout` ms or when `signal` aborts.
 */
export async function ocr(program: string, picture: Uint8Array, { signal, timeout = 30_000 }: { signal?: AbortSignal; timeout?: number } = {}): Promise<Token[]> {
  signal?.throwIfAborted()
  const dir = mkdtempSync(join(tmpdir(), "manina-ocr-"))
  const path = join(dir, "screen.jpg")
  try {
    writeFileSync(path, picture, { mode: 0o600 })
    const limit = AbortSignal.timeout(timeout)
    const proc = Bun.spawn([program, "ocr", path], { stdout: "pipe", stderr: "pipe", signal: signal ? AbortSignal.any([signal, limit]) : limit })
    const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    signal?.throwIfAborted()
    if (code !== 0 && limit.aborted) throw coded(new Error(`reading the screen took more than ${timeout / 1000} s`), "ocr_failed", "iphone.ocr")
    if (code !== 0) throw coded(new Error("reading the screen failed: " + stderr.trim()), "ocr_failed", "iphone.ocr")
    return JSON.parse(stdout) as Token[]
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * The text on a view, top to bottom, in the view's pixels: read off the picture by this computer's helper, or, where
 * there is none, as a phone that can list its own text (Android) says.
 */
export async function readView(view: View, signal?: AbortSignal, phone?: { texts?(signal?: AbortSignal): Promise<Token[]> }): Promise<Seen[]> {
  signal?.throwIfAborted()
  const host = iphoneHost()
  const reader = host && hasNative(host.helper)
  if (!reader && !phone?.texts) throw new NoReaderError(host !== undefined)
  const px = (part: number, size: number) => Math.round(part * size)
  return (reader ? await ocr(nativePath(host.helper), view.picture, { signal }) : await phone!.texts!(signal))
    .map((t) => ({
      text: t.text,
      x: px((t.left + t.right) / 2, view.width),
      y: px((t.top + t.bottom) / 2, view.height),
      left: px(t.left, view.width),
      top: px(t.top, view.height),
      right: px(t.right, view.width),
      bottom: px(t.bottom, view.height),
    }))
    .sort((a, b) => a.top - b.top || a.left - b.left)
}
