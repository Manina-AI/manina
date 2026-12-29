// The keyboard and pointer as the reports a phone reads: a relative mouse (report 2), a keyboard (1) and
// consumer keys (3).

import { recoded } from "../../stats.ts"

/** The command cannot be carried out, with why. */
export class InputError extends Error {}

/** Sends one input report; throws an InputError when the phone does not take it. */
export type SendReport = (report: 1 | 2 | 3, data: Uint8Array, guard?: () => void) => Promise<void>

const PLAIN = "1234567890-=[]\\;'`,./"
const SHIFTED = '!@#$%^&*()_+{}|:"~<>?'
const USAGES = [30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 45, 46, 47, 48, 49, 51, 52, 53, 54, 55, 56]
const SPECIAL: Record<string, number> = { " ": 44, "\n": 40, "\r": 40, "\t": 43 }
const NAMED: Record<string, number> = { enter: 40, esc: 41, backspace: 42, tab: 43, space: 44, right: 79, left: 80, down: 81, up: 82 }
const MODIFIERS: Record<string, number> = { ctrl: 1, shift: 2, alt: 4, cmd: 8 }

/** The modifier and key for one ASCII character on a US keyboard. */
export function asciiKey(char: string): [modifier: number, key: number] {
  if (/^[a-z]$/i.test(char)) return [char === char.toUpperCase() ? 2 : 0, char.toLowerCase().charCodeAt(0) - 93]
  if (PLAIN.includes(char) && char) return [0, USAGES[PLAIN.indexOf(char)]!]
  if (SHIFTED.includes(char) && char) return [2, USAGES[SHIFTED.indexOf(char)]!]
  if (char in SPECIAL) return [0, SPECIAL[char]!]
  throw new InputError("unsupported character")
}

/** A character for an error message: as itself, or as its code point ("U+200B") when it cannot be seen. */
export function shown(char: string): string {
  return /^[\p{C}\p{Z}]$/u.test(char) && char !== " " ? `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}` : JSON.stringify(char)
}

function keyable(char: string): boolean {
  try {
    asciiKey(char)
    return true
  } catch {
    return false
  }
}

/** The keyboard report for a combination like "cmd+space" or "ctrl+shift+a". */
export function keyboardReport(combo: string): Uint8Array {
  let modifiers = 0
  const keys: number[] = []
  for (const part of combo.split("+")) {
    if (part in MODIFIERS) {
      modifiers |= MODIFIERS[part]!
      continue
    }
    let key: number
    if (part in NAMED) key = NAMED[part]!
    else if ([...part].length === 1) {
      const [modifier, usage] = asciiKey(part)
      modifiers |= modifier
      key = usage
    } else throw new InputError("unknown key")
    if (!keys.includes(key)) keys.push(key)
  }
  // Check usages after decoding, including reordered modifiers and shifted keys.
  // Option-Command-8 toggles system Zoom and Option-Command-= increases it.
  if ((modifiers & 12) === 12 && (keys.includes(37) || keys.includes(46))) {
    throw new InputError("iPhone system Zoom shortcut blocked. Check magnification on the iPhone itself.")
  }
  if (keys.length > 6) throw new InputError("too many keys")
  const report = new Uint8Array(8)
  report.set([modifiers, 0, ...keys])
  return report
}

function numbers(arg: string, low: number, high: number): number[] {
  const parts = arg.split(/\s+/).filter(Boolean)
  if (parts.length < low || parts.length > high) throw new InputError("wrong number of arguments")
  return parts.map((part) => {
    if (!/^-?\d+$/.test(part)) throw new InputError("invalid number")
    return Number(part)
  })
}

/**
 * How long a pointer click holds the button down before releasing, in ms: long enough for iOS bottom
 * action sheets to register every press across Bluetooth LE intervals, and well below iOS Haptic Touch
 * (~320-380 ms) so normal taps never open long-press context menus (hard ceiling <= 220 ms).
 */
export const CLICK_DWELL_MS = 140

const int8 = (value: number) => value & 0xff

/** The pointer and keyboard, one command at a time. */
export class Pointer {
  /** Which side the top of the phone faces while the picture remains upright. */
  turn?: "left" | "right"
  private held = 0
  private timer?: ReturnType<typeof setTimeout>

  constructor(private send: SendReport) {}

  private mouse(dx = 0, dy = 0, wheel = 0, pan = 0, guard?: () => void) {
    if (this.turn === "right") [dx, dy] = [-dy, dx]
    else if (this.turn === "left") [dx, dy] = [dy, -dx]
    return this.send(2, Uint8Array.of(this.held, int8(dx), int8(dy), int8(wheel), int8(pan)), guard)
  }

  /**
   * A report that goes down (a button, a key) and fails: it may have reached the phone all the same (an ACK that
   * timed out), so one report that lets go is sent before the error is thrown. Without it the next move carried the
   * button down, a drag the phone kept after Manina had stopped. Its own failure does not hide the first error.
   */
  private async down(report: 1 | 2 | 3, data: Uint8Array, guard?: () => void) {
    // A guard rejected before handoff needs no release. Once sent, always let go.
    let attempted = !guard
    const check = () => {
      guard?.()
      attempted = true
    }
    try {
      await this.send(report, data, guard && check)
    } catch (error) {
      if (report === 2) this.held = 0
      if (attempted) await this.send(report, new Uint8Array(data.length)).catch(() => {})
      throw error
    }
  }

