// What two pictures of the phone's screen say about each other: whether something came of an action, and whether
// the place a command was aimed at still looks as it did on the frame the command was made on.

import { grayFromPng, type Gray } from "../pixels.ts"
import type { Action } from "./actions.ts"

const small = new WeakMap<Uint8Array, Promise<Gray>>()
const whole = new WeakMap<Uint8Array, Promise<Gray>>()

function kept(cache: WeakMap<Uint8Array, Promise<Gray>>, picture: Uint8Array, make: () => Promise<Gray>): Promise<Gray> {
  let gray = cache.get(picture)
  if (!gray) cache.set(picture, (gray = make()))
  return gray
}

/** The picture as 72 x 156 gray levels: the screen as a whole, where a pointer or a clock is next to nothing. */
const thumb = (picture: Uint8Array) => kept(small, picture, async () => grayFromPng(await new Bun.Image(picture).resize(72, 156, { fit: "fill" }).png({ compressionLevel: 0 }).bytes()))
const gray = (picture: Uint8Array) => kept(whole, picture, async () => grayFromPng(await new Bun.Image(picture).png({ compressionLevel: 0 }).bytes()))

/** How much of the small picture is by `level` or more off the other's, from 0 to 1. */
async function off(before: Uint8Array, after: Uint8Array, level: number): Promise<number> {
  const [a, b] = await Promise.all([thumb(before), thumb(after)])
  let n = 0
  for (let i = 0; i < a.data.length; i++) if (Math.abs(a.data[i]! - b.data[i]!) >= level) n++
  return n / a.data.length
}

/** How much of the screen changed between two pictures, from 0 to 1. */
export const difference = (before: Uint8Array, after: Uint8Array) => (before === after ? Promise.resolve(0) : off(before, after, 32))

/**
 * Whether `action`, decided on the frame `seen`, still holds on the screen as it is `now`: nothing changed to speak
 * of; or, for keys, the page is the same one; or, for a place, what is around the place looks the same.
 */
export async function matches(seen: Uint8Array, now: Uint8Array, action: Action): Promise<boolean> {
  if (seen === now) return true
  const [was, is] = await Promise.all([new Bun.Image(seen).metadata(), new Bun.Image(now).metadata()])
  if (was.width !== is.width || was.height !== is.height) return false
  if ((await off(seen, now, 28)) <= 0.022) return true
  if (action.op === "type" || action.op === "key" || action.op === "combo") return (await difference(seen, now)) < 0.12
  if (!["tap", "hold", "drag", "pointer", "double"].includes(action.op)) return false
  const [a, b] = await Promise.all([gray(seen), gray(now)])
  const [x, y] = action.op === "drag" ? action.path[0]! : [(action as { x: number }).x, (action as { y: number }).y]
  const r = Math.max(16, Math.floor(Math.min(a.width, a.height) / 16))
  let [count, changed] = [0, 0]
  for (let row = Math.max(0, y - r); row < Math.min(a.height, y + r); row++) {
    for (let col = Math.max(0, x - r); col < Math.min(a.width, x + r); col++) {
      count++
      if (Math.abs(a.data[row * a.width + col]! - b.data[row * a.width + col]!) >= 42) changed++
    }
  }
  return count > 0 && changed < count * 0.12
}

/** Looks at the screen until it shows a change from `before`, `most` ms at most (one look for 0): the last picture, and whether it did. */
export async function observe(source: () => Promise<Uint8Array>, before: Uint8Array, most = 780): Promise<{ after: Uint8Array; effect: boolean }> {
  for (const deadline = performance.now() + most; ; await Bun.sleep(55)) {
    const after = await source()
    if ((await difference(before, after)) > 0.003) return { after, effect: true }
    if (performance.now() >= deadline) return { after, effect: false }
  }
}

/** Looks at the screen until it stands still (two looks 0.1 s apart alike), `most` ms at most: the last picture. */
export async function still(source: () => Promise<Uint8Array>, most: number): Promise<Uint8Array> {
  let last = await source()
  for (const deadline = performance.now() + most; performance.now() < deadline; ) {
    await Bun.sleep(100)
    const now = await source()
    if ((await difference(last, now)) <= 0.003) return now
    last = now
  }
  return last
}
