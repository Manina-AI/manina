/**
 * Measuring a phone's pointer travel from the mirrored picture. A position is sent as one relative move from the
 * pointer's home (where `home` leaves it, at the top, as far left as the rounded corner lets it); at the speed
 * `point` moves at there is no acceleration, so where the pointer shows is a straight line of the units moved:
 * x = (ux - x0) * 1000 / width, y = uy * 1000 / height, in thousandths of the screen.
 */

/** x0, width, height in `move` units: x0 is where the left edge is from home, the others the screen's full travel. */
export type Travel = [x0: number, width: number, height: number]

export const MIN_TRAVEL_WIDTH = 100

/** One look: the units moved from home, and where the pointer showed, in thousandths. */
export interface Sample {
  units: [number, number]
  seen: [number, number]
}

/** The places the aim is tested at, in thousandths: a quarter in from each side, through the middle. */
export const AIM: [number, number][] = [
  [250, 500],
  [750, 500],
  [500, 250],
  [500, 750],
]

/**
 * More places, looked at when the pointer showed at fewer than three of AIM: over an app's icon or a row of a list
 * the pointer melts into it and no disc is seen, and a Home Screen full of icons can hide it at all four. These lie
 * between the columns of icons, at other heights.
 */
export const AIM_MORE: [number, number][] = [
  [250, 620],
  [750, 620],
  [250, 750],
  [750, 750],
  [500, 620],
  [250, 380],
  [750, 380],
  [500, 880],
]

/**
 * Three of the places seen to test a line at: the leftmost, the rightmost, and the one farthest up or down from
 * them (two across and one down, as far apart as what was seen allows).
 */
export function spreadThree(seen: number[], spots: [number, number][]): number[] {
  if (seen.length <= 3) return seen
  const by = (pick: (a: number, b: number) => boolean) => seen.reduce((a, i) => (pick(spots[i]![0], spots[a]![0]) ? i : a))
  const left = by((x, best) => x < best)
  const right = seen.filter((i) => i !== left).reduce((a, i) => (spots[i]![0] > spots[a]![0] ? i : a))
  const level = (spots[left]![1] + spots[right]![1]) / 2
  const rest = seen.filter((i) => i !== left && i !== right)
  const third = rest.reduce((a, i) => (Math.abs(spots[i]![1] - level) > Math.abs(spots[a]![1] - level) ? i : a))
  return [left, right, third]
}

/** How far off (in units) a sample may be from the line through all of them, and the aim from its place. */
export const FIT_UNITS = 5
export const AIM_UNITS = 6

/**
 * The travel that fits the samples best: x by least squares with an offset, y through home (the travel has no y
 * offset). With it, how far (in units) the worst sample is from its line. Undefined with fewer than three samples,
 * or when they do not spread.
 */
export function fitTravel(samples: Sample[]): { travel: Travel; off: number } | undefined {
  if (samples.length < 3) return undefined
  const n = samples.length
  const sx = samples.map((s) => s.seen[0])
  const ux = samples.map((s) => s.units[0])
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / n
  const [mx, mu] = [mean(sx), mean(ux)]
  const spread = sx.reduce((a, x) => a + (x - mx) ** 2, 0)
  const yy = samples.reduce((a, s) => a + s.seen[1] ** 2, 0)
  if (spread < 1000 || yy < 1000) return undefined
  const slope = sx.reduce((a, x, i) => a + (x - mx) * (ux[i]! - mu), 0) / spread
  const x0 = mu - slope * mx
  const down = samples.reduce((a, s) => a + s.seen[1] * s.units[1], 0) / yy
  const off = Math.max(...samples.map((s) => Math.max(Math.abs(s.units[0] - (x0 + slope * s.seen[0])), Math.abs(s.units[1] - down * s.seen[1]))))
  return { travel: [Math.round(x0), Math.round(slope * 1000), Math.round(down * 1000)], off }
}

