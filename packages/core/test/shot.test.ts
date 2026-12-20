import { expect, test } from "bun:test"
import { grayFromPng } from "../src/pixels.ts"
import { sameText, type Token } from "../src/device/view.ts"
import { makeShot, playing, screenChanged, toDevice, uploadSize } from "../src/shot.ts"
import { png, scanlines } from "./png.ts"

test("a PNG is read back as its gray levels", () => {
  const gray = grayFromPng(png(4, 3, (x, y) => x * 10 + y))
  expect([gray.width, gray.height]).toEqual([4, 3])
  expect([...gray.data]).toEqual([0, 10, 20, 30, 1, 11, 21, 31, 2, 12, 22, 32])
})

test("unfiltered PNG rows supply the pixels above Up, Average and Paeth rows", () => {
  const rows = Uint8Array.of(
    0, 10, 200, 30,
    2, 1, 60, 255,
    1, 10, 20, 255,
    0, 40, 20, 60,
    3, 0, 5, 10,
    0, 40, 120, 90,
    4, 1, 2, 3,
  )
  expect([...grayFromPng(scanlines(3, 7, rows)).data]).toEqual([
    10, 200, 30,
    11, 4, 29,
    10, 30, 29,
    40, 20, 60,
    20, 25, 52,
    40, 120, 90,
    41, 122, 93,
  ])
})

test("an Up row uses all three unfiltered RGB channels before conversion to gray", () => {
  const rows = Uint8Array.of(0, 255, 0, 0, 2, 1, 255, 0)
  expect([...grayFromPng(scanlines(1, 2, rows, 2)).data]).toEqual([76, 149])
})

test("a zero filter does not make an unsupported PNG color type readable", () => {
  expect(() => grayFromPng(scanlines(1, 1, Uint8Array.of(0, 42), 1))).toThrow()
})

test("a frame becomes a 540-wide upload, and taps map back to device pixels", async () => {
  const shot = await makeShot(png(1080, 2340, () => 200))
  expect([shot.width, shot.height, shot.frameWidth, shot.frameHeight]).toEqual([540, 1170, 1080, 2340])
  expect(toDevice(shot, 270, 585)).toEqual([540, 1170])
  expect(Buffer.from(shot.base64, "base64").subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]))
  expect(shot.thumb.data.length).toBe(90 * 195)
  expect(Math.abs(shot.thumb.data[9000]! - 200)).toBeLessThan(3)
})

test("a landscape screen is sent at most 960 x 540, not 540 wide", () => {
  expect(uploadSize(1920, 1080)).toEqual([960, 540])
  expect(uploadSize(2880, 1800)).toEqual([864, 540])
  expect(uploadSize(800, 400)).toEqual([800, 400])
})

test("a changed screen is told from an unchanged one, and the status bar is not counted", async () => {
  const blank = await makeShot(png(540, 1170))
  expect(screenChanged(blank, await makeShot(png(540, 1170)))).toBe(false)
  expect(screenChanged(blank, await makeShot(png(540, 1170, (x, y) => (y < 30 ? 255 : 0))))).toBe(false)
  expect(screenChanged(blank, await makeShot(png(540, 1170, (x, y) => (y > 500 && y < 560 && x < 200 ? 255 : 0))))).toBe(true)
})

test("a swipe that moved nothing on a playing video is told from one that brought the next video or a photo", async () => {
  // A video plays when the screen changes by itself between two looks; a photo, a list and a text cursor do not.
  const frame = (video: number, cursor = 0) => makeShot(png(540, 1170, (x, y) => (y > 200 && y < 800 ? (x * video + y) % 256 : x < 10 && y > 900 && y < 940 ? cursor : 30)))
  expect(playing((await frame(3)).thumb, (await frame(7)).thumb)).toBe(true)
  expect(playing((await frame(3)).thumb, (await frame(3, 255)).thumb)).toBe(false)
  // The same title and channel over it, read a little otherwise once: the same video. Another channel: the next one.
  const read = (...texts: string[]): Token[] => texts.map((text) => ({ text, left: 0, top: 0, right: 1, bottom: 1 }))
  expect(sameText(read("Video 1", "@channel1", "#short", "Subscribe", "Share"), read("Video 1", "@channel1", "#short", "Subscribe", "Share", "1.2K"))).toBe(true)
  expect(sameText(read("Video 1", "@channel1", "#short", "Subscribe", "Share"), read("Video 2", "@channel2", "#short", "Subscribe", "Share"))).toBe(false)
  expect(sameText(read("Share"), read("Share"))).toBe(false)
})
