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
