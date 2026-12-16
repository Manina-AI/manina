import type { Gray } from "../../pixels.ts"

/**
 * Following what a drag carries: the square of the screen under the pointer when it pressed (an app icon, a slider's
 * knob) is looked for near where the pointer should be, and where it is found is where the pointer is. The pointer
 * itself is not looked for: on a Home Screen in jiggle mode every icon moves, and the pointer's disc sits on the icon
 * it carries, so no picture differs only by the disc.
 */
export interface Patch {
  /** Its side, in pixels of the picture it was cut from. */
  side: number
  /** The picture's width and height, for thousandths. */
  width: number
  height: number
  data: Uint8Array
}

/** The side of the square, as a share of the screen's width: about two thirds of an app icon on an iPhone. */
const SIDE = 0.12
/** How plain a square may be and still be followed: its mean difference from its own mean, out of 255. */
const PLAIN = 10
/**
 * The mean difference, out of 255, under which the square may be taken to be found, and how much better than the
 * best place elsewhere it must be. On our test 13 Pro, a lifted grey Settings icon came to 30 at its place and 41
 * at the next best place; a carried Discord icon 12 and 49.
 */
const FOUND = 40
const CLEARER = 0.85

/** The square of `g` around (x, y) in thousandths; none at the edge, or where the screen is too plain to follow. */
export function patchAt(g: Gray, x: number, y: number): Patch | undefined {
  const side = Math.round(g.width * SIDE)
  const left = Math.round((x * g.width) / 1000 - side / 2)
  const top = Math.round((y * g.height) / 1000 - side / 2)
  if (left < 0 || top < 0 || left + side > g.width || top + side > g.height) return undefined
  const data = new Uint8Array(side * side)
  for (let row = 0; row < side; row++) data.set(g.data.subarray((top + row) * g.width + left, (top + row) * g.width + left + side), row * side)
  const mean = data.reduce((sum, v) => sum + v, 0) / data.length
  const spread = data.reduce((sum, v) => sum + Math.abs(v - mean), 0) / data.length
  return spread < PLAIN ? undefined : { side, width: g.width, height: g.height, data }
}

/** The mean difference between the patch and `g` with its top left at (left, top), every second pixel. */
function differenceAt(p: Patch, g: Gray, left: number, top: number): number {
  let [sum, n] = [0, 0]
  for (let row = 0; row < p.side; row += 2) {
    const at = (top + row) * g.width + left
    for (let col = 0; col < p.side; col += 2, n++) sum += Math.abs(p.data[row * p.side + col]! - g.data[at + col]!)
  }
  return sum / n
}

/**
 * Where the patch is on `g` near (x, y) in thousandths, within `reach` of the width each way: its centre in
 * thousandths, or undefined when nothing there is close enough to it.
 */
export function findPatch(p: Patch, g: Gray, x: number, y: number, reach = 0.2): [number, number] | undefined {
  if (g.width !== p.width || g.height !== p.height) return undefined
  const span = Math.round(g.width * reach)
  const cx = Math.round((x * g.width) / 1000 - p.side / 2)
  const cy = Math.round((y * g.height) / 1000 - p.side / 2)
  const [x0, x1] = [Math.max(0, cx - span), Math.min(g.width - p.side, cx + span)]
  const [y0, y1] = [Math.max(0, cy - span), Math.min(g.height - p.side, cy + span)]
  let best = { score: Infinity, left: 0, top: 0 }
  const look = (left: number, top: number) => {
    const score = differenceAt(p, g, left, top)
    if (score < best.score) best = { score, left, top }
  }
  for (let top = y0; top <= y1; top += 3) for (let left = x0; left <= x1; left += 3) look(left, top)
  const coarse = { ...best }
  for (let top = Math.max(y0, coarse.top - 2); top <= Math.min(y1, coarse.top + 2); top++) {
    for (let left = Math.max(x0, coarse.left - 2); left <= Math.min(x1, coarse.left + 2); left++) look(left, top)
  }
  if (best.score > FOUND) return undefined
  // The best place more than a side away from it: a plain stretch of wallpaper is near as good as anywhere.
  let other = Infinity
  for (let top = y0; top <= y1; top += 3) {
    for (let left = x0; left <= x1; left += 3) {
      if (Math.hypot(left - best.left, top - best.top) >= p.side) other = Math.min(other, differenceAt(p, g, left, top))
    }
  }
  if (best.score > other * CLEARER) return undefined
  return [((best.left + p.side / 2) * 1000) / g.width, ((best.top + p.side / 2) * 1000) / g.height]
}
