import { InputError } from "./hid.ts"
import type { Token } from "../view.ts"

// Only the active Zoom menu offering to zoom out is positive evidence.
// An app's zoom button, Maximum Zoom Level and a normal mirror are inconclusive.
export function magnified(tokens: readonly Token[]): boolean {
  const row = (label: RegExp) => tokens.find(t => label.test(t.text.trim()))
  const out = row(/^zoom out$/i)
  const region = row(/^choose region$/i)
  const filter = row(/^choose filter$/i)
  if (!out || !region || !filter || row(/^zoom in$/i)) return false
  const column = (t: Token) => Math.abs((t.left + t.right) - (out.left + out.right)) < 0.18
  return column(region) && column(filter) && out.bottom < region.top && region.bottom < filter.top && filter.top - out.bottom < 0.5
}

type Point = readonly [number, number]
type Orientation = "portrait" | "landscape-left" | "landscape-right"
type Contact = { id: 1 | 2; at: Point }

// AirPlay gives us the frame dimensions, but no indication of which side is up.
// Landscape left means the top of the phone is on the left of the picture.
export function orientation(width: number, height: number, side?: "left" | "right"): Orientation {
  if (width <= height) return "portrait"
  return (process.env.MANINA_IPHONE_LANDSCAPE ?? side) === "right" ? "landscape-right" : "landscape-left"
}

/** Frame pixels to the digitizer's fixed portrait axes, including both screen edges. */
export function absolute([x, y]: Point, [width, height]: Point, turn: Orientation): Point {
  const scale = (n: number, size: number) => Math.round(Math.min(1, Math.max(0, n / (size - 1))) * 10000)
  const u = scale(x, width)
  const v = scale(y, height)
  if (turn === "landscape-left") return [10000 - v, u]
  if (turn === "landscape-right") return [v, 10000 - u]
  return [u, v]
}

/** Two six-byte Finger slots followed by Contact Count. The characteristic supplies report ID 4. */
export function touchFrame(contacts: readonly Contact[], phase: "down" | "lift" | "clear" = "down"): Uint8Array {
  if (!contacts.length || contacts.length > 2 || new Set(contacts.map(c => c.id)).size !== contacts.length) throw new InputError("invalid touch contacts")
  const bytes = new Uint8Array(13)
  const view = new DataView(bytes.buffer)
  // Keep both identifiers and positions through lift and clear, even with only one finger.
  const first = contacts[0]!
  const second = contacts[1] ?? { id: first.id === 1 ? 2 : 1, at: first.at }
  for (const [slot, { id, at: [x, y] }] of [first, second].entries()) {
    if (![x, y].every(n => Number.isInteger(n) && n >= 0 && n <= 10000)) throw new InputError("invalid touch position")
    const offset = 6 * slot
    if (slot < contacts.length && phase !== "clear") bytes[offset] = phase === "lift" ? 2 : 3
    bytes[offset + 1] = id
    view.setUint16(offset + 2, x, true)
    view.setUint16(offset + 4, y, true)
  }
  bytes[12] = phase === "clear" ? 0 : contacts.length
  return bytes
}

type Send = (data: Uint8Array, guard?: () => void) => Promise<void>

/** Paths in report units. A gesture stays on the radio queue through both release frames. */
export async function gesture(
  send: Send, paths: readonly (readonly Point[])[], hold: number, duration: number, dwell: number,
  guard: () => void, sleep: (ms: number) => Promise<unknown> = Bun.sleep,
): Promise<void> {
  if (!paths.length || paths.length > 2 || paths.some(p => !p.length)) throw new InputError("expected one or two fingers")
  const contacts: Contact[] = paths.map((path, i) => ({ id: i === 0 ? 1 : 2, at: path[0]! }))
  const steps = Math.ceil(duration / 12)
  guard()
  try {
    await send(touchFrame(contacts), guard)
    if (hold) await sleep(hold)
    for (let step = 1; step <= steps; step++) {
      await sleep(duration / steps)
      guard()
      for (const [i, path] of paths.entries()) {
        const t = (step / steps) * (path.length - 1)
        const from = path[Math.floor(t)]!
        const to = path[Math.ceil(t)]!
        const mix = (a: number, b: number) => Math.round(a + (b - a) * (t % 1))
        contacts[i]!.at = [mix(from[0], to[0]), mix(from[1], to[1])]
      }
      await send(touchFrame(contacts), guard)
    }
    if (dwell) await sleep(dwell)
  } finally {
    // The down report may have arrived even if its acknowledgement did not.
    try {
      await send(touchFrame(contacts, "lift"))
    } finally {
      await sleep(12)
      await send(touchFrame(contacts, "clear"))
    }
  }
}
