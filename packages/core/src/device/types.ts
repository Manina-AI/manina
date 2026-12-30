import type { Direction } from "../act.ts"
import type { Token } from "./view.ts"

/** This phone can't do it; the run hands the step back. */
export class UnsupportedError extends Error {
  constructor() {
    super("not supported on this phone")
  }
}

/**
 * The phone was told to do it, and the screen showed that nothing came of it: a run hands the step back, and a
 * direct command says so instead of ok.
 */
export class NoEffectError extends UnsupportedError {
  constructor(message: string) {
    super()
    this.message = message
  }
}

/** A rectangle on a picture, in its pixels. */
export type Box = { left: number; top: number; right: number; bottom: number }

/** The phone a task runs on. Coordinates are the frame's own pixels. */
/** `hid` (iPhone): send the keys with no check for a keyboard on the screen, for a field the mirrored picture masks. */
export interface TypeOptions {
  hid?: boolean
}

export interface Device {
  readonly name: string
  /** Stable per phone: one run at a time holds it. */
  readonly id: string
  /** "adb" or "iphone", the way run records name the kind of phone. */
  readonly source: string
  /**
   * What this kind of phone does its own way that a planner cannot tell from the screen, as sentences for it: said
   * when it checks the screen and writes the plan for what is left (an iPhone: a time wheel is set by typing, not
   * by swiping its columns). The run loop passes it on without reading it.
   */
  readonly ways?: string
  /** When input and screen use separate connections, check that they reach the same phone. */
  verify?(): Promise<boolean>
  /** iPhone: a command or a look took the phone now: it is kept from locking for a while after (`IPhone.used`). */
  used?(): void
  /**
   * iPhone: before a task's first step, the pointer's travel measured when it is still the default (another
   * iPhone's); an InputError when it could not be, and the run goes on with the default travel.
   */
  calibrate?(signal?: AbortSignal): Promise<void>
  /**
   * iPhone: how long ago the phone last sent a new picture, in ms, and whether it has gone quiet (no picture and no
   * heartbeat for a while as it mirrors), so the picture may be old. Nothing when it is not mirroring.
   */
  pictureAge?(): { ms: number; quiet: boolean } | undefined
  /** iPhone: where the pointer's travel comes from, for the usage stats (`IPhone.calibration`). */
  calibration?(): "auto" | "approx" | "manual" | "failed" | "default"
  /**
   * iPhone, since the phone was started: how many times the pointer was moved again to correct its aim, was not
   * found on the screen to be corrected, and was still off when correcting gave up.
   */
  readonly aim?: { readonly corrections: number; readonly notFound: number; readonly gaveUp: number; readonly nowhere: number }
  /** iPhone, since the phone was started: the ms spent bringing the pointer to places and looking for it there (a step's `aim_ms`). */
  readonly aimMs?: number
  /** iPhone, since the phone was started: the ms spent measuring the pointer's travel (calibrating), tries that failed included. */
  readonly calibrateMs?: number
  /** iPhone, since the phone was started: the ms input waited for the phone to link again over Bluetooth after a drop. */
  readonly linkWaitMs?: number
  /**
   * PNG or JPEG of the screen now. Android: taken after `since` (Date.now()) and after the last action sent, never a
   * picture the stream kept from before them.
   */
  frame(signal?: AbortSignal, since?: number): Promise<Uint8Array>
  /** Whether the screen now is the Home Screen, where the phone can tell; false when it cannot be read. */
  onHomeScreen?(): Promise<boolean>
  /** Model taps use absolute touch. Recheck a moving row directly on the frame before sending. */
  readonly touching?: boolean
  /** A final action must never be repeated when a transport gets no visible response. */
  tap(x: number, y: number, signal?: AbortSignal, allowRetry?: boolean): Promise<void>
  /**
   * iPhone: a tap at (x, y) on a frame of `size` (the one the place was found on), made only once a mirrored
   * picture of that size shows the pointer there; otherwise an InputError and nothing is clicked, also when a
   * frame on the way has another size. `check` is given that picture and where the pointer is on it, in its
   * pixels (where the click lands, a few pixels from (x, y) at most), right before the click: when it throws,
   * nothing is clicked. Nor is anything once `signal` is aborted. A phone that taps at the coordinates
   * themselves (Android) has none: its `tap` is already exact. `box`, in the same pixels, is where a pointer that
   * stopped is on the place too, a few pixels off (x, y) or not: no correction is made from there.
   */
  tapConfirmed?(
    x: number,
    y: number,
    size: readonly [width: number, height: number],
    signal?: AbortSignal,
    check?: (frame: Uint8Array, pointer: [x: number, y: number]) => Promise<void>,
    box?: Box,
  ): Promise<void>
  /**
   * iPhone: the pointer brought to its home place, out of the way, and a picture of the screen that shows it there.
   * Taken right before `tapConfirmed`, it is also where that one's aiming starts.
   */
  homeFrame?(signal?: AbortSignal): Promise<Uint8Array>
  /** A long press there, held for `ms`. */
  press(x: number, y: number, ms: number, signal?: AbortSignal): Promise<void>
  /**
   * A press at (x, y), held for `hold` ms, then moved to (toX, toY) and let go there: what moves a thing that
   * stays under the finger (a slider, a floating button) rather than the content. `dwell`: how long it stays at
   * (toX, toY) before it lets go (an app icon dropped on another makes a folder only after a moment there).
   */
  drag?(x: number, y: number, toX: number, toY: number, hold: number, signal?: AbortSignal, dwell?: number, slider?: boolean): Promise<void>
  /** "up" moves the content up. */
  swipe(direction: Direction, width: number, height: number, signal?: AbortSignal): Promise<void>
  /**
   * iPhone: the question of a permission alert of the system on the screen now ("TikTok" would like to access the
   * Camera), which no tap of the pointer answers; undefined when there is none.
   */
  blocked?(signal?: AbortSignal): Promise<string | undefined>
  /**
   * Whether the screen now is the Lock Screen or its passcode, which only the person can get past. Android wakes a
   * phone asleep first, and says "woke" when it did and the phone is not locked: the screen looked at before is dark.
   */
  locked?(signal?: AbortSignal): Promise<boolean | "woke">
  back(signal?: AbortSignal): Promise<void>
  home(signal?: AbortSignal): Promise<void>
  /**
   * iPhone: whether the screen shows `text` in order on one line now, as typing reads it back: a text typed once
   * already in a run is not typed again where it is (on our test PC, a read-back that missed 玥 had it typed twice).
   */
  shows?(text: string, signal?: AbortSignal): Promise<boolean>
  /** A note when the text went in but could not all be confirmed on the screen (an iPhone on a PC). */
  type(text: string, signal?: AbortSignal, options?: TypeOptions): Promise<string | void>
  /**
   * iPhone from a Mac: the text put on the Mac's clipboard, pasted into the field that has the focus with Cmd+V once
   * Universal Clipboard has carried it, and read back; a note as `type` gives one.
   */
  paste?(text: string, signal?: AbortSignal): Promise<string | void>
  /**
   * A next step explicitly supplied by the caller can tell the phone which page the app should open on. With `held`
   * (where `opensHeld`), the app is looked for at once and opened only when `held` says to go on, with the next step
   * then known; false: what was brought up for it is closed and nothing is opened.
   */
  open(app: string, signal?: AbortSignal, nextStep?: string, held?: Promise<{ next?: string } | false>): Promise<void>
  /** Whether `open` takes `held`. */
  opensHeld?: boolean
  /**
   * iPhone: the keys of a keypad on the screen (a calculator's "48+37=") pressed on the keyboard, one after the other,
   * with no field to take them and nothing read back: the app takes them as presses of its own keys, or not at all
   * (the run then sees the screen as it was). Only digits and + - * / = . are given.
   */
  keypad?(keys: string, signal?: AbortSignal): Promise<void>
  /** One key of the keyboard pressed: Return (a new line, or what the field's own key does: search, send, go) or delete. */
  pressKey?(key: "enter" | "backspace", signal?: AbortSignal): Promise<void>
  /**
   * Text is typed on a keyboard of its own (the simulator's hardware keyboard), so the phone shows no keyboard while
   * a field is edited: a step that taps the keyboard's go, search or return key has no key on the screen to tap.
   */
  readonly noKeyboard?: boolean
  /** iPhone: the pointer taken to (x, y) and left there, nothing clicked: a tap there after it is made at once. */
  hover?(x: number, y: number, signal?: AbortSignal): Promise<void>
  /** A model-requested two-finger pinch around a point on the frame. */
  pinch?(x: number, y: number, scale: number, signal?: AbortSignal): Promise<void>
  /** Two taps at (x, y), one right after the other: what zooms a picture or picks a word. */
  doubleTap?(x: number, y: number, signal?: AbortSignal): Promise<void>
  /**
   * iPhone: keys of the keyboard pressed together, as "cmd+space", "esc" or "left": the keys before the last are
   * modifiers (cmd, ctrl, shift, alt). What iOS does with them is iOS's (Cmd+Space: Spotlight; Esc: back in some apps).
   */
  chord?(combo: string, signal?: AbortSignal): Promise<void>
  /**
   * A finger down at the first place of `path` for `hold` ms, moved through the others in `duration` ms, and lifted:
   * a swipe as long and as fast as asked. With `carry`, it presses on a thing that is to come along (a slider, an
   * icon), so the place it presses is aimed at as a tap's is. With `settle`, a vertical stroke on an iPhone is slowed at
   * its end and held still before it is lifted, so the page stops where it ends instead of coasting on.
   */
  stroke?(path: readonly (readonly [number, number])[], hold: number, duration: number, signal?: AbortSignal, carry?: boolean, settle?: boolean): Promise<void>
  /** The cards of the apps that are open (the App Switcher, Recents). */
  switcher?(signal?: AbortSignal): Promise<void>
  /**
   * Android with a live stream, and an iPhone by its mirrored picture: waits until the screen has stopped changing
   * after an action, at most `most` ms. Without it the run waits `most` ms. The keypad hint applies only
   * between two keys on a page that stayed put, with the next key already being located. With `early`, a screen
   * that changed and then stood still is taken as settled at once; `"early"` back says it was (`run.ts` then checks
   * that the screen still shows the same before it acts on the model's answer). `"still"`: the wait ended because the
   * screen stood still (nothing plays on it); `"limit"` (or nothing): it was still changing when `most` ran out, or
   * it cannot say.
   */
  settle?(most: number, signal?: AbortSignal, keypad?: boolean, early?: boolean): Promise<Settled | void>
  /**
   * Android with a live stream, and an iPhone by its mirrored picture: waits until the screen changes from how it is
   * now, at most `most` ms; true when it did, false when it did not or cannot say.
   */
  change?(most: number, signal?: AbortSignal): Promise<boolean>
  /**
   * Whether the pictures come from a live video stream now (an iPhone's AirPlay picture on a Mac, Android's scrcpy
   * stream), a new one within a tenth of a second or so of a change: a screen can then be looked at again sooner.
   */
  live?(signal?: AbortSignal): Promise<boolean>
  /** Android: the text on the screen as the phone itself lists it, for a computer that cannot read a picture. */
  texts?(signal?: AbortSignal): Promise<Token[]>
}

/** How a wait for the screen to settle ended (`Device.settle`). */
export type Settled = "early" | "still" | "limit"

/** The operations available to a client that drives the phone without a model. */
export type DirectDevice = Omit<Device, "open">

export type { DeviceInfo } from "@manina/contracts"

/** Where a swipe starts and ends on a w x h screen: more than half of it, so that a pager turns even unflung. */
export function swipePath(direction: Direction, w: number, h: number): [number, number, number, number] {
  const f = { up: [0.5, 0.78, 0.5, 0.23], down: [0.5, 0.23, 0.5, 0.78], left: [0.8, 0.5, 0.2, 0.5], right: [0.2, 0.5, 0.8, 0.5] }[direction]
  return [Math.trunc(f[0]! * w), Math.trunc(f[1]! * h), Math.trunc(f[2]! * w), Math.trunc(f[3]! * h)]
}
