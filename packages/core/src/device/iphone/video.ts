import type { Subprocess } from "bun"
import { coded } from "../../stats.ts"

/**
 * The mirrored screen, decoded as it arrives by the helper program, which keeps the current picture:
 * a screenshot is one request, however long ago the last keyframe was.
 */
export class Video {
  private child: Subprocess<"pipe", "pipe", "inherit">
  private chunks: AsyncIterator<Uint8Array>
  private buffer = Buffer.alloc(0)
  private queue: Promise<unknown> = Promise.resolve()

  /** `helper`: where the host's helper program is. */
  constructor(helper: string) {
    this.child = Bun.spawn([helper, "video"], { stdin: "pipe", stdout: "pipe", stderr: "inherit" })
    this.chunks = this.child.stdout[Symbol.asyncIterator]()
  }

  private send(type: "V" | "F" | "R", payload: Uint8Array = new Uint8Array()) {
    const head = Buffer.alloc(5)
    head.write(type, 0, "latin1")
    head.writeUInt32LE(payload.length, 1)
    try {
      this.child.stdin.write(head)
      if (payload.length) this.child.stdin.write(payload)
      this.child.stdin.flush()
    } catch {}
  }

  /** One H.264 access unit, Annex B, with its parameter sets when it has them. */
  push(unit: Uint8Array): void {
    this.send("V", unit)
  }

  /** Forget the picture: mirroring started or stopped. */
  reset(): void {
    this.send("R")
  }

  private async take(count: number): Promise<Buffer> {
    while (this.buffer.length < count) {
      const { value, done } = await this.chunks.next()
      if (done) throw coded(new Error("the video helper stopped"), "video_helper_stopped", "iphone.video")
      this.buffer = Buffer.concat([this.buffer, value])
    }
    const out = this.buffer.subarray(0, count)
    this.buffer = this.buffer.subarray(count)
    return out
  }

  /** The current picture as a JPEG; undefined when there is none yet. */
  frame(): Promise<Uint8Array | undefined> {
    const next = this.queue.then(async () => {
      this.send("F")
      const size = (await this.take(4)).readUInt32LE(0)
      return size ? new Uint8Array(await this.take(size)) : undefined
    })
    this.queue = next.catch(() => {})
    return next
  }

  async stop(): Promise<void> {
    try {
      this.child.stdin.end()
    } catch {}
    const gone = await Promise.race([this.child.exited, Bun.sleep(2000).then(() => undefined)])
    if (gone === undefined) this.child.kill()
  }
}

/** Split an Annex B stream into NAL units, each with a four-byte start code in front. */
export function nalUnits(stream: Uint8Array): Uint8Array[] {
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