/**
 * `fitTravel`, leaving out the look farthest from the line while more than three are left and the line is still off
 * by more than FIT_UNITS: one look can be of something else that changed (a badge, the pointer melted into a button).
 */
export function fitAmong(samples: Sample[]): { travel: Travel; off: number } | undefined {
  let kept = samples
  for (;;) {
    const fit = fitTravel(kept)
    if (!fit || fit.off <= FIT_UNITS || kept.length <= 3) return fit
    const [x0, width, height] = fit.travel
    const far = (s: Sample) => Math.max(Math.abs(s.units[0] - (x0 + (width * s.seen[0]) / 1000)), Math.abs(s.units[1] - (height * s.seen[1]) / 1000))
    const worst = kept.reduce((a, s) => (far(s) > far(a) ? s : a))
    kept = kept.filter((s) => s !== worst)
  }
}

/** Whether a round of aims tests a travel: three of the four places seen at least, and every one seen within `within` units. */
export function landed(off: number[], within = AIM_UNITS): boolean {
  const seen = off.filter(Number.isFinite)
  return seen.length >= 3 && seen.every((units) => units < within)
}

/**
 * Whether a measurement that came out only approximately may take the place of the travel in use. Not over one
 * measured exactly: on our test 8 Plus, a re-measure made while the pointer could not be seen on the picture saved a
 * line through looks of something else (-2 835 1644, then -7 547 986, in place of 1 529 947), and every tap after it
 * missed. The exact one stays; a re-measure that lands, or setting it by hand, still replaces it.
 */
export function approximateReplaces(from: string, approximate?: boolean): boolean {
  return from !== "measured" || Boolean(approximate)
}

/**
 * Whether a measured travel can be a phone's: home a little in from the left (the screen's rounded corner), or on the
 * left edge on a screen with square corners (an iPhone 8 Plus: there the fit puts it a few units either side of 0, up to
 * FIT_UNITS), and the travel as tall as an iPhone is for how wide it is. Faster or slower tracking scales it all, so the
 * size alone is left wide.
 */
export function plausible([x0, width, height]: Travel): boolean {
  return width >= MIN_TRAVEL_WIDTH && width <= 2500 && height / width >= 1.6 && height / width <= 2.4 && x0 <= FIT_UNITS && -x0 < width * 0.3
}

/**
 * An iPhone on its side can show a portrait Home Screen. Its mouse still moves along the desk:
 * moving right goes up the picture when the top of the phone faces right. Undo each possible
 * turn and require a fit on both axes, including the short edge starting at zero.
 */
export function pointerTurn(samples: Sample[]): "left" | "right" | undefined {
  if (samples.length < 3) return
  const across = samples.map(s => s.seen[0])
  const down = samples.map(s => s.seen[1])
  if (Math.max(...across) - Math.min(...across) < 100 || Math.max(...down) - Math.min(...down) < 80) return
  for (const side of ["left", "right"] as const) {
    const fit = fitTravel(samples.map(({ units, seen: [x, y] }) => ({ units, seen: side === "right" ? [1000 - y, x] : [y, 1000 - x] })))
    if (!fit || fit.off > 2 * FIT_UNITS) continue
    const [offset, long, short] = fit.travel
    if (offset <= FIT_UNITS && -offset < long * 0.15 && plausible([0, short, long])) return side
  }
}

/** The units from home that bring the pointer to (x, y) thousandths with `travel`, as `point` sends them. */
export function unitsTo([x0, width, height]: Travel, [x, y]: [number, number]): [number, number] {
  return [x0 + Math.floor((x * width) / 1000), Math.floor((y * height) / 1000)]
}

/** How far off (in units, the larger of across and down) the pointer showed from where it was aimed with `travel`. */
export function aimOff([, width, height]: Travel, place: [number, number], seen: [number, number]): number {
  return Math.max(Math.abs(((place[0] - seen[0]) * width) / 1000), Math.abs(((place[1] - seen[1]) * height) / 1000))
}
