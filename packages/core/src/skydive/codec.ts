// The phone's screen as the H.264 video Skydive watches: each picture made the video's size, encoded by minih264
// (a WebAssembly module, codec/h264.wasm), and cut into RTP packets with the time it was taken in front of it.

import { inflateSync } from "node:zlib"
import wasmFile from "./codec/h264.wasm" with { type: "file" }

/** How many pictures a second Skydive is sent. */
export const FPS = 12
/** The bits a second the video aims at. */
export const BITRATE = 1_000_000
/** The most bytes of a NAL unit in one RTP packet. */
export const PACKET_MAX = 1300

/**
 * The size of the video for a screen of w x h: the screen's own when it is no larger than 1280 x 720, else as many
 * pixels as 480 x 1040 has, and both even.
 */
export function videoSize(w: number, h: number): [number, number] {
  const scale = w * h > 921_600 ? Math.min(1, Math.sqrt((480 * 1040) / (w * h))) : 1
  return [Math.round((w * scale) / 2) * 2, Math.round((h * scale) / 2) * 2]
}

interface Wasm {
  memory: WebAssembly.Memory
  _initialize(): void
  open(width: number, height: number, gop: number): number
  rows(): number
  picture(channels: number): number
  encode(key: number, frameBytes: number, speed: number, qpMin: number, qpMax: number): number
  data(): number
}

let compiled: Promise<WebAssembly.Module> | undefined

/** The pictures of one screen, encoded one after the other: a key frame first and every two seconds. */
export class Encoder {
  private constructor(
    private wasm: Wasm,
    readonly width: number,
    readonly height: number,
  ) {}

  static async open(width: number, height: number): Promise<Encoder> {
    compiled ??= Bun.file(wasmFile)
      .arrayBuffer()
      .then((bytes) => WebAssembly.compile(bytes))
    const wasm = new WebAssembly.Instance(await compiled, {}).exports as unknown as Wasm
    wasm._initialize()
    const failed = wasm.open(width, height, FPS * 2)
    if (failed) throw new Error(`the video encoder took no ${width} x ${height} picture (${failed})`)
    return new Encoder(wasm, width, height)
  }

  /**
   * One picture (a JPEG or PNG of any size) as one frame of the video: its NAL units, without start codes. `key`: as
   * a key frame, which a viewer that lost one asks for.
   */
  async encode(picture: Uint8Array, key = false): Promise<Uint8Array[]> {
    // Bun.Image hands out no pixels: an uncompressed PNG of the video's size is the nearest thing, in 2 to 3 ms.
    const png = await new Bun.Image(picture).resize(this.width, this.height, { fit: "fill" }).png({ compressionLevel: 0 }).bytes()
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
    let channels = 0
    const idat: Uint8Array[] = []
    for (let at = 8; at + 8 <= png.length; ) {
      const size = view.getUint32(at)
      const type = String.fromCharCode(...png.subarray(at + 4, at + 8))
      if (type === "IHDR") {
        // 8 bits a channel, RGB or RGBA, not interlaced: what Bun.Image writes.
        channels = png[at + 16] === 8 && png[at + 20] === 0 ? ({ 2: 3, 6: 4 }[png[at + 17]!] ?? 0) : 0
        if (view.getUint32(at + 8) !== this.width || view.getUint32(at + 12) !== this.height) channels = 0
      } else if (type === "IDAT") idat.push(png.subarray(at + 8, at + 8 + size))
      else if (type === "IEND") break
      at += 12 + size
    }
    const rows = channels ? inflateSync(idat.length === 1 ? idat[0]! : Buffer.concat(idat)) : undefined
    if (!rows || rows.length !== this.height * (1 + this.width * channels)) throw new Error("the picture could not be read for the video")
    new Uint8Array(this.wasm.memory.buffer).set(rows, this.wasm.rows())
    if (this.wasm.picture(channels)) throw new Error("the picture could not be read for the video")
    const size = this.wasm.encode(key ? 1 : 0, Math.round(BITRATE / 8 / FPS), 8, 20, 46)
    if (size < 0) throw new Error(`the video encoder failed (${-size})`)
    return nalUnits(new Uint8Array(this.wasm.memory.buffer, this.wasm.data(), size).slice())
  }
}

