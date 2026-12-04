import type { Gray } from "../../pixels.ts"

/** The square searched near (x, y), in thousandths of the screen: a quarter of the width across, cut at the edges. */
function near({ width: w, height: h }: Gray, x: number, y: number) {
  const reach = Math.floor(w / 8)
  const left = Math.max(0, Math.floor((x * w) / 1000) - reach)
  const top = Math.max(0, Math.floor((y * h) / 1000) - reach)
  return { left, top, right: Math.min(w, left + 2 * reach), bottom: Math.min(h, top + 2 * reach) }
}

/**
 * Where the pointer shows near (x, y), in thousandths of the screen: what differs there between a picture
 * taken with the pointer in the top left corner and one taken after it moved. Undefined when what differs
 * is not the pointer.
 */
export function pointerAt(before: Gray, after: Gray, x: number, y: number): [number, number] | undefined {
  if (before.width !== after.width || before.height !== after.height) return undefined
  const { width: w, height: h } = before
  const { left, top, right, bottom } = near(before, x, y)
  // `before` has the pointer where `home` leaves it, at the top a little in from the left: not the one sought.
  const corner = { left: Math.floor((w * 80) / 1000), right: Math.floor((w * 180) / 1000), bottom: Math.floor((h * 40) / 1000) }
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -1, -1]
  for (let py = top; py < bottom; py++) {
    for (let px = left; px < right; px++) {
      if (py < corner.bottom && px >= corner.left && px < corner.right) continue
      const i = py * w + px
      if (Math.abs(before.data[i]! - after.data[i]!) <= 14) continue
      if (px < minX) minX = px
      if (px > maxX) maxX = px
      if (py < minY) minY = py
      if (py > maxY) maxY = py
    }
  }
  if (maxX < 0) return undefined
  // The pointer is a disc 4.5% of the width across. Anything else that differs is the screen changing, or
  // the pointer melted into a control it hovers; a correction from that sent it off a circle it was on.
  const across = maxX + 1 - minX
  const down = maxY + 1 - minY
  if (across < w * 0.033 || across > w * 0.058 || Math.abs(across - down) > w * 0.009) return undefined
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

// Sideways (the screen turned): what main does not do. Nothing above is changed for it.

/** A box on the picture, in thousandths of it: left and top inside, right and bottom just outside. */
export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

/** The square searched near (x, y), in thousandths of the screen: a quarter of the width across, cut at the edges, as on main. */
/** Where `home` leaves the pointer on an upright screen: at the top a little in from the left. */
export const HOME_BOX: Box = { left: 80, top: 0, right: 180, bottom: 40 }

/**
 * Sideways, where the pointer shows near (x, y), in thousandths of the screen: as `pointerAt` finds it, with
 * nothing inside `homes` counted (boxes in thousandths of this picture: each place `home` may have left it, and
 * where it was before it moved), so a pointer that left one is never taken for one that arrived; and as small as
 * a sideways pointer is (its size goes by the phone's width, the picture's short side), as large as main takes it.
 */
export function sidePointerAt(before: Gray, after: Gray, x: number, y: number, homes: readonly Box[] = [HOME_BOX]): [number, number] | undefined {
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
  // or the pointer melted into a control it hovers; a correction from that sent it off a circle it was on. Sideways
  // it may be as small as that and as large as main takes it (main sizes by the picture's width).
  const across = maxX + 1 - minX
  const down = maxY + 1 - minY
  if (across < side * 0.033 || across > w * 0.058 || Math.abs(across - down) > w * 0.009) return undefined
  return [((minX + maxX + 1) / 2) * (1000 / w), ((minY + maxY + 1) / 2) * (1000 / h)]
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

/** A patch that differs between two looks: its middle and its size, in pixels. */
export interface Spot {
  x: number
  y: number
  across: number
  down: number
}

/**
 * The patches that differ between two looks, anywhere on them, of any size: bits far smaller than the pointer (a
 * digit of the clock) are left out. Undefined when the screen changed as a whole: then nothing on them can be
 * taken for the pointer.
 */
export function blobs(before: Gray, after: Gray): Spot[] | undefined {
  if (changedShare(before, after) > GLOBAL) return undefined
  const { width: w, height: h } = before
  const least = 0.4 * Math.PI * (Math.min(w, h) * 0.0225) ** 2
  const differs = (i: number) => Math.abs(before.data[i]! - after.data[i]!) > 14
  const seen = new Uint8Array(w * h)
  const stack = new Int32Array(w * h)
  const found: Spot[] = []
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
    if (count >= least) found.push({ x: (minX + maxX + 1) / 2, y: (minY + maxY + 1) / 2, across: maxX + 1 - minX, down: maxY + 1 - minY })
  }
  return found
}

