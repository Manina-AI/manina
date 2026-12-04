import type { Gray } from "../../pixels.ts"

/**
 * Where the pointer shows near (x, y), in thousandths of the screen: what differs there between a picture
 * taken with the pointer where `home` leaves it (`home`, in thousandths of this picture: a little in from the
 * left at the top when the screen is upright) and one taken after it moved. Undefined when what differs is not
 * the pointer. Sizes go by the picture's short side, which is the phone's width whichever way it is turned.
 */
export function pointerAt(before: Gray, after: Gray, x: number, y: number, home: readonly [number, number] = [130, 20]): [number, number] | undefined {
  if (before.width !== after.width || before.height !== after.height) return undefined
  const { width: w, height: h } = before
  const side = Math.min(w, h)
  const reach = Math.floor(side / 8)
  const left = Math.max(0, Math.floor((x * w) / 1000) - reach)
  const top = Math.max(0, Math.floor((y * h) / 1000) - reach)
  const right = Math.min(w, left + 2 * reach)
  const bottom = Math.min(h, top + 2 * reach)
  // `before` has the pointer at `home`: not the one sought.
  const [hx, hy, near] = [(home[0] * w) / 1000, (home[1] * h) / 1000, side * 0.05]
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -1, -1]
  for (let py = top; py < bottom; py++) {
    for (let px = left; px < right; px++) {
      if (Math.abs(px - hx) < near && Math.abs(py - hy) < near) continue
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
  const { width: w, height: h } = before
  const reach = Math.floor(Math.min(w, h) / 8)
  const left = Math.max(0, Math.floor((x * w) / 1000) - reach)
  const top = Math.max(0, Math.floor((y * h) / 1000) - reach)
  let changed = 0
  for (let py = top; py < Math.min(h, top + 2 * reach); py++)
    for (let px = left; px < Math.min(w, left + 2 * reach); px++)
      if (Math.abs(before.data[py * w + px]! - after.data[py * w + px]!) > 14) changed++
  return changed
}