  private async release() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.held = 0
    await this.mouse()
  }

  /** Move by (dx, dy) in reports of at most `step` (1 to 40) each, 8 ms apart. */
  private async move(dx: number, dy: number, step: number, guard?: () => void) {
    const length = Math.ceil(Math.hypot(dx, dy) / Math.min(40, Math.max(1, step)))
    if (length > 4096) throw new InputError("move exceeds 4096 reports")
    // Half steps round away from zero.
    const upto = (delta: number, i: number) => Math.sign(delta) * Math.floor((2 * Math.abs(delta) * i + length) / (2 * length))
    let [x, y] = [0, 0]
    for (let i = 1; i <= length; i++) {
      const [nx, ny] = [upto(dx, i), upto(dy, i)]
      await this.mouse(nx - x, ny - y, 0, 0, guard)
      ;[x, y] = [nx, ny]
      await Bun.sleep(8)
    }
  }

  private async stroke(report: 1 | 3, data: Uint8Array, ms: number, guard?: () => void) {
    await this.down(report, data, guard)
    try {
      await Bun.sleep(ms)
    } finally {
      await this.send(report, new Uint8Array(data.length))
    }
  }

  /**
   * One command:
   *   move DX DY [STEP] · click · press · press_for MS · release · flick DX DY [STEP] (a drag)
   *   home [GAP [UP]] (the pointer to the top left corner) · scroll WHEEL [PAN]
   *   key COMBO (cmd+space, enter, a, …; "eject" shows or hides the on-screen keyboard) · type TEXT (ASCII)
   *   consumer USAGE (a consumer key: 64, Menu, is Home on iOS)
   *   reset (everything released)
   */
  async run(command: string, arg = "", guard?: () => void): Promise<void> {
    if (["press", "click", "release", "reset"].includes(command) && arg) throw new InputError("unexpected argument")
    if (["press", "press_for", "click", "flick"].includes(command)) {
      const delay = command === "press_for" ? numbers(arg, 1, 1)[0]! : 0
      if (command === "press_for" && !(delay >= 1 && delay <= 60000)) throw new InputError("hold must be 1..60000 ms")
      const [dx = 0, dy = 0, speed = 10] = command === "flick" ? numbers(arg, 2, 3) : []
      clearTimeout(this.timer)
      this.held = 1
      await this.down(2, Uint8Array.of(this.held, 0, 0, 0, 0), guard)
      if (command === "press_for") this.timer = setTimeout(() => void this.release().catch(() => {}), delay)
      else if (command === "click" || command === "flick") {
        try {
          if (command === "click") await Bun.sleep(CLICK_DWELL_MS)
          else await this.move(dx, dy, speed, guard)
        } catch (error) {
          await this.release().catch(() => {})
          throw error
        }
        await this.release()
      }
    } else if (command === "release") await this.release()
    else if (command === "reset") {
      await this.release()
      await this.send(1, new Uint8Array(8))
      await this.send(3, new Uint8Array(2))
    } else if (command === "move") {
      const [dx = 0, dy = 0, speed = 10] = numbers(arg, 2, 3)
      await this.move(dx, dy, speed, guard)
    } else if (command === "home") {
      const [gap = 4, up = 10] = numbers(arg, 0, 2)
      if (gap < 1 || gap > 30 || up < 0 || up > 60) throw new InputError("invalid home interval or count")
      for (let i = 0; i < 25 + up; i++) {
        await this.mouse(i < 25 ? -127 : 0, i < 25 ? 0 : -127, 0, 0, guard)
        await Bun.sleep(gap)
      }
    } else if (command === "scroll") {
      const [wheel = 0, pan = 0] = numbers(arg, 1, 2)
      const clamp = (value: number) => Math.max(-127, Math.min(value, 127))
      await this.mouse(0, 0, clamp(wheel), clamp(pan))
    } else if (command === "consumer") {
      // A consumer key by its usage (0 to 1023), little-endian as the report map has it.
      const [usage = -1] = numbers(arg, 1, 1)
      if (usage < 0 || usage > 0x3ff) throw new InputError("usage must be 0..1023")
      await this.stroke(3, Uint8Array.of(usage & 0xff, usage >> 8), 40, guard)
    } else if (command === "key" && arg === "eject") await this.stroke(3, Uint8Array.of(0xb8, 0), 40, guard)
    else if (command === "key") await this.stroke(1, keyboardReport(arg), 30, guard)
    else if (command === "type") {
      const started = Date.now()
      const chars = [...arg]
      // Nothing is sent unless every character has a key.
      const unkeyed = chars.find((char) => !keyable(char))
      if (unkeyed !== undefined) throw new InputError(`typed 0 of ${chars.length}: no key for ${shown(unkeyed)}`)
      for (const [i, char] of chars.entries()) {
        try {
          // One command types for four seconds at most: longer text is sent in parts.
          if (Date.now() - started > 4000) throw new InputError("budget")
          const [modifier, key] = asciiKey(char)
          await this.stroke(1, Uint8Array.of(modifier, 0, key, 0, 0, 0, 0, 0), 10, guard)
        } catch (error) {
          if (error instanceof InputError) throw recoded(error, new InputError(`typed ${i} of ${chars.length}: ${error.message}`))
          throw error
        }
      }
    } else throw new InputError("unknown command")
  }
}
