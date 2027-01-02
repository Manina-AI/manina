import { grayFromPng, type Gray } from "./pixels.ts"
import type { Shot } from "./shot.ts"

export type Track = { left: number; right: number; radius: number; x: number; y: number }

/**
 * Restrict refinement to the horizontal control the model chose. A light system slider has
 * two flat runs (filled and unfilled) separated by the white thumb. Reject ambiguous rows.
 */
export function trackAt(g: Gray, x: number, y: number): Track | undefined {
  const w = g.width
  const rows: Track[] = []
  for (let j = Math.max(0, Math.round(y - w / 40)); j <= Math.min(g.height - 1, y + w / 40); j++) {
    const row = g.data.subarray(j * w, (j + 1) * w)
    const spans: [number, number][] = []
    for (let i = 0; i < w;) {
      if (row[i]! >= 253) { i++; continue }
      const start = i
      while (i < w && row[i]! < 253) i++
      if (i - start > w / 22) spans.push([start, i])
    }
    for (const [i, [left, a]] of spans.entries()) {
      const next = spans[i + 1]
      if (!next) continue
      const [b, right] = next
      if (x < left || x > right || right - left < w * .45 || b - a < w * .055 || b - a > w * .13) continue
      const fill = row.slice(left + 9, a - 9)
      const rest = row.slice(b + 9, right - 9)
      if (Math.max(...fill) > 200 || Math.min(...rest) < 210 || Math.max(...fill) - Math.min(...fill) > 80) continue
      const radius = (b - a) / 2
      rows.push({ radius, left: left + radius, right: right - radius, x: a + radius, y: j })
    }
  }
  if (rows.length < 3) return
  const mid = rows[Math.floor(rows.length / 2)]!
  if (rows.some(r => Math.abs(r.x - mid.x) > w / 50 || Math.abs(r.right - mid.right) > w / 50 || Math.abs(r.left - mid.left) > w / 50)) return
  return mid
}

export async function readTrack(shot: Shot, point: { x: number; y: number } | Track) {
  const png = await new Bun.Image(Buffer.from(shot.base64, "base64")).png().bytes()
  const g = grayFromPng(png)
  if (!("radius" in point)) return trackAt(g, point.x, point.y)
  // After release the pointer can cover the trailing edge of the thumb. Keep the
  // original geometry and read the end of the fill on several adjacent scan lines.
  const { left, right, radius, y } = point
  const ends: number[] = []
  for (let j = y - 2; j <= y + 2; j++) {
    const row = g.data.subarray(j * g.width, (j + 1) * g.width)
    let i = Math.round(left)
    while (i < right && row[i]! < 205) i++
    if (i < left + 4 || i + 2 * radius >= right || row[i + 4]! < 235) continue
    const rest = row.slice(Math.round(right), Math.round(right + radius / 2))
    if (!rest.length || rest.some(v => v < 210 || v >= 253)) continue
    ends.push(i + radius)
  }
  if (ends.length < 3 || Math.max(...ends) - Math.min(...ends) > radius / 3) return
  return { ...point, x: ends.sort((a, b) => a - b)[Math.floor(ends.length / 2)]! }
}
