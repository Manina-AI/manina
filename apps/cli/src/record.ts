import { createHash, randomBytes } from "node:crypto"
import { closeSync, linkSync, lstatSync, mkdtempSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync, writeSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Connection } from "@manina/client"
import { iphoneHost, nativePath } from "@manina/core"
import { parse, UsageError } from "./args.ts"
import type { Output } from "./output.ts"

export const RECORD_USAGE = `manina iphone record OUT.mp4 [--native | --capture] [--pause-mirroring] [--seconds N] [--usb UDID] [--phone iphone:NAME]
  --native    (the default) iOS's own Screen Recording: started from Control Centre, seen to run, stopped, and its original
              file copied from Photos over USB (a Mac; --usb UDID is the full USB identifier). It fails with a reason
              when any step does not work: nothing else is recorded in its place.
  --pause-mirroring
              iOS does not record while the screen is mirrored, and --native says so and stops. With this, the mirroring is
              ended for the recording (nothing can be looked at, and no manina run can see the screen, until it ends)
              and started again when it is stopped; the buttons are tapped by the places read before.
  --capture   the mirrored picture at 5 frames a second written to an mp4 (needs ffmpeg); lower quality, no USB.
  --seconds N record for N seconds; without it, until Ctrl-C.`

const wait = (ms: number, stop: AbortSignal) => new Promise<void>((resolve) => (stop.aborted ? resolve() : (setTimeout(resolve, ms), stop.addEventListener("abort", () => resolve(), { once: true }))))

/** Everything the helper prints, and its exit status. */
async function helper(args: string[], out?: number): Promise<{ stdout: Buffer; code: number }> {
  const child = Bun.spawn([nativePath("manina-receive-usb"), ...args], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 15 * 60_000, env: { PATH: "/usr/bin:/bin" } })
  const chunks: Buffer[] = []
  for await (const chunk of child.stdout) {
    if (out !== undefined) writeSync(out, chunk)
    else chunks.push(Buffer.from(chunk))
  }
  return { stdout: Buffer.concat(chunks), code: await child.exited }
}

function reserve(file: string) {
  if (lstatSync(file, { throwIfNoEntry: false })) throw new Error(`${file} exists already: choose another name (nothing is overwritten)`)
}

/** What ffprobe says of a video, when it is installed: duration, frame rate, frames, and the largest gap between frame times. */
export function probe(file: string): { duration: number; fps: number; frames: number; maxGap: number } | undefined {
  let run: ReturnType<typeof Bun.spawnSync>
  try {
    run = Bun.spawnSync(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "frame=pts_time", "-show_entries", "stream=avg_frame_rate,duration", "-of", "json", file])
  } catch {
    return undefined
  }
  if (run.exitCode !== 0) return undefined
  const data = JSON.parse(run.stdout!.toString()) as { frames?: { pts_time?: string }[]; streams?: { avg_frame_rate: string; duration?: string }[] }
  const times = (data.frames ?? []).map((f) => Number(f.pts_time)).filter(Number.isFinite).sort((a, b) => a - b)
  const [n, d] = (data.streams?.[0]?.avg_frame_rate ?? "0/1").split("/").map(Number)
  let maxGap = 0
  for (let i = 1; i < times.length; i++) maxGap = Math.max(maxGap, times[i]! - times[i - 1]!)
  return { duration: Number(data.streams?.[0]?.duration ?? times.at(-1) ?? 0), fps: d ? n! / d : 0, frames: times.length, maxGap }
}

export async function record(api: Connection, out: Output, args: string[]): Promise<void> {
  const a = parse(args, { native: true, capture: true, "pause-mirroring": true, seconds: "value", usb: "value", phone: "value" }, RECORD_USAGE, true)
  const [file] = a.rest
  if (!file || a.rest.length !== 1 || (a.flag("native") && a.flag("capture"))) throw new UsageError(RECORD_USAGE)
  const secondsArg = a.value("seconds")
  if (secondsArg !== undefined && !/^\d+$/.test(secondsArg)) throw new UsageError(RECORD_USAGE)
  const seconds = secondsArg === undefined ? undefined : Number(secondsArg)
  const phone = a.value("phone")
  reserve(file)
  const stop = new AbortController()
  const interrupt = () => stop.abort()
  process.once("SIGINT", interrupt)
  // --seconds counts from the recording running (starting takes seconds), not from the command.
  const after = () => seconds !== undefined && setTimeout(interrupt, seconds * 1000).unref()
  try {
    if (a.flag("capture")) (after(), await capture(api, out, file, phone, stop.signal))
    else await native(api, out, file, phone, a.value("usb"), a.flag("pause-mirroring"), stop.signal, after)
  } finally {
    process.off("SIGINT", interrupt)
  }
}

