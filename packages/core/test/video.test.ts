import { expect, test } from "bun:test"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { grayFromPng } from "../src/pixels.ts"
import { hasNative, iphoneHost, nativePath } from "../src/device/iphone/host.ts"
import { Video } from "../src/device/iphone/video.ts"

/** Split an Annex B stream into NAL units, each with a four-byte start code in front. */
function nalUnits(stream: Uint8Array): Uint8Array[] {
  const starts: [code: number, body: number][] = []
  for (let i = 0; i + 3 <= stream.length; ) {
    if (stream[i] === 0 && stream[i + 1] === 0 && stream[i + 2] === 1) {
      starts.push([i > 0 && stream[i - 1] === 0 ? i - 1 : i, i + 3])
      i += 3
    } else i++
  }
  return starts.map(([, body], n) => {
    const end = n + 1 < starts.length ? starts[n + 1]![0] : stream.length
    return Buffer.concat([Buffer.from([0, 0, 0, 1]), stream.subarray(body, end)])
  })
}

const ffmpeg = Bun.which("ffmpeg")
const helper = iphoneHost()?.helper

/** An H.264 stream of `colors`, one frame each, the way a phone mirrors: no B-frames, one keyframe. */
async function stream(colors: string[]): Promise<Uint8Array[]> {
  const inputs = colors.flatMap((color) => ["-f", "lavfi", "-i", `color=c=${color}:s=480x1040:d=0.4:r=5`])
  const child = Bun.spawn(
    [ffmpeg!, "-loglevel", "error", ...inputs, "-filter_complex", `concat=n=${colors.length}:v=1`, "-c:v", "libx264", "-profile:v", "baseline", "-g", "100", "-x264-params", "slices=1:aud=0", "-pix_fmt", "yuv420p", "-f", "h264", "pipe:1"],
    { stdout: "pipe" },
  )
  const units = nalUnits(await new Response(child.stdout).bytes())
  // One access unit per picture: parameter sets and other units travel with the slice that follows them.
  const frames: Uint8Array[] = []
  let held: Uint8Array[] = []
  for (const unit of units) {
    held.push(unit)
    const type = unit[4]! & 31
    if (type === 1 || type === 5) {
      frames.push(Buffer.concat(held))
      held = []
    }
  }
  return frames
}

const middle = async (jpeg: Uint8Array) => {
  const gray = grayFromPng(await new Bun.Image(jpeg).png().bytes())
  return { width: gray.width, height: gray.height, level: gray.data[(gray.height / 2) * gray.width + gray.width / 2]! }
}

test.skipIf(!helper || !hasNative(helper) || !ffmpeg)("the helper decodes the stream and hands out the current picture", async () => {
  const frames = await stream(["black", "white"])
  expect(frames.length).toBe(4)
  const video = new Video(nativePath(helper!))
  try {
    expect(await video.frame()).toBeUndefined()
    // A stream joined after its keyframe shows nothing until the next one.
    video.push(frames[1]!)
    expect(await video.frame()).toBeUndefined()
    video.push(frames[0]!)
    video.push(frames[1]!)
    const dark = await middle((await video.frame())!)
    expect([dark.width, dark.height]).toEqual([480, 1040])
    expect(dark.level).toBeLessThan(40)
    video.push(frames[2]!)
    video.push(frames[3]!)
    expect((await middle((await video.frame())!)).level).toBeGreaterThan(215)
    video.reset()
    expect(await video.frame()).toBeUndefined()
    // A dependent live picture still needs the replayed keyframe and every intermediate slice.
    video.push(frames[0]!, true)
    video.push(frames[1]!, true)
    expect(await video.frame()).toBeUndefined()
    // An access unit delimiter alone must not release the last replay picture.
    video.push(Uint8Array.of(0, 0, 0, 1, 9, 240))
    expect(await video.frame(true)).toBeUndefined()
    video.push(frames[2]!)
    expect(await video.frame(true)).toEqual(Uint8Array.of(1))
    expect((await middle((await video.frame())!)).level).toBeGreaterThan(215)
    video.reset()
    video.push(frames[0]!, true)
    video.reset()
    video.push(frames[0]!)
    expect((await middle((await video.frame())!)).level).toBeLessThan(40)
  } finally {
    await video.stop()
  }
}, 30_000)

test.skipIf(process.platform === "win32")("a video helper that ended is started again, sent the video since the last parameter sets", async () => {
  // A helper that writes down what it is sent, answers "no picture", and the first one ends after its first answer.
  const dir = mkdtempSync(join(tmpdir(), "video-"))
  const fake = join(dir, "helper")
  writeFileSync(
    fake,
    `#!${process.execPath}
import { appendFileSync, existsSync, writeFileSync } from "node:fs"
const dir = import.meta.dir
const first = !existsSync(dir + "/ran")
writeFileSync(dir + "/ran", "")
appendFileSync(dir + "/log", "start\\n")
let buf = Buffer.alloc(0)
for await (const chunk of Bun.stdin.stream()) {
  buf = Buffer.concat([buf, chunk])
  while (buf.length >= 5 && buf.length >= 5 + buf.readUInt32LE(1)) {
    const type = String.fromCharCode(buf[0])
    appendFileSync(dir + "/log", type + " " + buf.subarray(5, 5 + buf.readUInt32LE(1)).toString("hex") + "\\n")
    buf = buf.subarray(5 + buf.readUInt32LE(1))
    if (type === "F") process.stdout.write(Buffer.alloc(4))
    if (type === "F" && first) process.exit(0)
  }
}
`,
  )
  chmodSync(fake, 0o755)
  const video = new Video(fake)
  try {
    video.push(new Uint8Array([0, 0, 0, 1, 0x41])) // before any parameter sets: not kept
    video.push(new Uint8Array([0, 0, 0, 1, 0x67, 0, 0, 0, 1, 0x65]))
    video.push(new Uint8Array([0, 0, 0, 1, 0x41]))
    expect(await video.frame()).toBeUndefined()
    await Bun.sleep(500)
    expect(await video.frame()).toBeUndefined()
    const second = readFileSync(join(dir, "log"), "utf8").split("start\n")[2]
    expect(second).toBe("V 00000001670000000165\nV 0000000141\nF \n")
  } finally {
    await video.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
