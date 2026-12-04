import type { Gray } from "../../pixels.ts"

/** A box on the picture, in thousandths of it: left and top inside, right and bottom just outside. */
export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

/**
 * The square searched near (x, y), in thousandths of the screen: a quarter of the short side across (the
 * phone's width whichever way it is turned), cut at the edges.
 */
function near({ width: w, height: h }: Gray, x: number, y: number) {
  const reach = Math.floor(Math.min(w, h) / 8)
  const left = Math.max(0, Math.floor((x * w) / 1000) - reach)
  const top = Math.max(0, Math.floor((y * h) / 1000) - reach)
  return { left, top, right: Math.min(w, left + 2 * reach), bottom: Math.min(h, top + 2 * reach) }
}

/** Where `home` leaves the pointer on an upright screen: at the top a little in from the left. */
export const HOME_BOX: Box = { left: 80, top: 0, right: 180, bottom: 40 }

/**
 * Where the pointer shows near (x, y), in thousandths of the screen: what differs there between a picture
 * taken with the pointer where `home` leaves it and one taken after it moved. Nothing inside `homes` (boxes in
 * thousandths of this picture: HOME_BOX on an upright screen, and sideways each place `home` may leave it)
 * counts, so a pointer that left one is never taken for one that arrived. Undefined when what differs is not
 * the pointer. Sizes go by the picture's short side, which is the phone's width whichever way it is turned.
 */
export function pointerAt(before: Gray, after: Gray, x: number, y: number, homes: readonly Box[] = [HOME_BOX]): [number, number] | undefined {
  if (before.width !== after.width || before.height !== after.height) return undefined
  const { width: w, height: h } = before
  const side = Math.min(w, h)
  const { left, top, right, bottom } = near(before, x, y)
  const masks = homes.map((box) => ({
    left: Math.floor((w * box.left) / 1000),
    top: Math.floor((h * box.top) / 1000),
    right: Math.floor((w * box.right) / 1000),
    bottom: Math.floor((h * box.bottom) / 1000),
  }))
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -1, -1]
  for (let py = top; py < bottom; py++) {
    for (let px = left; px < right; px++) {
      if (masks.some((box) => py >= box.top && py < box.bottom && px >= box.left && px < box.right)) continue
      const i = py * w + px
      if (Math.abs(before.data[i]! - after.data[i]!) <= 14) continue
      if (px < minX) minX = px
      if (px > maxX) maxX = px
      if (py < minY) minY = py
      if (py > maxY) maxY = py
    }
  }
  if (maxX < 0) return undefined
  // The pointer is a disc 4.5% of the phone's width across. Anything else that differs is the screen changing,
  // or the pointer melted into a control it hovers; a correction from that sent it off a circle it was on.
  const across = maxX + 1 - minX
  const down = maxY + 1 - minY
  if (across < side * 0.033 || across > side * 0.058 || Math.abs(across - down) > side * 0.009) return undefined
  return [((minX + maxX + 1) / 2) * (1000 / w), ((minY + maxY + 1) / 2) * (1000 / h)]
}

/** Whether two screens differ by more than the pointer and the clock: thumbnails of 90 x 195. */
export function differs(before: Gray, after: Gray): boolean {
  if (before.data.length !== after.data.length) return true
  let moved = 0
  for (let i = 0; i < before.data.length; i++) if (Math.abs(before.data[i]! - after.data[i]!) > 24) moved++
  return moved > 60
}

/**
 * Pixels that differ near (x, y), in thousandths of the screen, within the reach `pointerAt` searches: the
 * pointer arriving there, or leaving, shows as about a disc's worth.
 */
export function changedNear(before: Gray, after: Gray, x: number, y: number): number {
  if (before.width !== after.width || before.height !== after.height) return 0
  const w = before.width
  const { left, top, right, bottom } = near(before, x, y)
  let changed = 0
  for (let py = top; py < bottom; py++)
    for (let px = left; px < right; px++)
      if (Math.abs(before.data[py * w + px]! - after.data[py * w + px]!) > 14) changed++
  return changed
}

/**
 * More than this share of a picture changing between two looks is the screen changing as a whole (a fade, a
 * turn, another scene, a video), not the pointer: such looks show nothing of where the pointer is.
 */
export const GLOBAL = 0.5

/** The share of the pixels that differ between two looks: 1 when they are not the same size. */
export function changedShare(before: Gray, after: Gray): number {
  if (before.width !== after.width || before.height !== after.height) return 1
  let changed = 0
  for (let i = 0; i < before.data.length; i++) if (Math.abs(before.data[i]! - after.data[i]!) > 14) changed++
  return changed / before.data.length
}