/**
 * While a recording is stopped with the mirroring paused, the server asks for pictures of the phone's screen (it has
 * none of its own then, and its computer may not hold the cable): each is taken here over USB and handed over.
 * A picture that cannot be taken is left out; the server then goes on without it.
 */
async function sendPictures(api: Connection, usb: string, phone: string | undefined, stop: AbortSignal): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "manina-usbshot-"))
  const file = join(dir, "screen.jpg")
  try {
    let png: string | undefined
    while (!stop.aborted) {
      const answer = await api.post<{ take: boolean }>("/iphone/record/picture", { phone, ...(png && { png }) }, stop).catch(() => undefined)
      png = undefined
      if (!answer) break
      if (!answer.take) continue
      try {
        // MANINA_USBSHOT: a program of the test bench that takes `UDID OUT.jpg` (several phones on one cable hub cannot be told apart by the helper).
        const own = process.env.MANINA_USBSHOT
        const run = Bun.spawn(own ? [own, usb, file] : [nativePath(iphoneHost()!.helper), "usbshot", file], { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: 25_000 })
        if ((await run.exited) === 0) png = readFileSync(file).toString("base64")
      } catch {}
      if (!png) await Bun.sleep(1000)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function native(api: Connection, out: Output, file: string, phone: string | undefined, usb: string | undefined, pause: boolean, stop: AbortSignal, after: () => unknown) {
  if (process.platform !== "darwin") throw new Error("native recording copies the file out of Photos over USB, which needs a Mac with the iPhone on its cable: use --capture here")
  if (!usb || !/^(?:[a-f0-9]{40}|[a-f0-9]{8}-[a-f0-9]{16})$/i.test(usb)) throw new UsageError("--usb UDID: give the iPhone's full USB identifier (on the cable to this Mac)")
  const since = Math.floor(Date.now() / 1000) - 2
  out.say("Starting iOS Screen Recording from Control Centre…")
  // With the mirroring paused, the server looks at the phone through pictures taken here over USB: from the start (Control
  // Centre is opened and checked by them, also by AssistiveTouch's menu when the pull from the corner does nothing).
  const feeding = new AbortController()
  const feed = pause ? sendPictures(api, usb, phone, feeding.signal) : undefined
  try {
    await api.post("/iphone/record", { op: "start", phone, ...(pause && { pauseMirroring: true, usb: true }) })
  } catch (error) {
    feeding.abort()
    await feed
    throw error
  }
  after()
  out.say("Recording. " + (stop.aborted ? "" : "Ctrl-C stops it."))
  const began = Date.now()
  await wait(24 * 3600_000, stop)
  out.say("Stopping…")
  const ended = Date.now()
  // A command of yours still using the phone (a tap sent while it records) holds the stop for a moment: asked again.
  let stopped: { warning?: string } | undefined
  // With the mirroring paused, the phone's list of receivers is looked at through pictures over this cable while it is chosen again.
  try {
    for (let tries = 0; ; tries++) {
      try {
        stopped = await api.post<{ warning?: string }>("/iphone/record", { op: "stop", phone })
        break
      } catch (error) {
        if (tries >= 30 || !/another manina command is using this phone/.test(String(error instanceof Error ? error.message : error))) throw error
        await Bun.sleep(2000)
      }
    }
  } finally {
    feeding.abort()
    await feed
  }
  if (stopped?.warning) out.say("Warning: " + stopped.warning)
  // Photos saves the video a moment after it is stopped: listed until it shows, 20 s at most.
  let newest: { path: string; mtime: number; size: number } | undefined
  for (let look = 0; look < 10 && !newest; look++) {
    await Bun.sleep(2000)
    const listed = await helper([usb, "--photos-list", String(since)])
    if (listed.code !== 0) throw new Error(`could not list Photos' videos over USB (helper status ${listed.code}): the iPhone must be unlocked, trusted by this Mac and on its cable`)
    const rows = listed.stdout.toString().split("\n").filter(Boolean).map((l) => l.split("\t")).map(([path, mtime, size]) => ({ path: path!, mtime: Number(mtime), size: Number(size) }))
    newest = rows.sort((x, y) => y.mtime - x.mtime)[0]
  }
  if (!newest) throw new Error("the recording was stopped, but no new video showed in Photos over USB within 20 s. Nothing else was recorded in its place. The recording may still be running: look at the phone (the Screen Recording button in Control Centre) and the Photos app")
  out.say(`Copying ${newest.path} (${newest.size} bytes) from Photos…`)
  const part = join(mkdtempSync(join(tmpdir(), "manina-record-")), "out" + (newest.path.toUpperCase().endsWith(".MOV") ? ".mov" : ".mp4"))
  const fd = openSync(part, "wx", 0o600)
  let got: { code: number }
  try {
    got = await helper([usb, "--photos-get", newest.path], fd)
  } finally {
    closeSync(fd)
  }
  if (got.code !== 0) throw new Error(`copying the video from Photos failed (helper status ${got.code}); the phone's file was not touched`)
  // The helper writes an 8-byte length, then the bytes: the length is checked and cut off.
  const raw = readFileSync(part)
  const total = Number(raw.readBigUInt64BE(0))
  if (raw.length - 8 !== total || total !== newest.size) throw new Error("the copied video's size does not match Photos'")
  reserve(file)
  const tmp = file + "." + randomBytes(4).toString("hex") + ".part"
  writeFileSync(tmp, raw.subarray(8), { mode: 0o600 })
  linkSync(tmp, file)
  unlinkSync(tmp)
  rmSync(join(part, ".."), { recursive: true, force: true })
  const sha256 = createHash("sha256").update(raw.subarray(8)).digest("hex")
  const info = probe(file)
  const asked = (ended - began) / 1000
  out.print(
    { file, bytes: total, sha256, mode: "native", asked_seconds: asked, ...(info && { video: info }) },
    `Saved ${file} (${total} bytes, native iOS recording, original from Photos)\nSHA-256 ${sha256}` +
      (info ? `\n${info.frames} frames, ${info.fps.toFixed(1)} fps average, ${info.duration.toFixed(1)} s (held about ${asked.toFixed(1)} s), longest gap between frames ${(info.maxGap * 1000).toFixed(0)} ms` : "\nffprobe is not installed: the frame times were not checked"),
  )
}

async function capture(api: Connection, out: Output, file: string, phone: string | undefined, stop: AbortSignal) {
  if (Bun.spawnSync(["ffmpeg", "-version"]).exitCode !== 0) throw new Error("--capture writes the mp4 with ffmpeg, which is not installed")
  const dir = mkdtempSync(join(tmpdir(), "manina-capture-"))
  const query = phone ? "?" + new URLSearchParams({ phone }) : ""
  out.say("Capturing the mirrored picture at 5 frames a second…" + (stop.aborted ? "" : " Ctrl-C stops it."))
  let n = 0
  const begin = Date.now()
  for (; !stop.aborted; ) {
    const picture = await api.bytes("/iphone/frame" + query)
    writeFileSync(join(dir, `f${String(n++).padStart(6, "0")}.jpg`), picture)
    await wait(Math.max(0, begin + n * 200 - Date.now()), stop)
  }
  if (n < 2) throw new Error("fewer than two pictures were captured")
  // The pictures come at 5 a second when the phone answers in time, fewer when it does not: played as often as they were taken.
  const rate = n / ((Date.now() - begin) / 1000)
  const tmp = file + "." + randomBytes(4).toString("hex") + ".part.mp4"
  const run = Bun.spawnSync(["ffmpeg", "-v", "error", "-framerate", rate.toFixed(3), "-i", join(dir, "f%06d.jpg"), "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-pix_fmt", "yuv420p", "-c:v", "libx264", tmp])
  rmSync(dir, { recursive: true, force: true })
  if (run.exitCode !== 0) throw new Error("ffmpeg could not write the video: " + run.stderr.toString().trim())
  reserve(file)
  linkSync(tmp, file)
  unlinkSync(tmp)
  out.print({ file, frames: n, fps: Number(rate.toFixed(2)), mode: "capture" }, `Saved ${file} (${n} frames, ${rate.toFixed(1)} fps asked 5, from the mirrored picture)`)
}
