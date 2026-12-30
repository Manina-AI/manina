import type { Gray } from "../../pixels.ts"

/** The square searched near (x, y), in thousandths of the screen: a quarter of the width across, cut at the edges. */
function near({ width: w, height: h }: Gray, x: number, y: number, reach = Math.floor(w / 8)) {
  const left = Math.max(0, Math.floor((x * w) / 1000) - reach)
  const top = Math.max(0, Math.floor((y * h) / 1000) - reach)
  return { left, top, right: Math.min(w, left + 2 * reach), bottom: Math.min(h, top + 2 * reach) }
}

/**
 * Where the pointer shows near (x, y), in thousandths of the screen: what differs there between a picture
 * taken with the pointer in the top left corner and one taken after it moved. Undefined when what differs
 * is not the pointer.
 */
export function pointerAt(before: Gray, after: Gray, x: number, y: number, away?: [number, number], step = STEP): [number, number] | undefined {
  if (before.width !== after.width || before.height !== after.height) return undefined
  // The video's compression shifts the edges of text the pointer sits beside by a little: when that makes what
  // differs too wide for the pointer, it is looked for again among the pixels that differ by much (the disc itself).
  const found = discNear(before, after, x, y, step, away)
  return found.wide ? discNear(before, after, x, y, Math.max(34, step), away).at : found.at
}

/**
 * On a dark key the pointer can match the background. Only the part of a bright stroke under the disc dims.
 * Look for a chord nearly a diameter long, with the same stroke still bright beyond the rim. A disappearing
 * label, an entire digit changing shade or a change outside the aim cannot establish where the pointer is.
 */
export function dimmedStroke(before: Gray, after: Gray, x: number, y: number): [number, number] | undefined {
  const { width: w, height: h } = before
  if (w !== after.width || h !== after.height) return
  const [cx, cy] = [(x * w) / 1000, (y * h) / 1000]
  const reach = w * 0.05
  if (cy - reach < h * TOP || cy + reach >= h || cx - reach < 0 || cx + reach >= w) return
  let [x0, y0, x1, y1] = [w, h, -1, -1]
  let [dim, continued] = [0, 0]
  const bright = (i: number) => before.data[i]! > 200 && after.data[i]! > 200
  // Ignore compression noise, but reject any other strong change below the clock.
  for (let py = Math.ceil(h * TOP); py < h; py++) {
    for (let px = 0; px < w; px++) {
      const i = py * w + px
      const a = before.data[i]!
      const b = after.data[i]!
      if (Math.abs(a - b) < 48) continue
      if ((b > a && b > 100) || Math.hypot(px - cx, py - cy) > reach) return
      if (a < 180 || b < a * 0.4) continue
      dim++
      x0 = Math.min(x0, px), x1 = Math.max(x1, px), y0 = Math.min(y0, py), y1 = Math.max(y1, py)
      if (bright(i - 2) || bright(i + 2) || bright(i - 2 * w) || bright(i + 2 * w)) continued++
    }
  }
  const [dx, dy] = [x1 + 1 - x0, y1 + 1 - y0]
  if (dim < w * w * 0.00015 || continued < w * 0.005 || Math.min(dx, dy) < w * 0.006) return
  if (Math.max(dx, dy) < w * 0.033 || Math.hypot(dx, dy) > w * 0.065) return
  return [((x0 + x1 + 1) * 500) / w, ((y0 + y1 + 1) * 500) / h]
}

/** Half the side of the square left out where `before` has the pointer (`away`), as a share of the width: the disc and a little more. */
const AWAY_REACH = 0.035

/**
 * Whether the pointer at `away` leaves it to `pointerAt` to find the pointer at (x, y) once it got there: the square
 * left out there does not reach the disc there (2.25% of the width from its middle).
 */
export function clearOf({ width: w, height: h }: Gray, away: [number, number], x: number, y: number): boolean {
  return Math.max(Math.abs(x - away[0]) * w, Math.abs(y - away[1]) * h) / 1000 >= w * (AWAY_REACH + 0.025)
}

