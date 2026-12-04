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
    super("this computer cannot read the text on a picture (it needs the Mac helper: ./native/build.sh, or a release for macOS); look at the picture instead")
    coded(this, mac ? "helper_missing" : "unsupported", "iphone.ocr")
  }
}

/** The text on a view, top to bottom, read by the computer's own text recognition (the helper's `ocr`). */
export async function readView(view: View, signal?: AbortSignal): Promise<Seen[]> {
  signal?.throwIfAborted()
  const host = iphoneHost()
  if (!host || !hasNative(host.helper)) throw new NoReaderError(host !== undefined)
  const dir = mkdtempSync(join(tmpdir(), "manina-view-"))
  const path = join(dir, "screen.jpg")
  try {
    writeFileSync(path, view.picture, { mode: 0o600 })
    const proc = Bun.spawn([nativePath(host.helper), "ocr", path], { stdout: "pipe", stderr: "pipe", timeout: 30_000, signal })
    const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    if (code !== 0) throw coded(new Error("reading the screen failed: " + stderr.trim()), "ocr_failed", "iphone.ocr")
    const tokens = JSON.parse(stdout) as { text: string; left: number; top: number; right: number; bottom: number }[]
    const px = (part: number, size: number) => Math.round(part * size)
    return tokens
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
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