/** The NAL units of an Annex B stream, without their start codes. */
export function nalUnits(stream: Uint8Array): Uint8Array[] {
  const starts: [code: number, unit: number][] = []
  for (let i = 0; i + 2 < stream.length; i++) {
    if (stream[i] !== 0 || stream[i + 1] !== 0) continue
    if (stream[i + 2] === 1) {
      starts.push([i, i + 3])
      i += 2
    } else if (stream[i + 2] === 0 && stream[i + 3] === 1) {
      starts.push([i, i + 4])
      i += 3
    }
  }
  return starts.map(([, unit], n) => stream.subarray(unit, starts[n + 1]?.[0] ?? stream.length)).filter((unit) => unit.length > 0)
}

/** Seconds from 1900 (NTP's count) to 1970 (Unix's). */
export const NTP_EPOCH = 2_208_988_800

/**
 * The SEI NAL unit that says when a frame was taken, which Skydive names in the commands it bases on that frame
 * (`input_video_capture_ntp_ms`): the wall clock as NTP's 64 bits, this program's monotonic clock in microseconds,
 * and a third time that is not known here.
 */
export function timingSei(unixMs: number, monotonicMs: number): Uint8Array {
  const payload = new Uint8Array(43)
  // Unregistered user data (5) of 40 bytes: the id of this message, then the three times.
  payload.set(Buffer.from("0528768bb58b6d65473fa68d5354494d4503", "hex"))
  const times = new DataView(payload.buffer, 18)
  // Whole milliseconds, counted as a BigInt from there: as nanoseconds the time is past what a number holds exactly.
  const ns = BigInt(Math.round(unixMs)) * 1_000_000n
  times.setBigUint64(0, ((BigInt(NTP_EPOCH) << 32n) + (ns << 32n) / 1_000_000_000n) & 0xffff_ffff_ffff_ffffn)
  times.setBigUint64(8, BigInt(Math.round(monotonicMs * 1000)))
  times.setBigInt64(16, -(1n << 63n))
  payload[42] = 0x80
  // As in any NAL unit, two zero bytes are never followed by a byte under 4: a 3 goes in between.
  const unit = [6]
  for (const byte of payload) {
    if (byte < 4 && unit.length >= 2 && unit.at(-1) === 0 && unit.at(-2) === 0) unit.push(3)
    unit.push(byte)
  }
  return Uint8Array.from(unit)
}

/**
 * One frame's NAL units as the payloads of its RTP packets (RFC 6184, packetization mode 1): `sei` right before the
 * first slice, the encoder's own SEI left out, each unit in a packet of its own, and one too long for a packet cut
 * into fragments (FU-A).
 */
export function packets(units: Uint8Array[], sei?: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = []
  const put = (unit: Uint8Array) => {
    if (unit.length <= PACKET_MAX) return void out.push(unit)
    const [indicator, type] = [(unit[0]! & 0xe0) | 28, unit[0]! & 0x1f]
    for (let at = 1; at < unit.length; at += PACKET_MAX - 2) {
      const end = Math.min(unit.length, at + PACKET_MAX - 2)
      const part = new Uint8Array(2 + end - at)
      part[0] = indicator
      part[1] = type | (at === 1 ? 0x80 : 0) | (end === unit.length ? 0x40 : 0)
      part.set(unit.subarray(at, end), 2)
      out.push(part)
    }
  }
  for (const unit of units) {
    const type = unit[0]! & 0x1f
    if ((type === 1 || type === 5) && sei) {
      put(sei)
      sei = undefined
    }
    if (type !== 6) put(unit)
  }
  return out
}
