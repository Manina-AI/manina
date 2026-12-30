import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Subprocess } from "bun"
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

/** A text reader's failure: the picture was taken, only its text could not be read (not a mirroring problem). */
const READ_FAILED = "the screen's picture was taken, but reading the text on it failed: "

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
    if ((process.platform === "win32" || process.platform === "darwin") && !oneShot.has(program)) {
      const words = await served(program, path, signal, timeout)
      if (words) return words
    }
    const limit = AbortSignal.timeout(timeout)
    const proc = Bun.spawn([program, "ocr", path], { stdout: "pipe", stderr: "pipe", windowsHide: true, signal: signal ? AbortSignal.any([signal, limit]) : limit })
    const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    signal?.throwIfAborted()
    if (code !== 0 && limit.aborted) throw coded(new Error(`reading the screen took more than ${timeout / 1000} s`), "ocr_failed", "iphone.ocr")
    if (code !== 0) throw coded(new Error(READ_FAILED + stderr.trim()), "ocr_failed", "iphone.ocr")
    return JSON.parse(stdout) as Token[]
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * On Windows and macOS, one helper per program reads the pictures one after another (`ocr-serve`), started at the first:
 * starting a helper and Windows' OCR for each took about 0.09 s of the 0.19 s a picture took.
 */
const serving = new Map<string, Serving>()
/** Programs whose helper ended before it answered (one built before `ocr-serve`): a helper of its own per picture. */
const oneShot = new Set<string>()
/** A reply, or `timedOut` for a picture sent to a helper that was stopped at another's time limit (not sent again). */
type Answer = { words?: Token[]; error?: string; timedOut?: true }
type Serving = { child: Subprocess<"pipe", "pipe", "inherit">; waiting: ((answer?: Answer) => void)[]; answered: boolean; sent: number }
/**
 * Pictures one Mac helper reads before the next picture goes to a new one. On an Intel Mac with macOS 26, Vision's
 * text reader in one process read a test picture fully 532 times and then returned two Latin guesses for every
 * picture, with no error (reproduced on our test Mac): typing then saw no keyboard. A new process reads fully again.
 */
export const MAC_PICTURES_PER_HELPER = 400

function serve(program: string): Serving {
  const known = serving.get(program)
  if (known) return known
  const child = Bun.spawn([program, "ocr-serve"], { stdin: "pipe", stdout: "pipe", stderr: "inherit", windowsHide: true })
  // Nothing waits for it to end: a command that read a screen exits as it would, and the helper with it (stdin closed).
  child.unref()
  const one: Serving = { child, waiting: [], answered: false, sent: 0 }
  serving.set(program, one)
  void (async () => {
    let buffer = ""
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      buffer += chunk
      for (let end; (end = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(end + 1)) {
        let answer: Answer
        try {
          answer = JSON.parse(buffer.slice(0, end))
        } catch {
          answer = { error: "the helper said something else than words" }
        }
        one.answered = true
        one.waiting.shift()?.(answer)
      }
    }
  })()
    .catch(() => {})
    .finally(() => {
      if (serving.get(program) === one) {
        serving.delete(program)
        if (!one.answered) oneShot.add(program)
      }
      for (const answer of one.waiting.splice(0)) answer()
    })
  return one
}

/** The words on the picture at `path`, read by the helper that keeps running; undefined when it ended first. */
function served(program: string, path: string, signal: AbortSignal | undefined, timeout: number): Promise<Token[] | undefined> {
  const one = serve(program)
  return new Promise((resolve, reject) => {
    let done = false
    const finish = (then: () => void) => {
      if (done) return
      done = true
      clearTimeout(limit)
      signal?.removeEventListener("abort", aborted)
      then()
    }
    // A picture it takes longer than that over: the helper is stopped, and the next picture starts another.
    const limit = setTimeout(() => {
      finish(() => reject(coded(new Error(`reading the screen took more than ${timeout / 1000} s`), "ocr_failed", "iphone.ocr")))
      // A timeout says nothing about support for ocr-serve. Allow an immediate restart.
      if (serving.get(program) === one) serving.delete(program)
      // Other pictures already sent to this helper must not fall back to a second read with a new deadline.
      for (const reply of one.waiting.splice(0)) reply({ error: "the reader timed out", timedOut: true })
      one.child.kill()
    }, timeout)
    const aborted = () => {
      // Stop waiting now but keep the deadline until this reply leaves the queue.
      limit.unref()
      reject(signal!.reason)
    }
    signal?.addEventListener("abort", aborted, { once: true })
    // Answers come in the order asked: an aborted one is still taken off the line when it comes.
    const answered = (answer?: Answer) =>
      finish(() => {
        if (!answer) resolve(undefined)
        else if (Array.isArray(answer.words)) resolve(answer.words)
        else if (answer.timedOut) reject(coded(new Error(READ_FAILED + answer.error), "ocr_failed", "iphone.ocr"))
        else {
          // A helper that has run a while can fail every picture after that (seen on a Mac with Vision): this picture
          // is read by a helper of its own, which says why if it is the picture, and the next starts a new one. The
          // old one answers what was already sent to it, then ends.
          if (serving.get(program) === one) serving.delete(program)
          try { one.child.stdin.end() } catch {}
          resolve(undefined)
        }
      })
    one.waiting.push(answered)
    try {
      one.child.stdin.write(JSON.stringify({ path }) + "\n")
      one.child.stdin.flush()
      // It answers what it was sent, in order, then ends; the next picture starts a new helper.
      if (process.platform === "darwin" && ++one.sent >= MAC_PICTURES_PER_HELPER && serving.get(program) === one) {
        serving.delete(program)
        one.child.stdin.end()
      }
    } catch {
      one.waiting.splice(one.waiting.indexOf(answered), 1)
      answered()
    }
  })
}

/** This computer's own text recognition (the helper's `ocr`), when it has one. */
export function textReader(): string | undefined {
  const host = iphoneHost()
  return host && hasNative(host.helper) ? nativePath(host.helper) : undefined
}

/**
 * Whether two readings of a screen are the same text: at least two pieces each, and four in five of all the pieces
 * in both (what is read over a video playing behind it may come out a little otherwise from one look to the next).
 */
export function sameText(before: Token[], after: Token[]): boolean {
  const pieces = (tokens: Token[]) => new Set(tokens.map((t) => t.text.replace(/\s+/g, " ").trim().toLowerCase()).filter((t) => t.length >= 2))
  const [a, b] = [pieces(before), pieces(after)]
  if (a.size < 2 || b.size < 2) return false
  const both = [...a].filter((t) => b.has(t)).length
  return both / (a.size + b.size - both) >= 0.8
}

/** Whether `now` reads a piece of text (two characters or more) that `was` does not: the next card's name, its number. */
export function newText(was: Token[], now: Token[]): boolean {
  const pieces = (tokens: Token[]) => new Set(tokens.map((t) => t.text.replace(/\s+/g, " ").trim().toLowerCase()).filter((t) => t.length >= 2))
  const before = pieces(was)
  return [...pieces(now)].some((t) => !before.has(t))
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
