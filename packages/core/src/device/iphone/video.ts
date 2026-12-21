import type { Subprocess } from "bun"
import { coded } from "../../stats.ts"

type Helper = { child: Subprocess<"pipe", "pipe", "inherit">; chunks: AsyncIterator<Uint8Array> }

const stopped = () => coded(new Error("the video helper stopped"), "video_helper_stopped", "iphone.video")

/**
 * The mirrored screen, decoded as it arrives by the helper program, which keeps the current picture:
 * a screenshot is one request, however long ago the last keyframe was.
 */
export class Video {
  private helper!: Helper
  private buffer = Buffer.alloc(0)
  private queue: Promise<unknown> = Promise.resolve()
  /**
   * A helper that ended by itself (it crashed, or security software or the user ended it) is started again at the
   * next request, which has no picture until the stream's next keyframe: at once, then after 1, 2, 4 … up to 30 s
   * while it keeps ending within a minute of its start.
   */
  private startedAt = 0
  private ended = 0
  private again?: number
  private stopping = false

  /** `helper`: where the host's helper program is. */
  constructor(private program: string) {
    this.start()
  }

  private start() {
    this.again = undefined
    this.startedAt = Date.now()
    const child = Bun.spawn([this.program, "video"], { stdin: "pipe", stdout: "pipe", stderr: "inherit", windowsHide: true })
    const helper = (this.helper = { child, chunks: child.stdout[Symbol.asyncIterator]() })
    void child.exited.then(() => this.lost(helper))
  }

  /** `helper` ended: when the next one may start. */
  private lost(helper: Helper) {
    if (helper !== this.helper || this.again !== undefined || this.stopping) return
    if (Date.now() - this.startedAt >= 60_000) this.ended = 0
    this.again = Date.now() + (this.ended && Math.min(30_000, 1000 * 2 ** (this.ended - 1)))
    this.ended++
  }

  /** Whether a helper runs: one that ended is started again once its wait is over. */
  private running(): boolean {
    if (this.stopping) return false
    if (this.again !== undefined && Date.now() >= this.again) {
      const was = this.helper
      try {
        this.start()
      } catch {
        this.helper = was
        this.lost(was)
      }
    }
    return this.again === undefined
  }

  private send(type: "V" | "F" | "R", payload: Uint8Array = new Uint8Array()) {
    if (!this.running()) return
    const head = Buffer.alloc(5)
    head.write(type, 0, "latin1")
    head.writeUInt32LE(payload.length, 1)
    const stdin = this.helper.child.stdin
    try {
      stdin.write(head)
      if (payload.length) stdin.write(payload)
      stdin.flush()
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

  private async take(helper: Helper, count: number): Promise<Buffer> {
    while (this.buffer.length < count) {
      const { value, done } = await helper.chunks.next()
      if (done) {
        // What it said of an answer it did not finish is not the start of the next one's.
        this.buffer = Buffer.alloc(0)
        this.lost(helper)
        throw stopped()
      }
      this.buffer = Buffer.concat([this.buffer, value])
    }
    const out = this.buffer.subarray(0, count)
    this.buffer = this.buffer.subarray(count)
    return out
  }

  /** The current picture as a JPEG; undefined when there is none yet. */
  frame(): Promise<Uint8Array | undefined> {
    const next = this.queue.then(async () => {
      if (!this.running()) throw stopped()
      const helper = this.helper
      this.send("F")
      const size = (await this.take(helper, 4)).readUInt32LE(0)
      return size ? new Uint8Array(await this.take(helper, size)) : undefined
    })
    this.queue = next.catch(() => {})
    return next
  }

  async stop(): Promise<void> {
    this.stopping = true
    const { child } = this.helper
    try {
      child.stdin.end()
    } catch {}
    const gone = await Promise.race([child.exited, Bun.sleep(2000).then(() => undefined)])
    if (gone === undefined) child.kill()
  }
}
