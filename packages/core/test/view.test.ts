import { expect, test } from "bun:test"
import { makeView, OutsideError, toFrame, viewSize, VIEW_MAX } from "../src/device/view.ts"
import { png } from "./png.ts"

test("a frame no longer than the limit is shown as it is, a longer one shrunk to it", () => {
  expect(viewSize(720, 1560)).toEqual([720, 1560])
  expect(viewSize(1080, 2400)).toEqual([702, VIEW_MAX])
  expect(viewSize(2400, 1080)).toEqual([VIEW_MAX, 702])
})

test("a place on the picture is the same place on the frame", () => {
  expect(toFrame(100, 200, 720, 1560)).toEqual([100, 200])
  expect(toFrame(351, 780, 1080, 2400)).toEqual([540, 1200])
  expect(toFrame(701, 1559, 1080, 2400)).toEqual([1078, 2398])
})

test("a place that is not on the picture is refused, with the picture's size", () => {
  expect(() => toFrame(702, 10, 1080, 2400)).toThrow(OutsideError)
  expect(() => toFrame(1000, 10, 1080, 2400)).toThrow("the picture is 702 x 1560")
})

test("the picture made from a frame is a JPEG of the size shown", async () => {
  const view = await makeView(png(1080, 2400, () => 128))
  expect([view.width, view.height, view.frameWidth, view.frameHeight]).toEqual([702, 1560, 1080, 2400])
  expect(await new Bun.Image(view.picture).metadata()).toMatchObject({ width: 702, height: 1560, format: "jpeg" })
})
