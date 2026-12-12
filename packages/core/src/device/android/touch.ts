import type { Direction } from "../../act.ts"
import { swipePath } from "../types.ts"

/**
 * A touch screen made in the phone's own kernel (Linux UHID, through scrcpy-server's UHID messages), and the
 * gestures a finger makes on it. Android takes it as a real touch screen: its touches come from an input device
 * like the built-in screen's, with pressure and size, instead of being injected by a program. A second device has
 * the Back and Home keys of a keyboard's consumer page (one device with both is taken as a touch screen alone).
 */

/** Positions go from 0 to this across the whole screen, whatever its size. */
const MAX = 32767

/**
 * The touch screen's HID report descriptor, report 1: one finger (tip, in range, contact id, X, Y, pressure, width,
 * height) and the contact count, which is what makes the kernel's hid-multitouch take it as a touch screen.
 */
export const TOUCH_DESCRIPTOR = new Uint8Array([
  0x05, 0x0d, 0x09, 0x04, 0xa1, 0x01, // Digitizer, Touch Screen, Application
  0x85, 0x01, 0x09, 0x22, 0xa1, 0x02, //   report 1, Finger, Logical
  0x09, 0x42, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x01, 0x81, 0x02, // Tip Switch
  0x09, 0x32, 0x81, 0x02, // In Range
  0x75, 0x06, 0x81, 0x03, // padding
  0x75, 0x08, 0x09, 0x51, 0x25, 0x7f, 0x81, 0x02, // Contact Identifier
  0x05, 0x01, 0x26, 0xff, 0x7f, 0x75, 0x10, 0x09, 0x30, 0x81, 0x02, 0x09, 0x31, 0x81, 0x02, // X, Y
  0x05, 0x0d, 0x26, 0xff, 0x00, 0x75, 0x08, 0x09, 0x30, 0x81, 0x02, 0x09, 0x48, 0x81, 0x02, 0x09, 0x49, 0x81, 0x02, // pressure, width, height
  0xc0,
  0x09, 0x54, 0x25, 0x0a, 0x75, 0x08, 0x81, 0x02, // Contact Count
  0xc0,
])

/**
 * The keys' descriptor, report 2: two bits, AC Home (0x223) and AC Back (0x224) of the consumer page, which Android's
 * generic key layout maps to HOME and BACK. Only these two, so the phone sees no D-pad or other keys.
 */
export const KEYS_DESCRIPTOR = new Uint8Array([
  0x05, 0x0c, 0x09, 0x01, 0xa1, 0x01, // Consumer, Consumer Control, Application
  0x85, 0x02, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x01,
  0x0a, 0x23, 0x02, 0x81, 0x02, // AC Home
  0x0a, 0x24, 0x02, 0x81, 0x02, // AC Back
  0x75, 0x06, 0x81, 0x03, // padding
  0xc0,
])

/** The names the phone lists them under. */
export const TOUCH_NAME = "Touchscreen"
export const KEYS_NAME = "Consumer Control"

/** The keys' bits in report 2. */
export const HOME = 1
export const BACK = 2

/** One finger report: down or lifted at (x, y) on a w x h picture of the screen. */
export function touchReport(down: boolean, x: number, y: number, w: number, h: number, pressure = 0.35, size = 30): Uint8Array {
  const report = new Uint8Array(11)
  const view = new DataView(report.buffer)
  report[0] = 1
  report[1] = down ? 3 : 0
  report[2] = 0
  view.setUint16(3, Math.max(0, Math.min(MAX, Math.round((x / Math.max(1, w - 1)) * MAX))), true)
  view.setUint16(5, Math.max(0, Math.min(MAX, Math.round((y / Math.max(1, h - 1)) * MAX))), true)
  report[7] = down ? Math.round(Math.max(0, Math.min(1, pressure)) * 255) : 0
  report[8] = size
  report[9] = size
  report[10] = 1
  return report
}

/** A key report: the keys (HOME, BACK) held down, 0 for none. */
export function keyReport(keys: number): Uint8Array {
  return new Uint8Array([2, keys])
}

