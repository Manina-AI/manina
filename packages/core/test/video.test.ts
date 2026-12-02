import { expect, test } from "bun:test"
import { grayFromPng } from "../src/pixels.ts"
import { hasNative, iphoneHost, nativePath } from "../src/device/iphone/host.ts"
import { nalUnits, Video } from "../src/device/iphone/video.ts"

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
  } finally {
    await video.stop()
  }
}, 30_000)

test("an Annex B stream is split at its start codes, three bytes or four", () => {
  const units = nalUnits(Buffer.from([0, 0, 0, 1, 0x67, 1, 2, 0, 0, 1, 0x68, 3, 0, 0, 0, 1, 0x65, 4]))
  expect(units.map((u) => [...u])).toEqual([[0, 0, 0, 1, 0x67, 1, 2], [0, 0, 0, 1, 0x68, 3], [0, 0, 0, 1, 0x65, 4]])
})
