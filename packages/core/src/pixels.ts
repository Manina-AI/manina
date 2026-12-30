import { deflateSync, inflateSync } from "node:zlib"

/** A picture as one gray level (0-255) per pixel, row by row. */
export interface Gray {
  width: number
  height: number
  data: Uint8Array
}

/**
 * Read a PNG into gray levels. Bun.Image resizes and re-encodes pictures but does not hand out pixels, so
 * the pictures that are compared pixel by pixel go through PNG. 8-bit, non-interlaced, no palette: what
 * Bun.Image writes.
 */
export function grayFromPng(png: Uint8Array): Gray {
  return decodePng(png).gray
}

/** The share of pixels that are strongly red (the red pill of iOS's screen recording) in the box of the picture (fractions). */
export function redShare(png: Uint8Array, box: { left: number; top: number; right: number; bottom: number }): number {
  const { gray, red } = decodePng(png)
  let count = 0
  let total = 0
  for (let y = Math.floor(box.top * gray.height); y < Math.ceil(box.bottom * gray.height); y++)
    for (let x = Math.floor(box.left * gray.width); x < Math.ceil(box.right * gray.width); x++) {
      total++
      if (red[y * gray.width + x]) count++
    }
  return total ? count / total : 0
}

function decodePng(png: Uint8Array): { gray: Gray; red: Uint8Array } {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  if (view.getUint32(0) !== 0x89504e47) throw new Error("not a PNG")
  let width = 0
  let height = 0
  let channels = 0
  const idat: Uint8Array[] = []
  for (let at = 8; at + 8 <= png.length; ) {
    const size = view.getUint32(at)
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8))
    const body = png.subarray(at + 8, at + 8 + size)
    if (type === "IHDR") {
      width = view.getUint32(at + 8)
      height = view.getUint32(at + 12)
      channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[body[9]!] ?? 0
      if (body[8] !== 8 || !channels || body[12] !== 0) throw new Error("unsupported PNG")
    } else if (type === "IDAT") idat.push(body)
    else if (type === "IEND") break
    at += 12 + size
  }
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const data = new Uint8Array(width * height)
  const red = new Uint8Array(width * height)
  let prev = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    // Unfiltered scanlines already contain the pixels. Keep the row for any filter on the next line.
    if (filter !== 0) for (let i = 0; i < stride; i++) {
      const a = i >= channels ? row[i - channels]! : 0
      const b = prev[i]!
      const c = i >= channels ? prev[i - channels]! : 0
      let add = 0
      if (filter === 1) add = a
      else if (filter === 2) add = b
      else if (filter === 3) add = (a + b) >> 1
      else if (filter === 4) {
        const p = a + b - c
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)]
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      row[i] = (row[i]! + add) & 255
    }
    for (let x = 0; x < width; x++) {
      const i = x * channels
      data[y * width + x] = channels < 3 ? row[i]! : (row[i]! * 299 + row[i + 1]! * 587 + row[i + 2]! * 114) / 1000
      if (channels >= 3 && row[i]! > 170 && row[i + 1]! < 90 && row[i + 2]! < 90) red[y * width + x] = 1
    }
    prev = row
  }
  return { gray: { width, height, data }, red }
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + body.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, body.length)
  out.set([...type].map((ch) => ch.charCodeAt(0)), 4)
  out.set(body, 8)
  let crc = 0xffffffff
  for (const byte of out.subarray(4, 8 + body.length)) crc = CRC[(crc ^ byte) & 255]! ^ (crc >>> 8)
  view.setUint32(8 + body.length, (crc ^ 0xffffffff) >>> 0)
  return out
}

/** Rows `top` to `bottom` (pixels) of a gray picture as a PNG, for reading the text on that strip alone. */
export function pngOfRows(g: Gray, top: number, bottom: number): Uint8Array {
  const [from, to] = [Math.max(0, Math.floor(top)), Math.min(g.height, Math.ceil(bottom))]
  const rows = Math.max(1, to - from)
  const raw = new Uint8Array(rows * (g.width + 1))
  for (let y = 0; y < rows; y++) raw.set(g.data.subarray((from + y) * g.width, (from + y + 1) * g.width), y * (g.width + 1) + 1)
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, g.width)
  view.setUint32(4, rows)
  header.set([8, 0, 0, 0, 0], 8)
  const signature = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
  const parts = [signature, chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array())]
  return Buffer.concat(parts)
}
