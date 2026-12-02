import { expect, test } from "bun:test"
import type { Gray } from "../src/pixels.ts"
import { changedNear, differs, pointerAt } from "../src/device/iphone/pointing.ts"

/** A 480 x 1040 screen of one gray, with discs drawn on it: [x, y, diameter] in pixels. */
function screen(discs: [number, number, number][] = [], level = 40): Gray {
  const [width, height] = [480, 1040]
  const data = new Uint8Array(width * height).fill(level)
  for (const [cx, cy, across] of discs) {
    for (let y = Math.floor(cy - across / 2); y <= cy + across / 2; y++) {
      for (let x = Math.floor(cx - across / 2); x <= cx + across / 2; x++) {
        if (Math.hypot(x - cx, y - cy) <= across / 2) data[y * width + x] = 200
      }
    }
  }
  return { width, height, data }
}
const HOME: [number, number, number] = [62, 20, 21] // where `home` leaves the pointer: 13% in, at the top

test("the pointer is found where it landed, in thousandths", () => {
  const seen = pointerAt(screen([HOME]), screen([[250, 530, 21]]), 500, 500)!
  expect(Math.abs(seen[0] - (250 / 480) * 1000)).toBeLessThan(3)
  expect(Math.abs(seen[1] - (530 / 1040) * 1000)).toBeLessThan(3)
})

test("what is not a pointer-sized disc is not taken for the pointer", () => {
  expect(pointerAt(screen([HOME]), screen(), 500, 500)).toBeUndefined() // it left the corner and is nowhere near
  expect(pointerAt(screen([HOME]), screen([[240, 520, 60]]), 500, 500)).toBeUndefined() // the screen changed
  expect(pointerAt(screen([HOME]), screen([[62, 20, 21]]), 130, 20)).toBeUndefined() // the corner itself is ignored
  expect(pointerAt(screen(), { ...screen(), width: 240 }, 500, 500)).toBeUndefined()
})

test("two screens differ when more than a pointer and a clock moved", () => {
  const thumb = (level: number, rows = 0): Gray => {
    const data = new Uint8Array(90 * 195).fill(40)
    data.fill(level, 0, rows * 90)
    return { width: 90, height: 195, data }
  }
  expect(differs(thumb(40), thumb(200, 0))).toBe(false)
  expect(differs(thumb(40), thumb(200, 1))).toBe(true)
  expect(differs(thumb(40), thumb(55, 100))).toBe(false)
})

test("a pointer arriving shows near its place; on another device's pointer nothing does", () => {
  const disc = (480 * 0.02) ** 2
  // the mirrored phone listens: the pointer shows up near (500, 450) and leaves again
  expect(changedNear(screen([HOME]), screen([[250, 470, 21]]), 500, 450)).toBeGreaterThanOrEqual(disc)
  expect(changedNear(screen([[250, 470, 21]]), screen([HOME]), 500, 450)).toBeGreaterThanOrEqual(disc)
  // another device listens: the mirrored picture stays as it was
  expect(changedNear(screen([HOME]), screen([HOME]), 500, 450)).toBe(0)
  // a change far from the place does not count
  expect(changedNear(screen([HOME]), screen([HOME, [400, 1000, 21]]), 500, 450)).toBe(0)
})
