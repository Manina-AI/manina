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

/** The top of the screen left out when the pointer is sought anywhere: `home` leaves it there, and the clock is there. */
const TOP = 0.05
/** Pixels that differ by more than this between two pictures are a change (as in `pointerAt`). */
const STEP = 14

/** The share of the pixels below the top (TOP) that differ between two pictures of one size: 1 when their sizes differ. */
export function movedShare(before: Gray, after: Gray): number {
  if (before.width !== after.width || before.height !== after.height) return 1
  const start = Math.ceil(before.height * TOP) * before.width
  let moved = 0
  for (let i = start; i < before.data.length; i++) if (Math.abs(before.data[i]! - after.data[i]!) > STEP) moved++
  return moved / (before.data.length - start)
}

/**
 * Where the pointer shows anywhere below the top of the screen, in thousandths: the one pointer-sized disc that
 * differs between a picture taken with the pointer at `home` and one taken after it moved. `moving`: more than
 * the pointer and the AssistiveTouch button changed (a video, an animation), so nothing found there is trusted.
 * Undefined `at` when no such disc, or more than one, is there.
 */
export function pointerAnywhere(before: Gray, after: Gray): { at?: [number, number]; moving: boolean } {
  if (before.width !== after.width || before.height !== after.height) return { moving: true }
  const { width: w, height: h } = before
  const top = Math.ceil(h * TOP)
  // Cells of 4 by 4 pixels, on when a pixel in them changed; discs are cells that touch, measured in pixels after.
  const cell = 4
  const [cw, ch] = [Math.ceil(w / cell), Math.ceil(h / cell)]
  const on = new Uint8Array(cw * ch)
  let changed = 0
  for (let y = top; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (Math.abs(before.data[y * w + x]! - after.data[y * w + x]!) <= STEP) continue
      changed++
      on[Math.floor(y / cell) * cw + Math.floor(x / cell)] = 1
    }
  }
  if (changed / ((h - top) * w) > 0.02) return { moving: true }
  const discs: [number, number][] = []
  const seen = new Uint8Array(cw * ch)
  const stack: number[] = []
  for (let start = 0; start < on.length; start++) {
    if (!on[start] || seen[start]) continue
    let [x0, y0, x1, y1] = [cw, ch, -1, -1]
    stack.push(start)
    seen[start] = 1
    while (stack.length) {
      const i = stack.pop()!
      const [cx, cy] = [i % cw, Math.floor(i / cw)]
      x0 = Math.min(x0, cx), x1 = Math.max(x1, cx), y0 = Math.min(y0, cy), y1 = Math.max(y1, cy)
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const [nx, ny] = [cx + dx, cy + dy]
          if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue
          const n = ny * cw + nx
          if (on[n] && !seen[n]) (seen[n] = 1), stack.push(n)
        }
      }
    }
    // Too big or too small in cells already: not the pointer.
    if ((x1 + 1 - x0) * cell > w * 0.07 || (y1 + 1 - y0) * cell > w * 0.07) continue
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -1, -1]
    for (let py = Math.max(top, y0 * cell); py < Math.min(h, (y1 + 1) * cell); py++) {
      for (let px = x0 * cell; px < Math.min(w, (x1 + 1) * cell); px++) {
        if (Math.abs(before.data[py * w + px]! - after.data[py * w + px]!) <= STEP) continue
        minX = Math.min(minX, px), maxX = Math.max(maxX, px), minY = Math.min(minY, py), maxY = Math.max(maxY, py)
      }
    }
    const across = maxX + 1 - minX
    const down = maxY + 1 - minY
    if (across < w * 0.033 || across > w * 0.058 || Math.abs(across - down) > w * 0.009) continue
    discs.push([((minX + maxX + 1) / 2) * (1000 / w), ((minY + maxY + 1) / 2) * (1000 / h)])
  }
  return discs.length === 1 ? { at: discs[0], moving: false } : { moving: false }
}