/** How far a move seen may turn from the move made: 25 degrees, as its cosine. */
const TURNED = Math.cos((25 * Math.PI) / 180)

/**
 * Whether the looks show the pointer following moves, found by its motion: `looks` is one look before the first of
 * `steps` and one after each, and each step the way the pointer should go on the picture, in its pixels. Between
 * two looks in a row the pointer shows as two pointer-sized patches, where it was and where it went; anything else
 * that changes (an animated game, a video) is left aside, whatever its size. The pointer is the one chain of such
 * patches, a patch of one pair being the start of the next and changing in no other pair (where it is in one look
 * it is in no other), whose moves from the second step on each go the way
 * their step says (within 25 degrees: `TURNED`) and as far as the others for their size (the scale may be off,
 * alike for all). The first step only shows where the pointer is: a look before it may come late. More than one
 * chain that ends elsewhere, looks of other sizes, or a screen changing as a whole: nothing is taken. What comes
 * back is where the pointer is in each look from the second on, in pixels; undefined when it did not follow.
 */
export function follows(looks: readonly Gray[], steps: readonly (readonly [number, number])[]): [number, number][] | undefined {
  if (steps.length < 2 || looks.length !== steps.length + 1) return undefined
  const { width, height } = looks[0]!
  if (looks.some((look) => look.width !== width || look.height !== height)) return undefined
  const side = Math.min(width, height)
  // The pointer is a disc 4.5% of the phone's width across: a patch of it is about that, either way.
  const disc = side * 0.045
  const pointerSized = (spot: Spot) => [spot.across, spot.down].every((size) => size >= 0.6 * disc && size <= 1.5 * disc)
  const spots: [number, number][][] = []
  for (let i = 0; i < steps.length; i++) {
    const found = blobs(looks[i]!, looks[i + 1]!)
    if (!found) return undefined
    spots.push(found.filter(pointerSized).map((spot) => [spot.x, spot.y]))
  }
  const near = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!) <= side * 0.03
  const along = (from: readonly number[], to: readonly number[], [ex, ey]: readonly [number, number]) => {
    const [dx, dy] = [to[0]! - from[0]!, to[1]! - from[1]!]
    const [moved, meant] = [Math.hypot(dx, dy), Math.hypot(ex, ey)]
    return moved > 0 && meant > 0 && (dx * ex + dy * ey) / (moved * meant) >= TURNED
  }
  // Where the pointer is in look `i` (from the second on) it shows arriving in pair i - 1 and leaving in pair i, and
  // in no other pair: something there that changes in other pairs too (a sparkle, a loop) is not it.
  const changedIn = (place: readonly number[], pair: number) => spots[pair]?.some((spot) => near(spot, place)) ?? false
  const only = (place: readonly number[], look: number) =>
    changedIn(place, look - 1) && (look === steps.length || changedIn(place, look)) && spots.every((_, pair) => pair === look - 1 || pair === look || !changedIn(place, pair))
  // Each chain: where the pointer is in the looks from the second on, so far.
  let chains: [number, number][][] = spots[0]!.filter((a) => only(a, 1)).map((a) => [a])
  for (let i = 1; i < steps.length; i++) {
    chains = chains.flatMap((chain) =>
      spots[i]!.filter((to) => !near(to, chain.at(-1)!) && along(chain.at(-1)!, to, steps[i]!) && only(to, i + 1)).map((to) => [...chain, to]),
    )
  }
  const steady = chains.filter((chain) => {
    const ratios = chain.slice(1).map((to, i) => Math.hypot(to[0] - chain[i]![0], to[1] - chain[i]![1]) / Math.hypot(...steps[i + 1]!))
    return ratios.every((ratio) => ratio >= 0.5 && ratio <= 2) && Math.max(...ratios) <= 1.35 * Math.min(...ratios)
  })
  const end = steady[0]?.at(-1)
  if (!end || steady.some((chain) => !near(chain.at(-1)!, end))) return undefined
  return steady[0]
}
