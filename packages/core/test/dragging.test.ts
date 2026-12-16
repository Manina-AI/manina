import { expect, test } from "bun:test"
import type { Gray } from "../src/pixels.ts"
import { findPatch, patchAt } from "../src/device/iphone/dragging.ts"

/** A 480 x 1040 wallpaper with a little grain, and an "icon" (a square with a cross on it) drawn at (x, y) in pixels. */
function screen(icons: [number, number][] = [], brighten = 0): Gray {
  const [width, height] = [480, 1040]
  const data = new Uint8Array(width * height)
  for (let i = 0; i < data.length; i++) data[i] = 120 + ((i * 7919) % 9)
  for (const [cx, cy] of icons) {
    for (let y = cy - 30; y < cy + 30; y++) {
      for (let x = cx - 30; x < cx + 30; x++) {
        const cross = Math.abs(x - cx) < 6 || Math.abs(y - cy) < 6
        data[y * width + x] = Math.min(255, (cross ? 240 : 40) + brighten)
      }
    }
  }
  return { width, height, data }
}

const thousandths = (x: number, y: number): [number, number] => [(x / 480) * 1000, (y / 1040) * 1000]

// On our test 13 Pro, a long drag went 5 to 8% short: the icon it carries is found where it went, and the pointer
// brought on from there.
test("what a drag carries is found where it went, though not where the pointer was meant to be", () => {
  const patch = patchAt(screen([[100, 200]]), ...thousandths(100, 200))!
  const seen = findPatch(patch, screen([[300, 870]]), ...thousandths(320, 900))!
  expect(Math.abs(seen[0] - thousandths(300, 870)[0])).toBeLessThan(5)
  expect(Math.abs(seen[1] - thousandths(300, 870)[1])).toBeLessThan(5)
})

test("a carried icon drawn a little lighter is still found", () => {
  const patch = patchAt(screen([[100, 200]]), ...thousandths(100, 200))!
  expect(findPatch(patch, screen([[300, 870]], 25), ...thousandths(300, 870))).toBeDefined()
})

// What decides that nothing came along (a long-press menu that took the press): the icon is not seen where the
// pointer went, and the pointer goes back before it lets go.
test("an icon left where it was is not taken for one carried to the place", () => {
  const patch = patchAt(screen([[100, 200]]), ...thousandths(100, 200))!
  expect(findPatch(patch, screen([[100, 200]]), ...thousandths(300, 870))).toBeUndefined()
})

test("a plain stretch of wallpaper is not followed", () => {
  expect(patchAt(screen(), ...thousandths(240, 520))).toBeUndefined()
})