function discNear(before: Gray, after: Gray, x: number, y: number, step: number, away?: [number, number]): { at?: [number, number]; wide?: boolean } {
  const { width: w, height: h } = before
  const { left, top, right, bottom } = near(before, x, y)
  // `before` has the pointer where `home` leaves it, at the top a little in from the left, or where the last tap
  // left it (`away`): not the one sought.
  const corner = { left: Math.floor((w * 80) / 1000), right: Math.floor((w * 180) / 1000), bottom: Math.floor((h * 40) / 1000) }
  const reach = w * AWAY_REACH
  const gone = away && { left: (away[0] * w) / 1000 - reach, right: (away[0] * w) / 1000 + reach, top: (away[1] * h) / 1000 - reach, bottom: (away[1] * h) / 1000 + reach }
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -1, -1]
  for (let py = top; py < bottom; py++) {
    for (let px = left; px < right; px++) {
      if (py < corner.bottom && px >= corner.left && px < corner.right) continue
      if (gone && px >= gone.left && px < gone.right && py >= gone.top && py < gone.bottom) continue
      const i = py * w + px
      if (Math.abs(before.data[i]! - after.data[i]!) <= step) continue
      if (px < minX) minX = px
      if (px > maxX) maxX = px
      if (py < minY) minY = py
      if (py > maxY) maxY = py
    }
  }
  if (maxX < 0) return {}
  // The pointer is a disc 4.5% of the width across. Anything else that differs is the screen changing, or
  // the pointer melted into a control it hovers; a correction from that sent it off a circle it was on.
  const across = maxX + 1 - minX
  const down = maxY + 1 - minY
  // Stopped at the right edge (a move past a place near it): only part of the disc shows, as tall as ever. Its middle
  // is half its height in from the left of what shows.
  if (maxX === w - 1 && across < down && across >= down * 0.35 && down >= w * 0.033 && down <= w * 0.058) {
    return { at: [(minX + down / 2) * (1000 / w), ((minY + maxY + 1) / 2) * (1000 / h)] }
  }
  if (across < w * 0.033 || down < w * 0.033) return {}
  if (across > w * 0.058 || down > w * 0.058 || Math.abs(across - down) > w * 0.009) return { wide: true }
  return { at: [((minX + maxX + 1) / 2) * (1000 / w), ((minY + maxY + 1) / 2) * (1000 / h)] }
}

/** Whether a place `at` (thousandths) is inside the square `pointerAt` searches near (x, y). */
export function withinReach({ width: w, height: h }: Gray, at: [number, number], x: number, y: number): boolean {
  const reach = Math.floor(w / 8)
  return (Math.abs(at[0] - x) * w) / 1000 <= reach && (Math.abs(at[1] - y) * h) / 1000 <= reach
}

/**
 * The control the pointer lit up at (x, y), in thousandths: what differs near the place is one box, larger than the
 * disc and a control's size at most (30% of the width across and down), with the place in it. iOS draws the pointer
 * melted into a button it hovers (the round back button), off its middle and often not as a disc at all: it is on
 * the button, and a correction from what shows only moves it about on it. Rows and columns with a single changed
 * pixel (a digit of the clock redrawn) do not count, nor the top of the screen (TOP), nor the pointer's disc where it
 * was seen (`disc`, thousandths). An app icon on the Home Screen grows under the pointer, which melts into it: on our
 * test 13 Pro, Settings with its badge made a box 23% across and 25% down, and every tap on an icon was "not
 * confirmed" with a limit of 16%. The square searched is 40% of the width, so that a whole page changing fills it and
 * is not taken for a control.
 */
export function litAround(before: Gray, after: Gray, x: number, y: number, disc?: [number, number]): { left: number; top: number; right: number; bottom: number } | undefined {
  if (before.width !== after.width || before.height !== after.height) return undefined
  const { width: w, height: h } = before
  const { left, top: square, right, bottom } = near(before, x, y, Math.floor(w / 5))
  // Not the top (TOP), where the pointer at home lights up the clock.
  const top = Math.max(square, Math.ceil(h * TOP))
  if (top >= bottom) return undefined
  const cols = new Uint16Array(right - left)
  const rows = new Uint16Array(bottom - top)
  // The pointer's own disc, where it was seen, is not the control: iOS lights a button while the disc is still beside
  // it, and the two together made a box with the disc inside (on our test 13 Pro, Notes' compose button lit with the
  // disc below it; the click there missed the button).
  const [dx, dy, r] = disc ? [(disc[0] * w) / 1000, (disc[1] * h) / 1000, w * 0.03] : [0, 0, -1]
  for (let py = top; py < bottom; py++) {
    for (let px = left; px < right; px++) {
      if (Math.abs(before.data[py * w + px]! - after.data[py * w + px]!) <= STEP) continue
      if (Math.hypot(px - dx, py - dy) <= r) continue
      cols[px - left]!++
      rows[py - top]!++
    }
  }
  const span = (counts: Uint16Array) => [counts.findIndex((n) => n > 1), counts.findLastIndex((n) => n > 1)] as const
  const [x0, x1] = span(cols)
  const [y0, y1] = span(rows)
  if (x0 < 0 || y0 < 0) return undefined
  const [across, down] = [x1 + 1 - x0, y1 + 1 - y0]
  if (Math.max(across, down) <= w * 0.058 || across > w * 0.3 || down > w * 0.3) return undefined
  const box = { left: ((left + x0) * 1000) / w, right: ((left + x1 + 1) * 1000) / w, top: ((top + y0) * 1000) / h, bottom: ((top + y1 + 1) * 1000) / h }
  return box.left <= x && x <= box.right && box.top <= y && y <= box.bottom ? box : undefined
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
 * pointer arriving there, or leaving, shows as about a disc's worth. With `but`, the pointer seen there (in
 * thousandths) is left out: the disc and a little more around it.
 */