/**
 * The pointer-sized spots that differ between two looks, anywhere on them: their middles, in pixels. Bits far
 * smaller than the pointer (a digit of the clock) are left out. Undefined when the screen changed as a whole, or
 * a patch far larger than the pointer did: then nothing on them can be taken for it.
 */
export function blobs(before: Gray, after: Gray): [number, number][] | undefined {
  if (changedShare(before, after) > GLOBAL) return undefined
  const { width: w, height: h } = before
  const side = Math.min(w, h)
  const least = 0.4 * Math.PI * (side * 0.0225) ** 2
  const most = side * 0.15
  const differs = (i: number) => Math.abs(before.data[i]! - after.data[i]!) > 14
  const seen = new Uint8Array(w * h)
  const stack = new Int32Array(w * h)
  const found: [number, number][] = []
  for (let first = 0; first < w * h; first++) {
    if (seen[first] || !differs(first)) continue
    seen[first] = 1
    stack[0] = first
    let [top, count, minX, minY, maxX, maxY] = [1, 0, Infinity, Infinity, -1, -1]
    while (top) {
      const i = stack[--top]!
      const [x, y] = [i % w, Math.floor(i / w)]
      count++
      ;[minX, minY, maxX, maxY] = [Math.min(minX, x), Math.min(minY, y), Math.max(maxX, x), Math.max(maxY, y)]
      for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx++) {
          const j = ny * w + nx
          if (seen[j] || !differs(j)) continue
          seen[j] = 1
          stack[top++] = j
        }
      }
    }
    if (count < least) continue
    if (maxX + 1 - minX > most || maxY + 1 - minY > most) return undefined
    found.push([(minX + maxX + 1) / 2, (minY + maxY + 1) / 2])
  }
  return found
}

/** How far a move seen may turn from the move made: 25 degrees, as its cosine. */
const TURNED = Math.cos((25 * Math.PI) / 180)

/**
 * Whether the looks show the pointer following moves: `looks` is one look before the first of `steps` and one
 * after each, and each step the way the pointer should go on the picture, in its pixels. What differs between two
 * looks in a row must be pointer-sized spots: where it was and where it went. The spot two such pairs share is
 * where it was in the look between them, so which way it went is known from the second step on, and each of
 * those must go the way its step says (within 25 degrees: `TURNED`), as far as the others for their size (the
 * scale may be off, alike for all). The first step only shows where the pointer is: a look before it may come
 * late. Looks of other sizes, or a screen changing as a whole, show nothing. What comes back is where the pointer
 * is in each look from the second on, in pixels; undefined when it did not follow.
 */
export function follows(looks: readonly Gray[], steps: readonly (readonly [number, number])[]): [number, number][] | undefined {
  if (steps.length < 2 || looks.length !== steps.length + 1) return undefined
  const { width, height } = looks[0]!
  if (looks.some((look) => look.width !== width || look.height !== height)) return undefined
  const near = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!) <= Math.min(width, height) * 0.03
  const pairs: [number, number][][] = []
  for (let i = 0; i < steps.length; i++) {
    const spots = blobs(looks[i]!, looks[i + 1]!)
    if (!spots || (i > 0 && spots.length !== 2)) return undefined
    pairs.push(spots)
  }
  // Where the pointer is in each look from the second on.
  const at: [number, number][] = []
  for (let i = 1; i < pairs.length; i++) {
    const shared = pairs[i - 1]!.filter((a) => pairs[i]!.some((b) => near(a, b)))
    if (shared.length !== 1) return undefined
    at.push(shared[0]!)
  }
  const last = pairs.at(-1)!.filter((spot) => !near(spot, at.at(-1)!))
  if (last.length !== 1) return undefined
  at.push(last[0]!)
  const ratios: number[] = []
  for (let i = 1; i < steps.length; i++) {
    const [dx, dy] = [at[i]![0] - at[i - 1]![0], at[i]![1] - at[i - 1]![1]]
    const [ex, ey] = steps[i]!
    const [moved, meant] = [Math.hypot(dx, dy), Math.hypot(ex, ey)]
    if (!moved || !meant || (dx * ex + dy * ey) / (moved * meant) < TURNED) return undefined
    ratios.push(moved / meant)
  }
  return ratios.every((ratio) => ratio >= 0.5 && ratio <= 2) && Math.max(...ratios) <= 1.35 * Math.min(...ratios) ? at : undefined
}