/** A point of a gesture: the finger at (x, y), touching or lifted, `wait` ms after the point before it. */
export interface Step {
  wait: number
  x: number
  y: number
  down: boolean
  pressure: number
}

type Random = () => number

const between = (random: Random, low: number, high: number) => low + (high - low) * random()

/** A tap: down within a pixel of (x, y), held 60 to 110 ms with the finger rolling a little, lifted. */
export function tapSteps(x: number, y: number, random: Random = Math.random): Step[] {
  const [ax, ay] = [x + between(random, -1, 1), y + between(random, -1, 1)]
  const hold = between(random, 60, 110)
  return [
    { wait: 0, x: ax, y: ay, down: true, pressure: between(random, 0.3, 0.45) },
    { wait: hold / 2, x: ax + between(random, -0.6, 0.6), y: ay + between(random, -0.6, 0.6), down: true, pressure: between(random, 0.35, 0.5) },
    { wait: hold / 2, x: ax, y: ay, down: false, pressure: 0 },
  ]
}

/** A finger held at (x, y) for `ms`, still to within a pixel, then lifted. */
export function pressSteps(x: number, y: number, ms: number, random: Random = Math.random): Step[] {
  const steps: Step[] = [{ wait: 0, x, y, down: true, pressure: 0.4 }]
  const moves = Math.max(1, Math.round(ms / 100))
  for (let i = 0; i < moves; i++) steps.push({ wait: ms / moves, x: x + between(random, -0.8, 0.8), y: y + between(random, -0.8, 0.8), down: true, pressure: between(random, 0.38, 0.5) })
  steps.push({ wait: 0, x, y, down: false, pressure: 0 })
  return steps
}

/**
 * A finger going from one place to another in `ms` along a slight arc, one point every 8 ms, after holding still
 * for `hold` ms first. A drag eases in and out, so it stops where it lifts; a `flick` speeds up and lifts still
 * moving, at about its mean speed, which is what makes a list glide on and a pager turn the page.
 */
export function moveSteps(x: number, y: number, toX: number, toY: number, ms: number, hold = 0, random: Random = Math.random, flick = false): Step[] {
  const steps: Step[] = [{ wait: 0, x, y, down: true, pressure: 0.4 }]
  if (hold > 0) steps.push(...pressSteps(x, y, hold, random).slice(1, -1))
  const count = Math.max(4, Math.round(ms / 8))
  const bow = between(random, -0.04, 0.04) * Math.hypot(toX - x, toY - y)
  const [nx, ny] = [-(toY - y), toX - x].map((v) => v / Math.max(1, Math.hypot(toX - x, toY - y)))
  for (let i = 1; i <= count; i++) {
    const t = i / count
    const eased = flick ? t * t * (2 - t) : t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2
    const arc = Math.sin(Math.PI * t) * bow
    steps.push({ wait: ms / count, x: x + (toX - x) * eased + nx! * arc, y: y + (toY - y) * eased + ny! * arc, down: true, pressure: between(random, 0.35, 0.5) })
  }
  steps.push({ wait: flick ? 0 : 8, x: toX, y: toY, down: false, pressure: 0 })
  return steps
}

/**
 * A swipe: the content moves `direction`, flicked over 420 to 480 ms from places a little off the exact ones. It
 * lifts at about one screen a second: fast enough for a full-screen video feed to turn (one that eased to a stop
 * before lifting was a slow drag of less than half the screen, and the feed sprang back), and slow enough for a
 * list to glide on to about one screen per swipe, so that nothing in it goes by unseen.
 */
export function swipeSteps(direction: Direction, w: number, h: number, random: Random = Math.random): Step[] {
  const [x, y, toX, toY] = swipePath(direction, w, h)
  const off = () => between(random, -0.015, 0.015)
  return moveSteps(x + off() * w, y + off() * h, toX + off() * w, toY + off() * h, between(random, 420, 480), 0, random, true)
}
