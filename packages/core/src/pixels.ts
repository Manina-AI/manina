import { inflateSync } from "node:zlib"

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
  let prev = new Uint8Array(stride)
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    for (let i = 0; i < stride; i++) {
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
    }
    prev = row
  }
  return { width, height, data }
}
