import { expect, test } from "bun:test"
import type { Seen } from "@manina/core"
import { offScreen } from "../src/found.ts"

// The first page of Settings on our test phone (720 x 1558), as it was read, with what the model said for rows below it.
const piece = (text: string, x: number, y: number, w = 80): Seen => ({ text, x, y, left: x - w / 2, right: x + w / 2, top: y - 15, bottom: y + 15 })
const settings = [piece("Settings", 153, 237), piece("Wi-Fi", 180, 918), piece("Bluetooth", 211, 1015), piece("On", 598, 1015, 40), piece("Battery", 194, 1306), piece("VPN", 171, 1398, 60), piece("Search", 179, 1463)]

test("find: a row the model puts on another row or at the bottom edge is not on the screen; one read there, or an icon, is", () => {
  expect(offScreen("the Privacy & Security row", settings, 363, 1401, 1558)).toBe(true)
  expect(offScreen("the Screen Time row", settings, 360, 1534, 1558)).toBe(true)
  expect(offScreen("the Bluetooth row", settings, 356, 1016, 1558)).toBe(false)
  expect(offScreen("the switch of the Bluetooth row", settings, 598, 1015, 1558)).toBe(false)
  expect(offScreen("the gear icon", settings, 360, 1534, 1558)).toBe(false)
  expect(offScreen("the General row", settings, 363, 1202, 1558)).toBe(true)
  // A bare name is a label too: "Screen Time" at the bottom edge, read nowhere, is not on the screen.
  expect(offScreen("Screen Time", settings, 360, 1534, 1558)).toBe(true)
  expect(offScreen("Bluetooth", settings, 356, 1016, 1558)).toBe(false)
  // A name read nowhere elsewhere is left to the model: in the phone's language, or not a label ("Back button").
  expect(offScreen("Continue", settings, 194, 1306, 1558)).toBe(false)
  expect(offScreen("Back button", settings, 60, 237, 1558)).toBe(false)
  const home = [piece("Clock", 276, 627), piece("Podcasts", 110, 808)]
  expect(offScreen("the Safari icon in the dock", home, 300, 1450, 1558)).toBe(false)
})

test("find: a back arrow on the line of a page's title is still found", () => {
  const about = [piece("<", 68, 130, 20), piece("About", 360, 129)]
  expect(offScreen("the Settings back button", about, 70, 130, 1558)).toBe(false)
})

test("find for tap --text: text read nowhere on the screen is not there, wherever the model put it", () => {
  // On our test phone, tap --text "Zzqx Nowhere" on the Home Screen was found by the model and tapped between two folders.
  expect(offScreen("Zzqx Nowhere", settings, 275, 898, 1558, true)).toBe(true)
  expect(offScreen("Zzqx Nowhere", settings, 275, 898, 1558)).toBe(false)
  expect(offScreen("Bluetooth", settings, 211, 1015, 1558, true)).toBe(false)
  // Read with a capital I for a small l (Windows), and over two pieces of one line.
  expect(offScreen("Wi-Fi", [piece("Wi", 160, 918, 30), piece("Fi", 200, 918, 30)], 180, 918, 1558, true)).toBe(false)
  expect(offScreen("Cellular", [piece("CeIIuIar", 190, 1100)], 190, 1100, 1558, true)).toBe(false)
})
