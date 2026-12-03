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

/**
 * An iPhone with no phone behind it: what it is sent is kept, and its screen shows the pointer at each place in
 * `seen` in turn ([x, y] in pixels, or nothing).
 */
async function aimed(seen: ([number, number] | undefined)[]) {
  const { IPhone } = await import("../src/device/iphone/phone.ts")
  const phone = Object.create(IPhone.prototype) as InstanceType<typeof IPhone> & Record<string, unknown>
  const sent: string[] = []
  const looks = [screen([HOME]), ...seen.map((at) => screen(at ? [[...at, 21]] : []))]
  Object.assign(phone, {
    aim: { corrections: 0, notFound: 0, gaveUp: 0 },
    input: async (line: string) => void sent.push(line),
    frame: async () => new Uint8Array(),
    gray: async () => looks.shift() ?? screen(),
  })
  await (phone as unknown as { point(x: number, y: number): Promise<void> }).point(500, 500)
  return { aim: phone.aim, moves: sent.filter((line) => line.startsWith("move")).length, looksLeft: looks.length }
}

test("the pointer is counted as given up only when it is still off after its last correction", async () => {
  // Off three times: two corrections, then one more look finds it still off.
  expect(await aimed([[275, 555], [275, 555], [275, 555]])).toEqual({ aim: { corrections: 2, notFound: 0, gaveUp: 1 }, moves: 3, looksLeft: 0 })
  // The last correction put it right: not given up.
  expect(await aimed([[275, 555], [275, 555], [240, 520]])).toEqual({ aim: { corrections: 2, notFound: 0, gaveUp: 0 }, moves: 3, looksLeft: 0 })
  // Right after one correction: no more looks.
  expect(await aimed([[275, 555], [240, 520], [275, 555]])).toEqual({ aim: { corrections: 1, notFound: 0, gaveUp: 0 }, moves: 2, looksLeft: 1 })
  // Not seen at first: nothing to correct.
  expect(await aimed([undefined])).toEqual({ aim: { corrections: 0, notFound: 1, gaveUp: 0 }, moves: 1, looksLeft: 0 })
}, 10_000)
