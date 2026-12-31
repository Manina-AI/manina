import { InputError } from "./hid.ts"
import type { Token } from "../view.ts"

// Only the active Zoom menu offering to zoom out is positive evidence.
// An app's zoom button, Maximum Zoom Level and a normal mirror are inconclusive.
export function zoomMenu(tokens: readonly Token[]): "out" | "in" | "unclear" | undefined {
  const row = (label: RegExp) => tokens.find(t => label.test(t.text.trim()))
  const out = row(/^(zoom out|缩小|縮小)$/i)
  const into = row(/^(zoom in|放大)$/i)
  const region = row(/^(choose region|选取区域|選取區域|选择区域|選擇區域)$/i)
  const filter = row(/^(choose filter|选取滤镜|選取濾鏡|选择滤镜|選擇濾鏡)$/i)
  if (!region || !filter) return
  const column = (t: Token) => Math.abs((t.left + t.right) - (region.left + region.right)) < 0.18
  if (!column(filter) || region.bottom >= filter.top || filter.top - region.bottom >= 0.5) return
  const option = out ?? into
  if (!option || (out && into) || !column(option) || option.bottom >= region.top || filter.top - option.bottom >= 0.5) return "unclear"
  return out ? "out" : "in"
}

type Point = readonly [number, number]
type Orientation = "portrait" | "landscape-left" | "landscape-right"
type Contact = { id: 1 | 2; at: Point }

// AirPlay gives us the frame dimensions, but no indication of which side is up.
// Landscape left means the top of the phone is on the left of the picture.
export function orientation(width: number, height: number, side?: "left" | "right", asked?: "left" | "right"): Orientation {
  if (width <= height) return "portrait"
  // What the caller says about this picture comes first, then the environment's override, then what was measured.
  return (asked ?? process.env.MANINA_IPHONE_LANDSCAPE ?? side) === "right" ? "landscape-right" : "landscape-left"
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

/** One finger of a live touch: down (3) at a place, lifting there (2), or idle (0). */
export type LiveSlot = { id: 1 | 2; at: Point; flags: 0 | 2 | 3 }

/**
 * A report for two fingers that move and lift on their own: one can stay down while the other taps. An idle slot
 * takes the coordinates of the other one, as in `touchFrame`; Contact Count is the fingers down or lifting.
 */
export function liveFrame(slots: readonly [LiveSlot, LiveSlot]): Uint8Array {
  const bytes = new Uint8Array(13)
  const view = new DataView(bytes.buffer)
  for (const [i, slot] of slots.entries()) {
    const at = slot.flags ? slot.at : slots[1 - i]!.flags ? slots[1 - i]!.at : slot.at
    if (!at.every(n => Number.isInteger(n) && n >= 0 && n <= 10000)) throw new InputError("invalid touch position")
    bytes[6 * i] = slot.flags
    bytes[6 * i + 1] = slot.id
    view.setUint16(6 * i + 2, at[0], true)
    view.setUint16(6 * i + 4, at[1], true)
  }
  bytes[12] = slots.filter(s => s.flags).length
  return bytes
}
