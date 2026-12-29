import { deflateSync, inflateSync } from "node:zlib"
import watermarkFile from "../assets/share-watermark.png" with { type: "file" }
import previewFile from "../assets/share-preview.png" with { type: "file" }

/**
 * The pictures of a shared run, made on this computer before anything is sent: each step's screen at most 720 px wide
 * with the manina.ai mark in its corner, and the 1200x630 link preview of three of them. Bun.Image reads, resizes and
 * writes JPEG and PNG; the drawing of one picture on another is done here on its pixels.
 */
interface Pixels {
  width: number
  height: number
  rgba: Uint8Array
}

export const FRAME_WIDTH = 720

/** Pixels of a PNG as Bun.Image writes it: 8-bit RGBA, not interlaced. */
function readPng(png: Uint8Array): Pixels {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const width = view.getUint32(16)
  const height = view.getUint32(20)
  if (png[24] !== 8 || png[25] !== 6 || png[28] !== 0) throw new Error("unexpected PNG layout")
  const parts: Uint8Array[] = []
  for (let at = 8; at < png.length; ) {
    const length = view.getUint32(at)
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8))
    if (type === "IDAT") parts.push(png.subarray(at + 8, at + 8 + length))
    at += 12 + length
  }
  const raw = inflateSync(Buffer.concat(parts))
  const stride = width * 4
  const rgba = new Uint8Array(stride * height)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    const out = y * stride
    for (let x = 0; x < stride; x++) {
      const a = x >= 4 ? rgba[out + x - 4]! : 0
      const b = y > 0 ? rgba[out - stride + x]! : 0
      const c = x >= 4 && y > 0 ? rgba[out - stride + x - 4]! : 0
      let value = line[x]!
      if (filter === 1) value += a
      else if (filter === 2) value += b
      else if (filter === 3) value += (a + b) >> 1
      else if (filter === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      rgba[out + x] = value & 255
    }
  }
  return { width, height, rgba }
}

function writePng({ width, height, rgba }: Pixels): Uint8Array {
  const stride = width * 4
  const raw = new Uint8Array((stride + 1) * height)
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, data.length)
    out.set(new TextEncoder().encode(type), 4)
    out.set(data, 8)
    view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
    return out
  }
  const header = new Uint8Array(13)
  new DataView(header.buffer).setUint32(0, width)
  new DataView(header.buffer).setUint32(4, height)
  header.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw, { level: 3 })), chunk("IEND", new Uint8Array())])
}

let table: Uint32Array | undefined
function crc32(bytes: Uint8Array): number {
  table ??= Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    return c >>> 0
  })
  let crc = 0xffffffff
  for (const byte of bytes) crc = table[(crc ^ byte) & 255]! ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/** `top` drawn over `base` at x, y, by its alpha (and `opacity`). */
function draw(base: Pixels, top: Pixels, x: number, y: number, opacity = 1): void {
  for (let row = 0; row < top.height; row++) {
    const by = y + row
    if (by < 0 || by >= base.height) continue
    for (let col = 0; col < top.width; col++) {
      const bx = x + col
      if (bx < 0 || bx >= base.width) continue
      const t = (row * top.width + col) * 4
      const b = (by * base.width + bx) * 4
      const alpha = (top.rgba[t + 3]! / 255) * opacity
      if (alpha <= 0) continue
      for (let k = 0; k < 3; k++) base.rgba[b + k] = Math.round(top.rgba[t + k]! * alpha + base.rgba[b + k]! * (1 - alpha))
      base.rgba[b + 3] = 255
    }
  }
}

/** Corners cut round (alpha 0 outside a circle of radius r in each), as a phone screen is. */
function round(p: Pixels, r: number): Pixels {
  for (let y = 0; y < r; y++) {
    for (let x = 0; x < r; x++) {
      const d = Math.hypot(r - x - 0.5, r - y - 0.5) - r
      if (d <= -1) continue
      const keep = d >= 0 ? 0 : -d
      for (const [cx, cy] of [[x, y], [p.width - 1 - x, y], [x, p.height - 1 - y], [p.width - 1 - x, p.height - 1 - y]] as const) {
        const at = (cy * p.width + cx) * 4 + 3
        p.rgba[at] = Math.round(p.rgba[at]! * keep)
      }
    }
  }
  return p
}

const decode = async (bytes: Uint8Array, width?: number, height?: number) => {
  const image = new Bun.Image(bytes)
  if (width || height) image.resize(width ?? 0, height, width && height ? { fit: "fill" } : undefined)
  return readPng(await image.png({ compressionLevel: 0 }).bytes())
}
const jpeg = async (pixels: Pixels, quality: number) => new Bun.Image(writePng(pixels)).jpeg({ quality }).bytes()

/** A part of a picture, 0-1 of its width and height. */
export interface Box { left: number; top: number; right: number; bottom: number }

/** The box made unreadable: blocks as tall as the box, each one colour (the mean of its pixels). */
function blur(p: Pixels, box: Box): void {
  const x0 = Math.max(0, Math.floor(box.left * p.width)), x1 = Math.min(p.width, Math.ceil(box.right * p.width))
  const y0 = Math.max(0, Math.floor(box.top * p.height)), y1 = Math.min(p.height, Math.ceil(box.bottom * p.height))
  const size = Math.max(12, y1 - y0)
  for (let bx = x0; bx < x1; bx += size) {
    const ex = Math.min(x1, bx + size)
    const sum = [0, 0, 0]
    for (let y = y0; y < y1; y++) for (let x = bx; x < ex; x++) for (let k = 0; k < 3; k++) sum[k]! += p.rgba[(y * p.width + x) * 4 + k]!
    const n = Math.max(1, (ex - bx) * (y1 - y0))
    for (let y = y0; y < y1; y++) for (let x = bx; x < ex; x++) for (let k = 0; k < 3; k++) p.rgba[(y * p.width + x) * 4 + k] = Math.round(sum[k]! / n)
  }
}

/**
 * One step's screen for a shared page: at most 720 px wide, the manina.ai mark in its bottom-right corner, and each
 * of `hide` (a serial number, a phone number...) made unreadable.
 */
export async function framePicture(source: Uint8Array, hide: Box[] = []): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const meta = await new Bun.Image(source).metadata()
  const width = Math.min(FRAME_WIDTH, meta.width)
  const frame = await decode(source, width)
  for (const box of hide) blur(frame, box)
  const markWidth = Math.round(width * 0.3)
  const mark = await decode(await Bun.file(watermarkFile).bytes(), markWidth)
  const margin = Math.round(width * 0.04)
  draw(frame, mark, frame.width - mark.width - margin, frame.height - mark.height - margin, 0.92)
  return { bytes: await jpeg(frame, 80), width: frame.width, height: frame.height }
}

/** The 1200x630 link preview: the brand on the left, up to three of the run's screens on the right. */
export async function previewPicture(frames: Uint8Array[]): Promise<Uint8Array> {
  const canvas = await decode(await Bun.file(previewFile).bytes())
  const height = 500
  const gap = 18
  const shown = await Promise.all(frames.slice(-3).map(async (bytes) => {
    const meta = await new Bun.Image(bytes).metadata()
    return round(await decode(bytes, Math.round((meta.width * height) / meta.height), height), 22)
  }))
  let left = Math.max(430, canvas.width - 40 - shown.reduce((sum, f) => sum + f.width, 0) - gap * (shown.length - 1))
  for (const frame of shown) {
    draw(canvas, frame, left, 65)
    left += frame.width + gap
  }
  return jpeg(canvas, 85)
}