export function changedNear(before: Gray, after: Gray, x: number, y: number, but?: [number, number]): number {
  if (before.width !== after.width || before.height !== after.height) return 0
  const { width: w, height: h } = before
  const { left, top, right, bottom } = near(before, x, y)
  const reach = w * AWAY_REACH
  const [bx, by] = but ? [(but[0] * w) / 1000, (but[1] * h) / 1000] : [-Infinity, -Infinity]
  let changed = 0
  for (let py = top; py < bottom; py++)
    for (let px = left; px < right; px++)
      if (Math.abs(before.data[py * w + px]! - after.data[py * w + px]!) > 14 && (Math.abs(px - bx) > reach || Math.abs(py - by) > reach)) changed++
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
 * Undefined `at` when no such disc, or more than one, is there. A disc at `away` (where the last aim left the pointer,
 * the move starting from there) is the pointer that went from there, and is left out.
 */
export function pointerAnywhere(before: Gray, after: Gray, away?: [number, number]): { at?: [number, number]; moving: boolean } {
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
    const disc: [number, number] = [((minX + maxX + 1) / 2) * (1000 / w), ((minY + maxY + 1) / 2) * (1000 / h)]
    // Where the pointer was before (`away`, the place the last aim left it): the disc that went from there.
    if (away && Math.max(Math.abs(disc[0] - away[0]) * w, Math.abs(disc[1] - away[1]) * h) / 1000 < w * AWAY_REACH) continue
    discs.push(disc)
  }
  return discs.length === 1 ? { at: discs[0], moving: false } : { moving: false }
}

/**
 * Whether a back chevron ("<") is drawn just left of a piece of text (its box in fractions of the screen), as iOS
 * puts one before the name of the page a back button goes to. The text recognition often leaves the chevron out.
 * In a box as tall as the text and a little wider, left of it: the marks that stand out from the background reach
 * furthest left in the middle, and less far the further a row is from it, steadily, as in "<" and not in "+".
 */
export function chevronLeft(g: Gray, t: { left: number; top: number; right: number; bottom: number }): boolean {
  const { width: w, height: h } = g
  const tall = Math.max(4, (t.bottom - t.top) * h)
  const x1 = Math.floor(t.left * w) - 1
  const x0 = Math.max(0, Math.floor(x1 - 1.6 * tall))
  const y0 = Math.max(0, Math.floor(t.top * h - 0.25 * tall))
  const y1 = Math.min(h, Math.ceil(t.bottom * h + 0.25 * tall))
  if (x1 - x0 < 4 || y1 - y0 < 6) return false
  // The background: the commonest shade on the box's edge.
  const shades = new Map<number, number>()
  const edge = (x: number, y: number) => {
    const v = g.data[y * w + x]! >> 3
    shades.set(v, (shades.get(v) ?? 0) + 1)
  }
  for (let x = x0; x < x1; x++) edge(x, y0), edge(x, y1 - 1)
  for (let y = y0; y < y1; y++) edge(x0, y), edge(x1 - 1, y)
  const background = ([...shades.entries()].sort((a, b) => b[1] - a[1])[0]![0] << 3) + 4
  // Where the marks reach furthest left on each row. In "<" that moves steadily right with the distance from the
  // middle row, by half the distance or more: a straight line of the two, which "+" (one row out) is not.
  const rows: [number, number][] = []
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (Math.abs(g.data[y * w + x]! - background) <= 40) continue
      rows.push([y, x])
      break
    }
  }
  if (rows.length < tall * 0.6) return false
  const middle = (rows[0]![0] + rows.at(-1)![0]) / 2
  const pairs = rows.map(([y, x]) => [Math.abs(y - middle), x] as const)
  const n = pairs.length
  const md = pairs.reduce((a, [d]) => a + d, 0) / n
  const mx = pairs.reduce((a, [, x]) => a + x, 0) / n
  const sdd = pairs.reduce((a, [d]) => a + (d - md) ** 2, 0)
  const sxx = pairs.reduce((a, [, x]) => a + (x - mx) ** 2, 0)
  const sdx = pairs.reduce((a, [d, x]) => a + (d - md) * (x - mx), 0)
  if (!sdd || !sxx) return false
  const slope = sdx / sdd
  return slope > 0.3 && slope < 2 && (sdx * sdx) / (sdd * sxx) > 0.8
}
