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
 * The share of a thumbnail's pixels (0 to 1) that differ between two screens: 1 when their sizes differ. Going home
 * or back changes 13% to 90% of it; the pointer, the clock and the AssistiveTouch button lighting up about 1%.
 */
export function changedShare(before: Gray, after: Gray): number {
  if (before.data.length !== after.data.length) return 1
  let moved = 0
  for (let i = 0; i < before.data.length; i++) if (Math.abs(before.data[i]! - after.data[i]!) > 24) moved++
  return moved / before.data.length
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
