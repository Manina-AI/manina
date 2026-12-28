import { grayFromPng, type Gray } from "./pixels.ts"
import type { Shot } from "./shot.ts"

// A standard iPhone switch is a 51 × 31 pt capsule with a 27 pt white thumb at either end.
// Sample the thumb, exposed track and surrounding row separately. A flat button, a text row
// or a round icon should not have all three regions at the expected positions.
function capsule(g: Gray, x: number, y: number, r: number, side: number): boolean {
  const at = (dx: number, dy: number) => g.data[(y + Math.round(r * dy)) * g.width + x + Math.round(r * dx) * side]!
  const thumb = at(.65, 0)
  const track = at(-1, 0)
  if (thumb < 240 || track < 30 || thumb - track < 13) return false
  const row = at(0, -1.3)
  if (Math.abs(track - row) < 12) return false
  for (const sign of [-1, 1]) {
    if (at(.65, sign * .6) < 239 || at(.65 + sign * .55, 0) < 239) return false
    if (Math.abs(at(-1, sign * .57) - track) > 10 || Math.abs(at(-.54, sign * .57) - track) > 10) return false
    if (Math.abs(at(-1.55, sign * .78) - row) > 10 || Math.abs(at(0, sign * 1.3) - row) > 10) return false
  }
  return Math.abs(at(-1.35, 0) - track) <= 10 && Math.abs(at(-1.9, 0) - row) <= 10 && Math.abs(at(1.9, 0) - row) <= 10
}

/** Inspect the model's actual tap point in a portrait iPhone settings row, without another capture. */
export async function switchAt(shot: Shot, x: number, y: number): Promise<boolean> {
  if (shot.width >= shot.height || x < .7 * shot.width || x >= shot.width) return false
  const width = 270
  const scale = width / shot.width
  const image = new Bun.Image(Buffer.from(shot.base64, "base64"))
  const g = grayFromPng(await image.resize(width, Math.round(shot.height * scale)).png({ compressionLevel: 0 }).bytes())
  // At this resolution the track radius ranges from about 9 to 13 pixels across iPhone sizes.
  for (let r = 9; r <= 13; r++) {
    for (let cy = Math.max(2 * r, Math.ceil(y * scale - r)); cy <= Math.min(g.height - 2 * r, y * scale + r); cy++) {
      const dx = .65 * r + Math.sqrt(r * r - (cy - y * scale) ** 2)
      for (let cx = Math.max(2 * r, Math.ceil(x * scale - dx)); cx <= Math.min(width - 2 * r - 1, x * scale + dx); cx++) {
        if (capsule(g, cx, cy, r, 1) || capsule(g, cx, cy, r, -1)) return true
      }
    }
  }
  return false
}
