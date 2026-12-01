import { expect, test } from "bun:test"
import { grayFromPng } from "../src/pixels.ts"
import { makeShot, screenChanged, toDevice } from "../src/shot.ts"
import { png } from "./png.ts"

test("a PNG is read back as its gray levels", () => {
  const gray = grayFromPng(png(4, 3, (x, y) => x * 10 + y))
  expect([gray.width, gray.height]).toEqual([4, 3])
  expect([...gray.data]).toEqual([0, 10, 20, 30, 1, 11, 21, 31, 2, 12, 22, 32])
})

test("a frame becomes a 540-wide upload, and taps map back to device pixels", async () => {
  const shot = await makeShot(png(1080, 2340, () => 200))
  expect([shot.width, shot.height, shot.frameWidth, shot.frameHeight]).toEqual([540, 1170, 1080, 2340])
  expect(toDevice(shot, 270, 585)).toEqual([540, 1170])
  expect(Buffer.from(shot.base64, "base64").subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]))
  expect(shot.thumb.data.length).toBe(90 * 195)
  expect(Math.abs(shot.thumb.data[9000]! - 200)).toBeLessThan(3)
})

test("a changed screen is told from an unchanged one, and the status bar is not counted", async () => {
  const blank = await makeShot(png(540, 1170))
  expect(screenChanged(blank, await makeShot(png(540, 1170)))).toBe(false)
  expect(screenChanged(blank, await makeShot(png(540, 1170, (x, y) => (y < 30 ? 255 : 0))))).toBe(false)
  expect(screenChanged(blank, await makeShot(png(540, 1170, (x, y) => (y > 500 && y < 560 && x < 200 ? 255 : 0))))).toBe(true)
})
