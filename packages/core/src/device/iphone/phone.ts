import { randomBytes } from "node:crypto"
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { IPhoneStatus } from "@manina/contracts"
import type { Direction } from "../../act.ts"
import { swipePath, UnsupportedError, NoEffectError, type Box, type Device, type DirectDevice, type Settled, type TypeOptions } from "../types.ts"
import { ocr, type Token } from "../view.ts"
import { chineseName, IOS_APPS, IOS_ENGLISH, spotlightName } from "../../apps.ts"
import { configDir, writePrivate } from "../../paths.ts"
import { logLine } from "../../log.ts"
import { grayFromPng, pngOfRows, redShare, type Gray } from "../../pixels.ts"
import { isMacroJiggle } from "../../shot.ts"
import { AIR_OFF, AirPlay, type AirPlayEvent, type AirPlayOptions } from "./airplay.ts"
import { endStaleReceivers } from "./others.ts"
import { canKeep, keepReceiver, keptReceiver, stamp, type Stamp } from "./keep.ts"
import { browseAirPlay, lookAirPlay, seenAs, type Seen } from "./bonjour.ts"
import { aimAtReceiver, assistiveControlItem, assistiveMenuOpen, controlCentreOpen, listedNow, mirrorBack, mirrorIcon, openControlCentre, pullControlCentre, receiversNow, rowOf, tileOf, type Hands, type Remirrored, type WayBack } from "./remirror.ts"
import { iphoneHost, listedName, nativePath, THIS_COMPUTER } from "./host.ts"
import { absolute, gesture, liveFrame, orientation, zoomMenu, type LiveSlot } from "./touch.ts"
import { InputError, Pointer, shown } from "./hid.ts"
import { apart, barBoxes, candidates, choose, chooseChar, keyboardLanguage, keysTop, letterKeys, letters, lineOf, pinyinKeys, readByPc, readings, runs } from "./pinyin.ts"
import { findPatch, patchAt, type Patch } from "./dragging.ts"
import { changedNear, changedShare, chevronLeft, clearOf, dimmedStroke, litAround, movedShare, pointerAnywhere, pointerAt, withinReach } from "./pointing.ts"
import { AIM, AIM_MORE, AIM_UNITS, aimOff, approximateReplaces, FIT_UNITS, fitAmong, fitTravel, landed, MIN_TRAVEL_WIDTH, plausible, pointerTurn, spreadThree, unitsTo, type Sample, type Travel } from "./travel.ts"
import { Radio, type RadioView } from "./radio.ts"
import { Video } from "./video.ts"
import { IOS_WAYS } from "./ways.ts"
import { CALIBRATION_REASONS, CALIBRATION_WHEN, coded, codeOf, stat, type CalibrationReason } from "../../stats.ts"

/**
 * One phone in iphone.json in the config dir: its name, this computer's identity towards it, and the phone it is
 * paired with. The first phone is the file's own fields, as in the file from before there could be several, which
 * an older Manina reads; the others are in `phones` beside them (see `readFile`).
 */
interface Saved {
  /** What the phone is called here: `--phone iphone:NAME`. The first phone's is MAIN_IPHONE unless it was given one. */
  name: string
  /**
   * The receiver's name under Screen Mirroring and its key file in the config dir, kept when the phone is renamed,
   * so that its mirroring goes on and nothing is chosen again on it. Absent: "Manina" and airplay.pem for the first
   * phone, "Manina NAME" and airplay-NAME.pem for another.
   */
  receiver?: string
  key?: string
  /** A MAC-like identity for AirPlay, made once. */
  identity: string
  /** The Bluetooth identity of the phone that paired, and whose pointer was seen on its picture (or set before that). */
  owner?: string
  /** A subscribed digitizer whose first tap had no visible effect. Reset on a new pairing. */
  pointerOnly?: boolean
  /** A system Zoom menu was seen and the physical scale is still unknown. */
  zoomPending?: boolean
  /**
   * A device that paired as this phone since, not yet seen to be the one that mirrors: the reports go to it while it
   * listens, to check it. Seen, it becomes `owner`; not seen, it is turned away and `owner` stays as it was, also
   * when the window closed or the server restarted meanwhile.
   */
  pending?: string
  /** The address the phone mirrors from: the only one the receiver admits while the phone's AirPlay id is not known. */
  phoneIp?: string
  /** Bluetooth identities found not to be the phone that mirrors: they get no keyboard or pointer reports. */
  denied?: string[]
  /**
   * The AirPlay ids (the receiver's `D`) of the phone whose pointer was seen on this phone's picture, latest first:
   * a mirroring session from one of them is this phone's, whichever receiver it chose.
   */
  mirrors?: string[]
  /** The pointer's travel on this phone, as POINTER, when set by hand with `manina iphone pointer`: it comes first. */
  pointer?: [number, number, number]
  /** The pointer's travel on this phone as Manina measured it on the picture (`measure`). */
  measured?: [number, number, number]
  /** A sideways setup must be checked again after reconnecting. */
  measuredSideways?: boolean
  /** That travel was measured only approximately: taps correct the rest (`measureOnce`). */
  approximate?: boolean
  /** The ways `home` and `back` were last seen to work on this phone (`home`, `goBack`). */
  ways?: { home?: HomeWay; back?: BackWay }
  /** Where Screen Mirroring and this phone's receiver are in Control Centre, read while it mirrored (`learnWayBack`). */
  wayBack?: WayBack
  /**
   * How Control Centre opens on this phone, as seen on a picture: `assistive` when the pull from the screen's top
   * right corner opened nothing and AssistiveTouch's menu did (iOS 16 on a phone with a Home button), and where its button is.
   */
  centre?: { via: "assistive"; button?: [number, number] }
  /** Minutes the phone is kept from locking after it was last used (`manina iphone awake`); 0: never. Absent: AWAKE_MINUTES. */
  awake?: number
}

/** Minutes after its last use that a phone mirroring is kept from locking by itself, unless `manina iphone awake` says otherwise. */
export const AWAKE_MINUTES = 10
/** How often the pointer is nudged then, in ms: under iOS's shortest Auto-Lock (30 s). */
const AWAKE_EVERY_MS = 20_000
/** A live finger with no update for this long is lifted (a client gone away leaves nothing pressed). */
const LIVE_IDLE_MS = 3000
/**
 * A live finger's lift that did not get through is sent again this soon, then after twice as long each time, up to
 * every LIVE_AGAIN_MAX_MS, until one does. It is never given up: a finger left down is worse than a try every 30 s.
 */
const LIVE_AGAIN_MS = 1000
const LIVE_AGAIN_MAX_MS = 30_000

/**
 * Whether the pointer is nudged now to keep the phone from locking: it mirrors and listens, it was used (a command, a
 * look, a run) within `minutes`, and nothing was sent to it for AWAKE_EVERY_MS (a phone being driven stays awake by
 * itself). A phone left alone longer than that locks as it always did.
 */
export function awakeDue(o: { now: number; usedAt: number; lastInput: number; minutes: number; mirroring: boolean; listening: boolean }): boolean {
  return o.minutes > 0 && o.mirroring && o.listening && o.usedAt > 0 && o.now - o.usedAt < o.minutes * 60_000 && o.now - o.lastInput >= AWAKE_EVERY_MS - 1000
}

/**
 * How `home` reaches the Home Screen: `key`, the consumer key Menu, which iOS takes for the Home button (seen on
 * iOS 26: from an app, and from Spotlight with its keyboard up); `flick`, a fast flick up from the home bar (iOS 26
 * takes it from the pointer, iOS 16 does not).
 */
export type HomeWay = "key" | "flick"
/**
 * How `back` goes back: `edge`, the swipe from the left edge (iOS 16 does not take it from the pointer); `arrow`, a
 * tap on the back button read at the top left; `keys`, Cmd+[, which some apps take for back (Settings, Safari). Only
 * `edge` or `arrow` is kept for a phone: `arrow` once the swipe did nothing where the arrow then went back.
 */
export type BackWay = "edge" | "arrow" | "keys"
const HOME_WAYS: readonly HomeWay[] = ["key", "flick"]
/** The consumer key Menu (usage 0x40) in the report map's consumer keys. */
const MENU_KEY = 0x40
/** The commands of `Pointer.run` that leave the pointer where it is. */
const STAYS = new Set(["click", "press", "release", "press_for", "scroll", "key", "consumer"])
/** How long a way is given to change the screen before it is taken to have done nothing, in ms. */
const CHANGE_MS = 1200
/** The same for the Home key, whose animation starts as soon as it is pressed (`home`), in ms. */
const HOME_CHANGE_MS = 600
/** How soon Spotlight is seen to come after Cmd+Space, and how many times more Cmd+Space is pressed when it did not. */
const SPOTLIGHT_MS = 600
const SPOTLIGHT_AGAIN = 3
/** Reads for the focus before typing (`focusSeen`), and the wait between them for a keyboard coming up, in ms. */
const FOCUS_LOOKS = 3
const FOCUS_WAIT_MS = 300
/** The share of the screen a way must change to have done something (`changedShare`). */
const CHANGED = 0.03

/**
 * What iphone.json holds: the phones, the name of the one whose fields are the file's own (`first`; none in a list
 * an earlier build wrote without the first phone), and the Bluetooth devices of phones forgotten, by their name.
 */
interface Stored {
  phones: Saved[]
  first?: string
  former: Record<string, string>
}

/** Finds one thing on a picture of the screen: its place in thousandths, or undefined when it is not there. */
export type Locator = (frame: Uint8Array, text: string) => Promise<[x: number, y: number] | undefined>

export type { IPhoneStatus } from "@manina/contracts"

/**
 * A Windows PC in debug mode (MANINA_DEBUG) mirrors as "Manina Win": beside a Mac whose phones mirror to "Manina" on
 * the same network, Screen Mirroring tells the two apart.
 */
const NAME = process.platform === "win32" && process.env.MANINA_DEBUG ? "Manina Win" : "Manina"
/**
 * The name of the first phone when it was given none: the one a file from before there could be several holds,
 * and the one `manina iphone pair` with no name pairs. Its receiver is plain NAME whatever it is called.
 */
export const MAIN_IPHONE = "main"
/**
 * How long the window stays open, whoever opened it. A first pairing is Zoom, Screen Mirroring and Bluetooth on the
 * phone, one after the other: people took up to 15 minutes, and a window of three closed on them halfway (an agent's
 * `manina iphone pair` cut off by its time limit, or the guide's steps read slowly). A phone that pairs in it is still
 * checked against the mirrored picture, so a longer window lets no other phone in.
 */
const PAIRING_MS = 900_000
/**
 * While `manina iphone pair` keeps asking (`holdPairing`, every second), the window stays open up to this long from
 * when it opened; it closes HOLD_MS after the last ask, or at PAIRING_MS when that is later.
 */
const PAIRING_HELD_MS = 1_800_000
const HOLD_MS = 15_000

/**
 * What the window saw, for the usage stats: whether an AirPlay sender reached the receiver at all, and whether a
 * Bluetooth central connected or asked to pair.
 */
export interface PairingSeen {
  contacted: boolean
  bluetoothSeen: boolean
}

/**
 * A Bluetooth device as said to a person: a Mac's id begins with what tells it apart; a PC's
 * (BluetoothLE#BluetoothLE<adapter>-<phone>) ends with the phone's address.
 */
const deviceShown = (id: string) => (id.includes("#") ? id.slice(-17) : id.slice(0, 8))

/**
 * A phone that pairs over Bluetooth late in the window keeps it open this much longer, to be mirrored (AssistiveTouch,
 * then Control Centre → Screen Mirroring). After the window too, the receiver lets in the first phone that mirrors
 * while this one never has (`firstMirrorDue`).
 */
const MIRROR_AFTER_PAIR_MS = 120_000
/** The other way round: a phone that starts mirroring late in its first pairing has this long to pair over Bluetooth. */
const PAIR_AFTER_MIRROR_MS = 120_000
/**
 * How long a sender from a new address has to begin a session (a phone that was chosen does
 * within a second or two) before the next one is waited for: a device that only lists the receivers holds it no longer.
 */
const LOOK_MS = 5_000
/**
 * A new device's pointer missing from the picture is looked for again until this long after the first miss: on our
 * test PC two misses within the first seconds turned away the iPhone that mirrored, 19 s after its keyboard subscribed.
 */
const MISS_SPAN_MS = 20_000
/**
 * How long a mirroring session may go before its first picture a decoder can start at: the phone sends one at the
 * session's start; after this long without one, no picture is coming.
 */
const PICTURE_WAIT_MS = 5_000
/** Whether an H.264 access unit (Annex B) carries a sequence parameter set: a decoder can start there. */
function hasParameterSets(unit: Uint8Array): boolean {
  for (let i = 0; i + 3 < unit.length; i++) if (unit[i] === 0 && unit[i + 1] === 0 && unit[i + 2] === 1 && (unit[i + 3]! & 0x1f) === 7) return true
  return false
}
/**
 * Pointer travel for the whole screen after `home` (which leaves the pointer 13% in from the left), in `move`
 * units, measured on an iPhone 15 Pro Max at the default tracking speed. Each phone's own is measured on its
 * picture (`measure`); until then, and when that fails, this one: see `pointerTravel`.
 */
const POINTER = [-71, 543, 1177] as const
/**
 * POINTER halved, the default from a Windows PC: there the pointer goes about half as far for the same units (on our
 * test PC, an iPhone 15 measured `-34 246 540` and `-38 255 536`, a screen 0.91 times the Pro Max's). Aimed with POINTER,
 * every first look of a measurement landed at an edge, and the round was made again at half the travel: some 27 s of
 * the 30 s a measurement before a task may take (MEASURE_BUDGET), so it timed out before it could fit a line.
 */
const POINTER_PC = [-36, 272, 589] as const

/**
 * Where a phone's pointer travel comes from: its own environment key or MANINA_POINTER (`env`), what was set by hand
 * (`saved`), what Manina measured on it (`measured`), or POINTER (`default`).
 */
export type TravelFrom = "env" | "saved" | "measured" | "default"
/** How many times a phone's travel is measured by itself while the server runs, at most. */
const MEASURE_TRIES = 3
/**
 * A measurement Manina makes by itself (before a tap or a task) gives up after this long, in ms, and the command goes
 * on with the travel it had: on the real phone, one that could not see the pointer took 85 s, three in one tap 259 s.
 */
const MEASURE_BUDGET = 30_000
/**
 * The same on a PC: each place looked at takes about 2 s there (`home` 0.25 s, the move 0.4 to 1.2 s, the look 0.8 s,
 * on our test PC), and a measurement from the default travel took 12 to 29 s in Settings, so 30 s stopped some.
 */
const MEASURE_BUDGET_PC = 60_000
/** After a measurement made by itself failed, the next is not tried before this long, in ms (a later command). */
const MEASURE_AGAIN = 10 * 60_000
/**
 * How long a measurement waits at most for the picture to show the pointer going home (ms), while it does not know
 * how late the picture comes (`pictureChanged`): a picture made to come 1200 ms late on our test PC came within it.
 * The wait ends when the picture changes; one that does not change (the pointer hidden where it was) goes on.
 */
const LAG_WAIT_MS = 3000
/** How often the picture is looked at meanwhile (ms). */
const LAG_LOOK_MS = 40
/** How long nothing may come from the phone (no video and, where the receiver passes it on, no heartbeat) before its picture is checked, in ms. */
const PICTURE_QUIET_MS = 8000
/** Looks a measurement made by itself may take at most, each waiting the more a late picture makes it (`measureOnce`). */
const LATE_LOOKS = 40
/** How long after a measurement at a tap failed on a moving screen it is tried once more, in ms. */
const MOVING_AGAIN_MS = 2_000
/** Measurements `manina iphone pointer NAME measure` makes at most: the Home Screen each time (on a PC, Settings). */
const CALIBRATE_TRIES = 3
/** How far (units) the looks may lie from their line for it to be kept as an approximate travel (`measureOnce`). */
const APPROXIMATE_UNITS = 3 * FIT_UNITS
/** Rounds of four aims a measurement makes at most: the first with the travel in use, each next with the fit so far. */
const MEASURE_ROUNDS = 4
/**
 * Units the first aim may land off before a tap counts as far off, and at least this share of the move; this many far
 * off in a row measure it again.
 */
const FAR_UNITS = 20
const FAR_SHARE = 0.1
const FAR_IN_A_ROW = 3
/**
 * A move this long (units of 10 a report) goes in reports of 40 on a Mac, each worth about this many of 10: the same
 * reports, 8 ms apart, at four times the speed, which the pointer's acceleration takes about three times as far (3.5
 * and 3.4 measured on our test 13 Pro, 2.9 to 3.1 learned over its keypad's taps).
 */
const FAST_FROM = 250
/** What the model is asked for where Screen Mirroring's button is not read by its icon or its label. */
/** What the model is asked for to find AssistiveTouch's floating button (the pointer's small dot is not it). */
const AT_BUTTON = "the AssistiveTouch floating button: a translucent dark-grey rounded square, about a seventh of the screen's width, with a lighter circle ring inside, pinned to the left or right screen edge (NOT the small plain dark-grey dot, which is the mouse pointer)"

/**
 * How much a pixel must differ, between two pictures over USB, to count as the pointer arriving. Pictures over the cable
 * are not compressed, so a still screen differs by nothing, and the pointer is a dark disc that shows by only a few
 * levels on the dark Screen Mirroring list (6 on an iPhone 8 Plus), far under what a mirrored video needs.
 */
const USB_STEP = 3

const MIRROR_TILE = "the Screen Mirroring button in Control Centre (two overlapping rectangles), a square tile"

/** The capsule's button that ends the mirroring, in the phone's English or Chinese. */
const STOP_MIRRORING = /stop\s*mirroring|停止(?:屏幕)?镜像/i
/**
 * The top middle of the screen, in thousandths, where the Dynamic Island is on a portrait screen: the pointer
 * over it opens Screen Mirroring's capsule, with a big Stop Mirroring button (aiming at a search icon at the top
 * right went over it). Nothing is tapped there (`onIsland`), and no move passes over it from below `below` up.
 */
const ISLAND = { left: 280, right: 720, bottom: 45, below: 130 }
const ON_ISLAND =
  "nothing was tapped: the place is on the Dynamic Island at the top of the screen, where a click can stop the screen mirroring. Tap something below it"
// AirPlay reports product identifiers. The first Islands were on iPhone15,2 and iPhone15,3.
// The 16e and 17e have notches. Keep protecting the screen when the identifier is missing or unknown.
function mayHaveIsland(model: string): boolean {
  return !/^iPhone(?:[1-9]|1[0-4]),\d+$|^iPhone1[78],5$/.test(model)
}

export function onIsland(x: number, y: number, model = ""): boolean {
  return y < ISLAND.bottom && x >= ISLAND.left && x <= ISLAND.right && mayHaveIsland(model)
}
/**
 * Where a move from `start` to `end` (thousandths) stops on its way so that it passes below the island: undefined
 * when its straight line does not come over it. Down to `below` first, across, then up.
 */
export function islandLegs(start: readonly [number, number], end: readonly [number, number], model = ""): [number, number][] | undefined {
  if (!mayHaveIsland(model)) return undefined
  const over = (t: number) => {
    const [px, py] = [start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t]
    return py < ISLAND.below && px > ISLAND.left - 40 && px < ISLAND.right + 40
  }
  let crosses = false
  for (let t = 0; t <= 1 && !crosses; t += 0.02) crosses = over(t)
  if (!crosses) return undefined
  return [
    [start[0], Math.max(start[1], ISLAND.below)],
    [end[0], Math.max(end[1], ISLAND.below)],
  ]
}
const FAST_RATIO = 3.2
/**
 * A place this low (thousandths of the height) is at the bottom edge, and the pointer, not seen after the move to it,
 * is lifted by LIFT (thousandths) and looked for again: a move that goes a little too far ends on the Home indicator,
 * which takes the pointer into its own bar.
 */
const LIFT_FROM = 880
const LIFT = 70

/** Whether three numbers can be a pointer's travel: x0 within the width, and the width and height a screen's. */
export function travelOk(t: readonly number[]): t is [number, number, number] {
  return t.length === 3 && t.every(Number.isInteger) && t[1]! >= MIN_TRAVEL_WIDTH && t[1]! <= 4000 && t[2]! >= 100 && t[2]! <= 8000 && Math.abs(t[0]!) < t[1]!
}

/**
 * The pointer's travel for the phone called `name`, and where it comes from: MANINA_POINTER_NAME (the name in
 * capitals, - as _), else MANINA_POINTER, else what was set by hand for that phone (`saved`), else what Manina
 * measured on it (`measured`), else POINTER (on a PC, POINTER_PC). Each as "x0 width height".
 */
export function pointerTravel(name: string, saved?: readonly number[], measured?: readonly number[], pc = false): { travel: readonly [number, number, number]; from: TravelFrom } {
  for (const key of [`MANINA_POINTER_${name.toUpperCase().replace(/-/g, "_")}`, "MANINA_POINTER"]) {
    const custom = (process.env[key] ?? "").split(/\s+/).filter(Boolean).map(Number)
    if (custom.length === 3 && custom.every(Number.isFinite)) return { travel: custom as [number, number, number], from: "env" }
  }
  if (saved && travelOk(saved)) return { travel: [saved[0], saved[1], saved[2]], from: "saved" }
  if (measured && travelOk(measured)) return { travel: [measured[0], measured[1], measured[2]], from: "measured" }
  return { travel: pc ? POINTER_PC : POINTER, from: "default" }
}
/**
 * For the usage stats: measuring the travel failed, when (CALIBRATION_WHEN), why (the reason `measureOnce` gave, else
 * "error"), after how many tries, and whether the phone had a travel of its own before.
 */
function calibrationFailed(when: (typeof CALIBRATION_WHEN)[number], error: unknown, tries: number, hadTravel: boolean, context: { lag: number; settings: boolean }): void {
  const { reason, seen: places, looked } = (error ?? {}) as Partial<MeasureFailure>
  stat("calibration_failed", {
    when,
    reason: (CALIBRATION_REASONS as readonly unknown[]).includes(reason) ? (reason as CalibrationReason) : "error",
    tries,
    had_travel: hadTravel,
    seen: places ?? 0,
    looked: looked ?? 0,
    lag_ms: context.lag,
    settings: context.settings,
  })
}
/**
 * What a failed measurement says besides its text: why (CALIBRATION_REASONS), and of the places looked at in it, at
 * how many the pointer showed.
 */
type MeasureFailure = { reason: CalibrationReason; seen: number; looked: number }
/**
 * A drag's first part, made slowly (thousandths of the screen); a drag farther than DRAG_CHECKED is let go where it
 * pressed when nothing came along; pointer units off the place that are corrected; how long it waits for a picture,
 * and before it presses again.
 */
const DRAG_FIRST = 15
const DRAG_CHECKED = 200
const DRAG_OFF = 12
const DRAG_LOOK_MS = 300
const DRAG_AGAIN_MS = 500
/** The swipes, in `move` units on the phone POINTER was measured on: another phone's travel scales them. */
const FLICKS: Record<Direction, [number, number]> = { up: [0, -450], down: [0, 450], left: [-350, 0], right: [350, 0] }
const POINTER_UNSEEN =
  'nothing was tapped: the pointer could not be seen on the label (the AssistiveTouch button or a moving screen may hide it). Tap it with `manina find "WHAT" --tap` (Manina\'s model aims at it as the screen is then). If the model is unavailable, stop and check `manina auth`'
const NO_HOME =
  "the screen did not change and the Home Screen was not seen (its Search button above the Dock): look with `manina screen FILE`; close what is in the way (tap an empty place), then `manina home` again. An app's first-run question (location, contacts, wireless data) holds Home too, and the mirrored picture may not show it: look at the phone and answer it with a finger"
const NO_BACK =
  'nothing went back: the screen did not change (swipe from the left edge, back button read at the top left, Cmd+[). Tap the way back with `manina find "the back arrow at the top left" --tap` (or Cancel, Close, Done: the words on the screen)'
const SCREEN_TURNED = "nothing was tapped: the screen turned while the pointer was on its way. Look with `manina screen FILE --text` and try again"
const NO_PICTURE = `no picture from the iPhone: in Control Centre, choose Screen Mirroring > ${NAME}`
const NOT_ENGLISH =
  "the keyboard could not be brought to English: tap the text field and check with `manina screen` that the keyboard is up, then type again; " +
  "if it is up, add the English keyboard under Settings > General > Keyboard > Keyboards"
const NOT_PINYIN =
  "the keyboard could not be brought to Simplified Pinyin: tap the text field and check with `manina screen` that the keyboard is up, then type again; " +
  "if it is up, add Simplified Pinyin under Settings > General > Keyboard > Keyboards"
const NO_FOCUS =
  "no keyboard is on the screen, so no text field had the focus, and nothing was typed. Tap the field, check with `manina screen` that the keyboard came up, then type again"
const NO_FOCUS_AGAIN =
  "no keyboard is on the screen, even after the field you last tapped was tapped again, so no text field had the focus, and nothing was typed. A sheet may be in the way: look with `manina screen`, tap the field, check the keyboard came up, then type again"
/** How long after a tap the place is tapped again when typing finds no keyboard, in ms. */
const REFOCUS_WITHIN_MS = 60_000
/**
 * Said when the pointer of a phone paired before this pairing attempt did not show: nothing is turned away for it,
 * and what was seen is said. `moving`: the screen changed by itself while the pointer was away.
 */
function pointerHidden(name: string, moving: boolean, still = false): string {
  const phone = `--phone iphone:${name}`
  // Nothing at all changed while the pointer moved: with AssistiveTouch on, its button lights up when the pointer
  // moves, so its being off is what to check first.
  if (still)
    return (
      `the pointer of iphone:${name} did not show on the mirrored picture, and the picture did not change where the pointer went, nor anywhere else: ` +
      `no AssistiveTouch button lit up. Turn AssistiveTouch on first: on the iPhone, Settings > Accessibility > Touch > AssistiveTouch. ` +
      `Nothing was done, and the pairing is kept. If it is on: look with \`manina iphone shot FILE ${phone}\`, close what is in the way, then try again`
    )
  return (
    `the pointer of iphone:${name} did not show on the mirrored picture: ` +
    (moving ? "the screen changed by itself meanwhile (a video, an animation, a list still searching). " : "the picture did not change where the pointer went. ") +
    "Nothing was done, and the pairing is kept. A menu or sheet over the screen, a moving picture or mirroring that just started can hide the pointer: " +
    `look with \`manina iphone shot FILE ${phone}\`, close what is in the way (on the phone, or the Home button: \`manina iphone input ${phone} consumer 64\`), then try again. ` +
    "If it stays so, check that AssistiveTouch is on (Settings > Accessibility > Touch)"
  )
}
/**
 * The share of the picture (below its top) that may change while the pointer moves and still count as no change:
 * AssistiveTouch's button lighting up changes about 1% of it (pointing.ts), the pointer alone far less.
 */
const STILL = 0.003
const MOVING = "the screen moved by itself (a video, an animation, a list still searching)"
/** The keyboard reaches another device: what to do, naming this computer as the iPhone lists it. */
export const otherDevice = () =>
  "the Bluetooth keyboard and pointer reach another device, not the iPhone that mirrors (it was turned away): " +
  `run \`manina iphone pair\` and pair the mirroring iPhone with ${listedName(loadAll()[0]?.identity)} under Settings > Bluetooth`

const file = () => join(configDir(), "iphone.json")
const newIdentity = () => [2, ...randomBytes(5)].map((byte) => byte.toString(16).padStart(2, "0")).join(":")
/**
 * The iPhones on one computer that are recommended (see docs/phones.md, "Several iPhones from one Mac").
 * Not a limit: a pairing past it is said to be past it, and goes on.
 */
export const RECOMMENDED_IPHONES = 4

/**
 * iphone.json. The first phone is the file's own fields (`{identity, owner, phoneIp, denied}`, the file from before
 * there could be several, which an older Manina reads and writes), with its `name` when it is not MAIN_IPHONE; a
 * list written by an earlier build of this (`{"phones": [{"name": "main", ...}]}`) is read too. The other phones are
 * in `phones`.
 */
function readFile(includeDuplicates = false): Stored {
  let saved: any
  try {
    saved = JSON.parse(readFileSync(file(), "utf8"))
  } catch {
    return { phones: [], former: {} }
  }
  if (!saved || typeof saved !== "object") return { phones: [], former: {} }
  const listed: Saved[] = (Array.isArray(saved.phones) ? saved.phones : []).filter((p: Saved) => typeof p?.identity === "string" && typeof p.name === "string")
  const { phones: _, former: __, ...top } = saved
  const name = typeof top.name === "string" && /^[a-z0-9][a-z0-9-]{0,19}$/.test(top.name) ? top.name : MAIN_IPHONE
  const first: Saved | undefined = typeof top.identity === "string" ? { ...top, name } : listed.find((p) => p.name === MAIN_IPHONE)
  const former = saved.former && typeof saved.former === "object" && !Array.isArray(saved.former) ? saved.former : {}
  // Check for duplicate names before the legacy first entry hides them.
  if (includeDuplicates) return { phones: typeof top.identity === "string" ? [first!, ...listed] : listed, former }
  return { phones: [...(first ? [first] : []), ...listed.filter((p) => p.name !== first?.name)], first: first?.name, former }
}

/**
 * Written so that an older Manina still reads the first phone: with that one alone, the file is exactly the shape
 * it had. With others, they are in `phones` (an older Manina keeps them, and drives the first alone), and the first
 * phone's fields stay at the top even before it paired, so that the older one never writes the file anew.
 */
function writeFile({ phones, first, former }: Stored) {
  // No first phone known (a list an earlier build wrote without it): one called MAIN_IPHONE is it, else a placeholder.
  const head: Saved = (first !== undefined ? phones.find((p) => p.name === first) : phones.find((p) => p.name === MAIN_IPHONE)) || { name: MAIN_IPHONE, identity: newIdentity() }
  const others = phones.filter((p) => p !== head)
  // Its name only when it was given one: an untouched file stays as it was.
  const { name, ...fields } = head
  const body = { ...(name !== MAIN_IPHONE ? { name } : {}), ...fields, ...(others.length ? { phones: others } : {}), ...(Object.keys(former).length ? { former } : {}) }
  // Into a new file that then takes the old one's place: a write that fails leaves the one before as it was.
  writePrivate(file(), JSON.stringify(body))
  pairingWrites++
}

/** An AirPlay id seen to be `keep`'s phone is no other phone's any more. */
function dropMirror(id: string, keep: string) {
  const stored = readFile()
  const others = stored.phones.filter((p) => p.name !== keep && p.mirrors?.includes(id))
  for (const p of others) p.mirrors = p.mirrors!.filter((m) => m !== id)
  if (others.length) writeFile(stored)
}

/** The phones in iphone.json, the first one first, then in the order they were added. */
function loadAll(): Saved[] {
  return readFile().phones
}

/** The phone called `name`, made (and written) the first time: the first phone, by any name, in an empty file. */
export function loadIphone(name: string): Saved {
  const stored = readFile()
  const found = stored.phones.find((p) => p.name === name)
  if (found) return found
  const saved: Saved = { name, identity: newIdentity() }
  writeFile({ ...stored, phones: [...stored.phones, saved], first: stored.first ?? (stored.phones.length ? undefined : name) })
  return saved
}

/**
 * Start the Bluetooth helper again with what iphone.json says now: a device refused for a phone that was forgotten
 * since may pair again. Without this, only a new server lets it in.
 */
export function restartRadio(): Promise<void> {
  const phones = loadAll()
  return Radio.restart(
    phones.flatMap((p) => [p.owner, p.pending].filter((id): id is string => Boolean(id))),
    phones.flatMap((p) => p.denied ?? []),
  )
}

/** The name of the first phone, whose fields are the file's own: MAIN_IPHONE when the file holds none yet. */
export function firstIphone(): string {
  return readFile().first ?? MAIN_IPHONE
}

/** The receiver a phone's picture comes to, under Screen Mirroring: "Manina" for the first, "Manina NAME" else. */
export function iphoneReceiver(name: string): string {
  const stored = readFile()
  const saved = stored.phones.find((p) => p.name === name)
  return saved?.receiver ?? (name === (stored.first ?? MAIN_IPHONE) ? NAME : `${NAME} ${name}`)
}

/**
 * Why `name` cannot be given to a phone now called `self` (or to a new one), or undefined: another phone is called
 * so, or still mirrors to the receiver that name would have ("Manina NAME", kept by a phone renamed from it).
 */
export function iphoneNameTaken(name: string, self?: string): string | undefined {
  for (const p of loadAll()) {
    if (p.name === self) continue
    if (p.name === name) return `"${name}" is taken: another iPhone of ${THIS_COMPUTER} is iphone:${name}`
    if (p.receiver === `${NAME} ${name}`) return `"${name}" is taken: iphone:${p.name} still mirrors to the receiver "${p.receiver}", which an iPhone called ${name} would have`
  }
}

/** Whether a phone has paired with this computer. */
export function iphonePaired(): boolean {
  return loadAll().some((p) => p.owner || p.pending)
}

/**
 * The names of this computer's iPhones in iphone.json, paired or not, the first one first. One that has not paired
 * is a name kept for its identity (the first phone, or one being paired now): it is never counted among the phones
 * to choose from (`pairedIphones`).
 */
export function iphoneNames(): string[] {
  return loadAll().map((p) => p.name)
}

/** The names of the iPhones that have paired. */
export function pairedIphones(): string[] {
  return loadAll().filter((p) => p.owner || p.pending).map((p) => p.name)
}

/**
 * A name for an iPhone as it is kept, in lower case (Work and work are one phone); an InputError otherwise. It
 * follows `--phone iphone:` and `manina iphone pair`, and the phone shows it as "Manina NAME" under Screen
 * Mirroring: 1 to 20 letters (a to z), digits and -, beginning with a letter or a digit, so that it is never taken
 * for an option. Underscores are not taken: MANINA_POINTER_NAME writes - as _, so two names would be one there.
 */
export function iphoneName(name: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,19}$/.test(name)) {
    throw coded(new InputError(`"${name}" cannot name an iPhone: use 1 to 20 letters, digits or -, beginning with a letter or a digit`), "input_invalid", "phones.pick")
  }
  const lower = name.toLowerCase()
  if (IPHONE_CHOICES.includes(lower)) throw coded(new InputError(`"${lower}" cannot name an iPhone: iphone:any and iphone:all stand for a choice among the iPhones (iphone:any is for \`manina run\` only). Name one phone, or give a new one another name`), "input_invalid", "phones.pick")
  if (IPHONE_WORDS.includes(lower)) throw coded(new InputError(`"${lower}" cannot name an iPhone: \`manina iphone pointer\` takes it as a word of its own (\`pointer NAME default\`, \`pointer NAME measure\`). Give it another name`), "input_invalid", "phones.pick")
  return lower
}

/** Words that stand for a choice among the iPhones, so that no iPhone is called so: `iphone:any`, `iphone:all`. */
export const IPHONE_CHOICES = ["any", "all"]

/** Words a command about one iPhone takes in place of numbers (`manina iphone pointer [NAME] default|measure`): no iPhone is called so. */
export const IPHONE_WORDS = ["default", "measure"]

/** The id an iPhone is held by (`Device.id`): the first phone keeps the one there was before there could be several. */
export function iphoneId(name: string): string {
  return name === firstIphone() ? "iphone" : `iphone:${name}`
}

/**
 * An iPhone driven from this computer with no extra hardware: the phone mirrors its screen here over AirPlay,
 * and this computer is its Bluetooth keyboard and pointer. What the computer itself supplies is in host.ts.
 */
/**
 * With MANINA_DEBUG=DIR (where the server runs), the two pictures a pointer that could not be found, or brought onto
 * its place, was looked for between, into DIR: `pointer-TIME-home.jpg` (the pointer at home) and `pointer-TIME-after-ROUND.jpg`. They stay on this
 * computer; they are what tells why it was not seen.
 */
function missed(home: Uint8Array, after: Uint8Array, round: number): void {
  const dir = process.env.MANINA_DEBUG
  if (!dir) return
  try {
    mkdirSync(dir, { recursive: true })
    const at = Date.now()
    writeFileSync(join(dir, `pointer-${at}-home.jpg`), home, { mode: 0o600 })
    writeFileSync(join(dir, `pointer-${at}-after-${round}.jpg`), after, { mode: 0o600 })
  } catch {}
}

/** How long `stillPicture` waits at most for the picture to stop changing after `home`, in ms. */
const HOME_STILL_MS = 800
/**
 * How long the phone may take to start showing what an action did, before the picture can show it (with its lag), in
 * ms. At 100, on our test 13 Pro, "Tap Wi-Fi" in Settings was taken for still at 0.43 s, the page caught sliding in,
 * and the step tapped again; at 400 the wait for a change is the fixed 0.7 s of before at 5 pictures a second.
 */
const REACT_MS = 400
/** The share of a thumbnail that must differ for the screen to be changing (`settle`): more than the pointer's disc. */
const SETTLING = 0.005
// Also catch a rewrite and restoration within one filesystem timestamp tick.
let pairingWrites = 0

/**
 * How long the screen must have stood still for `settle` to say `"still"` (nothing plays on it), in ms: as long as
 * the run's own look after a swipe (`MOMENT_MS` in run.ts), which that answer spares. A small video changes less in
 * `quiet` (about 0.13 s on a Mac) than in this; quiet for less, it is `"limit"` and the run looks itself.
 */
const STILL_MS = 300

export class IPhone implements Device {
  /** A write replaces the entire pairing file, even if the same device later pairs under the same name.
   * Keep the generation and identities on the server. An unrelated rewrite also requires a fresh preview. */
  static beforeForget(name: string): (held?: IPhone) => void {
    const changed = () => coded(new InputError("The iPhone pairing is missing, ambiguous or changed. Check the pairing again."), "no_phone", "phones.pick")
    const generation = () => {
      try {
        const s = statSync(file(), { bigint: true })
        return [pairingWrites, s.dev, s.ino, s.birthtimeNs, s.ctimeNs, s.mtimeNs].join("/")
      } catch {
        throw changed()
      }
    }
    const revision = generation()
    const binding = (p: Saved) => {
      if (p.name !== name || typeof p.identity !== "string" || !p.identity.trim() ||
          typeof p.owner !== "string" || !p.owner.trim() || p.pending || p.denied?.length) throw changed()
      return JSON.stringify([p.identity, p.owner])
    }
    const current = () => {
      const all = readFile(true).phones
      const matches = all.filter((p) => p.name.toLowerCase() === name)
      const p = matches[0]
      if (matches.length !== 1 || !p || generation() !== revision) throw changed()
      const value = binding(p)
      if (all.some((other) => other !== p && (other.identity === p.identity || other.owner === p.owner || other.pending === p.owner))) throw changed()
      return value
    }
    const expected = current()
    return (held) => {
      if (current() !== expected || (held && binding(held.saved) !== expected)) throw changed()
    }
  }

  /** "iphone" for the first phone, "iphone:NAME" for another: each is held on its own. */
  id: string
  readonly source = "iphone"
  readonly ways = IOS_WAYS
  private readonly keyboardName: string
  /** What the phone chooses under Screen Mirroring: "Manina" for the first phone, "Manina NAME" for another. */
  readonly receiver: string
  /** Set by whoever runs tasks: how apps' icons and back arrows are found. */
  locate?: Locator
  /**
   * For the usage stats, from the looks that correct the pointer's aim: how many times it was moved again to
   * correct it; was not seen, so nothing was corrected; and gave up, when the first correction still left it 6
   * pixels or more off, so the second and last was made (whether that one landed is not looked at). Of the times
   * it was not seen, `nowhere`: no pointer anywhere on the picture (the rest saw one elsewhere while something
   * pointer-sized changed near the place, and took neither).
   */
  readonly aim = { corrections: 0, notFound: 0, gaveUp: 0, nowhere: 0 }
  /** The time `point` took, all of it, in ms: what a step's record says aiming took (`aim_ms`). */
  aimMs = 0
  /** The time measuring the pointer's travel took, all of it, in ms (a run's `calibrate_ms`). */
  calibrateMs = 0
  /** The time input waited for the phone to link again over Bluetooth, in ms (a run's `link_wait_ms`). */
  get linkWaitMs(): number {
    return this.radio.waitedMs
  }

  private saved: Saved
  /** This phone's fields are the file's own (`firstIphone`): its id is "iphone", its receiver plain NAME. */
  private first = false
  /** Its receiver's key file in the config dir. */
  private keyName = "airplay.pem"
  private helper: string
  private radio: RadioView
  private air: Pick<AirPlay, "admit" | "close" | "stop"> & { pid?: number }
  /** What became of a receiver the server before this one kept (`keptReceiver`). */
  private receiverKept?: "taken" | "replaced"
  /**
   * A receiver taken over is still giving the video it kept since the phone began mirroring, and the decoder going
   * through it: the picture decoded meanwhile is an old one, not the screen now.
   */
  private catchingUp = false
  /** The receiver taken over has sent all it kept: a mirroring that starts or ends after that is the phone's own. */
  private replayed = false
  private incompatibleVideo = false
  private replayCheck?: { session: number; more: boolean }
  /** The receiver program as it was when the receiver running now started (`keepReceiver`). */
  private airStamp?: Stamp
  private video: Video
  private pointer: Pointer
  private measuredSide?: "left" | "right"
  /** When input was last sent to the phone (ms since the epoch): whether it was idle when a link dropped. */
  lastInput?: number
  private mirroring = false
  private lastVideoAt = 0
  /** When the sender's heartbeat last came, and the mirroring session it came in: a receiver that passes it on. */
  private lastHeartbeatAt = 0
  private heartbeatSession = -1
  /** When the mirroring session began, and whether a picture a decoder can start at (parameter sets) came in it. */
  private mirrorSince = 0
  private decodable = false
  private model = ""
  private pairingUntil = 0
  /** When the window opened, and until when the command that opened it keeps it open (`holdPairing`). */
  private pairingOpened = 0
  private heldUntil = 0
  /** Whether an AirPlay sender reached the receiver while the window was open. */
  private contacted = false
  private pairingTimer?: ReturnType<typeof setTimeout>
  private pairingCheck?: ReturnType<typeof setInterval>
  /** Old bonded devices that began to listen while the window is open, in order: each is checked in turn (`nextCandidate`). */
  private candidates: string[] = []
  /** The device being checked was paired now on the iPhone: no old device takes its place. */
  private freshPending = false
  /** Counts mirroring sessions: a new one may come from another phone. */
  private session = 0
  /** The Bluetooth device and mirroring session last found to be one phone. */
  private checked?: string
  /** The AirPlay id of the phone mirroring to this receiver now, when the receiver said it. */
  private sender?: string
  private checking?: Promise<boolean>
  /** The device and mirroring session the pointer was checked for ahead of any command (`checkAhead`): once each. */
  private ahead?: string
  private checkNote = ""
  /** Aims in a row on a PC whose pictures changed nothing at all (`noteSilent`), and the session whose check they undid. */
  private silentAims = 0
  private silentKey?: string
  private inputLost = false
  /** What the network lists for this receiver (its name there, others named alike), and when it was last asked. */
  private seen: Seen = { alike: [] }
  private seenAt = 0
  /** macOS refused the last look at the network: the server, and the receiver it started, are kept off it. */
  private offNetwork = false
  /** This computer was paired with an iPhone before (iphone.json names a forgotten one, or another phone): read at each window. */
  private pairedHere?: boolean
  private lanAddress?: string
  /** The address that connected, pending a sender id or the start of mirroring. */
  private arriving?: string
  /** Gives the receiver back when the sender that `arriving` names begins no session (`LOOK_MS`). */
  private looking?: ReturnType<typeof setTimeout>
  /** How many timed checks (`verify`) looked at this device and session: two at most, the second can turn it away. */
  private tried?: { key: string; n: number; since: number }
  /**
   * Set by whoever holds the phones: a check this phone makes by itself (while it pairs) takes the phone like any
   * other use of it, so it never moves the pointer while a task or a command does.
   */
  exclusive?: (check: () => Promise<boolean>) => Promise<unknown>
  /** Set by whoever holds the phones: this phone is no longer one of this computer's (forgotten beside others). */
  gone?: () => void
  private busy: Promise<unknown> = Promise.resolve()
  /** Presses of Ctrl+Space that went from one keyboard to another, learned while typing; "now": the one in use. */
  private hops = new Map<string, number>()
  private keyboardNow?: string
  /** The language of this phone's Home Screen, once read (`named`). */
  private language?: "en" | "zh"
  /** Measurements of the pointer's travel made by themselves while this server runs (`measureIfDue`). */
  private measureTries = 0
  /** Where the time of the aim being made goes, for its line in server.log (`timeWords`). */
  private aimTimes?: AimTimes
  /** First aims in a row that landed FAR_UNITS or more off; `drifted` once FAR_IN_A_ROW did. */
  private farAims = 0
  /** How far a report of 40 takes the pointer, in units of 10, across and down: learned from where long moves land. */
  private fastRatio?: [number, number]
  private drifted = false
  /** What the last measurement of the travel came to, for `manina iphone pointer`. */
  private measureNote = ""
  /** The last measurement failed (the usage stats tell a phone whose measuring failed from one never measured). */
  private measureFailed = false
  /** Before this time (ms), a measurement Manina would make by itself is not tried again (MEASURE_AGAIN). */
  private measureAgainAt = 0
  /** A measurement is being made (`calibrated`): what it does to reach the Home Screen measures nothing. */
  private calibrating = false
  /** Text is being typed: no measuring then (it leaves the field for Settings; typing went on into a list and opened mail there, on our test 13 Pro). */
  private typing = false
  /** The check (`check`) is moving the pointer: nothing is measured meanwhile. */
  private inCheck = false
  /** How long a measurement waits after a move before it looks, in ms (a test's stand-in waits less). */
  private settleMs?: number
  /**
   * How much later than the phone the mirrored picture shows a change, at most, in ms: the host's (`hostLag`), or
   * what a measurement saw, when the picture came clearly later than that (`noteLag`).
   */
  private pictureLag = 100
  /** The host's own `pictureLag`. */
  private hostLag = 100
  /** How late the picture came after the moves a measurement made in this mirroring session (ms): `noteLag`. */
  private lags: number[] = []
  /** The mirroring session `lags` are of. */
  private lagSession = -1
  /** When the first `move` sent since this was cleared began to go (ms): how late the picture is, is told from it. */
  private moveStarted?: number
  /** Pictures a second the phone is asked to mirror at, at most (MANINA_AIRPLAY's third number). */
  private fps = 5
  /** Driven from a Windows PC (the host's `pc`): the ways made for its picture and pointer are taken. */
  private pc = false
  /** This computer's clipboard, where Universal Clipboard carries it to the phone (the host's `clipboard`: a Mac). */
  private clipboard?: (text: string) => () => void
  /** Whether that clipboard still holds a text (the host's `clipboardHolds`). */
  private clipboardHolds?: (text: string) => boolean
  /** Characters of the text being typed that the model found among the candidates, where the PC cannot read them. */
  private placed = new Set<string>()
  /** Of those, the ones taken by a guess: the text is said to be typed but not confirmed. */
  private unsure = new Set<string>()

  /**
   * The iPhone called `name` (MAIN_IPHONE unless there are several). Each phone has its own receiver and decoder;
   * all of this computer's phones share one Bluetooth radio, and each report goes to the phone it is for.
   */
  constructor(name = MAIN_IPHONE) {
    const host = iphoneHost()
    if (!host) throw coded(new Error("an iPhone is driven from a Mac or a Windows PC: this computer can drive Android phones"), "no_phone", "iphone.host")
    // Both programs are there, or nothing is started.
    this.helper = nativePath(host.helper)
    this.pictureLag = this.hostLag = host.pictureLag
    this.pc = Boolean(host.pc)
    this.clipboard = host.clipboard
    this.clipboardHolds = host.clipboardHolds
    readByPc(this.pc)
    const receiver = nativePath(host.receiver)
    this.saved = loadIphone(name)
    this.first = firstIphone() === name
    this.id = this.first ? "iphone" : `iphone:${name}`
    this.receiver = this.saved.receiver ?? (this.first ? NAME : `${NAME} ${name}`)
    this.keyName = this.saved.key ?? (this.first ? "airplay.pem" : `airplay-${name}.pem`)
    this.video = new Video(this.helper)
    // 30 pictures a second on a Mac: on our test 13 Pro, a tap by text took 1.86 s against 2.11 s at 5, none missed
    // and the receiver's CPU no higher. A Windows PC stays at 5 until it is measured there.
    const [width = 480, height = 1040, fps = host.pc ? 5 : 30] = (process.env.MANINA_AIRPLAY ?? "").split(/\s+/).filter(Boolean).map(Number)
    this.fps = fps
    const phones = loadAll()
    this.keyboardName = listedName(phones[0]?.identity)
    this.radio = Radio.shared({
      host,
      name: this.keyboardName,
      owners: phones.flatMap((p) => [p.owner, p.pending].filter((id): id is string => Boolean(id))),
      denied: phones.flatMap((p) => p.denied ?? []),
    }).view({
      owner: () => this.target(),
      verified: () => this.saved.owner,
      has: (id) => id === this.saved.owner || id === this.saved.pending,
      paired: (id, fresh) => this.offered(id, fresh),
    })
    this.pointer = new Pointer((report, data, guard) => ((this.lastInput = Date.now()), this.radio.report(report, data, guard)))
    this.airOptions = {
      program: receiver,
      name: this.receiver,
      identity: this.saved.identity,
      keyFile: join(configDir(), this.keyName),
      width,
      height,
      fps,
      lanAddress: (this.lanAddress = host.lanAddress()),
      onEvent: (event) => this.heard(event),
    }
    // A phone that is not paired has no receiver until its window opens: nothing to choose it under Screen Mirroring.
    this.air = this.saved.owner || this.saved.pending ? this.startAir() : AIR_OFF
    this.awakeTimer = setInterval(() => void this.keepAwake(), AWAKE_EVERY_MS)
    this.awakeTimer.unref?.()
  }

  /** When a command, a look or a run last used this phone (`used`), and the timer that keeps it awake meanwhile. */
  private usedAt = 0
  private awakeTimer?: ReturnType<typeof setInterval>

  /** This phone was used now: a command took it or looked at it, or a run sent it something. */
  used(): void {
    this.usedAt = Date.now()
  }

  /** The minutes this phone is kept awake after its last use (`manina iphone awake`). */
  get awakeMinutes(): number {
    return this.saved.awake ?? AWAKE_MINUTES
  }

  /** Set how long the phone is kept awake after its last use; 0 turns it off. */
  setAwake(minutes: number): void {
    this.save({ awake: minutes === AWAKE_MINUTES ? undefined : minutes })
  }

  /**
   * While the phone is in use, the pointer moved one unit and back, so that it does not lock by itself between
   * commands and take the mirroring with it. Sent after whatever is being sent, so it never comes inside a gesture;
   * not counted as a use.
   */
  private async keepAwake(): Promise<void> {
    const due = awakeDue({ now: Date.now(), usedAt: this.usedAt, lastInput: this.lastInput ?? 0, minutes: this.awakeMinutes, mirroring: this.mirroring, listening: this.radio.status.ready })
    if (!due || this.calibrating || this.pairingUntil || this.saved.zoomPending) return
    const next = this.busy.then(async () => {
      await this.pointer.run("move", "1 0 1")
      await this.pointer.run("move", "-1 0 1")
    })
    this.busy = next.catch(() => {})
    await next.catch(() => {})
  }

  /** What the receiver is started with. */
  private airOptions?: AirPlayOptions

  /**
   * Start this phone's receiver. A receiver of this identity left running (by a server before this one) is ended
   * first: two of them would make Bonjour rename this one "Manina (2)", which the phone then has to find.
   */
  private startAir(): AirPlay {
    this.airStartedAt = Date.now()
    // The end of a receiver that is no longer this phone's (stopped, or replaced since) is not this one's to mend.
    const onEvent = (event: AirPlayEvent) => {
      if (this.air === air) this.heard(event)
    }
    const air = this.newAir({ ...this.airOptions!, name: this.receiver, identity: this.saved.identity, onEvent })
    return air
  }

  /** When the receiver running now was started, and how often in a row one ended soon after it started. */
  private airStartedAt = 0
  private airRestarts = 0
  private airTimer?: ReturnType<typeof setTimeout>
  /** The phone was stopped with the server: a receiver that ends then is not started again. */
  private airStopped = false

  /**
   * The receiver ended by itself (it crashed, or was killed): started again, else the phone could never mirror here
   * until the server started again. 1 s after, twice as long each time it ends within a minute of starting, 30 s at most.
   */
  private airEnded() {
    if (this.airStopped || !this.airOptions || this.air === AIR_OFF) return
    if (Date.now() - this.airStartedAt > 60_000) this.airRestarts = 0
    const wait = Math.min(30_000, 1000 * 2 ** this.airRestarts++)
    logLine(`iphone:${this.saved.name}: the receiver ended; started again in ${wait / 1000} s`)
    clearTimeout(this.airTimer)
    const ended = this.air
    this.airTimer = setTimeout(() => {
      if (this.airStopped || this.air !== ended) return
      try {
        this.air = this.startAir()
      } catch {
        this.airEnded()
      }
    }, wait)
    this.airTimer.unref?.()
  }

  /** A receiver started with `options`, or the one the server before this one kept, taken over. */
  private newAir(options: AirPlayOptions): AirPlay {
    const identity = options.identity
    // One the server before this one kept running for this one (`stop(true)`): taken over, so the phone mirrors on.
    const { kept, replaced } = canKeep() && process.env.NODE_ENV !== "test" ? keptReceiver(identity, options.program) : {}
    this.receiverKept = kept ? "taken" : replaced ? "replaced" : undefined
    this.catchingUp = Boolean(kept)
    this.replayed = false
    this.incompatibleVideo = false
    if (kept) {
      this.airStamp = { sha256: kept.sha256 }
      const fallback = () => ((this.receiverKept = undefined), (this.catchingUp = false), (this.airStamp = stamp(options.program)), endStaleReceivers(identity))
      return new AirPlay({ ...options, adopt: { socket: kept.socket, pid: kept.pid, fallback } })
    }
    // On Windows a receiver ends when its server goes, unless kept: one is left only when kept for another build
    // (`replaced`). Listing the processes there takes about a second and holds every phone's commands meanwhile.
    if (replaced || process.platform !== "win32") endStaleReceivers(identity)
    this.airStamp = stamp(options.program)
    return new AirPlay({ ...options, outside: process.platform === "win32" && process.env.NODE_ENV !== "test" })
  }

  /** The receiver stopped: none is announced until the phone pairs again. */
  private stopAir() {
    if (this.air === AIR_OFF) return
    const air = this.air
    this.air = AIR_OFF
    this.mirroring = false
    void air.stop()
  }

  get name(): string {
    return this.model ? `iPhone (${this.model})` : "iPhone"
  }

  /**
   * This phone's entry in iphone.json changed; with `drop`, taken out of it. The radio learns who the owners are.
   */
  private save(change: Partial<Saved>, drop = false) {
    const saved = { ...this.saved, ...change }
    const stored = readFile()
    const phones = stored.phones
    const at = phones.findIndex((p) => p.name === saved.name)
    if (drop) phones.splice(at, at < 0 ? 0 : 1)
    else if (at < 0) phones.push(saved)
    else phones[at] = saved
    // A device that pairs as this phone is no longer remembered as another's.
    for (const device of [saved.owner, saved.pending]) if (device) delete stored.former[device]
    writeFile(stored)
    this.saved = saved
    this.radio.owners(phones.flatMap((p) => [p.owner, p.pending].filter((id): id is string => Boolean(id))))
  }

  /**
   * A device paired while this phone's window was open: it is this phone's (`verify` turns it away if it is not the
   * one that mirrors). Only the newest pairing counts: one made now on the iPhone (`fresh`) is taken whatever this
   * computer remembers of the device, and in place of a device this phone has that only listens, unless that one was
   * found to be this phone in this mirroring session. A device bonded before that only began to listen is never taken
   * in place of the one this phone has while that one listens, nor in place of a pairing made now. It is taken even
   * when it was another name's before that name was forgotten: an iPhone on this Mac's Apple Account keeps its bond
   * whatever is forgotten on either side (it never lists the Mac under My Devices, and tapping the Mac under Other
   * Devices pairs nothing: on our test 13 Pro the phone only reconnected with the keys it had, and said "Pairing took
   * too long"), so that old device is the only one it will ever pair with. The picture says whose it is.
   */
  private offered(id: string, fresh = false) {
    const owner = this.saved.owner
    if (owner && owner !== id && (this.checked === `${owner}|${this.session}` || (!fresh && this.radio.status.ready))) return
    if (!fresh) {
      if (!this.candidates.includes(id)) this.candidates.push(id)
      const pending = this.saved.pending
      if (pending && pending !== id && (this.freshPending || this.radio.listens(pending))) return
    }
    this.freshPending = fresh
    // Its own device stays saved until this one is seen to be the phone that mirrors (`check`). It is no longer
    // remembered as a forgotten phone's (`save`).
    this.save({ pending: id })
    if (!this.mirroring) this.openFor(MIRROR_AFTER_PAIR_MS)
  }

  /** The window, when open, stays open at least `ms` more. */
  private openFor(ms: number) {
    const until = Date.now() + ms
    if (!this.pairingUntil || until <= this.pairingUntil) return
    this.closeAt(until)
  }

  private closeAt(until: number) {
    this.pairingUntil = until
    clearTimeout(this.pairingTimer)
    this.pairingTimer = setTimeout(() => this.closeWindow(), until - Date.now())
    this.pairingTimer.unref()
  }

  /**
   * The command that opened the window is still waiting for the phone: the window stays open HOLD_MS more, up to
   * PAIRING_HELD_MS from when it opened. Nothing else of the window changes (who is let in stays as `pair` set it).
   */
  holdPairing(): void {
    const now = Date.now()
    const cap = this.pairingOpened + PAIRING_HELD_MS
    if (!this.pairingUntil || now >= cap) return
    this.heldUntil = now + HOLD_MS
    const until = Math.min(cap, now + HOLD_MS)
    if (until > this.pairingUntil) this.closeAt(until)
  }

  /** What this window saw so far (`PairingSeen`). */
  pairingSeen(): PairingSeen {
    return { contacted: this.contacted, bluetoothSeen: this.radio.contactSince(this.pairingOpened) }
  }

  /**
   * The device the reports go to: the one this phone has; a new one that paired as it (while it listens) only for
   * its own check, or when the phone has no other. So what a run or a command sends never goes to a device that
   * came while it held the phone.
   */
  private target(): string | undefined {
    const { pending, owner } = this.saved ?? {}
    return pending && (this.inCheck || !owner) && this.radio?.listens?.(pending) ? pending : owner
  }

  /** The pointer's travel on this phone, and where it comes from (`pointerTravel`). */
  private travelNow(): ReturnType<typeof pointerTravel> {
    const measured = this.saved?.measuredSideways && !this.measuredSide ? undefined : this.saved?.measured
    return pointerTravel(this.saved?.name ?? MAIN_IPHONE, this.saved?.pointer, measured, this.pc)
  }

  private travel(): readonly [number, number, number] {
    return this.travelNow().travel
  }

  /**
   * Where this phone's pointer travel comes from, for the usage stats: measured by Manina (`auto`), set by hand or
   * in the environment (`manual`), still the default after a measurement failed (`failed`), or never measured (`default`).
   */
  calibration(): "auto" | "approx" | "manual" | "failed" | "default" {
    const { from } = this.travelNow()
    if (from === "measured") return this.saved.approximate ? "approx" : "auto"
    if (from === "env" || from === "saved") return "manual"
    return this.measureFailed ? "failed" : "default"
  }

  /**
   * The code of a tap given up because the pointer was not seen where it was aimed: with no travel of this phone's,
   * whether measuring it was tried and failed (`calibration_failed`) or never tried (`uncalibrated`), since the aim
   * itself is then the likely cause; with one, `pointer_unseen`.
   */
  unseenCode(): "calibration_failed" | "uncalibrated" | "pointer_unseen" {
    const calibration = this.calibration()
    return calibration === "failed" ? "calibration_failed" : calibration === "default" ? "uncalibrated" : "pointer_unseen"
  }

  /** A swipe of (dx, dy) in POINTER's units, as long on this phone's screen as it is on that one's. */
  private scaled(dx: number, dy: number): [number, number] {
    const [, width, height] = this.travel()
    return [Math.round((dx * width) / POINTER[1]), Math.round((dy * height) / POINTER[2])]
  }

  /**
   * Set this phone's pointer travel by hand, or with undefined drop both that and the measured one: it is measured
   * again at the next command.
   */
  setPointer(travel: [number, number, number] | undefined): void {
    if (travel && !travelOk(travel)) throw coded(new InputError("a pointer travel is three whole numbers, X0 WIDTH HEIGHT: WIDTH 100 to 4000, HEIGHT 100 to 8000, X0 less than WIDTH either way"), "input_invalid", "iphone.input")
    if (travel) return this.save({ pointer: travel })
    this.measuredSide = this.pointer.turn = undefined
    this.save({ pointer: undefined, measured: undefined, measuredSideways: undefined, approximate: undefined })
    this.measureTries = this.farAims = 0
    this.measureAgainAt = 0
    this.drifted = false
    this.measureNote = ""
    this.measureFailed = false
  }

  /**
   * Asks the network what it lists for this receiver, at most every ten seconds while the phone does not mirror:
   * the name to choose is the one listed ("Manina (2)" when another computer had "Manina" first). It also tells
   * whether macOS keeps this server off the local network (Local Network privacy): the receiver it started is then
   * not announced, and the iPhone does not list it.
   */
  private lookAround(now = false) {
    // Not under `bun test`: a test's receiver is no receiver on the network.
    if (process.env.NODE_ENV === "test") return
    if (!now && (this.mirroring || Date.now() - this.seenAt < 10_000)) return
    this.seenAt = Date.now()
    void lookAirPlay(1500, this.lanAddress).then(({ receivers, denied }) => {
      this.offNetwork = denied && process.platform === "darwin"
      const seen = seenAs(receivers, this.saved.identity, this.receiver)
      // Not found (the answer was lost): the name it had stays, with what else was seen.
      this.seen = { ...seen, name: seen.name ?? this.seen?.name }
    })
  }

  /** The name this receiver is listed under on the network, as far as is known. */
  private get listed(): string {
    return this.seen?.name ?? this.receiver
  }

  status(): IPhoneStatus {
    const radio = this.radio.status
    this.lookAround()
    return {
      name: this.saved.name,
      receiver: this.listed,
      keyboardName: this.keyboardName,
      ...(this.seen?.alike.length ? { receiversAlike: this.seen.alike } : {}),
      ...(this.seen?.own ? { computerReceiver: this.seen.own } : {}),
      ...(this.offNetwork && !this.mirroring ? { localNetwork: "denied" as const } : {}),
      ...(!this.saved.owner && !this.saved.pending && this.pairedBefore() ? { pairedBefore: true } : {}),
      bluetooth: radio.radio,
      ...(radio.own ? { bluetoothOwn: true } : {}),
      advertising: radio.advertising,
      paired: Boolean(this.saved.owner || this.saved.pending),
      ...(this.saved.zoomPending ? { zoomPending: true } : {}),
      touch: !radio.ready ? undefined : !radio.touch ? "unavailable" : this.saved.pointerOnly ? "fallback" : "available",
      // Taps that moved nothing on a PC (`noteSilent`): not said to listen until a check sees the pointer again.
      keyboard: radio.ready && !this.inputLost,
      ...(radio.ready && this.inputLost ? { inputLost: true } : {}),
      stage: this.checkNote || radio.stage,
      mirroring: this.showing(),
      ...(this.pairingUntil && this.selectedAt >= this.pairingOpened && !this.showing() && Date.now() - this.selectedAt < 5_000 ? { receiverStarting: true } : {}),
      ...(this.receiverKept ? { receiverKept: this.receiverKept } : {}),
      // The phone mirrors, but no picture can be decoded; else a mirroring session began and ended in this server;
      // else one before it started (its address is known).
      ...(this.showing() ? {} : this.mirroring && this.waitingForLive() ? { mirroringLost: "catching_up" as const } : this.mirroring ? { mirroringLost: "no_picture" as const } : this.session ? { mirroringLost: "stopped" as const } : this.saved.phoneIp && this.saved.owner ? { mirroringLost: "restart" as const } : {}),
      pointerSeen: Boolean(this.saved.owner && !this.saved.pending),
      model: this.model,
      phoneIp: this.saved.phoneIp ?? null,
      pairingSeconds: this.secondsLeft(),
      pointer: { ...this.travelNow(), ...(this.measureNote ? { note: this.measureNote } : {}) },
      awake: this.awakeMinutes,
    }
  }

  /** Whether this computer was paired with an iPhone before, read once per pairing window (`pair` clears it). */
  private pairedBefore(): boolean {
    if (this.pairedHere === undefined) {
      const stored = readFile()
      this.pairedHere = Object.keys(stored.former).length > 0 || stored.phones.some((p) => p.name !== this.saved.name && (p.owner || p.pending))
    }
    return this.pairedHere
  }

  /**
   * Whether the phone's picture arrives: it mirrors, and a picture a decoder can start at came (or the session only
   * just began). A session whose picture never comes (a receiver taken over with no keyframe kept) is not mirroring.
   */
  private showing(): boolean {
    return this.mirroring && !this.catchingUp && (this.decodable || Date.now() - this.mirrorSince < PICTURE_WAIT_MS)
  }

  /** The window's time left: while the command that opened it holds it, until PAIRING_HELD_MS from its opening. */
  private secondsLeft(): number {
    if (!this.pairingUntil) return 0
    const now = Date.now()
    const until = this.heldUntil > now ? Math.max(this.pairingUntil, this.pairingOpened + PAIRING_HELD_MS) : this.pairingUntil
    return Math.max(0, Math.ceil((until - now) / 1000))
  }

  /**
   * For 15 minutes (30 while `manina iphone pair` waits: `holdPairing`) a new phone may pair over Bluetooth, and the first phone on the local network to start
   * mirroring becomes the one that may. After that only they are let in.
   *
   * A phone that is already paired keeps what works: the device it has stays its own while it listens (`offered`),
   * and is checked against the picture at its first use, as always, not by the timed check here, which only looks
   * at a device that is new in this window; and a phone mirroring from its own address keeps that address.
   */
  pair(): void {
    // Zoom can change while the same phone keeps mirroring.
    this.touchChecked = undefined
    this.zoomChecked = undefined
    if (this.saved.pointerOnly) this.save({ pointerOnly: undefined })
    // Forgotten beside other phones, it was taken out of iphone.json: it is one of them again.
    if (!loadAll().some((p) => p.name === this.saved.name)) this.save({})
    clearTimeout(this.pairingTimer)
    clearTimeout(this.looking)
    this.arriving = undefined
    this.pairingUntil = Date.now() + PAIRING_MS
    this.pairingOpened = Date.now()
    this.pairedHere = undefined
    this.heldUntil = 0
    this.contacted = false
    this.candidates = []
    this.freshPending = false
    if (this.air === AIR_OFF && this.airOptions) this.air = this.startAir()
    if (process.env.NODE_ENV !== "test") iphoneHost()?.beforePairing?.()
    // A pairing Windows still holds for this phone, which the phone has lost, makes Windows drop the new one silently.
    this.radio.unpair(this.ownDevices().filter((id) => !this.radio.listens(id)), "pair")
    this.radio.accept(true)
    this.lookAround(true)
    if (!(this.saved.phoneIp && this.mirroring)) this.air.admit("any")
    this.checkNote = ""
    // A phone on this Mac's Apple Account bonds with it by itself and may listen to the keyboard while another
    // phone mirrors: each new device that listens is checked against the picture, and turned away if it is not
    // that one. The check takes the phone as any use of it does (`exclusive`).
    clearInterval(this.pairingCheck)
    this.pairingCheck = setInterval(() => {
      // Only a new device is checked by this, once it listens: the one the phone has is checked at its first use.
      this.nextCandidate()
      const pending = this.saved.pending
      if (!pending || !this.radio.listens(pending) || !this.mirroring || this.checking) return
      const timed = () => this.verify(true)
      Promise.resolve(this.exclusive ? this.exclusive(timed) : timed()).catch(() => {})
    }, 2000)
    this.pairingTimer = setTimeout(() => this.closeWindow(), PAIRING_MS)
    this.pairingTimer.unref()
  }

  /**
   * The old device being checked does not listen, or was turned away: the next old device that listens is checked
   * instead. A watch on this Mac's Apple Account bonds by itself and listens only for a second now and then: on our
   * test Mac one came in the same window as the iPhone, and whichever came last was the only one ever checked.
   */
  private nextCandidate() {
    const pending = this.saved.pending
    if (pending && (this.freshPending || this.radio.listens(pending))) return
    const denied = this.saved.denied ?? []
    const next = this.candidates.find((id) => id !== pending && id !== this.saved.owner && !denied.includes(id) && this.radio.listens(id))
    if (next) this.save({ pending: next })
  }

  /**
   * The Bluetooth devices this phone has, is checking, turned away, or had when it was forgotten: the ones whose
   * pairing Windows may still hold (`Host.unpairs`).
   */
  private ownDevices(): string[] {
    const former = Object.entries(readFile().former).filter(([, name]) => name === this.saved.name).map(([device]) => device)
    return [...new Set([this.saved.owner, this.saved.pending, ...(this.saved.denied ?? []), ...former].filter((id): id is string => Boolean(id)))]
  }

  /** The window is over: only the phone's own device and address are let in. A name that got no phone is let go. */
  private closeWindow() {
    clearInterval(this.pairingCheck)
    this.pairingUntil = 0
    this.radio.accept(false)
    if (!this.saved.owner && !this.saved.pending && !this.first) {
      // A name nothing paired as (mistyped, say) is no phone of this computer's: it blocks nothing afterwards.
      this.save({}, true)
      this.air.close()
      this.gone?.()
      return
    }
    if (!this.saved.owner && !this.saved.pending && !this.mirroring) {
      // The first phone, and nothing paired as it: its receiver is no longer announced, as before the window opened
      // (else the iPhone lists this computer twice beside another phone's receiver). `pair` starts it again.
      this.stopAir()
      return
    }
    if (this.saved.phoneIp || this.saved.mirrors?.length) this.admitKnown()
    else if (this.firstMirrorDue()) this.air.admit("any")
    else this.air.close()
  }

  /**
   * Paired over Bluetooth, and never mirrored here: no address or AirPlay id to let in, so the first phone that
   * chooses the receiver is taken as this one, in the window or after it. Turned away after the window, the phone
   * said only "Unable to Connect" and the server heard nothing (reproduced on our test iPhone 15: paired, the window
   * closed, then Screen Mirroring chosen).
   */
  private firstMirrorDue(): boolean {
    return Boolean((this.saved.owner || this.saved.pending) && !this.saved.phoneIp && !this.saved.mirrors?.length)
  }

  /**
   * Call this phone `to` from now on (a name `iphoneName` gave, and `iphoneNameTaken` let be). All it has goes with
   * it: its pairing, address, pointer travel, ways, AirPlay ids, and the devices remembered as its own when it was
   * forgotten. Its receiver keeps its name and key ("Manina OLD" stays, unless it is "Manina TO" again), so its
   * mirroring goes on and nothing is chosen again on the phone; the first phone's is plain NAME whatever its name.
   * `keepFormer`: the devices remembered under the old name stay under it (a slot named for a new pairing: the
   * phone forgotten there is not let in as the new one).
   */
  rename(to: string, keepFormer = false): void {
    const from = this.saved.name
    if (to === from) return
    const keep = !this.first && this.receiver !== `${NAME} ${to}`
    this.saved = { ...this.saved, name: to, receiver: keep ? this.receiver : undefined, key: keep ? this.keyName : undefined }
    if (!keep) {
      delete this.saved.receiver
      delete this.saved.key
    }
    const stored = readFile()
    const at = stored.phones.findIndex((p) => p.name === from)
    if (at < 0) stored.phones.push(this.saved)
    else stored.phones[at] = this.saved
    if (!keepFormer) for (const [device, name] of Object.entries(stored.former)) if (name === from) stored.former[device] = to
    writeFile({ ...stored, first: stored.first === from ? to : stored.first })
    // Named MAIN_IPHONE in a list an earlier build wrote without a first phone, it is that first phone now.
    this.first = firstIphone() === to
    this.id = this.first ? "iphone" : `iphone:${to}`
  }

  /**
   * Forget the phone: nobody is let in until `pair`. The helper asks the computer to forget its pairing.
   * The phone keeps its own record. Its device is remembered as this name's: it is never taken as another phone's. Beside other
   * paired phones, it is no longer one of them (`gone`: its receiver stops); the first one keeps its identity in
   * iphone.json, another is taken out of it.
   */
  forget(): void {
    clearTimeout(this.pairingTimer)
    clearTimeout(this.looking)
    this.arriving = undefined
    this.pairingUntil = 0
    this.tried = undefined
    clearInterval(this.pairingCheck)
    this.checked = undefined
    this.checkNote = ""
    const others = loadAll().some((p) => p.name !== this.saved.name && (p.owner || p.pending))
    const devices = [this.saved.owner, this.saved.pending].filter((id): id is string => Boolean(id))
    // Windows' own pairing with it goes too (`Host.unpairs`): kept, it would make the phone's next pairing fail. A
    // device turned away by the pointer check is the phone's too, most likely: kept, the iPhone's taps on Pair did
    // nothing after it forgot the PC (reproduced on our test PC and iPhone 15).
    this.radio.unpair([...devices, ...(this.saved.denied ?? [])], "forget")
    this.save({ owner: undefined, pointerOnly: undefined, zoomPending: undefined, pending: undefined, phoneIp: undefined, denied: undefined, mirrors: undefined, wayBack: undefined }, others && !this.first)
    if (devices.length) {
      const stored = readFile()
      for (const device of devices) stored.former[device] = this.saved.name
      writeFile(stored)
    }
    this.radio.accept(false)
    this.air.close()
    // Its receiver is no longer announced: it would stay listed under Screen Mirroring for no phone.
    this.stopAir()
    if (others) this.gone?.()
  }

  /**
   * With `keep` (the server starts again at once: `manina serve --restart`), a receiver the phone mirrors to is left
   * running for the next server to take over (`startAir`), and the mirroring goes on.
   */
  async stop(keep = false): Promise<void> {
    this.airStopped = true
    clearInterval(this.awakeTimer)
    clearTimeout(this.airTimer)
    clearTimeout(this.pairingTimer)
    clearTimeout(this.looking)
    clearInterval(this.pairingCheck)
    // Nothing is left held on the phone (a button down stayed down after the server ended): after the command in
    // hand, a second and a half at most. The Mac helper sends the same again as it ends.
    clearTimeout(this.liveIdle)
    if (this.radio.status.ready && this.liveDown().length) await Promise.race([this.liftLive().catch(() => {}), Bun.sleep(1500)])
    clearTimeout(this.liveIdle)
    if (this.radio.status.ready) await Promise.race([this.input("reset").catch(() => {}), Bun.sleep(1500)])
    const pid = keep && canKeep() && this.mirroring && this.airStamp ? this.air.pid : undefined
    const kept = pid ? keepReceiver(this.saved.identity, pid, this.airOptions!.program, this.airStamp!) : undefined
    await Promise.all([this.radio.stop(), this.air.stop(kept), this.video.stop()])
  }

  /**
   * One keyboard or pointer command, as `Pointer.run` takes them: "click", "move 300 600", "key cmd+space", "type hello".
   * What follows "type " is the text as it is: trimming it would drop a trailing no-break space, tab or form feed
   * before `Pointer.run` could refuse it, and type the rest as if it were all.
   */
  input(line: string): Promise<void> {
    return this.enqueue(line)
  }

  /** Setup commands skip identity verification. They must never initiate Zoom recovery. */
  async rawInput(line: string): Promise<void> {
    if (!/^(release|reset)$/.test(line.trim())) {
      this.requireScale()
      if (this.mirroring && this.watchZoom) await this.checkZoom()
    }
    await this.input(line)
  }

  private sendInput(line: string, signal?: AbortSignal): Promise<void> {
    if (!signal) return this.input(line)
    signal.throwIfAborted()
    return this.enqueue(line, () => signal.throwIfAborted()).then(() => signal.throwIfAborted())
  }

  private enqueue(line: string, guard?: () => void): Promise<void> {
    const start = line.trimStart()
    const space = start.indexOf(" ")
    const command = (space < 0 ? start : start.slice(0, space)).trimEnd()
    const rest = space < 0 ? "" : start.slice(space + 1)
    if (!STAYS.has(command)) this.moves++
    const moves = this.moves
    this.usedAt = Date.now()
    const next = this.busy.then(() => {
      if (command !== "release" && command !== "reset") this.requireScale()
      guard?.()
      if (command === "move") this.moveStarted ??= Date.now()
      return this.pointer.run(command, command === "type" ? rest : rest.trim(), guard)
    })
    this.busy = next.catch(() => {})
    if (command === "home") void next.then(() => void (this.homedAt = { moves, time: Date.now() }), () => {})
    if (command !== "move") this.sent++
    return next
  }

  /** When an AirPlay sender last reached the receiver (ms since the epoch). */
  private heardAt = 0
  private selectedAt = 0
  /** The mirroring session the way back was last read in, or tried (`learnWayBack`): once a session. */
  private wayBackTried = -1

  /**
   * The hands `mirrorBack` uses: input, and an aim made from the pointer's corner with its travel alone, as `steer`
   * makes its first move, with nothing looked at (there is no picture).
   */
  private hands(): Hands {
    return {
      input: (line) => this.input(line),
      aim: async (x, y) => {
        const [x0, width, height] = this.travel()
        await this.input("home")
        await Bun.sleep(150)
        await this.input(`move ${x0 + Math.floor((x * width) / 1000)} ${Math.floor((y * height) / 1000)} 10`)
        await Bun.sleep(150)
      },
      openCentre: () => this.openCentre(),
      mirroring: () => this.mirroring,
      contactedSince: (since) => this.heardAt >= since,
      receivers: () => receiversNow(() => browseAirPlay(1500, this.lanAddress)),
      sleep: (ms) => Bun.sleep(ms),
      now: () => Date.now(),
    }
  }

  /** A picture of the screen now, with its words: the mirrored one, or (a recording with the mirroring paused) one over USB. None when neither is to be had. */
  private async centreLook(): Promise<(() => Promise<{ frame: Uint8Array; words: Token[] }>) | undefined> {
    if (!this.mirroring && !this.usbLooks) return undefined
    return async () => {
      const frame = this.mirroring ? await this.frame() : await this.pictureOverUsb()
      return { frame, words: await this.textOn(frame) }
    }
  }

  /**
   * Control Centre opened, and seen to be: the pull from the top right corner first (as `pullControlCentre`), and when
   * a picture shows it did not open, AssistiveTouch's menu > Control Center, each click aimed after the picture. A
   * way that worked is kept (`centre`) and tried first next time. With no picture to look at, the pull alone, as before.
   */
  private async openCentre(): Promise<void> {
    const raw = { ...this.hands(), openCentre: undefined }
    const look = await this.centreLook()
    if (!look) return pullControlCentre(raw)
    const tag = `iphone:${this.saved.name}`
    const seen = async () => look().then((l) => l, (error) => (logLine(`${tag}: no picture to check Control Centre by (${error instanceof Error ? error.message : error})`), undefined))
    if (this.saved.centre?.via !== "assistive") {
      await pullControlCentre(raw)
      const now = await seen()
      if (!now || controlCentreOpen(now.words)) return
      logLine(`${tag}: the pull from the top right opened no Control Centre (read: ${now.words.map((t) => t.text.trim()).filter(Boolean).join(" | ").slice(0, 160)}): AssistiveTouch menu > Control Center`)
    }
    const click = async (x: number, y: number) => {
      await raw.aim(x, y)
      await Bun.sleep(1500)
      await this.input("click")
      await Bun.sleep(1500)
    }
    // Where AssistiveTouch's button is: kept, then read by the model off the picture, then where iOS puts it first (the right edge, 65% down).
    const atEdge = (b?: [number, number]) => (b && (b[0] <= 200 || b[0] >= 800) ? b : undefined)
    let button = this.saved.centre?.button
    const tried: string[] = []
    for (let attempt = 0; attempt < 4; attempt++) {
      let now = await seen()
      if (!now) return
      if (controlCentreOpen(now.words)) return
      if (!assistiveMenuOpen(now.words)) {
        if (!button) button = ([928, 650] as [number, number])
        if (tried.includes(button.join())) button = atEdge(await this.locate?.(now.frame, AT_BUTTON).catch(() => undefined))
        if (!button || tried.includes(button.join())) return logLine(`${tag}: AssistiveTouch's button not found on the picture`)
        tried.push(button.join())
        logLine(`${tag}: AssistiveTouch button at ${button.join(",")}`)
        await click(...button)
        now = await seen()
        if (!now || !assistiveMenuOpen(now.words)) {
          logLine(`${tag}: AssistiveTouch menu did not open after the click at ${button.join(",")}`)
          button = undefined
          continue
        }
      }
      const item = assistiveControlItem(now.words)
      if (!item) return logLine(`${tag}: Control Center not read in AssistiveTouch's menu`)
      await click(...item)
      now = await seen()
      if (now && controlCentreOpen(now.words)) {
        if (this.saved.centre?.via !== "assistive" || this.saved.centre.button?.join() !== button?.join()) this.save({ centre: { via: "assistive", ...(button && { button }) } })
        return logLine(`${tag}: Control Centre opened by AssistiveTouch`)
      }
      logLine(`${tag}: AssistiveTouch's Control Center was tapped and Control Centre did not show`)
    }
  }

  /**
   * Wi-Fi can be gone for a minute before the receiver notices its socket has died. A still screen brings no video
   * either: where the receiver passes the sender's heartbeat on (every two seconds), the picture is taken for
   * possibly dead only once that has stopped too, so a phone showing a still page is neither probed nor dropped.
   */
  pictureIdle(): boolean {
    const quiet = (at: number) => Date.now() - at > PICTURE_QUIET_MS
    if (!this.mirroring || !this.lastVideoAt || !quiet(this.lastVideoAt) || !this.measurable()) return false
    return this.heartbeatSession !== this.session || quiet(this.lastHeartbeatAt)
  }

  /** How long ago the phone sent its last new picture, and whether it has gone quiet (`pictureIdle`). */
  pictureAge(): { ms: number; quiet: boolean } | undefined {
    return this.mirroring && this.lastVideoAt ? { ms: Date.now() - this.lastVideoAt, quiet: this.pictureIdle() } : undefined
  }

  /** A still page can be quiet, too. Moving the pointer should bring a fresh frame without changing pages. */
  private async checkPicture(): Promise<void> {
    const at = this.lastVideoAt
    await this.input("home")
    await this.input("move 35 35 10")
    for (let i = 0; i < 20 && this.mirroring && at === this.lastVideoAt; i++) await Bun.sleep(100)
    if (!this.mirroring || at !== this.lastVideoAt) return
    logLine(`iphone:${this.saved.name}: no video after moving the pointer, restarting the receiver`)
    const air = this.air
    this.air = AIR_OFF
    this.mirroring = false
    this.sender = undefined
    this.session++
    this.video.reset()
    await air.stop()
    if (!this.airStopped && this.air === AIR_OFF && this.saved.owner) {
      this.air = this.startAir()
      await Bun.sleep(1500)
    }
  }

  /**
   * Choose this phone's receiver again on the phone, where mirroring stopped and Bluetooth is connected (`mirrorBack`).
   * Mirroring again, what Control Centre left open is closed. Whoever calls this holds the phone.
   */
  async mirrorBack(rowJustRead = false): Promise<Remirrored> {
    if (this.pictureIdle()) await this.checkPicture()
    if (this.mirroring) return { ok: true, ms: 0 }
    const hands = this.hands()
    const port = process.env[`MANINA_WDA_PORT_${this.saved.name.toUpperCase().replace(/-/g, "_")}`]
    if (port) hands.aimRow = (name) => this.aimReceiver(name, port, hands).catch(() => false)
    // Or the pictures the recording command takes over its USB cable (it holds the cable, which can be on another computer).
    else if (this.usbLooks) {
      hands.findTile = async () => {
        const frame = await this.pictureOverUsb()
        const tile = mirrorIcon(await this.gray(frame)) ?? tileOf(await this.textOn(frame)) ?? (await this.locate?.(frame, MIRROR_TILE))
        logLine(`iphone:${this.saved.name}: Screen Mirroring on the picture over USB: ${tile ? tile.join(",") : "not found"}`)
        return tile
      }
      // With no picture to be had, the row is tapped by the place learned (and the mirroring read back), as with no cable.
      const blind = this.saved.wayBack && (this.saved.wayBack.alone || rowJustRead) ? this.saved.wayBack.row : undefined
      hands.aimRow = async (name) => {
        const aimed = await this.scrollToRow(name, hands).then(() => aimAtReceiver(hands, () => this.lookUsb(name), USB_STEP)).catch(async (error) => {
          logLine(`iphone:${this.saved.name}: no picture over USB (${error instanceof Error ? error.message : error})${blind ? ": the row is tapped by its place" : ""}`)
          return blind ? (await hands.aim(...blind), await hands.sleep(1500), true) : false
        })
        logLine(`iphone:${this.saved.name}: receiver row ${aimed ? "aimed at" : "not confirmed"}`)
        return aimed
      }
    }
    const way = this.saved.owner && !this.saved.pending && this.travelNow().from !== "default" ? this.saved.wayBack : undefined
    const done = await mirrorBack(way, this.saved.identity, hands, rowJustRead)
    // The list stays open over the screen once mirroring started: closed, looking at the picture now.
    if (done.ok && done.ms) await this.closeList().catch(() => {})
    return done
  }

  /** While a recording with the mirroring paused is on and its command sends pictures of the phone's screen over USB (`usbPicture`). */
  private usbLooks = false
  private pictureAsk?: (png: Uint8Array) => void
  private askWake?: () => void

  /** One picture over USB, asked for from the recording command, and where this receiver's row is on it. */
  private pictureOverUsb(): Promise<Uint8Array> {
    return new Promise<Uint8Array>((resolve, reject) => {
      const timer = setTimeout(() => ((this.pictureAsk = undefined), reject(new Error("no picture over USB"))), 30_000)
      this.pictureAsk = (png) => (clearTimeout(timer), resolve(png))
      this.askWake?.()
    })
  }

  private async lookUsb(name: string): Promise<{ gray: Gray; row: [number, number] | undefined; words: Token[] }> {
    const frame = await this.pictureOverUsb()
    const words = await this.textOn(frame)
    const row = rowOf(words, name)
    logLine(`iphone:${this.saved.name}: picture over USB for the receiver row: "${name}" ${row ? `at ${row.join(",")}` : `not read (read: ${words.map((t) => t.text.trim()).filter(Boolean).join(" | ").slice(0, 300)})`}`)
    return { gray: await this.gray(frame), row, words }
  }

  /** The list shows three rows and a half: with the receiver not in them, the list is drawn up (as a finger would), up to six times. */
  private async scrollToRow(name: string, hands: Hands): Promise<void> {
    for (let scrolls = 0; scrolls < 6; scrolls++) {
      const { row, words } = await this.lookUsb(name)
      if (row) return
      const title = words.find((t) => /^mirroring$|screen mirroring|屏幕镜像/i.test(t.text.trim()) && t.top < 0.5)
      if (!title) return
      await this.drawListUp(hands, title)
    }
  }

  /** The Screen Mirroring list drawn up with the pointer, as a finger would (it shows three rows and a half). */
  private async drawListUp(hands: Hands, title: Token): Promise<void> {
    await hands.aim(500, Math.round((title.bottom + 0.21) * 1000))
    await Bun.sleep(1500)
    await hands.input("press")
    try {
      for (let i = 0; i < 8; i++) await hands.input("move 0 -30 4")
    } finally {
      await hands.input("release")
    }
    await Bun.sleep(1000)
  }

  /**
   * The recording command's call while it stops a recording: it hands over the picture it was asked for (if any) and
   * hears whether another is wanted, waiting a few seconds for the next ask. Without `take`, it asks again.
   */
  async usbPicture(png?: Uint8Array, signal?: AbortSignal): Promise<{ take: boolean }> {
    if (png && this.pictureAsk) {
      const give = this.pictureAsk
      this.pictureAsk = undefined
      give(png)
    }
    if (!this.pictureAsk) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 8000)
        const end = () => (clearTimeout(timer), resolve())
        this.askWake = end
        signal?.addEventListener("abort", end, { once: true })
      })
      this.askWake = undefined
    }
    return { take: this.pictureAsk !== undefined }
  }

  /** An optional, local WebDriverAgent screenshot on a wired test phone. No input goes through it. */
  private async aimReceiver(name: string, port: string, hands: Hands): Promise<boolean> {
    if (!/^\d{1,5}$/.test(port)) return false
    const look = async () => {
      const response = await fetch(`http://127.0.0.1:${port}/screenshot`, { signal: AbortSignal.timeout(3000), redirect: "error" })
      const { value } = await response.json() as { value: string }
      const frame = Buffer.from(value, "base64")
      return { gray: await this.gray(frame), row: rowOf(await this.textOn(frame), name) }
    }
    return aimAtReceiver(hands, look)
  }

  /**
   * The way back kept may no longer be right (the list changed, or its taps chose nothing): it is still tried, and
   * read again the next time the phone mirrors.
   */
  doubtWayBack(): void {
    this.wayBackDoubted = true
  }

  private wayBackDoubted = false

  /**
   * Whether the way back is still to be read: none kept or doubted, mirroring with the pointer checked and its travel
   * not the default, once a session.
   */
  wayBackDue(): boolean {
    return !this.touching && (!this.saved.wayBack || this.wayBackDoubted) && !this.pairingUntil && this.measurable() &&
      this.lastVideoAt > 0 && !this.pictureIdle() && this.travelNow().from !== "default" && this.wayBackTried !== this.session
  }

  /**
   * Read where Screen Mirroring and this phone's receiver are, while it mirrors: Control Centre opened as `mirrorBack`
   * opens it, Screen Mirroring found by its icon or label, tapped, and the receiver's row read
   * in its list. Remember whether it was the only receiver. Its own row is never tapped here (that
   * would stop the mirroring), and what was opened is closed. Once a mirroring session, whatever it found.
   */
  async learnWayBack(signal?: AbortSignal): Promise<boolean> {
    this.wayBackTried = this.session
    const session = this.session
    const before = await this.look()
    const hands = this.hands()
    try {
      await openControlCentre(hands)
      this.checkSession(session, signal)
      const opened = await this.frame()
      const tile = mirrorIcon(await this.gray(opened)) ?? tileOf(await this.textOn(opened, signal)) ?? (await this.locate?.(opened, MIRROR_TILE))
      if (!tile) return logLine(`iphone:${this.saved.name}: way back to mirroring not learned: Screen Mirroring not found in Control Centre`), false
      this.checkSession(session, signal)
      await hands.aim(...tile)
      this.checkSession(session, signal)
      await this.input("click")
      await Bun.sleep(1500)
      this.checkSession(session, signal)
      let labels = await this.textOn(await this.frame(), signal)
      let row = rowOf(labels, this.listed)
      // A long list (other receivers on the network) has this one below the rows shown: drawn up, read again (up to four times).
      for (let draws = 0; !row && draws < 4; draws++) {
        const title = labels.find((t) => /^mirroring$|screen mirroring|屏幕镜像/i.test(t.text.trim()) && t.top < 0.5)
        if (!title) break
        await this.drawListUp(hands, title)
        this.checkSession(session, signal)
        labels = await this.textOn(await this.frame(), signal)
        row = rowOf(labels, this.listed)
      }
      if (!row) return logLine(`iphone:${this.saved.name}: way back to mirroring not learned: "${this.listed}" not read in the Screen Mirroring list (read: ${labels.map((t) => t.text.trim()).filter(Boolean).join(" | ").slice(0, 300)})`), false
      const receivers = await hands.receivers()
      const another = labels.some((t) => t.top > row[1] / 1000 + 0.02 && t.top < row[1] / 1000 + 0.058 && t.left > 0.15 && t.text.trim())
      // The phone's own list showed this row alone; what the network listed beside it is kept to compare with later.
      const listed = listedNow(receivers)
      const alone = !another && listed.includes(this.saved.identity.toLowerCase())
      this.checkSession(session, signal)
      this.save({ wayBack: { tile, row, alone, listed } })
      this.wayBackDoubted = false
      logLine(`iphone:${this.saved.name}: way back to mirroring learned: Screen Mirroring at ${tile.join(",")}, "${this.listed}" at ${row.join(",")}, ${alone ? "alone in the phone's list" : "not alone in the phone's list"}, ${listed.length} screen receivers on the network`)
      return true
    } finally {
      if (this.session === session) await this.closeOver(before.thumb).catch(() => {})
    }
  }

  /** Control Centre closed over what was on the screen (`before`): Menu, twice at most, while the screen still differs. */
  private async closeOver(before: Gray): Promise<void> {
    for (let i = 0; i < 2; i++) {
      await Bun.sleep(400)
      if (changedShare(before, await this.gray(await this.frame(), true)) < 0.15) return
      await this.input("consumer 64")
    }
    await Bun.sleep(500)
  }

  /** The Screen Mirroring list closed once mirroring started: Menu once, when the list is still read on the screen. */
  private async closeList(): Promise<void> {
    await Bun.sleep(800)
    if (rowOf(await this.textOn(await this.frame()), this.listed)) await this.input("consumer 64")
  }

  /** Keyboard and pointer commands sent since the phone was started, pointer moves aside (they change no page). */
  private sent = 0
  /** `sent` when `home` last ended on the Home Screen: nothing sent since, the phone is still there. */
  private homeSent = -1

  /** What the receiver reports. */
  private heard(event: AirPlayEvent) {
    if (event.type === "connected" || event.type === "owner" || event.type === "sender") this.heardAt = Date.now()
    if (this.pairingUntil && (event.type === "connected" || event.type === "owner" || event.type === "sender")) this.contacted = true
    if (event.type === "ready") {
      // Ready marks the end of the receiver's replay. The decoder can still be far behind it.
      if (this.catchingUp) this.replayed = true
      // Bonjour may rename it a moment after it is announced, when another computer has the name.
      setTimeout(() => this.lookAround(true), 2000).unref?.()
      if (this.pairingUntil || this.firstMirrorDue()) this.air.admit("any")
      else if (this.saved.phoneIp || this.saved.mirrors?.length) this.admitKnown()
    } else if (event.type === "owner") {
      // Another of this computer's iPhones chose this receiver: it is not taken for this one, and the next is waited for.
      // Outside the window, once this phone's AirPlay id is known, the id says it instead: addresses change hands.
      const byId = !this.pairingUntil && this.saved.mirrors?.length
      const other = !byId && loadAll().find((p) => p.name !== this.saved.name && p.phoneIp === event.ip)
      if (other) {
        this.checkNote = `${event.ip} is the iPhone "${other.name}", which mirrors to its own receiver: on the new iPhone, choose Screen Mirroring > ${this.listed}`
        this.air.admit("any")
      } else {
        // Even a connection that only lists receivers takes the IPv4 slot. Give it back if no session follows.
        const ip = (this.arriving = event.ip)
        clearTimeout(this.looking)
        this.looking = setTimeout(() => {
          if (this.arriving !== ip || this.mirroring) return
          this.arriving = undefined
          if (this.pairingUntil || this.firstMirrorDue()) this.air.admit("any")
          else {
            this.air.close()
            this.admitKnown()
          }
        }, LOOK_MS)
        this.looking.unref?.()
      }
    } else if (event.type === "sender") this.senderIs(event.id)
    else if (event.type === "model") this.model = event.model
    else if (event.type === "mirror") {
      if (event.on && this.arriving && (this.pairingUntil || this.firstMirrorDue())) this.selectedSender()
      if (this.replayed) this.catchingUp = false
      this.mirroring = event.on
      if (this.measuredSide) this.measuredSide = this.pointer.turn = undefined
      this.pictureLag = this.hostLag
      this.lags = []
      this.lastVideoAt = Date.now()
      this.mirrorSince = Date.now()
      this.decodable = false
      this.session++
      this.video.reset()
      if (event.on && !this.saved.owner && !this.saved.pending) this.openFor(PAIR_AFTER_MIRROR_MS)
      if (!event.on) {
        this.selectedAt = 0
        this.model = ""
        this.sender = undefined
        if (!this.pairingUntil && this.saved.mirrors?.length) this.admitKnown()
      }
    } else if (event.type === "heartbeat") {
      this.lastHeartbeatAt = Date.now()
      // Once a session, for whoever reads the log after a picture was taken for dead: what it was judged by.
      if (this.heartbeatSession !== this.session && this.mirroring) logLine(`iphone:${this.saved.name}: the phone's heartbeat is heard: a still screen is not checked while it goes on`)
      this.heartbeatSession = this.session
    } else if (event.type === "video") {
      if (!this.mirroring) return
      this.lastVideoAt = Date.now()
      if (!this.decodable) this.decodable = hasParameterSets(event.data)
      this.video.push(event.data, this.catchingUp && !this.replayed)
      if (this.catchingUp && this.replayed) this.checkLivePicture()
    } else if (event.type === "exit") {
      // The receiver ended: its last picture is no longer the phone's screen.
      this.mirroring = false
      this.session++
      this.model = ""
      this.sender = undefined
      this.video.reset()
      this.airEnded()
    }
  }

  // Give a kept receiver the same five minutes as serve --restart. Later movement can still recover it.
  private waitingForLive() {
    return this.catchingUp && !this.incompatibleVideo && Date.now() - this.mirrorSince < 300_000
  }

  /** One outstanding read after replay. An empty reply can cross another live unit, so check it too. */
  private checkLivePicture() {
    if (this.incompatibleVideo) return
    if (this.replayCheck?.session === this.session) {
      this.replayCheck.more = true
      return
    }
    const check = { session: this.session, more: false }
    this.replayCheck = check
    void this.video.frame(true).catch(() => undefined).then((picture) => {
      if (this.replayCheck !== check) return
      this.replayCheck = undefined
      if (this.session !== check.session || !this.mirroring) return
      // Legacy helpers ignore P/L and the probe payload. Their JPEG may be from replay.
      if (picture) {
        if (picture.length === 1 && picture[0] === 1) this.catchingUp = false
        else this.incompatibleVideo = true
      } else if (check.more) this.checkLivePicture()
    })
  }

  /**
   * Who may mirror here outside the pairing window. A phone whose AirPlay id is known may come from any address while
   * it does not mirror (it joined another network, or the router gave it a new address): its id is checked as its
   * session begins (`senderIs`). Without a known id, only the address it mirrored from.
   */
  private admitKnown() {
    if (this.saved.mirrors?.length && !this.mirroring) this.air.admit("any")
    else if (this.saved.phoneIp) this.air.admit(this.saved.phoneIp)
  }

  private selectedSender() {
    clearTimeout(this.looking)
    this.selectedAt = Date.now()
    this.save({ phoneIp: this.arriving })
    this.arriving = undefined
  }

  /**
   * A mirroring session begins from the phone with this AirPlay id: this one's, another of this computer's, or not
   * known. Two phones can come with one id (seen with two iPhones on one Apple Account), so an id filed under another
   * phone turns nothing away: the pointer check (`checkNow`) says whose picture it is, and moves the id here.
   */
  private senderIs(id: string) {
    this.sender = id
    // Outside the window, from a new address: a phone not known on this computer is turned away (admitting nobody
    // drops its connection), and the next is waited for.
    if (this.arriving && (this.pairingUntil || this.firstMirrorDue())) return this.selectedSender()
    const arriving = this.arriving
    this.arriving = undefined
    clearTimeout(this.looking)
    if (!arriving || this.pairingUntil) return
    if (this.saved.mirrors?.includes(id)) {
      if (arriving !== this.saved.phoneIp) this.save({ phoneIp: arriving })
      this.checkNote = ""
    } else if (!loadAll().some((p) => p.mirrors?.includes(id))) {
      this.checkNote = `an iPhone at ${arriving} chose "${this.listed}" and was not let in: it is not known as "${this.saved.name}". If it is that iPhone, \`manina iphone pair ${this.saved.name}\`, then choose Screen Mirroring > ${this.listed} again; to add another iPhone without replacing "${this.saved.name}", run \`manina iphone pair <name>\` and use \`--phone iphone:<name>\``
      this.air.close()
      this.air.admit("any")
    }
  }

  /**
   * The mirrored screen now. Not mirroring, there is none (`mirroring_lost`), even when the decoder still holds the
   * last picture: a task given it would ask the model about a screen that no longer changes.
   */
  async frame(): Promise<Uint8Array> {
    const session = this.session
    if (this.catchingUp && this.mirroring) {
      const why = this.waitingForLive() ? "the iPhone picture is catching up after restart: wait for a live frame" : NO_PICTURE.replace(NAME, this.listed)
      throw coded(new Error(why), "mirroring_lost", "iphone.frame")
    }
    const picture = this.mirroring ? await this.video.frame() : undefined
    this.checkSession(session, undefined, false)
    if (!picture) throw coded(new Error(NO_PICTURE.replace(NAME, this.listed)), "mirroring_lost", "iphone.frame")
    if (this.measuredSide) {
      const { width, height } = await new Bun.Image(picture).metadata()
      this.checkSession(session, undefined, false)
      this.pointer.turn = width > height ? undefined : this.measuredSide
    }
    return picture
  }

  /** A preview belongs to the mirroring session it was requested from, even if the decoder answers later. */
  async mirroredFrame(): Promise<Uint8Array | undefined> {
    if (!this.mirroring || this.catchingUp) return undefined
    const session = this.session
    const picture = await this.video.frame()
    if (this.mirroring && !this.catchingUp && this.session === session) return picture
  }

  /**
   * A picture's gray pixels. Through a PNG left uncompressed: the same pixels, and on our test 13 Pro's full picture 5 ms
   * instead of 78 (four looks of an aim took 0.3 s of its 1 s).
   */
  private async gray(picture: Uint8Array, thumb = false): Promise<Gray> {
    const image = new Bun.Image(picture)
    return grayFromPng(await (thumb ? image.resize(90, 195, { fit: "fill" }) : image).png({ compressionLevel: 0 }).bytes())
  }

  /**
   * How far apart two mirrored pictures come, at most, while the screen moves, in ms: 200 at the 5 a second asked by
   * default. A wait for the next picture is this long; a picture that stayed the same for less says nothing.
   */
  private frameMs(): number {
    return 1000 / (this.fps > 0 ? this.fps : 5)
  }

  /** On a Mac, the AirPlay picture comes at 30 a second; a PC's comes at 5, a quarter of a second late. */
  async live(): Promise<boolean> {
    return this.mirroring && !this.pc && this.frameMs() <= 50
  }

  /**
   * After an action, until the mirrored picture stops changing, `most` ms at most. A screen that stays still (a tap
   * that only lights a button, a key typed) took the whole fixed wait before, on our test phone 0.7 s at every step.
   * Its first change can show only after the phone reacted, the picture's lag and the next picture (`least`); after
   * that, still means no picture changed by more than the pointer for as long as a new one would take to come with
   * the lag (`quiet`). For a still screen on a Mac that is 0.7 s at 5 pictures a second, as the fixed wait was, and
   * 0.53 s at 30.
   * With `early`, a screen seen to change and then still for `quiet` is settled at once, before `least` (on a Mac,
   * about 0.13 s after the change ends), and `"early"` says so: the run then looks again before it acts on that
   * picture. `"still"`: it ended on a screen still for `quiet` and for STILL_MS at least, and no more changed since the last
   * move than one picture may (a slow video drifts more); `"limit"` otherwise.
   */
  async settle(most: number, signal?: AbortSignal, keypad = false, early = false): Promise<Settled> {
    const start = Date.now()
    const least = REACT_MS + this.pictureLag + this.frameMs()
    const quiet = this.pictureLag + this.frameMs()
    const bytes = (b: Uint8Array) => Buffer.from(b.buffer, b.byteOffset, b.byteLength)
    try {
      let last = await this.frame()
      let seen = await this.gray(last, true)
      const initial = seen
      let key = keypad && await this.live()
      let responded = false
      let lit = false
      let changed = start
      let moved = false
      // The picture when the screen last moved: what it is still is measured from.
      let calm = seen
      const ended = (now: number): Settled =>
        now - changed >= Math.max(quiet, STILL_MS) && (movedShare(calm, seen) <= SETTLING || isMacroJiggle(calm, seen))
          ? "still"
          : "limit"
      for (;;) {
        const now = Date.now()
        if (now - start >= most || (now - start >= least && now - changed >= quiet)) return ended(now)
        if (responded && now - start >= 2 * quiet && now - changed >= quiet) return ended(now)
        if (early && !key && moved && now - changed >= quiet) return "early"
        await Bun.sleep(Math.min(this.frameMs() / 4, most - (now - start)))
        if (signal?.aborted) return "limit"
        const next = await this.frame()
        // The same picture again is no new one: no change, and the quiet goes on.
        if (bytes(next).equals(bytes(last))) continue
        const look = await this.gray(next, true)
        // Between keys, start the quiet interval only once a visible response appears.
        // A page transition rules out the shortcut for this tap, even if it bounces back.
        if (key) {
          const response = movedShare(initial, look)
          if (response > 0.04) key = false
          // A pressed key can briefly change more than the resulting text. Count quiet
          // time while it fades, but wait for the same small response before returning.
          const visible = key && response >= 0.002
          if (visible && !lit) changed = Date.now()
          lit = visible
          responded = visible && response <= 0.02
        }
        if (movedShare(seen, look) > SETTLING && !isMacroJiggle(seen, look)) [changed, moved, calm] = [Date.now(), true, look]
        ;[last, seen] = [next, look]
      }
    } catch {
      // No picture (the mirroring ended): the next step's look at the screen says so, as it did after the fixed wait.
      return "limit"
    }
  }

  /** Until the mirrored picture differs from the one now by more than the pointer, `most` ms at most: whether it did. */
  async change(most: number, signal?: AbortSignal): Promise<boolean> {
    const start = Date.now()
    try {
      let last = await this.frame()
      const initial = await this.gray(last, true)
      while (Date.now() - start < most) {
        await Bun.sleep(Math.min(this.frameMs() / 4, most - (Date.now() - start)))
        if (signal?.aborted) return false
        const next = await this.frame()
        if (Buffer.from(next).equals(Buffer.from(last))) continue
        last = next
        if (movedShare(initial, await this.gray(next, true)) > SETTLING) return true
      }
    } catch {
      // No picture (the mirroring ended): the rest of the wait, as the fixed one was, and the next look says so.
      await Bun.sleep(Math.max(0, most - (Date.now() - start)))
    }
    return false
  }

  /** The text on the screen now, read by the helper with the computer's own text recognition. */
  private async read(signal?: AbortSignal): Promise<Token[]> {
    return this.textOn(await this.frame(), signal)
  }

  /** The text on a picture of the screen (`read`). */
  private textOn(frame: Uint8Array, signal?: AbortSignal): Promise<Token[]> {
    return ocr(this.helper, frame, { signal })
  }

  /** A place on the frame now, in its pixels, as thousandths of the screen. */
  private async thousandths(x: number, y: number): Promise<[number, number]> {
    const { width, height } = await new Bun.Image(await this.frame()).metadata()
    return [Math.round((x * 1000) / width), Math.round((y * 1000) / height)]
  }

  /**
   * How long the pointer is let rest at home before it is sent on, in ms. Sent at once, the move after `home` lost up
   * to 8 units now and then (iPhone X, 2 of 3); after 50 ms or more, never (8 of 8). The picture taken then must show it
   * at home too: one of the pointer still on its way (Windows' comes up to 250 ms late) made the place it was seen in
   * the wrong one.
   */
  private homeRest(): number {
    return Math.max(100, this.pictureLag)
  }

  /**
   * Commands sent so far that may move the pointer (`input`): a place it was seen at, or a picture of it at home,
   * stands for where it is while no other was sent.
   */
  private moves = 0
  /** When the pointer last got home (`input`): it is there while `moves` is still the count. */
  private homedAt?: { moves: number; time: number }
  /** Where the last aim saw the pointer, in thousandths. */
  private lastAt?: { at: [number, number]; moves: number; time: number }
  /** Where the last tap clicked, in thousandths: a text field that lost its focus right after (a sheet closing) is tapped again there. */
  private lastTap?: { at: [number, number]; time: number }
  /** A picture of the pointer standing still, at home or at `from`, from which the next `point` aims. */
  private atHome?: { frame: Uint8Array; moves: number; from?: [number, number] }

  /**
   * The pointer home, and long enough there for a picture to show it there (`homeRest`): no command when it got
   * there before and nothing moved it since.
   */
  private async bringHome(guard?: () => void): Promise<void> {
    const started = Date.now()
    try {
      await this.goHome(guard)
    } finally {
      if (this.aimTimes) this.aimTimes.home += Date.now() - started
    }
  }

  private async goHome(guard?: () => void): Promise<void> {
    if (!this.homedAt || this.homedAt.moves !== this.moves) {
      // Home goes left first, then up: from the top right it would go left across the Dynamic Island (ISLAND). Down
      // below it first.
      const seen = this.lastSeen()
      if (seen && mayHaveIsland(this.model) && seen[1] < ISLAND.below && seen[0] > ISLAND.left) {
        const [, , height] = this.travel()
        const down = `move 0 ${Math.ceil(((ISLAND.below - seen[1]) * height) / 1000)} 10`
        if (guard) await this.enqueue(down, guard)
        else await this.input(down)
      }
      if (guard) await this.enqueue("home", guard)
      else await this.input("home")
    }
    await Bun.sleep(Math.max(0, this.homeRest() - (Date.now() - (this.homedAt?.time ?? 0))))
    // Sent just now, here or by `back` (whose `home` goes while the page slides, and the next tap came at once): the
    // picture is waited on too.
    if (Date.now() - (this.homedAt?.time ?? 0) < 2 * HOME_STILL_MS) await this.stillPicture()
  }

  /**
   * Until the picture stops changing: no new one for longer than the lag, HOME_STILL_MS at most (a video plays on). The
   * rest after `home` counts from when its reports were sent, not from when the pointer got there: on our test phones
   * the picture then still showed it on its way (half a disc at the left edge, where it goes first), and with a place
   * near there, the pointer was "not seen" for two discs, one of them on the place.
   */
  private async stillPicture(): Promise<void> {
    const bytes = (b: Uint8Array) => Buffer.from(b.buffer, b.byteOffset, b.byteLength)
    const start = Date.now()
    let [last, since] = [await this.frame(), Date.now()]
    while (Date.now() - since <= this.pictureLag && Date.now() - start < HOME_STILL_MS) {
      await Bun.sleep(40)
      const next = await this.frame()
      if (!bytes(next).equals(bytes(last))) [last, since] = [next, Date.now()]
    }
  }

  /**
   * The pointer ready to aim from (its travel measured first when due), and the picture that shows it there: a look
   * at the screen for whoever needs one before `tapConfirmed`, whose aiming starts from it while nothing was sent
   * since. Where the last tap left it, seen and not moved since (a minute at most): it stays there, and the next
   * move goes from there (about 0.5 s). Else it is brought home, unless it is there already and nothing moved it
   * since (`back` sends it home after its swipe).
   */
  async homeFrame(signal?: AbortSignal): Promise<Uint8Array> {
    if (!this.inCheck && !this.calibrating) await this.measureIfDue(signal)
    signal?.throwIfAborted()
    const last = this.lastSeen()
    if (!last) await this.bringHome()
    const frame = await this.frame()
    this.atHome = { frame, moves: this.moves, from: last }
    return frame
  }

  /**
   * Bring the pointer to a place given in thousandths of the screen. With `correct`, the mirrored picture
   * corrects the aim: pointer acceleration makes a long move land a little off. What comes back is the look that
   * saw the pointer on the place, and where on it the pointer is, in thousandths: never without `correct`, and
   * not after the last correction unless `confirm` adds a look for it. With `size`, every frame looked at must
   * be that many pixels across and down: otherwise the screen turned, and it stops there. `signal` stops it
   * between two steps.
   */
  private async point(x: number, y: number, options: { correct?: boolean; confirm?: boolean; slow?: boolean; signal?: AbortSignal; guard?: () => void; size?: readonly [number, number]; inside?: Box } = {}): Promise<{ frame: Uint8Array; at: [number, number] } | undefined> {
    // Check before aiming, including a confirmed tap or a hover followed by a click.
    // Match locate's portrait bounds. Only a candidate inside the strip needs the frame size.
    if (onIsland(x, y, this.model)) {
      const { width, height } = options.size ? { width: options.size[0], height: options.size[1] } : await new Bun.Image(await this.frame()).metadata()
      if (height >= 1.6 * width) throw coded(new InputError(ON_ISLAND), "input_invalid", "iphone.input")
    }
    const started = Date.now()
    try {
      if (options.correct === false) return await this.steer(x, y, options)
      const was = { ...this.aim }
      const times = (this.aimTimes = { home: 0, measure: 0, rounds: [] })
      const there = await this.steer(x, y, options).finally(() => (this.aimTimes = undefined))
      if (there) this.lastAt = { at: there.at, moves: this.moves, time: Date.now() }
      // For server.log: where it aimed, with which travel, what the looks at the picture came to, and where the time went.
      const { travel, from } = this.travelNow()
      logLine(`${aimWords([x, y], travel, from, { corrections: this.aim.corrections - was.corrections, notFound: this.aim.notFound > was.notFound, gaveUp: this.aim.gaveUp > was.gaveUp }, there?.at)}; ${timeWords(times, started, Date.now())}`)
      return there
    } finally {
      this.aimMs = (this.aimMs ?? 0) + Date.now() - started
    }
  }

  /** Where the last aim saw the pointer, when nothing moved it since (a minute at most). */
  private lastSeen(): [number, number] | undefined {
    return this.lastAt && this.lastAt.moves === this.moves && Date.now() - this.lastAt.time < 60_000 ? this.lastAt.at : undefined
  }

  /** `point`, without its line in the log. */
  private async steer(
    x: number,
    y: number,
    {
      correct = true,
      confirm = false,
      slow = false,
      signal,
      guard,
      size,
      inside,
    }: { correct?: boolean; confirm?: boolean; slow?: boolean; signal?: AbortSignal; guard?: () => void; size?: readonly [number, number]; inside?: Box } = {},
  ): Promise<{ frame: Uint8Array; at: [number, number] } | undefined> {
    // Before the first move that aims with it, the travel is measured when it is due; never for the check itself.
    // Not measured, the aim is made with the default travel and corrected on the picture, as it always was.
    const measuring = Date.now()
    if (!this.inCheck && !this.calibrating) await this.measureIfDue(signal)
    if (this.aimTimes) this.aimTimes.measure = Date.now() - measuring
    const [x0, width, height] = this.travel()
    const look = async (frame: Uint8Array) => {
      const gray = await this.gray(frame)
      if (size && (gray.width !== size[0] || gray.height !== size[1])) throw coded(new InputError(SCREEN_TURNED), "text_moving", "iphone.input")
      return gray
    }
    signal?.throwIfAborted()
    // Close enough: 6 units, or fewer where a unit is coarser (a faster tracking speed): 6 units on a 15 Pro Max are
    // 11 thousandths across and 5 down, about half a line of text. One unit off always is: it is the smallest step.
    const near = (n: number, most: number) => Math.abs(n) < Math.max(2, Math.min(6, most))
    const off = (from: [number, number]) => [Math.round(((x - from[0]) * width) / 1000), Math.round(((y - from[1]) * height) / 1000)] as const
    const arrived = (at?: [number, number]) => {
      if (!at) return false
      const [dx, dy] = off(at)
      return near(dx, (11 * width) / 1000) && near(dy, (5 * height) / 1000)
    }
    // Made ready just before (`homeFrame`), with nothing sent since: that picture is where aiming starts, at home or
    // where the last tap left the pointer. Even a repeat tap needs a new sighting. Left so
    // close that the pointer there would be taken for the one sought (`clearOf`), it goes home first.
    let ready = this.atHome && this.atHome.moves === this.moves ? this.atHome : undefined
    this.atHome = undefined
    // A run's taps come with no picture made ready: where the last aim saw the pointer, with nothing moved since, is
    // where this one starts too, instead of home (on our test 13 Pro, home took 1.1 s of a 2.7 s aim).
    // On a PC, not at the bottom edge (`homeFirst`): there, on our test iPhone 15, an aim from where the last one left the
    // pointer was confirmed 0 times in 30 (the pointer melted into a tab, and was looked for leaving out where it came
    // from), and the tap took a second aim from home after it; from home, 16 in 16, in one aim.
    const homeFirst = this.pc && y >= LIFT_FROM
    const lastSeen = homeFirst ? undefined : this.lastSeen()
    if (!ready && correct && lastSeen) ready = { frame: await this.frame(), moves: this.moves, from: lastSeen }
    const readyGray = correct && ready ? await look(ready.frame) : undefined
    const from = !homeFirst && readyGray && ready?.from && clearOf(readyGray, ready.from, x, y) ? ready.from : undefined
    const homed = ready && (!ready.from || from) ? ready.frame : undefined
    if (!homed) await this.bringHome(guard)
    const home = correct ? (homed ?? (await this.frame())) : undefined
    const before = !home ? undefined : homed ? readyGray : await look(home)
    signal?.throwIfAborted()
    const move = from ? off(from) : [x0 + Math.floor((x * width) / 1000), Math.floor((y * height) / 1000)]
    // A long move that is looked at after, on a Mac: in reports of 40 (on our test 13 Pro a key across the keypad, 40
    // ms instead of 400). Where it lands is less sure (the pointer's speed builds up over the first reports), and
    // what the look shows is corrected in reports of 10 as before, from which the travel is known. Never for the
    // check that the pointer reaches the phone, nor while it is measured.
    const ratios = (this.fastRatio ??= [FAST_RATIO, FAST_RATIO])
    const fast = before && !slow && !this.pc && !this.inCheck && !this.calibrating && Math.hypot(move[0]!, move[1]!) >= FAST_FROM ? ([0, 1].map((i) => Math.round(move[i]! / ratios[i]!)) as [number, number]) : undefined
    // Not across the top of the screen: there the pointer over the Dynamic Island opens Screen Mirroring's capsule,
    // whose Stop Mirroring button a click would end the mirroring with. A move that would pass over it goes down
    // first, across below it, and up to the place (`islandLegs`).
    const start: [number, number] = from ?? [0, 0]
    const unitsAt = (p: readonly [number, number]) => [(from ? 0 : x0) + Math.floor(((p[0] - start[0]) * width) / 1000), Math.floor(((p[1] - start[1]) * height) / 1000)]
    const stops = [...(islandLegs(start, [x, y], this.model) ?? []).map(unitsAt), move]
    this.moveStarted = undefined
    let movedAt = Date.now()
    let at: readonly number[] = [0, 0]
    for (const [i, stop] of stops.entries()) {
      const leg = [stop[0]! - at[0]!, stop[1]! - at[1]!]
      at = stop
      // Only a move in one go is made fast: its ratio was learnt on those.
      const quick = fast && stops.length === 1 ? fast : undefined
      const line = quick ? `move ${quick.join(" ")} 40` : `move ${leg.join(" ")} 10`
      if (guard) await this.enqueue(line, guard)
      else await this.input(line)
      if (i === 0) movedAt = this.moveStarted ?? movedAt
    }
    if (!before) return undefined
    // Two corrections at most, each from one look at the screen. The usage stats count from what these looks
    // show and nothing else (no look is added for them, and nothing they count changes what is done). The look
    // `confirm` adds after the last correction is not counted.
    // Where a look shows the pointer: near the place (`seen`), or far from it (`anywhere`), only where nothing
    // pointer-sized changed near the place: a control the pointer lit up there, beside some small change elsewhere,
    // is not taken for the pointer being elsewhere. Far from it with a late picture, and with a travel that no longer
    // fits: on our test phone over a Mac, a move went about two thirds as far as the travel measured minutes before
    // said, every aim was taken for no pointer at all, and nothing was corrected or tapped.
    // The one disc found anywhere that is within the square searched near the place is the pointer near it, whatever
    // else changed there: on our test 13 Pro, the back button it lit up, or the pointer still on its way home on the
    // picture before, made the change near the place too wide for a disc, and a third of the aims there ended with
    // the pointer "not seen" while it stood on the place.
    // The pointer's own disc, when it stopped at the edge of the square searched near the place, is left out of that
    // change: half in the square, it is too small to be found there, and it was not looked for anywhere (on our test
    // phone over a PC, the pointer stood half a row above the label, plainly on the picture, and nothing was tapped;
    // on our test 13 Pro over a Mac, it stopped just above a tab bar at the bottom and the click went there).
    const disc = (before.width * 0.02) ** 2
    // No disc anywhere, and a control lit up around the place (`litAround`): the pointer is on it, on the place.
    const find = (after: Gray): { seen?: [number, number]; anywhere?: [number, number]; elsewhere?: boolean } => {
      const seen = pointerAt(before, after, x, y, from)
      if (seen) return { seen }
      const anywhere = pointerAnywhere(before, after, from).at
      if (anywhere && withinReach(after, anywhere, x, y)) return { seen: anywhere }
      if (!anywhere) return !from && litAround(before, after, x, y) ? { seen: [x, y] } : {}
      return changedNear(before, after, x, y, anywhere) >= disc ? { elsewhere: true } : { anywhere }
    }
    // Seen on a control lit up around the place: on it, though its disc is drawn off the place.
    const onLit = (after: Gray, seen: [number, number]) => {
      const box = !from && litAround(before, after, x, y, seen)
      return Boolean(box && box.left <= seen[0] && seen[0] <= box.right && box.top <= seen[1] && seen[1] <= box.bottom)
    }
    // On a PC, how much farther (or less far) than the travel says the pointer went on its first move from home, across
    // and down: with a travel that is not this phone's (the default, on a phone whose pointer is twice as slow), a
    // correction by the travel alone went half the way, and two of them left it off. Within 15% it is taken as 1.
    let gain: [number, number] = [1, 1]
    const learn = (at: [number, number]) => {
      if (from) return
      const units = [x0 + Math.floor((x * width) / 1000), Math.floor((y * height) / 1000)]
      const went = [x0 + (at[0] * width) / 1000, (at[1] * height) / 1000]
      gain = [0, 1].map((i) => {
        const k = units[i]! / went[i]!
        return went[i]! > 20 && k > 0.4 && k < 2.5 && Math.abs(k - 1) > 0.15 ? k : 1
      }) as [number, number]
    }
    // On a Mac, three corrections, each scaled by how far the last one went: on our test 13 Pro the same move landed
    // up to 17 thousandths apart (its pointer speeds up with the speed of the move), a short correction went less far
    // than the travel says, and two left it off the place.
    const last = this.pc ? 2 : 3
    let sent: [number, number] | undefined
    let lifted = false
    // On a PC, a lift that showed nothing new is taken back before the click: on our test iPhone 15 over a PC, the
    // pointer melted into a tab at the bottom was not seen there, nor after the lift (over a grid of files), or a late
    // picture still showed it on the tab from before the lift; the click went where the lift had left it, 7% of the
    // screen above the tab (about 140 pixels), on a file's name. Not once a correction was sent after the lift.
    const unlift = async () => {
      if (!this.pc || !lifted || sent) return false
      const down = Math.round((LIFT * height) / 1000)
      logLine(`aim ${x},${y}: the lift showed nothing new, the pointer is taken back down`)
      await this.input(`move 0 ${down} 10`)
      sent = [0, down]
      return true
    }
    let was: [number, number] | undefined
    // Waits for the next picture are as long as one takes to come (`frameMs`): 300 and 100 ms at 5 a second.
    const frameMs = this.frameMs()
    // The picture before the move sent since the last look, if one was, and when that move began to go.
    let lastFrame: Uint8Array | undefined = home
    // Where the pointer was on `lastFrame`, in thousandths: home is at the top, as far left as `x0` units from the edge.
    let leftFrom: [number, number] | undefined = from ?? [(-x0 * 1000) / width, 0]
    for (let round = 0; ; round++) {
      this.aimTimes?.rounds.push(Date.now())
      // On a PC, the first look is made once the picture changed from home (`pictureChanged`), which says how late it
      // comes here (`noteLag`) without a measurement: with the picture made to come 1200 ms late on our test PC, the
      // looks 0.3 s after the move saw the picture from before it, the pointer nowhere or where it was, and the click
      // went unconfirmed. A correction's look, where the picture comes later than the host's, waits so too: from the
      // picture before it, the pointer was corrected again and left off.
      // After a fast move, 0.15 s more: the keys it passed over lit up under it and were still fading (on our test 13
      // Pro, the keypad's), and the pointer among them was not seen 5 times in 37.
      const wait = 100 + frameMs + (fast && round === 0 ? 150 : 0)
      if (this.pc && lastFrame && (round === 0 || this.lateBy() > 0)) {
        await this.pictureChanged(lastFrame, movedAt, () => signal?.throwIfAborted(), leftFrom)
        await Bun.sleep(Math.max(0, movedAt + wait - Date.now()))
      } else await Bun.sleep(wait)
      lastFrame = undefined
      signal?.throwIfAborted()
      let frame = await this.frame()
      let after = await look(frame)
      let { seen, anywhere, elsewhere } = find(after)
      // A late picture can still show the pointer on its way 300 ms after a move: a place seen then, corrected from,
      // sent it past the place by about as far. On a Mac too: on our test 13 Pro, a long move's last 0.3 to 0.6 s still
      // showed after it was sent, and a correction from there toward a tab at the bottom put the pointer half off the
      // screen's bottom edge, where it was not seen and the click went (Clock's Alarms tab, 6 hits in 10). Looked at
      // again until two new pictures agree, or three in a row show no pointer for 0.2 s, four new ones and 0.4 s at
      // most. The same picture again is no new look: once none came for longer than the lag, nothing moves (the pointer
      // moving brings new ones). Asked every 100 ms, 12 times at most.
      // In time as well as in pictures: once a look took 5 ms instead of 80 (`gray`), three pictures without the pointer
      // came within 70 ms on our test 13 Pro, while it was still landing on a key that lights up under it, and four aims
      // in 25 ended with the pointer not seen.
      const bytes = (b: Uint8Array) => Buffer.from(b.buffer, b.byteOffset, b.byteLength)
      // Not settled by then (the pictures still changing): nothing is clicked or corrected from what they show.
      // A pointer seen on the place, on a picture taken longer than the lag after the move, has stopped there: no
      // other picture is waited for (about 0.3 s). One seen elsewhere is looked at again before anything is corrected.
      const looking = Date.now()
      let [since, looks, unseen, settled] = [Date.now(), 0, seen || anywhere ? 0 : 1, arrived(seen)]
      let unseenSince = unseen ? looking : 0
      for (let asked = 0; !settled && (looks < 4 || Date.now() - looking < 400) && asked * (frameMs / 2) < 1200; asked++) {
        await Bun.sleep(frameMs / 2)
        signal?.throwIfAborted()
        const nextFrame = await this.frame()
        if (bytes(nextFrame).equals(bytes(frame))) {
          if (Date.now() - since > this.pictureLag) {
            settled = true
            break
          }
          continue
        }
        looks++
        const next = await look(nextFrame)
        const there = find(next)
        const [a, b] = [seen ?? anywhere, there.seen ?? there.anywhere]
        const agree = Boolean(a && b && Math.abs(a[0] - b[0]) < 2 && Math.abs(a[1] - b[1]) < 2)
        unseen = b ? 0 : unseen + 1
        unseenSince = b ? 0 : unseenSince || Date.now()
        ;[frame, after, seen, anywhere, elsewhere, since] = [nextFrame, next, there.seen, there.anywhere, there.elsewhere, Date.now()]
        if (agree || (unseen >= 3 && Date.now() - unseenSince >= 200) || arrived(seen)) {
          settled = true
          break
        }
      }
      if (!settled) [seen, anywhere] = [undefined, undefined]
      // Only on the tap retry from home, after the picture settled and no disc was seen anywhere.
      else if (slow && !from && !seen && !anywhere && !elsewhere) {
        seen = dimmedStroke(before, after, x, y)
      }
      if (round === 0 && settled) {
        // The first aim far off tap after tap (seen anywhere, when not near): the travel is not this phone's (its
        // tracking speed changed, say), and it is measured again at the next command (`measureIfDue`). Far is a tenth of
        // the move too: on our test 13 Pro a long move landed up to a tenth short or past by itself, and a measurement
        // (24 s) every few dozen taps came out off by as much, while the correction this costs takes 0.15 s.
        const first = seen ?? anywhere ?? pointerAnywhere(before, after, from).at
        const far = first && Math.max(Math.abs(((x - first[0]) * width) / 1000), Math.abs(((y - first[1]) * height) / 1000)) >= Math.max(FAR_UNITS, FAR_SHARE * Math.hypot(move[0]!, move[1]!))
        // A fast move says how far a report of 40 goes: learned from where it landed, within a quarter of what it was.
        // Farther from it, by FAR_UNITS too, it counts as far off (the tracking speed changed, or a look took a lit key
        // for the pointer), and is not learned from.
        let strange = false
        if (fast && first) {
          const landed = from ? [((first[0] - from[0]) * width) / 1000, ((first[1] - from[1]) * height) / 1000] : [x0 + (first[0] * width) / 1000, (first[1] * height) / 1000]
          for (const i of [0, 1]) {
            if (Math.abs(fast[i]!) < 15) continue
            const ratio = landed[i]! / fast[i]!
            if (Math.abs(ratio - ratios[i]!) < ratios[i]! / 4) ratios[i] = 0.6 * ratios[i]! + 0.4 * ratio
            else strange = true
          }
        }
        this.farAims = far && (!fast || strange) ? (this.farAims ?? 0) + 1 : 0
        if (this.farAims >= FAR_IN_A_ROW) this.drifted = true
      }
      if (round === 0 && settled && this.pc && leftFrom) this.noteSilent(!seen && !anywhere && !elsewhere && changedNear(before, after, ...leftFrom) < disc)
      // Not settled (a late picture, the pointer still on its way): looked at again in the next round, nothing
      // corrected from these.
      if (!settled && round < last) continue
      if (!seen && (!anywhere || round === last)) {
        // At the bottom edge, once: on our test 13 Pro, a move to Safari's address bar went on to the Home indicator,
        // the pointer was not seen there, and the click on the indicator did nothing (4 taps in 10 in a row; the run
        // then took the bar for one under the page and scrolled). Lifted, it is seen again and corrected from there.
        if (!lifted && y >= LIFT_FROM && round < last) {
          lifted = true
          logLine(`aim ${x},${y}: pointer not seen at the bottom edge, lifted to look again`)
          ;[lastFrame, movedAt] = [frame, Date.now()]
          await this.input(`move 0 ${-Math.round((LIFT * height) / 1000)} 10`)
          ;[sent, was, leftFrom] = [undefined, undefined, undefined]
          continue
        }
        await unlift()
        if (round < last) {
          this.aim.notFound++
          if (!elsewhere) this.aim.nowhere++
        }
        missed(home!, frame, round)
        return undefined
      }
      // This picture predates the move back down. A tap needs a new sighting from home.
      if (arrived(seen) && (await unlift())) return undefined
      if (round === 0 && this.pc) learn(seen ?? anywhere!)
      const now = seen ?? anywhere!
      if (!this.pc && sent && was) {
        const went = [0, 1].map((i) => off(was!)[i]! - off(now)[i]!)
        gain = [0, 1].map((i) => {
          const k = sent![i]! / went[i]!
          return Math.abs(sent![i]!) >= 4 && Math.abs(went[i]!) >= 3 && k > 0.4 && k < 2.5 ? k : gain[i]!
        }) as [number, number]
      }
      const [dx, dy] = off(seen ?? anywhere!).map((units, i) => Math.round(units * gain[i]!))
      // Stopped inside `inside` (thousandths): on the place as well, though not on (x, y).
      const within = seen && inside && inside.left <= seen[0] && seen[0] <= inside.right && inside.top <= seen[1] && seen[1] <= inside.bottom
      if (arrived(seen) || within || (seen && onLit(after, seen))) return { frame, at: seen! }
      if (round === last) {
        missed(home!, frame, round)
        return undefined
      }
      signal?.throwIfAborted()
      ;[lastFrame, movedAt] = [frame, Date.now()]
      await this.input(`move ${dx} ${dy} 10`)
      ;[sent, was, leftFrom] = [[dx!, dy!], now, now]
      this.aim.corrections++
      // The last correction: those before left the pointer off, and no more are made after this one.
      if (round === last - 1) {
        this.aim.gaveUp++
        if (!confirm) {
          missed(home!, frame, round)
          return undefined
        }
      }
    }
  }

  /**
   * Whether the keyboard and pointer reach the phone that mirrors, checked once per Bluetooth device and
   * mirroring session: the pointer goes to a place and back, and the mirrored picture must change there both
   * times. Nothing is clicked or typed before that. Only a device that paired as this phone and has not passed this
   * check yet (`pending`) is turned away when it fails; the one this phone has keeps its place, and the command is
   * refused saying what was seen.
   *
   * `timed`: the check this phone makes by itself while a new device pairs. The first frames after a device bonds
   * may not show its pointer yet, so a miss there is only "not seen yet": the device is turned away when a second
   * timed check misses it too. A check at first use turns a new device away at once.
   *
   * Nothing is measured here: a command that only looks (`screen`, `wait`) is as quick as before. The pointer's
   * travel is measured, when due, before the first move that aims with it (`point`).
   */
  async verify(timed = false): Promise<boolean> {
    const ok = await this.confirmed(timed)
    // The first command of a mirroring session that may use the phone, held for it: the way back to mirroring is read
    // now when it is due (once per phone, a few seconds), so that a later drop of the mirroring is mended without the person.
    if (ok && !timed && this.wayBackDue()) await this.learnWayBack().catch((error) => logLine(`iphone:${this.saved.name}: way back to mirroring not learned: ${(error as Error).message}`))
    return ok
  }

  /**
   * The same check as `verify`, started as soon as the phone mirrors and its own device listens, before any command
   * asks: the first command then waits for none of it, or only for what is left of it (`verify` gives the check
   * going on). Once per device and mirroring session, whatever it found (a command that comes after a miss checks
   * again, and is refused saying why). Not for a device that has not passed a check yet, nor while the pairing window
   * is open: the window's own timed checks look at those. Whoever calls this makes sure no run or command holds the phone.
   */
  checkAhead(): void {
    const status = this.radio?.status
    const device = status?.phone
    if (!device || device !== this.saved.owner || !status.ready || !this.mirroring || this.pairingUntil || this.checking) return
    const key = `${device}|${this.session}`
    if (this.checked === key || this.ahead === key) return
    this.ahead = key
    this.confirmed().catch(() => {})
  }

  private confirmed(timed = false): Promise<boolean> {
    this.checking ??= this.check(timed).finally(() => (this.checking = undefined))
    return this.checking
  }

  private async check(timed = false): Promise<boolean> {
    this.inCheck = true
    try {
      this.requireScale()
      const ok = await this.checkNow(timed)
      // Identity is cached. Scale can change between commands on the same connection.
      if (ok && this.checked && this.watchZoom) await this.checkZoom(this.checked)
      return ok
    } finally {
      this.inCheck = false
    }
  }

  private get watchZoom(): boolean {
    return Boolean(this.radio?.status?.touch || this.saved?.pointerOnly)
  }

  private zoomError(reason: string) {
    return coded(new InputError(`${reason}. Check the iPhone itself. If magnified, choose Zoom Out. Close the Zoom menu. Only after you see 1.0× on the phone, run \`manina iphone confirm-zoom ${this.saved.name}\``), "input_invalid", "iphone.input")
  }

  private requireScale(): void {
    if (this.saved?.zoomPending) throw this.zoomError("iPhone input paused")
  }

  private async readZoom(frame?: Uint8Array) {
    try {
      return zoomMenu(await (frame ? this.textOn(frame) : this.read()))
    } catch (error) {
      if (codeOf(error)?.code === "mirroring_lost") throw error
      throw coded(new InputError("Could not check iPhone Zoom. Restore screen reading, check the iPhone itself at 1.0× and retry."), "ocr_failed", "iphone.ocr")
    }
  }

  /** Only a verified connection can request a reduction. Losing the menu never proves 1×. */
  private async checkZoom(verified?: string, frame?: Uint8Array): Promise<void> {
    const key = `${this.radio.status.phone}|${this.session}`
    const guard = () => {
      if (!this.mirroring || !this.radio.status.ready || key !== `${this.radio.status.phone}|${this.session}` ||
          (verified && (this.checked !== key || verified !== key || this.radio.status.phone !== this.saved.owner))) {
        throw coded(new InputError(otherDevice()), "other_device", "phones.ready")
      }
    }
    const menu = await this.readZoom(frame)
    guard()
    if (!menu || menu === "in") return
    if (this.saved.pending) {
      this.checkNote = "Check Zoom on the iPhone itself. Choose Zoom Out if magnified, close the menu and retry pairing at 1.0×."
      this.tried = undefined
      throw coded(new InputError(this.checkNote), "input_invalid", "phones.ready")
    }
    this.requireScale()
    if (verified && menu === "out") {
      try {
        await Bun.sleep(120)
        if (await this.readZoom() === "out") {
          guard()
          await this.enqueue("key cmd+alt+-", guard)
          await Bun.sleep(400)
          const after = await this.readZoom()
          guard()
          if (after === "in") return
        }
      } catch (error) {
        this.save({ zoomPending: true })
        throw error
      }
    }
    this.save({ zoomPending: true })
    throw this.zoomError("The iPhone may be magnified")
  }

  /** A person's confirmation, never inferred from a subscription or an ordinary mirror. */
  async confirmZoom(): Promise<void> {
    if (!this.saved.zoomPending) throw new InputError("There is no pending Zoom check on this iPhone.")
    const owner = this.saved.owner
    const session = this.session
    const guard = () => {
      if (!owner || this.saved.pending || this.saved.owner !== owner || this.radio.status.phone !== owner ||
          !this.radio.status.ready || !this.mirroring || this.session !== session) {
        throw coded(new InputError("Connect and mirror the paired iPhone before confirming Zoom."), "other_device", "phones.ready")
      }
    }
    guard()
    if (await this.readZoom()) throw this.zoomError("The Zoom menu is still open")
    guard()
    this.zoomChecked = undefined
    this.save({ zoomPending: undefined })
  }

  private async checkNow(timed: boolean): Promise<boolean> {
    const device = this.radio.status.phone
    if (!device || !this.radio.status.ready || !this.mirroring) return false
    const key = `${device}|${this.session}`
    if (this.checked === key) return true
    if (timed) {
      const same = this.tried?.key === key
      const n = same ? this.tried!.n + 1 : 1
      if (n > 2) return false
      this.tried = { key, n, since: same ? this.tried!.since : Date.now() }
    }
    const sender = this.sender
    const accept = () => {
      this.checked = key
      this.checkNote = ""
      this.inputLost = false
      this.tried = undefined
      // A new device seen to be the phone that mirrors: it is this phone's from now on, in place of the one before.
      if (device === this.saved.pending) this.save({ owner: device, pending: undefined, pointerOnly: undefined, wayBack: undefined })
      // The phone that mirrors here is this one: its AirPlay id says so from now on, on any receiver.
      if (sender && this.sender === sender && this.saved.mirrors?.[0] !== sender) {
        this.save({ mirrors: [sender, ...(this.saved.mirrors ?? []).filter((id) => id !== sender)].slice(0, 4) })
        dropMirror(sender, this.saved.name)
      }
    }
    if (this.saved.pointerOnly && device !== this.saved.pending) await this.checkZoom()
    if (this.radio.status.touch && (device === this.saved.pending || !this.saved.pointerOnly)) {
      // A known sender and its verified Bluetooth owner can reconnect without moving a cursor.
      // For a new pair, open and dismiss Spotlight. Never probe an unknown screen with a tap.
      if (device === this.saved.owner && sender && this.saved.mirrors?.includes(sender)) {
        accept()
        return true
      }
      await this.checkZoom()
      const before = (await this.look()).thumb
      await this.input("key cmd+space")
      const opened = await this.changes(before, undefined, 1000)
      const search = opened.changed && spotlightHeads(await this.textOn(opened.frame))
      if (opened.changed && this.radio.status.phone === device && key === `${device}|${this.session}`) {
        await this.input("key esc")
        const closed = await this.changes(await this.gray(opened.frame, true), undefined, 1000)
        if (search && closed.changed && this.sender === sender && this.radio.status.phone === device &&
            key === `${device}|${this.session}` && movedShare(before, await this.gray(closed.frame, true)) < CHANGED) {
          accept()
          return true
        }
      }
    }
    let moving = false
    // Whether the picture stayed the same each time the pointer moved (no AssistiveTouch button lit up).
    let still = true
    // Twice through both places, a second apart, outside a timed check (which looks again by itself): the first
    // pictures right after mirroring starts may not show the pointer yet.
    const places = [[500, 450], [300, 700]] as const
    for (const [i, [x, y]] of (timed ? places : [...places, ...places]).entries()) {
      if (i === places.length) await Bun.sleep(1000)
      // Each picture is taken once the last move shows on it: 500 ms after, or the lag the picture comes with here
      // and a picture's time. The first move is waited for on the picture until it changes (`pictureChanged`), which
      // says how late it comes: one made to come 1200 ms late on our test PC showed no pointer by 500 ms.
      const wait = () => Math.max(500, (this.pictureLag ?? 0) + this.frameMs())
      await this.input("home")
      await Bun.sleep(wait())
      const before = await this.frame()
      const away = await this.gray(before)
      // From when the move began to be sent: the picture starts to change a lag after the pointer starts to move,
      // however long the move takes to send, and whatever `point` waited for before it.
      this.moveStarted = undefined
      const sent = Date.now()
      await this.point(x, y, { correct: false })
      const [x0, travelWidth] = this.travel()
      if (i === 0) await this.pictureChanged(before, this.moveStarted ?? sent, () => {}, [(-x0 * 1000) / travelWidth, 0])
      else await Bun.sleep(wait())
      const there = await this.gray(await this.frame())
      await this.input("home")
      await Bun.sleep(wait())
      const back = await this.gray(await this.frame())
      const { width } = away
      const disc = (width * 0.02) ** 2
      // The pointer near the place, or (with a travel that is not this phone's yet) one pointer anywhere on the picture.
      const found = pointerAnywhere(away, there).at
      moving ||= movedShare(away, back) > 0.02
      still &&= movedShare(away, there) < STILL && movedShare(there, back) < STILL
      if ((changedNear(away, there, x, y) >= disc && changedNear(there, back, x, y) >= disc) || (found && changedNear(there, back, ...found) >= disc)) {
        accept()
        return true
      }
    }
    if (this.radio.status.phone === device && !this.surelyMine(sender)) {
      // With several phones, the picture may be another one's (chosen under the wrong name, or an address reused):
      // the keyboard is not turned away for it, and the person is told.
      this.checkNote = `the pointer of iphone:${this.saved.name} did not show on the picture on "${this.listed}": if that is another iPhone's screen, choose ${this.listed} on this one and the right name on the other; else turn on AssistiveTouch (Settings > Accessibility > Touch) so the pointer shows`
      throw coded(new InputError(this.checkNote), "other_device", "phones.ready")
    }
    if (this.radio.status.phone === device && device !== this.saved.pending) {
      // Taps that moved nothing undid the check: the Bluetooth helper is started again once, and the check made again.
      if (await this.restartedRadio(key)) {
        if (await this.checkNow(timed).catch(() => false)) return true
        this.checkNote = `nothing sent from this computer reached iphone:${this.saved.name}, though it is connected over Bluetooth, and starting the Bluetooth helper again did not help: on the iPhone, turn Bluetooth off and on (Settings > Bluetooth), or restart the server with \`manina serve --restart\``
        throw coded(new InputError(this.checkNote), "pointer_unseen", "phones.ready")
      }
      // The device it has (paired before the server started, say): its pairing is kept.
      this.checkNote = pointerHidden(this.saved.name, moving, still && !moving)
      throw coded(new InputError(this.checkNote), "pointer_unseen", "phones.ready")
    }
    if (this.radio.status.phone === device && timed && this.tried) {
      logLine(`iphone:${this.saved.name}: the pointer of Bluetooth device ${deviceShown(device)} did not show (look ${this.tried.n}, ${Math.round((Date.now() - this.tried.since) / 1000)} s after the first; picture ${moving ? "moving" : still ? "still" : "changed"})`)
      // Not long enough missing yet: the next timed check is a second look again.
      if (this.tried.n === 1 || Date.now() - this.tried.since < MISS_SPAN_MS) {
        this.tried.n = 1
        this.checkNote = `the pointer of Bluetooth device ${deviceShown(device)} did not show on the picture yet: looking again`
        return false
      }
    }
    if (this.radio.status.phone === device) {
      // A new device not seen to be the phone that mirrors is turned away; the one the phone has stays its own.
      this.radio.deny(device)
      this.save({ denied: [...new Set([...(this.saved.denied ?? []), device])], pending: undefined })
      this.checkNote = `turned away Bluetooth device ${deviceShown(device)}: its pointer did not move the mirrored picture`
    }
    return false
  }

  /**
   * On a PC, whether an aim's pictures changed nothing at all: the pointer did not leave where it was, and showed
   * nowhere. Two in a row undo the check that the keyboard and pointer reach the phone, and say so: on our test PC,
   * the server said the iPhone was "listening to the keyboard and pointer" while nothing it sent reached the phone,
   * every tap clicked nothing, and only a new Bluetooth helper (a server restart) brought the input back. The next
   * command checks again (`checkNow`), and starts the helper again when that check fails.
   */
  private noteSilent(silent: boolean): void {
    this.silentAims = silent ? this.silentAims + 1 : 0
    const device = this.radio?.status.phone
    if (this.silentAims < 2 || !device || this.checked !== `${device}|${this.session}`) return
    this.silentAims = 0
    this.checked = undefined
    this.silentKey = `${device}|${this.session}`
    this.inputLost = true
    this.checkNote = "the last taps did not move the pointer on the picture: checking again that the keyboard and pointer reach the iPhone"
    logLine(`iphone:${this.saved.name}: ${this.checkNote}`)
  }

  /**
   * After `noteSilent` undid the check and the check failed again: the Bluetooth helper is started again once, and the
   * check made again once the phone listens (20 s at most). Whether it was.
   */
  private async restartedRadio(key: string): Promise<boolean> {
    if (this.silentKey !== key) return false
    this.silentKey = undefined
    logLine(`iphone:${this.saved.name}: nothing sent reached the iPhone: starting the Bluetooth helper again`)
    await restartRadio()
    const start = Date.now()
    await Bun.sleep(1000)
    while (Date.now() - start < 20_000 && !(this.radio.status.ready && this.radio.status.phone)) await Bun.sleep(500)
    return true
  }

  /** The keyboard was seen to reach the phone that mirrors, in this session: only then is the travel measured. */
  private measurable(): boolean {
    const device = this.radio?.status.phone
    return Boolean(device && this.checked === `${device}|${this.session}` && this.mirroring)
  }

  /** A later mirroring session may already have passed its own keyboard check. */
  private checkSession(session: number, signal?: AbortSignal, measuring = this.calibrating) {
    signal?.throwIfAborted()
    if (this.session !== session || (measuring ? !this.measurable() : !this.mirroring)) throw coded(new Error(NO_PICTURE.replace(NAME, this.listed)), "mirroring_lost", "iphone.frame")
  }

  /** How long a measurement made by itself may take here (MEASURE_BUDGET, MEASURE_BUDGET_PC). */
  private get measureBudget(): number {
    return this.pc ? MEASURE_BUDGET_PC : MEASURE_BUDGET
  }

  /** What to run to measure this phone's travel again, by hand. */
  private get measureCommand(): string {
    return `manina iphone pointer ${this.saved.name} measure`
  }

  /**
   * Measure the pointer's travel when it is due: nothing set or measured for this phone (nor an environment key), or
   * the measured or default one landing far off tap after tap (`drifted`). MEASURE_TRIES at most while the server
   * runs. What fails is noted (`manina iphone pointer`), and the command that brought it goes on with the travel it had.
   */
  private async measureIfDue(signal?: AbortSignal): Promise<void> {
    if (this.typing || !this.measurable() || Date.now() < this.measureAgainAt) return
    const { from } = this.travelNow()
    this.measureTries ??= 0
    if (this.measureTries >= MEASURE_TRIES || !(from === "default" || (from === "measured" && this.drifted))) return
    // On a PC, not on the Home Screen, where it fails (`toSettings`) and holds the tap up for nothing: at a later command.
    if (this.pc && (await this.onHomeScreen())) return
    this.measureTries++
    this.drifted = false
    this.farAims = 0
    try {
      try {
        await this.measure(this.measureBudget, signal)
      } catch (error) {
        // A screen that was moving (an app still opening) is often still a moment later: once more, after 2 s.
        if ((error as { reason?: string })?.reason !== "screen_moving" || signal?.aborted) throw error
        await Bun.sleep(MOVING_AGAIN_MS)
        await this.measure(this.measureBudget, signal)
      }
    } catch (error) {
      signal?.throwIfAborted()
      if (codeOf(error)?.code === "mirroring_lost") throw error
      calibrationFailed("tap", error, 1, from !== "default", { lag: this.measuredLag(), settings: false })
      const left = MEASURE_TRIES - this.measureTries
      this.measureFailed = true
      this.measureAgainAt = Date.now() + MEASURE_AGAIN
      this.measureNote = `${(error as Error).message} (${left ? `tried again in ${MEASURE_AGAIN / 60_000} min at a later command, ${left} more time${left === 1 ? "" : "s"}, or now with \`${this.measureCommand}\`` : `measure it again with \`${this.measureCommand}\``})`
    }
  }

  /**
   * Before a task's first step (`Device.calibrate`): a phone whose travel is still the default has it measured, on
   * the screen as it is, then once more from a still screen (the Home Screen; on a PC, Settings) when that failed,
   * `measureBudget` at most each. Tried before every task, a failure earlier included: a task that aims with another
   * phone's travel taps off, and each try costs a model call. An InputError (`calibration_failed`) when neither
   * worked, which says what to do: the run ends there, before its first step.
   */
  async calibrate(signal?: AbortSignal): Promise<void> {
    if (this.touching) return
    // For the usage stats: the task starts with no travel of this phone's (whether it is measured now, `calibration_failed` and `run_ended` say).
    const calibration = this.calibration()
    if (calibration === "failed" || calibration === "default") stat("uncalibrated", { when: "run", calibration })
    if (this.travelNow().from !== "default" || !this.measurable()) return
    try {
      // On a PC, on the Home Screen: in Settings, and back (`toSettings`); the task starts where it was.
      await this.calibrated({ still: false, tries: 2, budget: this.measureBudget, signal, when: "run" })
    } catch (error) {
      if (!signal?.aborted) this.measureAgainAt = Date.now() + MEASURE_AGAIN
      throw error
    }
  }

  /** Whether the screen now is the Home Screen (its Search button read); false when it cannot be read. */
  async onHomeScreen(): Promise<boolean> {
    try {
      return homeScreen(await this.read())
    } catch {
      return false
    }
  }

  /**
   * On a PC, Settings opened to measure in: its lists do not light up under the pointer. The Home Screen's icons and
   * widgets do, and the pointer over one showed as no disc, or the screen was taken for moving (on our test phone over
   * a PC, at three places of twelve at best). False when it did not open.
   */
  private async toSettings(signal?: AbortSignal): Promise<boolean> {
    try {
      await this.open("Settings", signal)
      await Bun.sleep(1500)
      return true
    } catch (error) {
      if (signal?.aborted) throw error
      return false
    }
  }

  /**
   * The travel measured, `tries` times at most (CALIBRATE_TRIES): the Home Screen first with `still`, else after the
   * first try; on a PC, Settings in its place (`toSettings`), and the Home Screen after. What came of it (`home`: the
   * screen was left), or an InputError (`calibration_failed`) that gives the command to measure it again.
   */
  private async calibrated({ still, tries = CALIBRATE_TRIES, budget, signal, when }: { still: boolean; tries?: number; budget?: number; signal?: AbortSignal; when: (typeof CALIBRATION_WHEN)[number] }): Promise<Awaited<ReturnType<IPhone["measure"]>> & { home: boolean }> {
    const session = this.session
    const had = this.travelNow().from !== "default"
    this.calibrating = true
    let homed = false
    let opened = false
    const why: string[] = []
    // The last try's failure, and whether any try saw the pointer at all.
    let last: Partial<MeasureFailure> | undefined
    let seenAny = false
    try {
      if (this.pc && !still) still = await this.onHomeScreen()
      for (let attempt = 0; attempt < tries; attempt++) {
        this.checkSession(session, signal)
        if (still || attempt > 0) {
          if (this.pc) {
            opened = (await this.toSettings(signal)) || opened
            this.checkSession(session, signal)
          }
          // The Home Screen is the stillest screen there is (but on a PC, where Settings did not open); not reached (it
          // may be there already), it is measured anyway.
          if (!opened) {
            await this.home(signal).catch(() => {})
            this.checkSession(session, signal)
          }
          homed = true
        }
        try {
          return { ...(await this.measure(budget, signal)), home: homed }
        } catch (error) {
          if (!(error instanceof InputError)) {
            if (!signal?.aborted) calibrationFailed(when, error, attempt + 1, had, { lag: this.measuredLag(), settings: opened })
            throw error
          }
          last = error as Partial<MeasureFailure>
          if (attempt === tries - 1) calibrationFailed(when, error, tries, had, { lag: this.measuredLag(), settings: opened })
          seenAny ||= Boolean(last.seen)
          why.push((error as Error).message.replace(/^the pointer travel was not measured: /, ""))
        }
      }
    } finally {
      this.calibrating = false
      if (opened && !signal?.aborted && this.session === session && this.measurable()) await this.home(signal).catch(() => {})
    }
    const lag = this.measuredLag()
    logLine(
      `pointer travel not measured in ${tries} ${tries === 1 ? "try" : "tries"}: the last saw the pointer at ${last?.seen ?? 0} of ${last?.looked ?? 0} places; ` +
        `the picture came ${lag ? `about ${lag} ms` : "an unknown time"} after the phone (${this.pictureLag} ms waited for); ${this.pc ? `Settings ${opened ? "opened" : "did not open"}` : homed ? "on the Home Screen" : "on the screen as it was"}`,
    )
    this.measureFailed = true
    this.measureNote = `not measured in ${tries} ${tries === 1 ? "try" : "tries"} (${why.join("; ")}): measure it again with \`${this.measureCommand}\``
    const name = this.saved.name
    // Only a phone whose pointer the check saw move its picture is measured (`measurable`): AssistiveTouch is on, so
    // not said (the check says it when it fails); the picture is what to look at.
    const late = this.lateBy() > 0 ? `The picture comes about ${this.pictureLag} ms after the phone here, and the looks waited that long: a weak Wi-Fi or a busy computer makes it late. ` : ""
    throw coded(
      new InputError(
        `${this.travelNow().from === "default" ? `the pointer travel of iphone:${name} is not measured: measuring it` : `the pointer travel of iphone:${name} was not measured again (the one it had is kept): measuring`} failed${tries === 1 ? "" : ` ${tries} times`}${homed ? (opened ? ", in Settings too" : ", on the Home Screen too") : ""} (${why.at(-1)}). ` +
          (seenAny ? "" : "Its pointer did show on the picture when it was checked, so AssistiveTouch is on. ") +
          late +
          `Look with \`manina iphone shot FILE --phone iphone:${name}\`: it should be this iPhone's screen as it is now. ` +
          `Then close what is over ${this.pc ? "the screen (Manina opens Settings to measure in)" : "the Home Screen"} and run \`${this.measureCommand}\` again`,
      ),
      "calibration_failed",
      "iphone.input",
    )
  }

  /** How late the picture came after the last moves a measurement made, the longest of them (ms): 0 when none was seen. */
  private measuredLag(): number {
    return this.lags?.length ? Math.round(Math.max(...this.lags)) : 0
  }

  /**
   * Measure the pointer's travel now, on request (`manina iphone pointer NAME measure`): the keyboard is checked
   * first, then it is measured on the Home Screen (on a PC, in Settings) CALIBRATE_TRIES times at most, and saved. What it came to (with
   * how far off the first round aimed with the travel that was in use), or an InputError saying why nothing was saved.
   */
  async remeasure(): Promise<{ travel: Travel; seconds: number; before: { travel: Travel; off: number[] }; off: number[] }> {
    if (!(await this.confirmed())) throw coded(new InputError(otherDevice()), "other_device", "phones.ready")
    const { home: _, ...measured } = await this.calibrated({ still: true, when: "command" })
    return measured
  }

  /**
   * Right after pairing, while the person is still at the phone and nothing else is on it (`manina iphone pair`): the
   * pointer's travel measured when it is still the default, and the way back to mirroring read when it is due, so a
   * later drop of the mirroring can be mended by Manina even when no command took the phone before it. A failure of
   * either is said and left for the next command, as before.
   */
  async settleAfterPairing(): Promise<{ measured?: { travel: Travel; seconds: number }; measureFailed?: string; wayBack: boolean }> {
    if (!(await this.confirmed())) throw coded(new InputError(otherDevice()), "other_device", "phones.ready")
    if (this.touching) return { wayBack: false }
    let measured: { travel: Travel; seconds: number } | undefined
    let measureFailed: string | undefined
    if (this.travelNow().from === "default")
      try {
        const { travel, seconds } = await this.calibrated({ still: true, when: "pair" })
        measured = { travel, seconds }
      } catch (error) {
        if (codeOf(error)?.code === "mirroring_lost") throw error
        measureFailed = (error as Error).message
      }
    const wayBack = this.wayBackDue() ? await this.learnWayBack().catch(() => false) : Boolean(this.saved.wayBack)
    return { ...(measured ? { measured } : {}), ...(measureFailed ? { measureFailed } : {}), wayBack }
  }

  /**
   * The pointer's travel measured on the picture, and saved for this phone (`measured`). Only the pointer moves:
   * nothing is pressed or keyed. Each look is the pointer sent from home to one of the four places of AIM in one move,
   * as a tap's first aim is, and found anywhere on the picture. The first round aims with the travel in use; a
   * straight line through every look so far (`fitAmong`: one look of something else may be left out) gives the next
   * travel, and the next round aims with it. A round whose aims land within AIM_UNITS, three places seen at least
   * (`landed`: the pointer over an icon may not show as a disc), is the travel saved; four rounds at most. Where the pointer shows at fewer than three of the four (a Home Screen
   * full of icons), the places of AIM_MORE are looked at too, and the rounds after aim at where it showed. Nothing is saved from
   * a screen that moves by itself, looks off the line, a travel no iPhone has, or an aim still off; an InputError
   * says which.
   */
  private async measure(budget?: number, signal?: AbortSignal): Promise<{ travel: Travel; seconds: number; off: number[]; before: { travel: Travel; off: number[] } }> {
    const started = Date.now()
    try {
      const measured = await this.measureOnce(budget, signal)
      const { travel, seconds, off, before } = measured
      logLine(`pointer travel measured: ${travel.join(" ")} in ${seconds} s, aims off ${off.join(" ")}${before ? ` (first round with ${before.travel.join(" ")}, off ${before.off.join(" ")})` : ""}`)
      return measured
    } catch (error) {
      logLine((error as Error).message)
      throw error
    } finally {
      if (!this.measuredSide) this.pointer.turn = undefined
      this.calibrateMs += Date.now() - started
    }
  }

  /** `measure`, without its line in the log. */
  private async measureOnce(budget = Infinity, signal?: AbortSignal): Promise<{ travel: Travel; seconds: number; off: number[]; before: { travel: Travel; off: number[] } }> {
    const started = Date.now()
    let before: { travel: Travel; off: number[] } | undefined
    // Every place looked at in this measurement, and where the pointer showed, said with a failure (`MeasureFailure`).
    let looked = 0
    let showed = 0
    // Every wait of the looks this many times as long: 2 once a round saw the pointer nowhere.
    let slow = 1
    const fail = (why: string, reason: CalibrationReason) =>
      Object.assign(coded(new InputError(`the pointer travel was not measured: ${why}`), "pointer_unseen", "iphone.input"), { reason, seen: showed, looked })
    const session = this.session
    // A picture that comes late makes every look wait longer (`lateBy`), and a round made again waits twice as long:
    // the time the measurement may take grows with them, so it does not stop for want of the time it waited.
    let turned = false
    const limit = () => budget * (slow + Number(turned)) + LATE_LOOKS * this.lateBy()
    const timeout = () => fail(`it took over ${Math.round(limit() / 1000)} s`, "timeout")
    // A stillness check can exhaust the budget before the first aim. Later rounds can keep a fit already made.
    const guard = (beforeFirstMove = false) => {
      this.checkSession(session, signal, true)
      if (beforeFirstMove && Date.now() - started >= limit()) throw timeout()
    }
    let travel = [...this.travel()] as Travel
    const first = travel
    const samples: Sample[] = []
    let aimedAt = 0
    // The line through the looks so far, when it can be an iPhone's and they lie near it. Where the pointer does not
    // land the same twice (on our test phone over a Mac, one move landed up to 10 thousandths apart from one try to
    // the next), the aims of the last round can miss by more than AIM_UNITS: that line is then kept as the travel,
    // said to be approximate, and each tap corrects the rest on the picture, as it does from the default travel.
    let best: Travel | undefined
    const saveTravel = (travel: Travel, approximate?: true) => {
      guard()
      this.measuredSide = this.pointer.turn
      this.save({ measured: travel, approximate, measuredSideways: this.measuredSide ? true : undefined })
    }
    // Whether the travel this measurement began with was measured exactly: an approximate result does not replace it.
    const kept = !approximateReplaces(this.travelNow().from, this.saved.approximate)
    const approximate = (travel: Travel, why: string, reason: CalibrationReason) => {
      // The travel measured exactly before stays; this one is said, and taps go on correcting from the one kept.
      if (kept) throw fail(`it came out only approximately (${why}), ${travel.join(" ")}: the measured ${first.join(" ")} is kept (\`${this.measureCommand.replace(/ measure$/, " default")}\` drops it)`, reason)
      const seconds = Math.round((Date.now() - started) / 100) / 10
      saveTravel(travel, true)
      this.farAims = 0
      this.drifted = false
      this.measureFailed = false
      this.measureNote = `measured on this iPhone in ${seconds} s, approximately (${why}): each tap corrects what is left`
      return { travel, seconds, off: AIM.map(() => -1), before: before ?? { travel: first, off: AIM.map(() => -1) } }
    }
    // A place where the pointer did not show (over an icon, say) is left out of the rounds after.
    const SPOTS = [...AIM, ...AIM_MORE]
    let places = AIM.map((_, i) => i)
    // How far off each of the four places was aimed (-1: not seen, or not aimed at).
    const offs = (off: (number | undefined)[]) => AIM.map((_, i) => off[i] ?? -1)
    // On a PC the pointer lands less evenly: on our test phone the same 440 units down went 811 or 826 thousandths by
    // the way across it took, repeatably, so no one line fits within FIT_UNITS. Its aims and line count within twice the
    // units; a tap corrects what is left.
    const slack = this.pc ? 2 : 1
    for (let round = 0; round < MEASURE_ROUNDS; round++) {
      // Made by itself, it does not hold the command up for long (`measureBudget`).
      if (Date.now() - started > limit()) {
        if (best) return approximate(best, `stopped after ${Math.round(limit() / 1000)} s`, "timeout")
        throw timeout()
      }
      const aimAt = async (at: number[]) => {
        let aimed = await this.sweep(guard, at.map((i) => unitsTo(travel, SPOTS[i]!)), round === 0, slow)
        if (aimed.moving) throw fail(aimed.moving, "screen_moving")
        // Over an icon or a row the pointer is no disc, and a full Home Screen hides it at most of the four places:
        // more places are looked at, between the icons, and the ones it shows at are measured with.
        let more: number[] = []
        if (round === 0 && at.length === AIM.length && aimed.samples.filter(Boolean).length < 3) {
          more = AIM_MORE.map((_, i) => AIM.length + i)
          const extra = await this.sweep(guard, more.map((i) => unitsTo(travel, SPOTS[i]!)), false, slow)
          if (extra.moving) throw fail(extra.moving, "screen_moving")
          aimed = { samples: [...aimed.samples, ...extra.samples] }
        }
        return { aimed, at: [...at, ...more] }
      }
      let { aimed, at } = await aimAt(places)
      // Seen nowhere: the picture may come later than the looks waited for (one that came 1200 ms late on our test PC
      // was not caught by them). Once, every wait twice as long, for the rest of this measurement.
      if (slow === 1 && !aimed.samples.some(Boolean)) {
        slow = 2
        logLine(`measuring: the pointer showed at none of ${at.length} places; looking again, waiting twice as long`)
        ;({ aimed, at } = await aimAt(places))
      }
      places = at
      looked += places.length
      showed += aimed.samples.filter(Boolean).length
      aimedAt += places.length
      const off = aimed.samples.map((s, k) => (s ? aimOff(travel, SPOTS[places[k]!]!, s.seen) : Infinity))
      const byPlace: (number | undefined)[] = []
      places.forEach((i, k) => (byPlace[i] = Number.isFinite(off[k]!) ? Math.round(off[k]!) : -1))
      // The travel in use at first is not taken as measured: it may be another phone's that happens to land close.
      // Two places seen are enough, each a little further off than AIM_UNITS too, when every look so far lies on one
      // line: over the rows of a list the pointer melts into them and shows at few places, and a look half on a row
      // is a few units off (on our test phone, measuring on a Settings page failed for want of a third place, or
      // with an aim 6 units off, while the line through every look agreed). A tap corrects what is left.
      const agreeing = (() => {
        const seen = off.filter(Number.isFinite)
        if (seen.length < 2 || !seen.every((units) => units <= AIM_UNITS * 1.5 * slack)) return false
        const all = [...samples, ...aimed.samples.filter((s): s is Sample => Boolean(s))]
        const fit = all.length >= 5 ? fitTravel(all) : undefined
        return Boolean(fit && fit.off <= FIT_UNITS * slack && plausible(fit.travel))
      })()
      if (round > 0 && (landed(off, AIM_UNITS * slack) || agreeing)) {
        const seconds = Math.round((Date.now() - started) / 100) / 10
        saveTravel(travel)
        this.farAims = 0
        this.drifted = false
        this.measureFailed = false
        this.measureNote = `measured on this iPhone in ${seconds} s`
        return { travel, seconds, off: offs(byPlace), before: before! }
      }
      before ??= { travel: first, off: offs(byPlace) }
      samples.push(...aimed.samples.filter((s): s is Sample => Boolean(s)))
      const fit = fitAmong(samples)
      // A sideways mouse cannot be calibrated by shortening the same moves. Start over once
      // in the picture's axes. Only a new, independently checked portrait fit can be saved.
      if (round === 0 && !turned && !this.measuredSide && (!fit || !plausible(fit.travel))) {
        const side = pointerTurn(samples)
        if (side) {
          guard()
          this.pointer.turn = side
          turned = true
          before = undefined
          travel = first
          places = AIM.map((_, i) => i)
          samples.length = aimedAt = 0
          round--
          continue
        }
      }
      // A fast pointer can hit the edges even at half the starting travel. Take fresh looks closer to home.
      if (round === 0 && travel[1] >= 2 * MIN_TRAVEL_WIDTH && (!fit || !plausible(fit.travel))) {
        travel = travel.map((v) => Math.round(v / 2)) as Travel
        places = AIM.map((_, i) => i)
        samples.length = 0
        aimedAt = 0
        round--
        continue
      }
      if (fit && plausible(fit.travel) && fit.off <= APPROXIMATE_UNITS) best = fit.travel
      if (!fit) {
        // Seen at every place, but no three of them on one line (on our test 13 Pro: 13 of 13): the line through all
        // of them is kept as an approximate travel, as when the last aims miss; taps correct themselves from it.
        const loose = samples.length >= 5 ? fitTravel(samples) : undefined
        if (loose && plausible(loose.travel)) return approximate(best ?? loose.travel, `the pointer showed at ${samples.length} of ${aimedAt} places, not all on one line`, "not_on_line")
        throw fail(`the pointer showed at ${samples.length} of ${aimedAt} places`, "pointer_unseen")
      }
      if (!plausible(fit.travel)) throw fail(`${fit.travel.join(" ")} cannot be an iPhone's`, "implausible")
      // A look that is off the line (the pointer half melted into an icon) does not end the measurement while rounds
      // are left: the next aims with the line so far, and its looks, closer to where they were sent, say which was off.
      if (round === MEASURE_ROUNDS - 1) {
        if (best) return approximate(best, `the last aims landed up to ${Math.round(Math.max(...off.filter(Number.isFinite), 0))} units off`, "aim_off")
        if (fit.off > FIT_UNITS * slack) throw fail(`the places the pointer showed at are not on a line (${Math.round(fit.off)} units off)`, "not_on_line")
        const worst = Math.max(...off)
        throw Number.isFinite(worst)
          ? fail(`aimed with ${travel.join(" ")}, the pointer landed up to ${Math.round(worst)} units off`, "aim_off")
          : fail(`aimed with ${travel.join(" ")}, the pointer was not seen at enough places`, "pointer_unseen")
      }
      // The rounds after test the line at three places seen, two across and one down: a place less to go to.
      // They are aimed at where the pointer showed, not where it was sent: with a travel that was off, that is
      // another place, and the one it was sent to may be over an icon once the aim is right.
      places.forEach((i, k) => aimed.samples[k] && (SPOTS[i] = aimed.samples[k]!.seen))
      const seen = places.filter((_, k) => aimed.samples[k])
      if (seen.length >= 3) places = spreadThree(seen, SPOTS)
      travel = fit.travel
    }
    throw fail("no round was made", "error")
  }

  /**
   * The pointer sent from home to each of `stops` (units from home) in one move, and a look after each that finds it
   * anywhere: what was seen at each, or undefined where it was not or was at an edge (where it stops while the units
   * go on). `still`: the screen is first looked at twice with the pointer at home, and must not change between.
   * `moving` says why nothing seen is to be trusted. `slow`: every wait that many times as long (a round that saw the
   * pointer nowhere is made once more so).
   * The picture comes late, and on some PCs much later than on ours (`pictureLag`): the pointer sent home is waited for
   * on the picture before home is pictured, which says how late it comes (`noteLag`); the looks after each move wait
   * that much longer, and a picture that still shows the pointer where the last move left it is no look at this one.
   */
  private async sweep(guard: (beforeFirstMove?: boolean) => void, stops: [number, number][], still = false, slow = 1): Promise<{ samples: (Sample | undefined)[]; moving?: string }> {
    const settle = (this.settleMs ?? 300) * slow
    guard()
    // Where the pointer is on the picture before it goes home: the picture shows it leaving from there.
    const away = this.homedAt?.moves === this.moves ? undefined : await this.frame()
    const leftFrom = this.lastSeen()
    const sent = Date.now()
    await this.enqueue("home", guard)
    const changed = away && (await this.pictureChanged(away, sent, guard, leftFrom))
    const look = async (wait = settle) => {
      await Bun.sleep(wait)
      const frame = await this.gray(await this.frame())
      guard(still)
      return frame
    }
    // Home is pictured as long after the move as before, and once the picture showed it there.
    let base = await look(Math.max(0, Math.max(sent + settle, changed ?? 0) - Date.now()))
    if (base.width > base.height) return { samples: [], moving: "the screen is turned sideways" }
    if (still) {
      const sameSize = (frame: Gray) => frame.width === base.width && frame.height === base.height
      const check = await look()
      if (!sameSize(check)) return { samples: [], moving: MOVING }
      if (movedShare(base, check) > 0.015) {
        // An animation may have just ended. Discard both pictures and require a fresh still pair before aiming.
        const fresh = await look()
        if (!sameSize(fresh) || movedShare(fresh, await look()) > 0.015) return { samples: [], moving: MOVING }
        base = fresh
      }
    }
    // The picture comes a little after the pointer moved (at five frames a second, and late): a look is taken when
    // it shows the pointer where the look before did, four more at most. A disc where the stop before saw it (`last`)
    // is that stop's picture still, when it comes late: not seen yet.
    const settled = async (last?: [number, number], probeSince?: number) => {
      const lookAt = async () => {
        const found = pointerAnywhere(base, await this.gray(await this.frame()))
        return found.at && last && Math.abs(found.at[0] - last[0]) < 2 && Math.abs(found.at[1] - last[1]) < 2 ? { moving: false } : found
      }
      let seen = await lookAt()
      // Home may already have been at the corner, so its picture could not reveal a slow
      // mirror. Wait for the first disc before sending another move over the one in flight.
      if (probeSince !== undefined && !seen.at && !seen.moving) {
        while (Date.now() - probeSince < LAG_WAIT_MS) {
          await Bun.sleep(LAG_LOOK_MS)
          guard()
          seen = await lookAt()
          if (seen.moving) break
          if (seen.at) {
            this.noteLag(Date.now() - probeSince)
            break
          }
        }
      }
      for (let more = 0; more < 4 && !seen.moving; more++) {
        await Bun.sleep(settle / 2)
        const now = await lookAt()
        // Not seen twice is no answer: the picture may still be from before the move (on our test PC it came later
        // than two looks, and the pointer was not seen at 11 of 12 places), so it is looked at again.
        const same = Boolean(now.at && seen.at && Math.abs(now.at[0] - seen.at[0]) < 2 && Math.abs(now.at[1] - seen.at[1]) < 2)
        seen = now
        if (same) break
      }
      return seen
    }
    const samples: (Sample | undefined)[] = []
    let movingStops = 0
    let last: [number, number] | undefined
    for (const [i, units] of stops.entries()) {
      // Home again between places: the picture of home is `base`, so the pointer left there is not taken for it.
      if (i) await this.enqueue("home", guard)
      await Bun.sleep(Math.max(100, this.hostLag ?? this.pictureLag) * slow)
      guard(still && i === 0)
      await this.enqueue(`move ${units[0]} ${units[1]} 10`, guard)
      const probeSince = still && i === 0 && this.lateBy() === 0 ? Date.now() : undefined
      // The picture has caught up 370 ms after the move at most (seen on both phones): looked at a little before;
      // where it comes later, that much later.
      await Bun.sleep((settle * 7) / 6 + this.lateBy())
      const found = await settled(last, probeSince)
      guard()
      // Hovering a large Home Screen widget (Weather, Calendar) highlights >2% of the screen even when the screen
      // itself is still: skip that single stop instead of aborting the whole sweep, and only report MOVING when
      // every stop sees the screen moving.
      if (found.moving) {
        movingStops++
        samples.push(undefined)
        continue
      }
      if (found.at) last = found.at
      const edge = found.at && (found.at[0] < 15 || found.at[0] > 985 || found.at[1] > 985)
      samples.push(found.at && !edge ? { units, seen: found.at } : undefined)
    }
    if (stops.length > 0 && movingStops === stops.length) return { samples, moving: MOVING }
    return { samples }
  }

  /** How much later than the host's own lag the picture comes here (ms): 0 unless a measurement saw it so. */
  private lateBy(): number {
    return Math.max(0, this.pictureLag - (this.hostLag ?? this.pictureLag))
  }

  /**
   * Until the mirrored picture differs from `before` (taken before a move sent at `sent`), for as long as the picture
   * may come late (LAG_WAIT_MS, more when it was seen later still): how late it came is noted (`noteLag`), and the
   * picture is waited on until it stops changing (the pointer got there). It stays the same when the pointer was
   * hidden there; the wait then ends, and nothing is noted. When it stopped changing, or undefined.
   * Given where the pointer was on `before` (`from`, thousandths), only a change there (it left) or one
   * pointer-sized disc (it came) is the pointer: on our test iPhone 15, the Home Screen's Clock icon moves its second
   * hand every second, that change was taken for the pointer up to 1.3 s after the move, and every wait after it in
   * the mirroring session was made that long (a tap there took 8 to 11 s).
   */
  private async pictureChanged(before: Uint8Array, sent: number, guard: () => void, from?: readonly [number, number]): Promise<number | undefined> {
    const bytes = (b: Uint8Array) => Buffer.from(b.buffer, b.byteOffset, b.byteLength)
    let was: Gray | undefined
    const most = Math.max(LAG_WAIT_MS, 3 * (this.pictureLag ?? 0))
    let last = before
    while (Date.now() - sent < most) {
      await Bun.sleep(LAG_LOOK_MS)
      guard()
      const now = await this.frame()
      if (bytes(now).equals(bytes(last))) continue
      last = now
      was ??= await this.gray(before, true)
      if (changedShare(was, await this.gray(now, true)) > 0 && (await this.pointerChanged(before, now, from))) {
        // A late picture must settle for a little over one frame. On a PC the encoded frames can keep
        // changing after the pointer stops. Only enough changed pixels to show motion restart that wait.
        if (!this.noteLag(Date.now() - sent)) return Date.now()
        let since = Date.now()
        let previous: Gray | undefined
        while (Date.now() - since <= this.frameMs() + LAG_LOOK_MS && Date.now() - sent < 2 * most) {
          await Bun.sleep(LAG_LOOK_MS)
          guard()
          const next = await this.frame()
          if (bytes(next).equals(bytes(last))) continue
          previous ??= await this.gray(last)
          last = next
          const current = await this.gray(next)
          if (changedShare(previous, current) * previous.data.length < (previous.width * 0.02) ** 2) continue
          previous = current
          since = Date.now()
        }
        return Date.now()
      }
    }
  }

  /** Ignore a ticking icon even when we do not know where the pointer started. */
  private async pointerChanged(before: Uint8Array, now: Uint8Array, from?: readonly [number, number]): Promise<boolean> {
    const [a, b] = [await this.gray(before), await this.gray(now)]
    return Boolean((from && changedNear(a, b, ...from) >= (a.width * 0.02) ** 2) || pointerAnywhere(a, b).at)
  }

  /**
   * How late the picture came after a move was sent (ms), and whether it comes later than the host's. The longest seen in this mirroring session is the lag from
   * now on when it is clearly later than the host's own (by two pictures' time and more): the looks wait that much
   * longer, as every wait for the picture does (`pictureLag`). The longest, as a late picture can change sooner, with
   * an earlier move still arriving (on our test PC, with the picture made to come 1200 ms later, 640 to 1530 ms
   * after); the samples of a new session start afresh. Unmade there, it changed about 450 ms after (the host's
   * 250, and the time the move takes to send); made to come 600 or 1200 ms later, measuring the travel saw the
   * pointer at few places or none.
   */
  private noteLag(ms: number): boolean {
    if (this.lagSession !== this.session) [this.lags, this.lagSession] = [[], this.session]
    this.lags.push(ms)
    const longest = Math.max(...this.lags)
    const host = this.hostLag ?? this.pictureLag
    const lag = longest > host + 2 * this.frameMs() ? Math.round(longest) : host
    if (lag !== this.pictureLag) logLine(`the picture changed ${ms} ms after the pointer was sent: waiting ${lag} ms for it (was ${this.pictureLag})`)
    this.pictureLag = lag
    return lag !== host
  }

  /**
   * Whether the phone mirroring here is surely this one, so that its pointer not showing is the Bluetooth device's
   * fault: with no other phone paired, as always; else when its AirPlay id was seen on this phone before, or while
   * this phone pairs for the first time, when every other phone's id is known and it is none of them.
   */
  private surelyMine(sender: string | undefined): boolean {
    const others = loadAll().filter((p) => p.name !== this.saved.name && p.owner)
    if (!others.length) return true
    if (!sender || this.sender !== sender) return false
    if (this.saved.mirrors?.includes(sender)) return true
    return this.pairingUntil > Date.now() && !this.saved.mirrors?.length && others.every((p) => p.mirrors?.length && !p.mirrors.includes(sender))
  }

  get touching(): boolean {
    return Boolean(this.radio?.status?.touch && !this.saved.pointerOnly && !this.inCheck && !this.calibrating)
  }

  private touchChecked?: string
  private zoomChecked?: string

  /** Only model actions use this path. The direct device and raw input grammar have no touch command. */
  private async touch(path: readonly (readonly [number, number])[], options: {
    hold?: number; duration?: number; dwell?: number; signal?: AbortSignal
    normalized?: boolean; probe?: boolean; second?: readonly (readonly [number, number])[]
  }): Promise<void> {
    const { hold = 0, duration = 0, dwell = 0, signal, normalized, probe, second } = options
    const session = this.session
    const owner = this.saved.owner
    const guard = () => {
      this.checkSession(session, signal)
      if (!owner || this.radio.status.phone !== owner || this.checked !== `${owner}|${session}`) throw coded(new InputError(otherDevice()), "other_device", "phones.ready")
    }
    guard()
    this.requireScale()
    const frame = await this.frame()
    if (this.zoomChecked !== this.checked) {
      await this.checkZoom(undefined, frame)
      guard()
      this.zoomChecked = this.checked
    }
    const { width, height } = await new Bun.Image(frame).metadata()
    const turn = orientation(width, height, this.measuredSide)
    const paths = (second ? [path, second] : [path]).map(p => p.map(point => absolute(point, normalized ? [1001, 1001] : [width, height], turn)))
    for (const points of paths) {
      const [x, y] = points[0]!
      if (height >= 1.6 * width && onIsland(x / 10, y / 10, this.model)) throw coded(new InputError(ON_ISLAND), "input_invalid", "iphone.input")
    }
    if (probe) await this.islandShut(paths[0]![0]![1] / 10, frame)
    const key = this.checked
    const before = probe && this.touchChecked !== key ? await this.gray(frame, true) : undefined
    const next = this.busy.then(async () => {
      guard()
      this.moves++
      this.sent++
      this.usedAt = Date.now()
      await gesture((bytes, check) => {
        this.lastInput = Date.now()
        return this.radio.report(4, bytes, () => {
          if (this.radio.status.phone !== owner) throw new InputError("the iPhone changed during a gesture")
          check?.()
        })
      }, paths, hold, duration, dwell, guard)
    })
    this.busy = next.catch(() => {})
    await next
    guard()
    if (!before) return
    const until = Date.now() + 1000
    do {
      await Bun.sleep(50)
      guard()
      const response = await this.look()
      if (movedShare(before, response.thumb) > 0.001) {
        // The Zoom menu itself can be the change. It cannot verify a tap.
        await this.checkZoom(undefined, response.frame)
        guard()
        this.touchChecked = key
        return
      }
    } while (Date.now() < until)
    guard()
    // A normal mirror can hide a displaced viewport. Keep the pointer fallback, never replay the tap.
    this.save({ pointerOnly: true })
    await this.checkZoom()
    guard()
    throw coded(new NoEffectError("No visible response to touch. This action was not repeated. Check the result and 1.0× on the iPhone itself before continuing with the AssistiveTouch pointer."), "no_effect", "iphone.input")
  }

  /** Where each live finger is down now, in report units; and the frame's size and side, looked up once a second. */
  private fingersDown: { 1?: readonly [number, number]; 2?: readonly [number, number] } = {}
  private liveShape?: { at: number; size: readonly [number, number]; turn: ReturnType<typeof orientation>; side?: "left" | "right" }
  private liveIdle?: ReturnType<typeof setTimeout>
  /**
   * Fingers with no update for the first are lifted; a lift that did not get through is sent again after the second,
   * then after twice as long each time, up to the third.
   */
  private liveWaits: readonly [idle: number, again: number, most: number] = [LIVE_IDLE_MS, LIVE_AGAIN_MS, LIVE_AGAIN_MAX_MS]
  /** Lifts that did not get through, in a row. */
  private liftTries = 0

  /**
   * Live touch (`POST /iphone/touch`): each finger is put down, moved or lifted on its own, at once, so one can hold
   * and drag while the other taps (a game's joystick and its fire button). Places are 0..1 of the mirrored frame.
   * Fingers left down with no update for LIVE_IDLE_MS are lifted, so a client that went away leaves none pressed.
   */
  async liveTouch(fingers: readonly { id: 1 | 2; x?: number; y?: number; up?: boolean }[], side?: "left" | "right"): Promise<{ down: number[]; turn: string }> {
    // A lift needs no picture and waits for no check: where each finger is down is kept in report units. It has to
    // go out when mirroring was lost or a check is running, which is when a finger is most likely to be left down.
    // A lift with nothing down has nothing to save: it is checked as any touch is, and sent only when one may be.
    const lifting = fingers.every(f => f.up)
    if (!lifting || !this.liveDown().length) {
      if (!this.touching) throw coded(new InputError("this iPhone takes no touch input: pair it again for touch (see `manina doctor`)"), "input_invalid", "iphone.input")
      this.requireScale()
    }
    if (!lifting && (!this.liveShape || Date.now() - this.liveShape.at > 1000 || this.liveShape.side !== side)) {
      const { width, height } = await new Bun.Image(await this.frame()).metadata()
      this.liveShape = { at: Date.now(), size: [width, height], turn: orientation(width, height, this.measuredSide, side), side }
    }
    const owner = this.saved.owner
    const shape = this.liveShape
    const before = { ...this.fingersDown }
    for (const f of fingers) {
      if (f.up) delete this.fingersDown[f.id]
      else if (shape && f.x !== undefined && f.y !== undefined) this.fingersDown[f.id] = absolute([f.x * (shape.size[0] - 1), f.y * (shape.size[1] - 1)], shape.size, shape.turn)
    }
    const slots = ([1, 2] as const).map((id): LiveSlot => {
      const now = this.fingersDown[id]
      const was = before[id]
      if (now) return { id, at: now, flags: 3 }
      return { id, at: was ?? [0, 0], flags: was ? 2 : 0 }
    }) as [LiveSlot, LiveSlot]
    const send = (bytes: Uint8Array) => this.radio.report(4, bytes, () => {
      if (!owner || this.radio.status.phone !== owner) throw new InputError("the iPhone changed during a touch")
    })
    const next = this.busy.then(async () => {
      // A lift is not a use of the phone: the server's own lifts would else keep it awake for as long as they are tried.
      this.lastInput = Date.now()
      if (!lifting) this.usedAt = this.lastInput
      await send(liveFrame(slots))
      if (slots.some(s => s.flags === 2)) {
        await Bun.sleep(12)
        await send(liveFrame(slots.map(s => (s.flags === 2 ? { ...s, flags: 0 } : s)) as [LiveSlot, LiveSlot]))
      }
    })
    this.busy = next.catch(() => {})
    clearTimeout(this.liveIdle)
    try {
      await next
    } catch (error) {
      // The phone may have either state. A finger that was down, or was to go down, counts as down: it is lifted
      // from its last place as soon as a report gets through, and is not forgotten here while the phone has it.
      this.fingersDown = { ...before, ...this.fingersDown }
      this.liftLater(this.again())
      throw error
    }
    this.liftTries = 0
    this.liftLater(this.liveWaits[0])
    return { down: this.liveDown(), turn: shape?.turn ?? "portrait" }
  }

  private liveDown(): (1 | 2)[] {
    return ([1, 2] as const).filter(id => this.fingersDown?.[id])
  }

  /** How long until the next try of a lift that did not get through: twice as long each time, up to the most. */
  private again(): number {
    return Math.min(this.liveWaits[1] * 2 ** this.liftTries++, this.liveWaits[2])
  }

  /**
   * After `ms` with no update, every live finger still down is lifted by the server itself; a lift that fails is
   * tried again (`liveTouch`, `again`). Not after the phone was stopped.
   */
  private liftLater(ms: number): void {
    clearTimeout(this.liveIdle)
    if (this.airStopped || !this.liveDown().length) return
    this.liveIdle = setTimeout(() => {
      // A phone that was forgotten has no link a lift could go over, and what it held went with the link.
      if (!this.saved.owner) return void (this.fingersDown = {})
      // Not listening now: a report would wait for the link with every other command for the phone behind it, so
      // none is queued and the next try looks again.
      if (!this.radio.status.phone) return this.liftLater(this.again())
      void this.liftLive().catch(() => {})
    }, ms)
    this.liveIdle.unref?.()
  }

  /** Every live finger lifted, with no picture and no check. */
  private async liftLive(): Promise<void> {
    const down = this.liveDown()
    if (down.length) await this.liveTouch(down.map(id => ({ id, up: true })))
  }

  /** Tap at a place given in thousandths of the screen. */
  private async tapAt(x: number, y: number, signal?: AbortSignal): Promise<void> {
    if (this.touching) return this.touch([[x, y]], { hold: 60, signal, normalized: true, probe: true })
    return this.pointerTapAt(x, y, signal)
  }

  private async pointerTapAt(x: number, y: number, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    let there = await this.point(x, y, { confirm: true, signal })
    if (!there) {
      // A relative move can miss by a whole key. Start again at home and check the final correction too.
      signal?.throwIfAborted()
      this.lastAt = undefined
      this.atHome = undefined
      there = await this.point(x, y, { confirm: true, slow: true, signal })
    }
    if (!there) throw coded(new InputError("nothing was tapped: the pointer could not be seen on the target after aiming again"), "pointer_unseen", "iphone.input")
    await this.islandShut(y, there.frame)
    await this.sendInput("click", signal)
    if (there) this.lastTap = { at: there.at, time: Date.now() }
  }

  /**
   * Before a click near the top (`y` in thousandths): Screen Mirroring's capsule open over the screen (its Stop
   * Mirroring button read on it) is shut by taking the pointer away from the top, and nothing is clicked: a click on
   * it ends the mirroring, and one beside it may land on what the capsule covers.
   */
  private async islandShut(y: number, frame?: Uint8Array): Promise<void> {
    if (y > 250) return
    const tokens = await this.textOn(frame ?? (await this.frame())).catch(() => [] as Token[])
    if (!tokens.some((t) => t.top < 0.5 && STOP_MIRRORING.test(t.text))) return
    logLine("Screen Mirroring's capsule is open: the pointer is taken away from the top, and nothing is clicked")
    const [, , height] = this.travel()
    await this.input(`move 0 ${Math.ceil((400 * height) / 1000)} 10`)
    this.lastAt = undefined
    throw coded(new InputError("nothing was tapped: Screen Mirroring's capsule opened at the top of the screen, and was closed by moving the pointer away. Look again with `manina screen`, then tap again"), "input_invalid", "iphone.input")
  }

  /** A tap for a task or a coordinate command. A previous aim can guide the move, never confirm the click. */
  async tap(x: number, y: number, signal?: AbortSignal, _allowRetry?: boolean): Promise<void> {
    if (this.touching) return this.touch([[x, y]], { hold: 60, signal, probe: true })
    return this.pointerTap(x, y, signal)
  }

  private async pointerTap(x: number, y: number, signal?: AbortSignal): Promise<void> {
    const at = await this.thousandths(x, y)
    if (!this.inCheck && !this.calibrating) await this.measureIfDue(signal)
    if (this.calibrating || this.calibration() !== "failed") return this.pointerTapAt(...at, signal)
    // Another input can move the pointer without this server knowing. Even a repeat tap needs a new sighting.
    this.lastAt = undefined
    this.atHome = undefined
    if (!(await this.point(...at, { confirm: true, signal }))) throw coded(new InputError(this.unmeasuredTap), "pointer_unseen", "iphone.input")
    await this.sendInput("click", signal)
  }

  /** Why a tap with the default travel clicked nothing, and the command that measures it. */
  private get unmeasuredTap(): string {
    return `nothing was tapped: the pointer was not seen on the place, and the pointer travel of iphone:${this.saved.name} is not measured (another iPhone's could put the tap far off). On the iPhone, go to the Home Screen and run \`${this.measureCommand}\`, then tap again`
  }

  /**
   * A tap at (x, y) on a frame of `size`, the size the caller found its place on. It clicks only once a look
   * of that size shows the pointer on the place, and `check` (when given) passes on that look and on where the
   * pointer is on it, in its pixels: the click lands there. When a frame on the way has another size, the
   * pointer cannot be found there or is still off after the corrections, `check` throws, or `signal` is aborted
   * before the click, nothing is clicked.
   */
  async tapConfirmed(
    x: number,
    y: number,
    [width, height]: readonly [number, number],
    signal?: AbortSignal,
    check?: (frame: Uint8Array, pointer: [x: number, y: number]) => Promise<void>,
    box?: Box,
  ): Promise<void> {
    const inside = box && { left: (box.left * 1000) / width, top: (box.top * 1000) / height, right: (box.right * 1000) / width, bottom: (box.bottom * 1000) / height }
    const there = await this.point((x * 1000) / width, (y * 1000) / height, { confirm: true, signal, size: [width, height], inside })
    if (!there) throw coded(new InputError(POINTER_UNSEEN), this.unseenCode(), "iphone.input")
    // What is under the pointer is checked on the very picture that showed it there, and nothing waits after that.
    await check?.(there.frame, [(there.at[0] * width) / 1000, (there.at[1] * height) / 1000])
    signal?.throwIfAborted()
    await this.input("click")
    this.lastAt = { at: there.at, moves: this.moves, time: Date.now() }
    this.lastTap = { at: there.at, time: Date.now() }
  }

  /**
   * Whether iOS's own Screen Recording is running: its red pill behind the clock at the top left of the picture, or, on a
   * phone with a Dynamic Island, right of the island (the indicator iOS draws on the status bar while it records).
   */
  async recording(): Promise<boolean> {
    const png = await new Bun.Image(await this.frame()).resize(300, 650, { fit: "fill" }).png({ compressionLevel: 0 }).bytes()
    // On a phone with a Dynamic Island the red pill is right of the island, not behind the clock.
    return redShare(png, { left: 0.02, top: 0, right: 0.45, bottom: 0.05 }) > 0.08 || redShare(png, { left: 0.66, top: 0.02, right: 0.78, bottom: 0.055 }) > 0.04
  }

  /** Where the Screen Recording button was, in thousandths, when a recording was started with the mirroring paused (`pauseMirroring`). */
  private pausedRecording?: { spot: [number, number]; rowJustRead: boolean; usb: boolean }

  /** Whether a recording is running: seen by its red indicator, or, with the mirroring paused, as this server began it. */
  async recordingNow(): Promise<boolean> {
    return this.pausedRecording ? true : this.mirroring && (await this.recording())
  }

  /**
   * Start (`on`) or stop iOS's Screen Recording from Control Centre: the tile is found by the model on the opened
   * Control Centre and tapped with the pointer, and the red indicator must then be seen (or gone) before this says
   * it worked. Nothing else is tried when it does not: no other way of recording stands in for it.
   *
   * iOS refuses to record while the screen is mirrored ("Not available when AirPlay, CarPlay, Restrictions, or screen
   * mirroring is active"): that is said as it is, unless `pauseMirroring` is given. Then, while the phone still mirrors,
   * the button's place and the way back to mirroring are read; mirroring is ended from Control Centre, the button is
   * tapped by place with nothing looked at, and when the recording is stopped (by place again) the phone mirrors again.
   */
  async setRecording(on: boolean, signal?: AbortSignal, pauseMirroring = false, usb = false): Promise<string | undefined> {
    if (this.pausedRecording) {
      if (on) throw coded(new InputError("the screen is being recorded already (it was started with the mirroring paused)"), "input_invalid", "iphone.input")
      return this.stopPaused(signal)
    }
    if (!this.mirroring && !on) throw coded(new InputError("this server did not start a recording with the mirroring paused, and with no mirroring there is no picture to look for the red indicator on"), "input_invalid", "iphone.input")
    if ((await this.recording()) === on) throw coded(new InputError(on ? "the screen is being recorded already (the red indicator is on the status bar)" : "no screen recording is running (no red indicator on the status bar)"), "input_invalid", "iphone.input")
    if (!this.locate) throw coded(new InputError("finding the Screen Recording button needs Manina's model: sign in with `manina login`"), "model_not_connected", "iphone.input")
    if (on && pauseMirroring) return void (await this.startPaused(signal, usb))
    const tell = on ? "start" : "stop"
    await this.home(signal)
    await openControlCentre(this.hands())
    const frame = await this.frame()
    signal?.throwIfAborted()
    const spot = await this.locate(frame, "the Screen Recording tile in the Control Centre grid: a rounded square tile with a white ring and a dot inside it (not the round floating AssistiveTouch button at the right edge)")
    if (!spot) throw coded(new InputError(`could not ${tell} the screen recording: no Screen Recording button on Control Centre. Add it under Settings > Control Centre (Screen Recording), then try again`), "text_not_found", "iphone.input")
    logLine(`iphone:${this.saved.name}: recording button found at ${spot.join(",")} of the picture`)
    await this.tapAt(...spot, signal)
    // Starting counts 3, 2, 1 first; the recording runs on when Control Centre is shut.
    await Bun.sleep(on ? 1500 : 600)
    let seen: Token[] = []
    for (let look = 0; look < 4 && on; look++) {
      seen = await this.textOn(await this.frame()).catch(() => [] as Token[])
      if (/not\s*available\s*when/i.test(seen.map((t) => t.text).join(" ")) || (await this.recording())) break
      await Bun.sleep(700)
    }
    logLine(`iphone:${this.saved.name}: after the tap the screen reads: ${seen.map((t) => t.text).join(" ").slice(0, 200)}`)
    const refused = seen.find((t) => /^ok$/i.test(t.text.trim()) && t.top > 0.3)
    if (on && /not\s*available\s*when/i.test(seen.map((t) => t.text).join(" "))) {
      if (refused) await this.tapAt(Math.round(((refused.left + refused.right) / 2) * 1000), Math.round(((refused.top + refused.bottom) / 2) * 1000), signal).catch(() => {})
      await this.input("home")
      throw coded(new InputError('iOS does not record the screen while it is mirrored: it says "Not available when AirPlay, CarPlay, Restrictions, or screen mirroring is active". Nothing was recorded. `--pause-mirroring` ends the mirroring for the recording and starts it again after (nothing can be looked at in between)'), "phone_couldnt", "iphone.input")
    }
    await this.input("home")
    for (let look = 0; look < 14; look++) {
      await Bun.sleep(700)
      signal?.throwIfAborted()
      if ((await this.recording()) === on) return
    }
    throw coded(new InputError(`could not ${tell} the screen recording: the red indicator ${on ? "did not appear" : "did not go"} on the status bar. Look with \`manina iphone shot FILE\``), "phone_couldnt", "iphone.input")
  }

  /** Control Centre opened with nothing looked at and the button tapped at its place. */
  private async tapRecordBlind(spot: [number, number]): Promise<void> {
    const hands = this.hands()
    await this.input("home")
    await Bun.sleep(900)
    await openControlCentre(hands)
    await hands.aim(...spot)
    await this.input("click")
    await Bun.sleep(1500)
    await this.input("home")
  }

  private async startPaused(signal?: AbortSignal, usb = false): Promise<void> {
    if (!this.mirroring) throw coded(new InputError("--pause-mirroring needs the phone to mirror now (it is read while it does)"), "input_invalid", "iphone.input")
    // Read again now, whatever was kept: the row is tapped blind when the recording ends, so it must be where the list is now.
    const rowJustRead = await this.learnWayBack(signal)
    if (!this.saved.wayBack) throw coded(new InputError("nothing was changed: the way back to mirroring (Screen Mirroring and this receiver in Control Centre) could not be read, so mirroring could not be started again after the recording"), "phone_couldnt", "iphone.input")
    const hands = this.hands()
    await this.home(signal)
    await openControlCentre(hands)
    signal?.throwIfAborted()
    const opened = await this.frame()
    const found = await this.locate!(opened, "the Screen Recording tile in the Control Centre grid: a rounded square tile with a white ring and a dot inside it (not the round floating AssistiveTouch button at the right edge)")
    if (!found) throw coded(new InputError("could not start the screen recording: no Screen Recording button on Control Centre. Add it under Settings > Control Centre (Screen Recording), then try again"), "text_not_found", "iphone.input")
    const spot = found
    const tile = mirrorIcon(await this.gray(opened)) ?? tileOf(await this.textOn(opened)) ?? (await this.locate!(opened, MIRROR_TILE))
    if (!tile) throw coded(new InputError("nothing was changed: Screen Mirroring was not found in Control Centre"), "text_not_found", "iphone.input")
    await hands.aim(...tile)
    await this.input("click")
    await Bun.sleep(1500)
    const words = await this.textOn(await this.frame())
    // A reader that gives each word alone (Windows' does) has "Stop" and "Mirroring" on the same line.
    const first = words.find((t) => /^stop$/i.test(t.text.trim()) && t.top > 0.5)
    const second = first && words.find((t) => /^mirroring$/i.test(t.text.trim()) && Math.abs(t.top - first.top) < 0.02 && t.left > first.left)
    const stop = words.find((t) => STOP_MIRRORING.test(t.text)) ?? (first && second ? { left: first.left, right: second.right, top: first.top, bottom: first.bottom, text: "Stop Mirroring" } : undefined)
    if (!stop) throw coded(new InputError("nothing was changed: the Stop Mirroring button was not read on the Screen Mirroring list"), "text_not_found", "iphone.input")
    // The click ends the picture: what the tap says afterwards of a picture gone is the mirroring ending, as asked.
    await this.tapAt(Math.round(((stop.left + stop.right) / 2) * 1000), Math.round(((stop.top + stop.bottom) / 2) * 1000), signal).catch((error) => {
      // Whatever the tap says of the connection after its click is the ending of the mirroring; if it did not end, the wait below says so.
      logLine(`iphone:${this.saved.name}: Stop Mirroring tap: ${error instanceof Error ? error.message.slice(0, 120) : String(error)}`)
    })
    logLine(`iphone:${this.saved.name}: recording with the mirroring paused: Stop Mirroring tapped`)
    for (let i = 0; i < 20 && this.mirroring; i++) await Bun.sleep(500)
    if (this.mirroring) throw coded(new InputError("could not pause the mirroring: the phone still mirrors after Stop Mirroring was tapped"), "phone_couldnt", "iphone.input")
    // From here on nothing is mirrored: Control Centre is looked at through the pictures the command takes over USB.
    this.usbLooks = usb
    try {
      await this.tapRecordBlind(spot)
    } catch (error) {
      this.usbLooks = false
      throw error
    }
    logLine(`iphone:${this.saved.name}: recording with the mirroring paused: the button tapped at ${spot.join(",")}`)
    this.pausedRecording = { spot, rowJustRead, usb }
  }

  private async stopPaused(signal?: AbortSignal): Promise<string | undefined> {
    const { spot, rowJustRead, usb } = this.pausedRecording!
    signal?.throwIfAborted()
    this.usbLooks = usb
    await this.tapRecordBlind(spot).catch((error) => {
      this.usbLooks = false
      throw error
    })
    this.pausedRecording = undefined
    // The recording ends with a banner and a file in Photos; the way back is the one read before.
    await Bun.sleep(1500)
    const back = await this.mirrorBack(rowJustRead).catch((): { ok: false; step: string } => ({ ok: false, step: "error" }))
    this.usbLooks = false
    // The tap is blind: it is read back once the picture is there. The red indicator still on means it missed; the button
    // is tapped again then, never otherwise (a tap on a recording that has ended would start a new one).
    for (let retry = 0; retry < 3 && back.ok && (await this.recording().catch(() => false)); retry++) {
      logLine(`iphone:${this.saved.name}: the recording is still running after the stop tap: tapping the button again (${retry + 1})`)
      await this.tapRecordBlind(spot)
      await Bun.sleep(1500)
    }
    if (back.ok && (await this.recording().catch(() => false))) return "the recording may still be running: the red indicator is still on the status bar after three taps on the button"
    // The recording is made and kept either way: what is not restored is said, not made into a failure.
    if (!back.ok) this.doubtWayBack()
    if (!back.ok) return `the recording was stopped, but mirroring did not start again (${back.step}): choose ${this.listed} under Screen Mirroring on the phone`
  }

  /** The phone for a client that chooses its own actions. Back finds no arrow with a model (`goBack`). */
  unaided(): DirectDevice {
    return {
      name: this.name,
      id: this.id,
      source: this.source,
      aim: this.aim,
      verify: () => this.verify(),
      used: () => this.used(),
      calibration: () => this.calibration(),
      pictureAge: () => this.pictureAge(),
      frame: () => this.frame(),
      tap: (x, y, signal) => this.pointerTap(x, y, signal),
      tapConfirmed: (x, y, size, signal, check, box) => this.tapConfirmed(x, y, size, signal, check, box),
      homeFrame: (signal) => this.homeFrame(signal),
      press: (x, y, ms) => this.pointerPress(x, y, ms),
      drag: (x, y, toX, toY, hold, signal, dwell, slider) => this.pointerDrag(x, y, toX, toY, hold, signal, dwell, slider),
      swipe: (direction) => this.pointerSwipe(direction),
      back: (signal) => this.goBack(undefined, signal),
      home: (signal) => this.home(signal),
      type: (text, signal, options) => this.type(text, signal, options),
      paste: (text) => this.paste(text),
      pressKey: (key) => this.pressKey(key),
      doubleTap: (x, y) => this.pointerDoubleTap(x, y),
      hover: (x, y, signal) => this.pointerHover(x, y, signal),
      chord: (combo) => this.chord(combo),
      stroke: (path, hold, duration, signal, carry) => this.pointerStroke(path, hold, duration, signal, carry, true),
      switcher: () => this.switcher(),
    }
  }

  async pinch(x: number, y: number, scale: number, signal?: AbortSignal): Promise<void> {
    if (!this.touching || !(scale > 0) || !Number.isFinite(scale) || scale === 1) throw new UnsupportedError()
    const { width } = await new Bun.Image(await this.frame()).metadata()
    const span = Math.min(width * 0.28, x, width - 1 - x)
    if (span < 20) throw new UnsupportedError()
    const start = scale > 1 ? span / scale : span
    const end = scale > 1 ? span : span * scale
    await this.touch([[x - start, y], [x - end, y]], { hold: 20, duration: 300, signal, second: [[x + start, y], [x + end, y]] })
  }

  async hover(x: number, y: number, signal?: AbortSignal): Promise<void> {
    if (!this.touching) await this.pointerHover(x, y, signal)
  }

  private async pointerHover(x: number, y: number, signal?: AbortSignal): Promise<void> {
    await this.point(...(await this.thousandths(x, y)), { signal })
  }

  async doubleTap(x: number, y: number, signal?: AbortSignal): Promise<void> {
    if (!this.touching) return this.pointerDoubleTap(x, y)
    await this.touch([[x, y]], { hold: 50, signal })
    await Bun.sleep(58)
    await this.touch([[x, y]], { hold: 50, signal })
  }

  private async pointerDoubleTap(x: number, y: number): Promise<void> {
    await this.pointerTapAt(...(await this.thousandths(x, y)))
    await Bun.sleep(58)
    await this.input("click")
  }

  /** Keys of the Bluetooth keyboard pressed together ("cmd+space", "esc"), as `Pointer.run` takes a `key`. */
  async chord(combo: string): Promise<void> {
    await this.input("key " + combo)
  }

  /** The App Switcher: Home pressed twice. */
  async switcher(): Promise<void> {
    await this.input(`consumer ${MENU_KEY}`)
    await Bun.sleep(85)
    await this.input(`consumer ${MENU_KEY}`)
  }

  /**
   * The pointer to the first place of `path` (pixels of the frame now), the button down for `hold` ms, the pointer
   * moved through the other places in at least `duration` ms, then released. Only a drag (`carry`) needs the
   * start checked against the picture. A swipe moves the page wherever it starts.
   */
  async stroke(path: readonly (readonly [number, number])[], hold: number, duration: number, signal?: AbortSignal, carry = false, settle = false): Promise<void> {
    if (this.touching && path.length >= 2) return this.touch(path, { hold, duration, signal })
    return this.pointerStroke(path, hold, duration, signal, carry, settle)
  }

  private async pointerStroke(path: readonly (readonly [number, number])[], hold: number, duration: number, signal?: AbortSignal, carry = false, settle = false): Promise<void> {
    const [start] = path
    if (!start || path.length < 2) throw new InputError("a stroke goes through two places or more")
    const { width, height } = await new Bun.Image(await this.frame()).metadata()
    const [, across, down] = this.travel()
    // Skydive scrolls by both swiping and dragging. The run loop already sets its own pace.
    // Match the 10-unit reports used to calibrate pointer travel and the local scroll pace (70 ms per 4%
    // of the screen). Larger reports accelerate the pointer even at the slower pace.
    const end = path.at(-1)!
    const dy = Math.abs(end[1] - start[1])
    const scroll = settle && dy > Math.abs(end[0] - start[0])
    if (scroll) duration = Math.max(duration, 120 + (900 * dy) / height)
    const nodes = path.map(([x, y]) => [Math.round(((x - start[0]) * across) / width), Math.round(((y - start[1]) * down) / height)] as const)
    let length = 0
    for (let i = 1; i < nodes.length; i++) length += Math.hypot(nodes[i]![0] - nodes[i - 1]![0], nodes[i]![1] - nodes[i - 1]![1])
    if (length <= 8 || length >= 4 * Math.hypot(across, down)) throw new InputError("a stroke that short or that long is not made")
    await this.point((start[0] * 1000) / width, (start[1] * 1000) / height, { correct: carry, signal })
    signal?.throwIfAborted()
    await this.input("press")
    try {
      await Bun.sleep(hold)
      const began = performance.now()
      let gone = 0
      for (let i = 1; i < nodes.length; i++) {
        const [dx, dy] = [nodes[i]![0] - nodes[i - 1]![0], nodes[i]![1] - nodes[i - 1]![1]]
        const dist = Math.hypot(dx, dy)
        const steps = Math.max(1, Math.ceil(dist / (scroll ? 10 : 26)))
        let [px, py] = [0, 0]
        for (let j = 1; j <= steps; j++) {
          signal?.throwIfAborted()
          const [x, y] = [Math.round((dx * j) / steps), Math.round((dy * j) / steps)]
          const at = gone + (dist * j) / steps
          // iOS can still fling on a paused release. Slow the last few reports as well.
          const brake = scroll && length - at < 25
          if (x !== px || y !== py) await this.input(`move ${x - px} ${y - py} ${brake ? 1 : 40}`)
          ;[px, py] = [x, y]
          const wait = began + (at * duration) / length - performance.now()
          if (wait > 1) await Bun.sleep(wait)
        }
        gone += dist
      }
      if (scroll) await Bun.sleep(100)
      else if (carry) await Bun.sleep(90)
    } finally {
      await this.input("release")
    }
  }

  async press(x: number, y: number, ms: number, signal?: AbortSignal): Promise<void> {
    if (this.touching) return this.touch([[x, y]], { hold: ms, signal })
    return this.pointerPress(x, y, ms)
  }

  private async pointerPress(x: number, y: number, ms: number): Promise<void> {
    await this.point(...(await this.thousandths(x, y)))
    await this.input(`press_for ${ms}`)
    await Bun.sleep(ms + 150) // the button is let go by a timer: the next command waits for it
  }

  /**
   * The pointer to (x, y), the button held down, then moved to (toX, toY) and let go after `dwell`. What it pressed
   * on is followed on the screen (`dragging.ts`), and the pointer is brought onto (toX, toY) from where that is seen:
   * on our test 13 Pro, the one long move went 5 to 8% short of what the travel says, and an icon was dropped half a
   * row above the Dock icon it was meant for. Once it is seen that nothing came along (a press on an icon whose
   * long-press menu was open closes the menu, and the icon stays), the drag is made once more from the start.
   */
  async drag(x: number, y: number, toX: number, toY: number, hold: number, signal?: AbortSignal, dwell = 150, slider = false): Promise<void> {
    if (this.touching) return this.touch([[x, y], [toX, toY]], { hold, duration: 300, dwell, signal })
    return this.pointerDrag(x, y, toX, toY, hold, signal, dwell, slider)
  }

  private async pointerDrag(x: number, y: number, toX: number, toY: number, hold: number, signal?: AbortSignal, dwell = 150, slider = false): Promise<void> {
    const { width, height } = await new Bun.Image(await this.frame()).metadata()
    const from: [number, number] = [Math.round((x * 1000) / width), Math.round((y * 1000) / height)]
    const to: [number, number] = [Math.round((toX * 1000) / width), Math.round((toY * 1000) / height)]
    for (let attempt = 0; ; attempt++) {
      const there = await this.point(...from)
      const patch = patchAt(await this.gray(there?.frame ?? (await this.frame())), ...from)
      // A slider's knob is never seen where it went (the track behind it changes colour), and going back undid every
      // slide (on our test iPhone 15, Idle Opacity in AssistiveTouch): told it is one, the drag lets go where it went.
      if (!(await this.dragOnce(from, to, slider ? undefined : patch, hold, dwell, signal, attempt === 0))) return
      logLine(`drag: nothing came along from ${from.join(",")}: pressed again`)
      await Bun.sleep(DRAG_AGAIN_MS)
    }
  }

  /** One drag (`drag`): true when nothing came along and it was let go where it pressed, to be pressed again. */
  private async dragOnce(from: [number, number], to: [number, number], patch: Patch | undefined, hold: number, dwell: number, signal: AbortSignal | undefined, retry: boolean): Promise<boolean> {
    const [, across, down] = this.travel()
    const units = (a: [number, number], b: [number, number]) => [Math.round(((b[0] - a[0]) * across) / 1000), Math.round(((b[1] - a[1]) * down) / 1000)] as const
    const part = (share: number): [number, number] => [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share]
    let at = from
    const moveTo = async (next: [number, number], step: number) => {
      const [dx, dy] = units(at, next)
      if (dx || dy) await this.input(`move ${dx} ${dy} ${step}`)
      at = next
    }
    const far = Math.hypot(to[0] - from[0], to[1] - from[1])
    await this.input("press")
    try {
      await Bun.sleep(hold)
      signal?.throwIfAborted()
      // A small first part slowly, the rest in three parts without a stop: an icon comes up and its menu goes in the
      // one touch that opened the menu (a longer slow part slid over the menu's buttons instead); and on our test
      // 13 Pro, an icon held still for a second over the Home Screen on the way made no folder where it was dropped.
      await moveTo(part(Math.min(1, DRAG_FIRST / Math.max(1, far))), 2)
      const start = at
      for (let i = 1; i <= 3; i++) await moveTo([start[0] + ((to[0] - start[0]) * i) / 3, start[1] + ((to[1] - start[1]) * i) / 3], 10)
      // Over the place, it is looked for: on by what is still off (one long move went 5 to 8% short). Still where it
      // was pressed, nothing came along: back there before letting go (a page dragged down opens Search).
      const seen = patch && (await this.follow(patch, to, signal, 3))
      logLine(`drag: ${seen ? "seen at " + seen.map(Math.round).join(",") : "not seen"} for ${to.join(",")}`)
      if (seen && Math.hypot(...units(seen, to)) > DRAG_OFF) {
        at = seen
        await moveTo(to, 10)
      }
      // Not seen there: nothing came along (an icon still in its long-press menu is drawn larger, and is not found
      // where it was either), and the pointer is back where it pressed before it is let go, whether or not it presses
      // again. Let go elsewhere, it chooses what it is over: on our test 13 Pro, a long-press menu that stayed open
      // had the pointer let go over its Remove App, and over Cellular in Settings' menu.
      if (!seen && patch && far > DRAG_CHECKED) {
        await moveTo(from, 10)
        await Bun.sleep(DRAG_LOOK_MS)
        if (retry) return true
        logLine(`drag: nothing came along from ${from.join(",")}`)
        return false
      }
      await Bun.sleep(dwell)
      return false
    } finally {
      await this.input("release")
    }
  }

  /**
   * Where the patch is near `near` once it stands still: what a drag carries comes after the pointer, and was seen a
   * third of the way behind it 300 ms after a move. Looked at until two looks agree, `looks` at most.
   */
  private async follow(patch: Patch, near: [number, number], signal?: AbortSignal, looks = 6): Promise<[number, number] | undefined> {
    let last: [number, number] | undefined
    for (let look = 0; look < looks; look++) {
      await Bun.sleep(DRAG_LOOK_MS / 2)
      signal?.throwIfAborted()
      const seen = findPatch(patch, await this.gray(await this.frame()), ...near, 0.3)
      if (seen && last && Math.hypot(seen[0] - last[0], seen[1] - last[1]) < 6) return seen
      last = seen
    }
    return last
  }

  async swipe(direction: Direction, _width?: number, _height?: number, signal?: AbortSignal): Promise<void> {
    if (this.touching) {
      const [x, y, tx, ty] = swipePath(direction, 1000, 1000)
      return this.touch([[x, y], [tx, ty]], { duration: 240, signal, normalized: true })
    }
    return this.pointerSwipe(direction)
  }

  private async pointerSwipe(direction: Direction): Promise<void> {
    const [dx, dy] = FLICKS[direction]
    await this.point(500 - Math.floor(dx / 2), 500 - Math.floor(dy / 4), { correct: false })
    await this.input(`flick ${this.scaled(dx, dy).join(" ")} 10`)
  }

  /** This phone's ways that worked, kept in iphone.json. */
  private remember(ways: Saved["ways"]) {
    this.save({ ways: { ...this.saved.ways, ...ways } })
  }

  /** The screen now, as the picture and its thumbnail. */
  private async look(): Promise<{ frame: Uint8Array; thumb: Gray }> {
    const frame = await this.frame()
    return { frame, thumb: await this.gray(frame, true) }
  }

  /**
   * Whether the screen comes to differ from `before` within CHANGE_MS, in more than CHANGED of its thumbnail (more
   * than the pointer, the clock and the AssistiveTouch button), looked at about ten times a second, and still does
   * once it stands still; and the last picture looked at. An edge swipe given up slides the page partly over and
   * back: back reported done then, from a picture on the way, and the page stayed (one Windows swipe in ten).
   */
  private async changes(before: Gray, signal?: AbortSignal, within = CHANGE_MS): Promise<{ changed: boolean; frame: Uint8Array }> {
    const end = Date.now() + within
    let moving: Gray | undefined
    // The same picture again is no new one (Windows' come up to 250 ms late): a page caught halfway, as an edge swipe
    // given up slides back, looked still on two of them. It is taken for still once no new one came for longer than
    // the lag: a screen that moves brings new ones.
    let [last, since] = [undefined as Uint8Array | undefined, Date.now()]
    for (;;) {
      await Bun.sleep(100)
      signal?.throwIfAborted()
      const now = await this.look()
      const same = last !== undefined && Buffer.from(last.buffer, last.byteOffset, last.byteLength).equals(now.frame)
      if (same && Date.now() - since <= this.pictureLag) continue
      if (!same) [last, since] = [now.frame, Date.now()]
      const changed = changedShare(before, now.thumb) > CHANGED
      // Changed: looked at until two pictures in a row agree (or the time is up), and that one decides.
      if (moving && (changedShare(moving, now.thumb) <= CHANGED || Date.now() >= end)) return { changed, frame: now.frame }
      if (changed || moving) moving = now.thumb
      else if (Date.now() >= end) return { changed: false, frame: now.frame }
    }
  }

  /**
   * To the Home Screen: the Home key first (`HomeWay`), then the flick when the screen did not change. The key is
   * tried first even where the flick was kept: made on the Home Screen, or on the App Switcher, the flick opens the
   * App Switcher and counts as a change (seen on our test phone on Windows, where the Search button is not always
   * read). On a phone where the key was seen to work, a key that changed nothing is taken for the Home Screen and no
   * flick is made. A way that changed the screen is the one kept. Otherwise a screen that did not change is the Home
   * Screen already when its Search button is read there; else nothing came of any way, and it says so (NoEffectError).
   */
  async home(signal?: AbortSignal): Promise<void> {
    const session = this.session
    const guard = () => this.checkSession(session, signal)
    const known = this.saved.ways?.home
    let before = (await this.look()).thumb
    for (const way of HOME_WAYS) {
      if (way === "flick" && known === "key") return
      guard()
      if (way === "key") await this.enqueue(`consumer ${MENU_KEY}`, guard)
      else if (this.touching) await this.touch([[500, 1000], [500, 300]], { duration: 180, signal, normalized: true })
      else {
        await this.point(500, 1000, { correct: false, signal, guard })
        guard()
        await this.enqueue("move 0 120 10", guard) // into the bottom edge, where the bar takes the press
        guard()
        await this.enqueue("flick 0 -1000 40", guard)
      }
      // The Home key's animation starts at once: no change in 0.6 s (and the picture's lag) is none, not 1.2 s,
      // and on the Home Screen already, before every app is opened, the key changes nothing.
      const seen = await this.changes(before, signal, way === "key" ? HOME_CHANGE_MS + this.pictureLag : CHANGE_MS)
      guard()
      if (seen.changed) {
        if (way !== known) {
          this.remember({ home: way })
          guard()
        }
        this.homeSent = this.sent
        return
      }
      const words = await this.textOn(seen.frame, signal)
      guard()
      if (homeScreen(words)) return void (this.homeSent = this.sent)
      // An app's first-run question (location, contacts, wireless data) holds Home, and only a finger answers it.
      const asks = permissionAlert(words)
      if (asks) throw coded(new NoEffectError(`iOS asks "${asks}" and holds Home until it is answered: tap your answer on the phone with a finger, then \`manina home\` again`), "no_effect", "iphone.input")
      before = await this.gray(seen.frame, true)
    }
    throw coded(new NoEffectError(NO_HOME), "no_effect", "iphone.input")
  }

  back(signal?: AbortSignal): Promise<void> {
    return this.goBack(this.locate, signal)
  }

  async pressKey(key: "enter" | "backspace"): Promise<void> {
    await this.input("key " + key)
  }

  async locked(signal?: AbortSignal): Promise<boolean> {
    return lockScreen(await this.textOn(await this.frame(), signal))
  }

  async shows(text: string, signal?: AbortSignal): Promise<boolean> {
    return inField(await this.textOn(await this.frame(), signal), text.normalize("NFC"), this.placed) === "seen"
  }

  /** The question of an iOS permission alert on the screen now, or undefined. No tap of the pointer answers one. */
  async blocked(signal?: AbortSignal): Promise<string | undefined> {
    return permissionAlert(await this.textOn(await this.frame(), signal))
  }

  /**
   * Back. The back arrow `locate` finds (a run's), when it finds one, is tapped: in a pager (a photo preview) the
   * edge swipe turns the page instead. Else the ways of `BackWay` in turn until the screen changes: the edge swipe
   * first, unless this phone was seen not to take it. Nothing changed: NoEffectError.
   */
  private async goBack(locate?: Locator, signal?: AbortSignal): Promise<void> {
    const first = await this.look()
    const spot = await locate?.(first.frame, "the back arrow or close button at the top left corner")
    if (spot) {
      try {
        return await this.tapAt(...spot, signal)
      } catch (error) {
        // No click went out. Avoid an edge swipe here, which can change the item in a pager.
        const failure = codeOf(error)
        if (failure?.code !== "pointer_unseen" || failure.stage !== "iphone.input" || this.touching) throw error
        if ((await this.changes(first.thumb, signal)).changed) return
        signal?.throwIfAborted()
        await this.input("key cmd+[")
        if ((await this.changes(first.thumb, signal)).changed) return
        throw error
      }
    }
    const known = this.saved.ways?.back
    let { frame, thumb: before } = first
    let swiped = false
    // The way that worked here before goes first; the edge swipe is still tried when it does nothing (another app).
    for (const way of !this.touching && known === "arrow" ? (["arrow", "edge", "keys"] as const) : (["edge", "arrow", "keys"] as const)) {
      signal?.throwIfAborted()
      if (way === "edge" && this.touching) {
        await this.touch([[0, 500], [750, 500]], { duration: 240, signal, normalized: true })
        swiped = true
      } else if (way === "edge") {
        await this.point(0, 500, { correct: false })
        await this.input(`flick ${this.scaled(400, 0).join(" ")} 20`) // the edge swipe that goes back
        // Home while the page goes: the next tap starts from there with no wait (`homeFrame`).
        await this.input("home")
        swiped = true
      } else if (way === "arrow") {
        const arrow = backButton(await this.textOn(frame, signal), await this.gray(frame))
        if (!arrow) continue
        await this.tapAt(...arrow)
      } else await this.input("key cmd+[")
      const seen = await this.changes(before, signal)
      if (seen.changed) {
        if (way === "edge" && known !== "edge") this.remember({ back: "edge" })
        if (way === "arrow" && swiped && known !== "arrow") this.remember({ back: "arrow" })
        return
      }
      frame = seen.frame
      before = await this.gray(frame, true)
    }
    throw coded(new NoEffectError(NO_BACK), "no_effect", "iphone.input")
  }

  /**
   * Home, Spotlight, the app's name on the keyboard, then a tap on its icon in the results. An app with an English
   * name (spotlightName) is searched by it, and by the name it was asked by only when that finds no app.
   */
  readonly opensHeld = true

  async open(app: string, signal?: AbortSignal, nextStep?: string, held?: Promise<{ next?: string } | false>): Promise<void> {
    // Held: everything up to the last key or tap is done, then it waits; told not to go on, Escape closes Spotlight.
    let ready: Promise<boolean> | undefined
    const go = held && (() => (ready ??= held.then(async (to) => {
      if (to === false) return this.sendInput("key esc", signal).then(() => false)
      nextStep = to.next
      return true
    })))
    await this.launch(app, signal, go)
    if (go && !(await go())) return
    // Settings can resume in General > About. Its Bluetooth address is not the Bluetooth row to open.
    // Leave only recognised pages, only for a route explicitly starting with a Settings root row.
    if (!/^(settings|设置)$/i.test(app.trim()) || !nextStep) return
    const target = /^(?:tap |open |select |点击|轻点|打开|进入)\s*(bluetooth|蓝牙|battery|电池|wi-fi|无线局域网|general|通用)[.。]?$/i.exec(nextStep.trim())?.[1]
    if (!target) return
    for (let depth = 0; depth < 2; depth++) {
      await Bun.sleep(850)
      signal?.throwIfAborted()
      const tokens = await this.read()
      if (permissionAlert(tokens)) return
      const title = tokens.find((t) =>
        t.top < 0.14 && Math.abs((t.left + t.right) / 2 - 0.5) < 0.1 && /^(about|关于本机|general|通用)$/i.test(t.text.trim()),
      )
      if (!title || (/^(general|通用)$/i.test(title.text.trim()) && /^(general|通用)$/i.test(target))) return
      // These are navigation lists. Use the system back gesture without a model lookup for the arrow.
      await this.goBack(undefined, signal)
    }
  }

  private async launch(app: string, signal?: AbortSignal, go?: () => Promise<boolean>): Promise<void> {
    const english = spotlightName(app)
    // Asked by the English name already: its icon on a phone in Chinese may carry the Chinese one.
    const chinese = Object.keys(IOS_ENGLISH).find((name) => IOS_ENGLISH[name]!.toLowerCase() === app.trim().toLowerCase()) ?? chineseName(app)
    if (english === app) return this.openAs(app, chinese ?? app, signal, go)
    try {
      return await this.openAs(english, app, signal, go)
    } catch (error) {
      if (codeOf(error)?.code !== "app_not_found") throw error
      return this.openAs(app, app, signal, go)
    }
  }

  /**
   * The focus seen right before typing: `seen` holds on a picture of the screen, and one taken just after it shows the
   * same screen; one that changed (more than CHANGED) is read again. A keyboard still coming up is waited for, up to
   * FOCUS_LOOKS reads. Not seen: undefined, and nothing is to be typed. `moving`: Spotlight, whose suggestions go on
   * coming in under its field while its keyboard stands: seen up on every look, it is taken on the last one.
   */
  private async focusSeen(seen: (tokens: Token[]) => boolean, signal?: AbortSignal, moving = false): Promise<Token[] | undefined> {
    let held = 0
    for (let look = 0; look < FOCUS_LOOKS; look++) {
      if (look > 0) await Bun.sleep(FOCUS_WAIT_MS)
      signal?.throwIfAborted()
      const before = (await this.look()).thumb
      const tokens = await this.read(signal)
      if (!seen(tokens)) continue
      if (changedShare(before, (await this.look()).thumb) <= CHANGED) return tokens
      held++
      if (moving && held === FOCUS_LOOKS) {
        logLine("Spotlight up on every look while its results still came in: taken as it is")
        return tokens
      }
      logLine("the screen changed while the focus was read: read again")
    }
    logLine("no focus seen: nothing typed")
    return undefined
  }

  /** Open, searching for `app`; its icon in the results may be labelled `app` or `label` (微信 for WeChat). */
  private async openAs(app: string, label: string, signal?: AbortSignal, go?: () => Promise<boolean>): Promise<void> {
    // Held (`open`): told not to go on, nothing more is done.
    const goOn = async () => !go || (await go())
    signal?.throwIfAborted()
    if (!keysFor(app)) throw coded(new InputError(`no keys for the app "${app}"`), "no_keys_for_app", "iphone.open")
    // Cmd+Space brings Spotlight up on the Home Screen only, and one way home may just close a sheet.
    let named = false
    let cleared = 0
    // What the focus was seen on, right before the name is typed (`focusSeen`): Spotlight up, its field taking keys.
    let focus: Token[] | undefined
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted()
      if (attempt === 3) {
        // Spotlight never taken as up: the app's icon on the Home Screen, by its label read there, before giving up.
        if (await this.openFromHome([app, label], signal, goOn)) return
        throw coded(new InputError("Spotlight did not come up"), "spotlight_failed", "iphone.open", { retries: 2 })
      }
      // Gone Home just before with nothing sent since (a run that opens an app starts from the Home Screen): not Home
      // again, which cost 1.5-2 s on our test 13 Pro before every app a run opened. Where it is read, the Home Screen
      // is used as it is. Or it is Spotlight, which iOS 26 brings back on the way Home after an app opened from it:
      // its own results under their headings, and its keyboard, are no app's text field, and the name is typed there
      // (what is in the field is cleared first, as always).
      let shown: Uint8Array | undefined
      let read: Token[] = []
      if (attempt === 0 && this.homeSent === this.sent) {
        shown = await this.frame()
        read = await this.textOn(shown, signal)
        let found = homeScreen(read) ? "the Home Screen" : spotlightUp(read) ? "Spotlight" : undefined
        // Neither, read while the way home still moved (Spotlight coming back with its keyboard): looked at again once
        // it stands still. Home on Spotlight closes it, and Cmd+Space then does nothing for about 1.3 s. A picture that
        // did not move is not read again: on our test PC the Home Screen's Search button is never read, and reading a
        // still Home Screen twice cost every open 0.8 s.
        if (!found && changedShare(await this.gray(shown, true), (await this.look()).thumb) > CHANGED) {
          await this.stillPicture()
          shown = await this.frame()
          read = await this.textOn(shown, signal)
          found = homeScreen(read) ? "the Home Screen" : spotlightUp(read) ? "Spotlight" : undefined
        }
        logLine(`open ${app}: ${found ? `${found} read after the run's Home, not Home again` : "neither the Home Screen nor Spotlight read, Home"}`)
        if (found === "Spotlight" && (focus = await this.focusSeen(spotlightUp, signal, true))) {
          app = await this.named(app, shown, signal)
          break
        }
        if (found === "Spotlight") found = undefined
        if (!found) shown = undefined
      }
      if (!shown) {
        // A Home Screen that cannot be told as one (no Search button read) is no reason to stop: Spotlight says.
        await this.home(signal).catch((error) => {
          if (!(error instanceof NoEffectError)) throw error
        })
        // Until the Home Screen stands still, not a fixed 1.2 s.
        await this.stillPicture()
        shown = await this.frame()
        read = await this.textOn(shown, signal)
      }
      // A keyboard up and no Home Screen read. It is Spotlight left from before (iOS 26 comes back to it, the name
      // still in its field, after an app opened from it): Escape closes it. Or it is still in the app: where a
      // video plays, the picture changes by itself and every way home looks as if it worked (on the real phone, with
      // a comment field open, the app's name was then typed into the field and sent as a comment); Escape does
      // nothing there, and the swipe from the bottom edge is next. That swipe on Spotlight opens the app switcher
      // (on the real phone, six runs of nineteen ended there), so it is never the first thing tried.
      if (!homeScreen(read) && keyboardLanguage(read) !== undefined && cleared < 3) {
        if (cleared++ % 2 === 0) await this.sendInput("key esc", signal)
        else if (this.touching) await this.touch([[500, 1000], [500, 300]], { duration: 180, signal, normalized: true })
        else {
          await this.point(500, 1000, { correct: false, signal })
          await this.sendInput("move 0 120 10", signal)
          await this.sendInput("flick 0 -1000 40", signal)
        }
        await Bun.sleep(1200)
        attempt--
        continue
      }
      if (!named) app = await this.named(app, shown, signal)
      named = true
      // From the Home Screen, Cmd+Space (or its Search button) brings up Spotlight and nothing else: a keyboard up
      // after it is Spotlight's, also when it came back with the last search kept in its field, selected, and that
      // search's results under it, no heading of suggestions to read (on our test 13 Pro every open then failed with
      // "Spotlight did not come up"). What is in the field is cleared before the name is typed, as always.
      const fromHome = homeScreen(read)
      // Its headings alone are enough from there: a keyboard of another app's (or one iOS hides while a hardware
      // keyboard is linked) is not read as one, and Spotlight was then never taken as up.
      const up = (tokens: Token[]) => spotlightUp(tokens) || (fromHome && !homeScreen(tokens) && (keyboardUp(tokens) || spotlightHeads(tokens)))
      const before = await this.gray(shown, true)
      await this.sendInput("key cmd+space", signal)
      // Spotlight is taken as up as soon as the screen changed and stands still (on our test 13 Pro it came in
      // 0.3-0.5 s). Nothing changed in SPOTLIGHT_MS: Cmd+Space again. Just after Spotlight was closed (Home on it),
      // iOS 26 takes no Cmd+Space for about 1.3 s, and one pressed then does nothing (our test 13 Pro, every time);
      // pressed again it opens Spotlight (it never closes it). Then the Search button.
      let seen = await this.changes(before, signal, SPOTLIGHT_MS + this.pictureLag)
      for (let again = 0; !seen.changed && again < SPOTLIGHT_AGAIN; again++) {
        await this.sendInput("key cmd+space", signal)
        seen = await this.changes(before, signal, SPOTLIGHT_MS + this.pictureLag)
      }
      // Up, and the focus seen in its field; changed to something else (no Spotlight there), Home and again.
      if (seen.changed && (focus = await this.focusSeen(up, signal, true))) break
      if (seen.changed) continue
      const after = seen.frame
      // Cmd+Space at times does nothing (iOS 26): the Home Screen's Search button, read on the picture after it.
      const button = searchButton(await this.textOn(after, signal))
      if (!button) continue
      await this.tapAt(Math.round(500 * (button.left + button.right)), Math.round(500 * (button.top + button.bottom)), signal)
      if ((await this.changes(before, signal)).changed && (focus = await this.focusSeen(up, signal, true))) break
    }
    // iOS 16 keeps what was last searched for a while: typed after it, the name was no app's, and Return searched
    // the web. What is in the field goes first (nothing happens in an empty one).
    // A keyboard that is neither English nor pinyin makes other characters of the name's letters (on the real phone,
    // the Japanese one left up: kana, and "no app named Calculator"). Pinyin is left as it is: the search takes its
    // letters, and changing it costs three seconds each time.
    this.keyboardNow = undefined
    // A name of two words is another matter: the space takes a pinyin candidate for the first ("App Store" became
    // Chinese characters and "Store", and the App Store "may not be installed").
    // The keyboard is the one on the picture the focus was seen on, not read again.
    const keyboard = keyboardLanguage(focus!)
    signal?.throwIfAborted()
    let english = keyboard === "english"
    if (keyboard === "other" || (keyboard === "pinyin" && /[^A-Za-z]/.test(keysFor(app)))) english = await this.setKeyboard("english", false, signal)
    await this.sendInput("key cmd+a", signal)
    await this.sendInput("key backspace", signal)
    await this.sendInput("type " + keysFor(app), signal)
    if (!this.locate) {
      await Bun.sleep(1800)
      if (!(await goOn())) return
      return void (await this.sendInput("key enter", signal))
    }
    // No icon of the app in the results, looked for twice (they come in late at times): the phone has no such app.
    // Return would open the first result whatever it is (on the real phone, with 抖音 not installed, a web search
    // in Safari, and the task went on in the web page).
    // The app's own place in the results, read off them: its page in Settings is there too, with the same name and
    // icon and a small gear on it (on the real phone, after that page had been looked at, "open TikTok" opened it
    // six times running).
    // The results read as soon as they come, up to the 1.8 s they were once given at a fixed wait: the app's place
    // is taken once two reads in a row find it at the same place (results that come in later move the first ones).
    // The app as the Top Hit's tile is taken on the first read: it heads the results, and later ones come in below it.
    // With English keys, Return opens it, and the pointer is not brought there (0.8-1.9 s on our test 13 Pro); not on
    // pinyin's, where Return puts the letters being composed into the field.
    const place = (tokens: Token[]) => appPlace(tokens, app) ?? (label !== app ? appPlace(tokens, label) : undefined)
    const hit = (tokens: Token[]) => topHit(tokens, app) ?? (label !== app ? topHit(tokens, label) : undefined)
    const typed = Date.now()
    let results: Token[] = []
    let listed: [number, number] | undefined
    for (let was: [number, number] | undefined; ; was = listed) {
      results = await this.textOn(await this.frame(), signal)
      signal?.throwIfAborted()
      // The keyboard not read before (one OCR reads no letters of): read on the results, where it stands.
      if (keyboard === undefined && !english) english = keyboardLanguage(results) === "english"
      const tile = hit(results)
      if (tile) logLine(`open ${app}: Top Hit read after ${Date.now() - typed} ms, ${english ? "Return" : "tapped"}`)
      if (tile && !(await goOn())) return
      if (tile && english) return void (await this.sendInput("key enter", signal))
      if (tile) return this.tapAt(Math.round(1000 * tile[0]), Math.round(1000 * tile[1]), signal)
      listed = place(results)
      if (listed && was && Math.abs(listed[0] - was[0]) < 0.01 && Math.abs(listed[1] - was[1]) < 0.01) break
      if (Date.now() - typed >= 1800) break
    }
    if (!(await goOn())) return
    if (listed) return this.tapAt(Math.round(1000 * listed[0]), Math.round(1000 * listed[1]), signal)
    const called = label !== app ? `"${app}" (or "${label}")` : `"${app}"`
    const icon = /^(?:settings|设置)$/i.test(app.trim()) ? `the app icon of ${called} in the search results` : `the app icon of ${called} in the search results (not the one with a small gear on it, under "Settings")`
    let spot = await this.locate(await this.frame(), icon)
    // Settings itself is found under that heading too (on the real phone, "open Settings" found no app).
    const pages = (y: number) => !/^(?:settings|设置)$/i.test(app.trim()) && underSettings(results, y / 1000)
    if (!spot || pages(spot[1])) {
      await Bun.sleep(1500)
      // The results had not all come in when they were read (on the real phone, "no app named TikTok" with its tile
      // there a moment later): read again before the icon is looked for again.
      const late = place(await this.textOn(await this.frame(), signal))
      if (late) return this.tapAt(Math.round(1000 * late[0]), Math.round(1000 * late[1]), signal)
      spot = await this.locate(await this.frame(), icon)
    }
    if (spot && pages(spot[1])) spot = undefined
    if (spot) return this.tapAt(...spot, signal)
    // The app is there with no tile or row of its own: its contents are listed under its name, with "Search in App"
    // beside it (on the real phone, Reminders: the Top Hit was one reminder, and the app "may not be installed").
    // That opens the app, on its search, which its close button then leaves (Esc does not).
    const shownNow = await this.textOn(await this.frame(), signal)
    const inApp = searchInApp(shownNow, app) ?? (label !== app ? searchInApp(shownNow, label) : undefined)
    if (inApp) {
      await this.tapAt(Math.round(1000 * inApp[0]), Math.round(1000 * inApp[1]), signal)
      // Out of the app's search, which holds the app's name and lists what matches it (on the real phone, the new
      // reminder's text went into an old reminder found there).
      await Bun.sleep(1800)
      const close = await this.locate(await this.frame(), "the round X button right of the search field that closes the search (not the small x inside the field)")
      if (close) await this.tapAt(...close, signal)
      return
    }
    signal?.throwIfAborted()
    await this.home(signal).catch(() => {})
    signal?.throwIfAborted()
    throw coded(new InputError(`the phone's search shows no app named "${app}": it may not be installed on this iPhone`), "app_not_found", "iphone.open")
  }

  /**
   * The last way to open an app when Spotlight would not come up: its icon on the Home Screen page shown, tapped just
   * above its label as read there (the label itself does not open it). Only by the label read: no icon is guessed.
   */
  private async openFromHome(names: string[], signal?: AbortSignal, goOn: () => Promise<boolean> = async () => true): Promise<boolean> {
    await this.home(signal).catch((error) => {
      if (!(error instanceof NoEffectError)) throw error
    })
    await this.stillPicture()
    const read = await this.textOn(await this.frame(), signal)
    if (!homeScreen(read)) return false
    const label = read.find((t) => names.some((name) => t.text.trim().toLowerCase() === name.trim().toLowerCase()) && t.top < 0.9)
    logLine(`open ${names[0]}: Spotlight did not come up; ${label ? "its icon on the Home Screen tapped" : "no icon of it read on the Home Screen"}`)
    if (!label || !(await goOn())) return false
    await this.tapAt(Math.round(500 * (label.left + label.right)), Math.max(0, Math.round(1000 * label.top - 35)), signal)
    return true
  }

  /**
   * `app` as the phone names it: for an app Manina knows by both names (IOS_APPS), the one in the language of the
   * Home Screen on `frame` (its Search button: Search or 搜索). Spotlight on a phone in English does not find 设置
   * from "shezhi"; its first suggestion there was a Siri shortcut instead.
   */
  private async named(app: string, frame: Uint8Array, signal?: AbortSignal): Promise<string> {
    const english = IOS_APPS[app]
    const chinese = english ? undefined : Object.keys(IOS_APPS).find((name) => IOS_APPS[name]!.toLowerCase() === app.toLowerCase())
    if (!english && !chinese) return app
    this.language ??= homeLanguage(await this.textOn(frame, signal))
    return this.language === "en" && english ? english : this.language === "zh" && chinese ? chinese : app
  }

  /**
   * The keyboard's language on a PC, whose text recognition misses most key labels: a keyboard with letter keys is
   * asked whichever is wanted, two letters keyed and 你 new over the keys being pinyin's, then taken out again. Not
   * asked: one whose space bar says which it is (space, 空格), or one with no letter keys (the emoji one). `seen`: the
   * text already read on the screen as it is now, not read again.
   */
  private async pcLook(signal?: AbortSignal, seen?: Token[]): Promise<"pinyin" | "english" | "other" | undefined> {
    const shown = await this.frame()
    const before = seen ?? (await this.textOn(shown, signal))
    const read = keyboardLanguage(before)
    const said = read === "pinyin" ? pinyinKeys(before) : read === "english" && before.some((t) => t.top > 0.6 && /^space$/i.test(t.text.trim()))
    if (read === undefined || said || (read === "other" && letterKeys(before) < 5)) return read
    const corner = spaceMark(await this.gray(shown))
    if (corner) return corner
    // 你 first in the bar over the keys, a bar that changed (the bar's guesses after the last text may hold 你 too); with
    // no bar read, 你 more often over the keys than before.
    const ni = (tokens: Token[]) => tokens.filter((t) => t.top > 0.3 && t.text.includes("你")).length
    const bar = (tokens: Token[]) => candidates(tokens).map((t) => t.text).join(" ")
    await this.sendInput("type ni", signal)
    await Bun.sleep(700)
    const tokens = await this.read(signal)
    const kana = tokens.some((t) => t.top > 0.5 && /[\u3040-\u30ff]/.test(t.text))
    const first = candidates(tokens)[0]
    const pinyin = !kana && (first ? first.text.startsWith("你") && bar(tokens) !== bar(before) : ni(tokens) > ni(before))
    await this.sendInput("key backspace", signal)
    await this.sendInput("key backspace", signal)
    await Bun.sleep(300)
    if (!kana) await this.emptyAgain(before, signal)
    return kana ? "other" : pinyin ? "pinyin" : "english"
  }

  /**
   * After the keyboard probe's two letters and two backspaces. Typed as letters into a search field, "ni" brings the
   * field's guess after it (Spotlight: "ni — Nike"), and a guess that came again after a backspace took the next one:
   * an n stayed in front of every text typed after (on our test phones, in Spotlight). The text recognition does not
   * read one n, but it reads the field's grey word when the field is empty ("Search"): a field that showed it before
   * is emptied until it shows it again, four more at most.
   */
  private async emptyAgain(before: Token[], signal?: AbortSignal): Promise<void> {
    const keys = keysTop(before) ?? 0.69
    const empty = (tokens: Token[]) => tokens.some((t) => t.top > keys - 0.13 && t.bottom < keys && /(earch|搜索)\s*$/i.test(t.text.trim()))
    if (!empty(before)) return
    for (let more = 0; more < 4 && !empty(await this.read(signal)); more++) {
      await this.sendInput("key backspace", signal)
      await Bun.sleep(400)
    }
  }

  /**
   * Bring the on-screen keyboard to English or pinyin with Ctrl+Space; false when it cannot be had.
   *
   * On a pinyin keyboard the letters of an English sentence are taken for syllables and every space picks a
   * candidate. Ctrl+Space goes to the next input source, and the space bar says which one is in use. The list
   * of sources stays up for two seconds after a press; presses within it move on through the list, so a known
   * distance is one wait. `onScreen`: the text already read on the screen as it is now (the focus seen before typing), taken
   * for the first look instead of reading the same screen again.
   */
  private async setKeyboard(want: "english" | "pinyin", confirm = false, signal?: AbortSignal, onScreen?: Token[]): Promise<boolean> {
    signal?.throwIfAborted()
    if (this.keyboardNow === want) return true
    logLine(`keyboard ${want} wanted, now ${this.keyboardNow ?? "unknown"}${confirm ? ", to be read" : ""}`)
    const known = this.hops.get(`${this.keyboardNow}>${want}`)
    if (known && !confirm) {
      // Within one text the keyboard is where this left it, and the way to the other is known: no reading,
      // and no waiting for the list to go (the read-back at the end checks the text).
      for (let i = 0; i < known; i++) {
        await this.sendInput("key ctrl+space", signal)
        await Bun.sleep(300)
      }
      await Bun.sleep(500)
      signal?.throwIfAborted()
      logLine(`keyboard ${this.keyboardNow} to ${want} by ${known} known press(es), not read`)
      this.keyboardNow = want
      return true
    }
    // Pinyin and English keys look alike where the space bar says nothing (on the real phone, TikTok's comment field:
    // only a small grey 拼 or A in its corner, which is not read, and pinyin was taken for English five times
    // running). So a keyboard read as English, when pinyin is wanted, is asked: two letters are keyed, and 你 in the
    // bar over the keys is pinyin's. They are taken out again either way.
    // Read as pinyin only for Chinese words over the keys, it is asked too: those may be the page's own (a form's
    // labels just above the English keyboard), and pinyin would be typed as letters.
    // On a PC, whose text recognition misses most key labels, a keyboard with letter keys is asked whichever is wanted
    // (`pcLook`): ASCII went into a pinyin keyboard read as English, and its candidates took the letters.
    const look = async (seen?: Token[]) => {
      if (this.pc) return this.pcLook(signal, seen)
      const before = seen ?? (await this.read(signal))
      const read = keyboardLanguage(before)
      if (want !== "pinyin" || !(read === "english" || (read === "pinyin" && !pinyinKeys(before)))) return read
      // The 拼 mark in the space bar's corner says pinyin without typing: in an empty search field the probe's letters
      // brought no candidates worth reading, and pinyin, already up, was taken for English six presses running (on our
      // test 13 Pro, Spotlight after an English text). Any other mark is still asked by typing, as before.
      const mark = await this.frame().then((f) => this.gray(f)).then(spaceMark).catch(() => undefined)
      if (mark === "pinyin") {
        logLine(`keyboard read as ${read}, its space bar marked pinyin`)
        return "pinyin"
      }
      // Its A mark says English as clearly: no letters are keyed to ask. The probe's n stayed in the text after an
      // English one ("Manina n你好"), and its bar, not read there, said English of pinyin too (our test 13 Pro).
      if (mark === "english" && read === "english") return "english"
      // 你 over the keys already (the page's words, or the bar's guess after the last text) counts only if the bar changed.
      const bar = (tokens: Token[]) => candidates(tokens).map((t) => t.text).join(" ")
      const there = bar(before)
      await this.sendInput("type ni", signal)
      await Bun.sleep(700)
      const tokens = await this.read(signal)
      // 你 is among pinyin's words for "ni"; a Japanese keyboard offers に, 二, 似 for the same letters.
      const kana = tokens.some((t) => t.top > 0.5 && /[\u3040-\u30ff]/.test(t.text))
      const pinyin = !kana && candidates(tokens).some((t) => t.text.includes("你")) && !(there.includes("你") && bar(tokens) === there)
      await this.sendInput("key backspace", signal)
      await this.sendInput("key backspace", signal)
      // Keyed as letters into a search field, "ni" brings the field's guess after it ("Manina ni — ..."), and the first
      // backspace takes the guess: an n stayed in the text (on our test 13 Pro, in Spotlight, every time).
      if (!kana && !pinyin && guessed(tokens) && !guessed(before)) await this.sendInput("key backspace", signal)
      await Bun.sleep(200)
      if (!kana) await this.emptyAgain(before, signal)
      logLine(`keyboard asked with ni: ${kana ? "other" : pinyin ? "pinyin" : "english"} (bar ${bar(tokens) || "none"})`)
      return kana ? "other" : pinyin ? "pinyin" : "english"
    }
    const start = await look(onScreen)
    let now = start
    const seen: string[] = []
    // One press goes to the source used before this one, and one more after the list has gone comes back: with
    // three sources or more (a Japanese keyboard, the emoji one) the two last used were gone between for good, and
    // pinyin was never reached (on the real phone, seven presses between Japanese and English). So each try
    // presses once more than the last, within the list, which moves on through it.
    // Each count twice: from the emoji keyboard one press goes on to the next source, where two came back to pinyin
    // (on our test phone with English, Emoji and pinyin: 1, 2, 3, 4 and 5 presses from pinyin never read English).
    const counts = [1, 1, 2, 2, 3, 3]
    for (let tried = 0; tried <= counts.length; tried++) {
      signal?.throwIfAborted()
      const presses = counts[tried] ?? 0
      if (now === want) {
        if (tried === 1) this.hops.set(`${start}>${want}`, 1)
        logLine(`keyboard ${want}: read ${start} first${seen.length ? `, after presses ${seen.join(" ")}` : ""}`)
        this.keyboardNow = want
        return true
      }
      // No keyboard to read: ASCII goes in as it is, Chinese cannot. Only before a press: after one, a keyboard
      // with nothing to read on it is the emoji one of an app that shows it without its search field (on the real
      // phone, TikTok's comment field: the change stopped there, one press short of pinyin).
      if (now === undefined && tried === 0) return want === "english"
      if (!presses) break
      for (let i = 0; i < presses; i++) {
        await this.sendInput("key ctrl+space", signal)
        await Bun.sleep(300)
      }
      await Bun.sleep(2600) // until the list is gone from over the keys
      now = await look()
      seen.push(`${presses}:${now}`)
    }
    if (now === want) this.keyboardNow = want
    // For whoever reads server.log after "the keyboard could not be brought to ...": what each try came to.
    else logLine(`keyboard wanted ${want}, started ${start}, after presses ${seen.join(" ")}`)
    return now === want
  }

  /**
   * ASCII keyed (`keys`) before Ctrl+Space, held until the field shows its last key: a Ctrl+Space sent at once
   * reached the phone before that key, and the pinyin keyboard took the letter into its own (walk became wal on
   * the phone, 10 times in 25). Only the field's line and the one under it (where the text wraps) are watched,
   * the line a part of Chinese last composed on (`field`), by comparing pictures: the keys before the last are
   * let settle there first, so the change waited for is the last key's. One second at most in all, from when the
   * keys before the last are sent, by the clock: a picture not there by then is not waited for. With no line
   * known, or no picture to be had, it waits out the second. Every key is sent whatever the pictures do.
   */
  private async keysShown(text: string, field?: { top: number; bottom: number }): Promise<void> {
    await this.keys(text.slice(0, -1))
    const end = Date.now() + 1000
    const line: [number, number] | undefined = field && [field.top, field.bottom + 1.5 * (field.bottom - field.top)]
    // A picture by the deadline, or undefined: one asked for and not come by then is not waited for.
    const picture = async (): Promise<Gray | undefined> => {
      let stop = () => {}
      const late = new Promise<undefined>((resolve) => {
        const timer = setTimeout(resolve, Math.max(0, end - Date.now()))
        stop = () => clearTimeout(timer)
      })
      try {
        return await Promise.race([this.frame().then((frame) => this.gray(frame)), late])
      } catch {
        return undefined
      } finally {
        stop()
      }
    }
    const changed = (a: Gray, b: Gray, [top, bottom]: [number, number]) => {
      if (a.width !== b.width || a.height !== b.height) return true
      let moved = 0
      for (let y = Math.max(0, Math.floor(top * a.height)); y < Math.min(a.height, Math.ceil(bottom * a.height)); y++)
        for (let x = 0; x < a.width; x++) if (Math.abs(a.data[y * a.width + x]! - b.data[y * a.width + x]!) > 24) moved++
      return moved > 60
    }
    let before = line && (await picture())
    while (line && before && Date.now() < end) {
      await Bun.sleep(Math.min(50, Math.max(0, end - Date.now())))
      const now = await picture()
      if (!now || !changed(before, now, line)) break
      before = now
    }
    await this.keys(text.slice(-1))
    while (line && before && Date.now() < end) {
      await Bun.sleep(Math.min(50, Math.max(0, end - Date.now())))
      const now = await picture()
      if (!now) break
      if (changed(before, now, line)) return
    }
    await Bun.sleep(Math.max(0, end - Date.now()))
  }


  /** ASCII through the keyboard as it is, a space, a tab and a new line as their keys. */
  private async keys(text: string, signal?: AbortSignal): Promise<void> {
    for (const part of text.match(/[ \t\n]|[^ \t\n]{1,40}/g) ?? []) {
      await this.sendInput(part === " " ? "key space" : part === "\t" ? "key tab" : part === "\n" ? "key enter" : "type " + part, signal)
    }
  }

  async keypad(keys: string, signal?: AbortSignal): Promise<void> {
    if (!/^[0-9+\-*/=.]+$/.test(keys)) throw coded(new InputError(`only a keypad's digits and + - * / = . are pressed this way, not "${keys}"`), "input_invalid", "iphone.type")
    this.typing = true
    logLine(`keypad keys on the keyboard: ${keys.length}`)
    try {
      await this.keys(keys, signal)
    } finally {
      this.typing = false
    }
  }

  /**
   * Type text in English and Chinese. Latin words go through the English keyboard and Chinese through the
   * pinyin one: a run of characters is keyed as pinyin at once, then the bar is read and the candidate that
   * is the next characters wanted is taken, Right and Return for the first, a tap for another, until the run
   * is in. Nothing is typed unless all of it can be: what no key makes would otherwise be left out of a text
   * that reads as done.
   */
  async type(text: string, _signal?: AbortSignal, options?: TypeOptions): Promise<string | undefined> {
    this.typing = true
    // Not the text itself: a password is typed here too. The Chinese parts are named in the lines that follow.
    logLine(`typing ${[...text].length} characters`)
    try {
      return await (options?.hid ? this.typeHid(text, false) : this.typeText(text))
    } catch (error) {
      logLine(`typing failed: ${codeOf(error)?.code ?? "error"}`)
      throw error
    } finally {
      this.typing = false
    }
  }

  /**
   * Text put into the focused field through the clipboard (`manina paste`): on this Mac's clipboard, which Universal
   * Clipboard carries to the phone, then Cmd+V on the keyboard, and read back as typing is. The phone takes the Mac's
   * clipboard only some seconds after it was set: on our test phone (an app's own Paste button) a paste soon
   * after failed, and one after 6 s or more had the text. What the Mac's clipboard held is put back after.
   */
  /**
   * The end of a failed text: what is on the phone's clipboard is not known, so not the app's Paste. From a Mac,
   * `manina paste` puts the part not typed there first: told only "do not paste", an agent never used it.
   */
  private unpasted(): string {
    return this.clipboard ? `${UNPASTED}; \`manina paste "TEXT"\` puts in, through this Mac's clipboard, only the part that was not typed` : UNPASTED
  }

  async paste(text: string): Promise<string | undefined> {
    if (!this.clipboard) throw coded(new InputError(`paste goes through Universal Clipboard, which carries text to an iPhone from a Mac only: from ${THIS_COMPUTER}, use \`manina type\``), "unsupported", "iphone.type")
    // Not measured meanwhile (`measureIfDue`): the pointer's travel is measured on the Home Screen, and the field would lose the focus.
    this.typing = true
    try {
      return await this.pasteText(text.replace(/\r\n?/g, "\n").normalize("NFC"))
    } finally {
      this.typing = false
    }
  }

  private async pasteText(text: string): Promise<string | undefined> {
    logLine(`pasting ${[...text].length} characters`)
    const before = await this.read()
    const up = keyboardUp(before)
    const seen = (tokens: Token[]) => pastedSeen(tokens, text)
    // Text the screen showed before the paste (a chat with the same address) says nothing of what Cmd+V put in.
    const already = seen(before)
    let putBack = this.clipboard!(text)
    let tokens: Token[] = []
    try {
      await Bun.sleep(PASTE_WAIT)
      // Something else on this Mac may have put its own text on the clipboard meanwhile (a dictation app does: the dictated
      // words would be pasted, and searched for). The text is set again, and with it still not there
      // nothing is pasted: Cmd+V would put in whatever the clipboard holds now.
      for (let again = 0; this.clipboardHolds && !this.clipboardHolds(text); again++) {
        if (again === PASTE_RESETS) throw coded(new InputError(`nothing was pasted: something else on this Mac kept replacing the clipboard (a dictation or clipboard app). Stop it for a moment and paste again`), "typed_not_seen", "iphone.type")
        logLine("pasting: this Mac's clipboard was changed meanwhile, set again")
        putBack()
        putBack = this.clipboard!(text)
        await Bun.sleep(PASTE_WAIT)
      }
      await this.input("key cmd+v")
      // Answered while the text is still on the Mac's clipboard: allowed after it was put back, the old one went in.
      const asked = await this.allowPaste((tokens) => !already && seen(tokens))
      // After iOS's Allow Paste, the text can take more than a second to show (on our test 13 Pro, read back on the
      // third look): looked at longer, so the text is not typed over it.
      for (let look = 0; look < (asked ? 4 : 2); look++) {
        await Bun.sleep(600)
        tokens = await this.read()
        if (!already && seen(tokens)) return undefined
      }
    } finally {
      // The person's own Cmd+V on the Mac gets what they copied, not this text.
      try {
        putBack()
      } catch (error) {
        logLine(`pasting: this Mac's clipboard not put back: ${error instanceof Error ? error.message : error}`)
      }
    }
    const shown = tokens.map((t) => t.text).join("")
    const some = runs(text).pieces.some(([kind, piece]) => (kind === "han" || (kind === "latin" && piece.length > 2)) && readAs(piece).test(shown))
    logLine(`pasting: not read back${already ? ", on the screen before" : some ? ", part of it read" : ""}${up ? "" : ", no keyboard seen"}`)
    if (already) return `pasted "${text}", not confirmed: the screen showed it before the paste too. Look at the field with \`manina screen\`, and correct it if it is not the text`
    if (!some && !up) throw coded(new InputError(NO_FOCUS.replace("type again", "paste again")), "no_focus", "iphone.type")
    const reads = fieldReads(tokens, text)?.text
    // The field reads something with none of the text in it: another clipboard went in. Said as a failure, so nothing
    // goes on with the wrong text (a search sent for it).
    if (reads && !some && readable(text).length > 0) {
      throw coded(new InputError(`pasted, but the field reads "${reads}", not the text: the iPhone pasted another clipboard. Clear the field and paste again`), "input_invalid", "iphone.type")
    }
    const note = `pasted "${text}", not confirmed on screen${reads === undefined ? "" : `: the field reads "${reads}"`}. Look with \`manina screen\`, and correct the field if it is not the text`
    // Nothing in it OCR reads (emoji alone): it cannot be confirmed either way, and saying it failed would paste it twice.
    if (some || (up && !readable(text))) return note
    throw coded(new InputError(`pasted, but the text did not show on the screen afterwards. If the field shows something else, the iPhone had not got this Mac's clipboard: it needs the same Apple ID as this Mac, and now and then more time (paste again). If iOS's paste alert is still on the screen, tap Don't Allow Paste. Look with \`manina screen\` and take out what is wrong`), "typed_not_seen", "iphone.type")
  }

  /**
   * iOS asks before it pastes from another device on a keyboard's Cmd+V: "“Spotlight” would like to paste from
   * “…MacBook Pro”", with Allow Paste and Don't Allow Paste (on our test 13 Pro every time, in Spotlight and Safari's
   * address bar; Apple's apps have no setting for it). The screen is looked at for that alert for about 3 s, until the
   * text is read in place without it (`pasted`), and its Allow Paste tapped where a picture shows the pointer on it, as
   * `tap --text` does. The grey pointer on the alert's grey buttons was not seen there 3 times in 3 (our test 13 Pro),
   * so with the pointer's travel measured it is clicked there all the same: the read-back says whether the text went
   * in, and a click beside it is never said to be ok. With the default travel it is not clicked, and says so.
   */
  private async allowPaste(pasted: (tokens: Token[]) => boolean): Promise<boolean> {
    for (let look = 0; look < PASTE_ALERT_LOOKS; look++) {
      const frame = await this.frame()
      const tokens = await this.textOn(frame)
      const button = allowPasteButton(tokens)
      if (!button) {
        if (pasted(tokens)) return false
        await Bun.sleep(500)
        continue
      }
      const { width, height } = await new Bun.Image(frame).metadata()
      const box = { left: button.left * width, top: button.top * height, right: button.right * width, bottom: button.bottom * height }
      logLine(`pasting: iOS asks whether to allow it; Allow Paste at ${button.left.toFixed(2)},${button.top.toFixed(2)}`)
      try {
        await this.tapConfirmed((box.left + box.right) / 2, (box.top + box.bottom) / 2, [width, height], undefined, async (shown, [x, y]) => {
          // The button still the one there, and the pointer on it (a quarter of its height above or below counts).
          const still = allowPasteButton(await this.textOn(shown))
          const slack = (box.bottom - box.top) / 4
          if (!still || x < still.left * width || x > still.right * width || y < still.top * height - slack || y > still.bottom * height + slack) {
            throw new InputError("the pointer was not seen on Allow Paste")
          }
        }, box)
      } catch (error) {
        const calibration = this.calibration()
        logLine(`pasting: Allow Paste not confirmed under the pointer (${error instanceof Error ? error.message : error}), travel ${calibration}`)
        if (calibration === "default" || calibration === "failed") {
          throw coded(new InputError(`iOS asked whether to allow pasting from this Mac, and its Allow Paste button could not be tapped, so nothing was pasted: this iPhone's pointer travel is not measured (\`manina iphone pointer ${this.saved.name} measure\`). Tap Don't Allow Paste on the phone (allowed now, it would paste what this Mac's clipboard holds now), then paste again`), this.unseenCode(), "iphone.type")
        }
        await this.tapAt(Math.round(500 * (button.left + button.right)), Math.round(500 * (button.top + button.bottom)))
      }
      return true
    }
    return false
  }

  /**
   * Keys sent with no keyboard in view: the field is a password or code field the mirrored picture masks (`secure`: the
   * screen was seen to show one), or the caller said so (`--hid`). The text is never named in a log line or an answer.
   * ASCII only: a secure field takes no pinyin, and no key is checked against a keyboard that cannot be seen.
   */
  private async typeHid(text: string, secure: boolean): Promise<string | undefined> {
    text = text.replace(/\r\n?/g, "\n")
    if (!/^[\x20-\x7e\n\t]*$/.test(text)) throw coded(new InputError("a field with no keyboard in view takes ASCII text only: no other character was typed"), "input_invalid", "iphone.type")
    logLine(`typing ${[...text].length} characters by the keyboard link, ${secure ? "a password or code field on the screen" : "asked with --hid"}, no keyboard checked`)
    await this.keys(text)
    if (!secure) return "sent by the keyboard link with no check that a field had the focus. Look with `manina screen`"
    await Bun.sleep(600)
    // The field's dots, or the digits of a code, are what the screen can show of it.
    const tokens = await this.read()
    if (asciiSeen(tokens, text) && secureField(tokens)) return undefined
    return "typed into a password or code field with no keyboard in view, and the field could not be read back (iOS hides what is typed). Look with `manina screen`"
  }

  private async typeText(text: string): Promise<string | undefined> {
    text = text.replace(/\r\n?/g, "\n").normalize("NFC")
    const { pieces, dropped } = runs(text)
    if (this.clipboard && (pastedInstead(text) || mixedHan(text))) {
      // A new line at the end is still the Return key (a search sent, a message posted), as when typed.
      const body = text.replace(/\n$/, "")
      logLine(`typing through the clipboard: ${dropped.length ? "characters no key makes" : mixedHan(text) ? "Chinese with other characters" : "a new line inside the text"}`)
      try {
        const said = await this.pasteText(body)
        if (body !== text) await this.keys("\n")
        return said
      } catch (error) {
        // Text the keys can make is typed as before when the paste did not show (another Apple ID on the phone); with
        // characters no key makes, the paste's own error says what to do.
        if (dropped.length || codeOf(error)?.code !== "typed_not_seen") throw error
        logLine("typing: the paste did not show, typing the text instead")
      }
    }
    if (dropped.length) throw coded(new InputError(untypeable(dropped)), "input_invalid", "iphone.type")
    this.keyboardNow = undefined // anyone may have changed the keyboard since the last text
    this.placed = new Set()
    this.unsure = new Set()
    // The keyboard up is the field's focus, seen right before the keys (`focusSeen`): with none seen nothing is typed,
    // so keys never go to whatever the screen changed to.
    // What it was seen on is the keyboard's first look: the screen has not changed since.
    let focus = await this.focusSeen(keyboardUp)
    if (!focus) {
      // A password or code field is masked from the mirrored picture, its keyboard with it: the keys go as they are.
      if (secureField(await this.read())) return await this.typeHid(text, true)
      // A sheet that closed right after the field was tapped (App Store's "Save Password") takes the focus with it: the
      // field is tapped again where it was, once, and the keyboard must be seen before anything is typed.
      const tapped = this.lastTap
      if (tapped && Date.now() - tapped.time < REFOCUS_WITHIN_MS) {
        logLine("typing: no keyboard seen, the last tapped place is tapped again")
        await this.pointerTapAt(...tapped.at)
        focus = await this.focusSeen(keyboardUp)
        if (focus) logLine("typing: the field has the focus again")
        else if (secureField(await this.read())) return await this.typeHid(text, true)
        else throw coded(new InputError(NO_FOCUS_AGAIN), "no_focus", "iphone.type")
      } else throw coded(new InputError(NO_FOCUS), "no_focus", "iphone.type")
    }
    if (/^[\x00-\x7f]*$/.test(text)) {
      if (!(await this.setKeyboard("english", false, undefined, focus))) throw coded(new InputError(NOT_ENGLISH), "keyboard_not_english", "iphone.keyboard")
      await this.keys(text)
      // Read back as Chinese is, twice: keys lost on the way, or sent with no field to take them, would still say ok.
      for (let look = 0; look < 2; look++) {
        await Bun.sleep(600)
        if (asciiSeen(await this.read(), text)) return
      }
      throw coded(new InputError(`typed, but not seen on the screen afterwards: ${lastWord(text)}. Look with \`manina screen FILE --text\`: if the field had no focus, tap it, see the keyboard, and type again`), "typed_not_seen", "iphone.type")
    }
    let field: { top: number; bottom: number } | undefined // the line the last part of Chinese composed on
    // A candidate was tapped in this text: from then on Space moves the highlight on instead of taking one.
    let tapped = false
    let spaced: string | undefined // the candidate last taken with Space
    let took: string | undefined // all the text read on the screen when the last candidate was taken
    const all = (list: Token[]) => list.map((t) => t.text).join(" ")
    // A picture from before the candidate was taken, read the same as it was then, is read again until it has changed,
    // three times at most.
    const fresh = async (tokens: Token[], piece: string): Promise<Token[]> => {
      for (let again = 0; took !== undefined && all(tokens) === took && again < 3; again++) {
        if (again === 0) logLine(`typing ${piece}: the screen read as before the last candidate was taken, read again`)
        await Bun.sleep(400)
        tokens = await this.read()
      }
      return tokens
    }
    // ASCII with Chinese next on another keyboard: Ctrl+Space follows, so its last key is seen in first.
    const keyed = (i: number, piece: string) => (pieces[i + 1]?.[0] === "han" && this.keyboardNow !== "pinyin" ? this.keysShown(piece, field) : this.keys(piece))
    const beforeEnglish = (i: number) => pieces[i - 1]?.[0] === "han" && /^ +$/.test(pieces[i]?.[1] ?? "") && pieces[i + 1]?.[0] === "latin"
    for (const [i, [kind, piece]] of pieces.entries()) {
      // Space immediately after a candidate can be taken by the pinyin keyboard: Notes held 测试manina.
      // When switching to English anyway, switch before the separating space.
      const separator = kind === "plain" && beforeEnglish(i)
      if (kind === "plain" && !separator) {
        await keyed(i, piece)
        continue
      }
      if (kind === "latin" || separator) {
        // For a leading space, wait for the candidate and check the keyboard after its menu closes.
        // With the shortcut learnt on a previous run, Notes took the letters but dropped their space.
        if (separator) await Bun.sleep(600)
        if (!(await this.setKeyboard("english", separator, undefined, i === 0 ? focus : undefined))) throw coded(new InputError(NOT_ENGLISH), "keyboard_not_english", "iphone.keyboard")
        await keyed(i, piece)
        continue
      }
      if (!(await this.setKeyboard("pinyin", false, undefined, i === 0 ? focus : undefined))) {
        if (!keyboardUp(await this.read())) throw coded(new InputError(NO_FOCUS), "no_focus", "iphone.type")
        throw coded(new InputError(NOT_PINYIN), "keyboard_not_pinyin", "iphone.keyboard")
      }
      await this.input("type " + letters(piece))
      logLine(`typing ${piece}: keyed ${letters(piece)} on ${this.pc ? "a PC" : "a Mac"}`)
      let wanted = piece
      let mended = false
      let waited = false // the rest looked for once more before anything is deleted
      let barWaited = false // a bar for fewer letters than keyed looked at once more
      let alone = false // the first character of what is wanted was keyed by itself
      let taken: string | undefined // a character just taken by itself, to be seen in the text on the next look
      let tries = 0 // the run keyed again after its letters went in as letters
      while (wanted) {
        await Bun.sleep(600)
        let tokens = await this.read()
        // On a PC a late picture still showed the letters of 今天天气很好 composing after 今天天气很 was taken (read as
        // 今天天气): 很好 seemed still wanted, Esc dropped the hao left, and 很 was keyed again, 今天天气很很好 (our test
        // iPhone 15). Such a picture is read again.
        tokens = await fresh(tokens, piece)
        // Keyed by itself (`alone`), its first character's letters are composing, not the run's: checked against the
        // run, 王 keyed alone for 王玥 (not on the bar's first page) was taken for letters typed as letters, and the
        // pinyin keyboard for English (on our test 13 Pro, every time).
        const keyedNow = alone ? [...wanted][0]! : piece
        if (wanted === piece && !composing(tokens, keyedNow)) {
          await Bun.sleep(600)
          tokens = await this.read()
        }
        // In Notes on an iPhone 15 Pro Max, Vision missed 测试 twice on the full screen. At 2x it
        // sometimes saw only the far end of the bar. Try 1.5x first, before erasing the syllables.
        const reread = !this.pc && wanted === piece && !alone && !composing(tokens, piece)
        if (reread) {
          const larger = await this.barAgain(tokens, 1.5)
          if (!choose(larger, piece)) larger.push(...(await this.barAgain(tokens, 2)))
          tokens = tokens.concat(larger)
        }
        if (wanted === piece && !alone && !composing(tokens, piece)) {
          const over = keysTop(tokens)
          const near = over === undefined ? [] : tokens.filter((t) => t.bottom <= over + 0.01 && t.top >= over - 0.15)
          logLine(`typing ${piece}: its letters went in as letters (bar ${candidates(tokens).map((t) => t.text).join(" ") || "none"}; over the keys ${near.map((t) => `${t.text}@${t.left.toFixed(2)},${t.top.toFixed(2)}`).join(" ") || "nothing"}, keys at ${over?.toFixed(2) ?? "?"})`)
          // The letters went in as letters: the keyboard was not pinyin after all (a change taken as known, or a
          // keyboard misread). They are deleted, and the keyboard looked at afresh before keying the run once more.
          for (let i = 0; i < letters(piece).length; i++) await this.input("key backspace")
          this.hops.clear()
          this.keyboardNow = undefined
          if (tries++ > 0 || !(await this.setKeyboard("pinyin"))) throw coded(new InputError(NOT_PINYIN), "keyboard_not_pinyin", "iphone.keyboard")
          await this.input("type " + letters(piece))
          continue
        }
        if (wanted === piece) field = lineOf(tokens, letters(piece)) ?? field
        if (wanted !== piece && !mended && !alone) {
          // Part is in. The rest shows as its letters while it is still being composed; gone, the candidate
          // taken held more than was read of it (an emoji OCR does not see): that extra is deleted and the
          // rest keyed again, once.
          const shown = tokens.map((token) => token.text).join("").toLowerCase().replace(/\s+/g, "")
          // A bar of candidates for the rest says it is composing, its letters read or not: a PC's text recognition
          // did not read yue in the field after 王 was taken, and the Backspace that followed took 王 out ("chose 王
          // ... did not show", 4 times in 10 for "王玥 hello 北京" in Spotlight on our test iPhone 15). Neither seen,
          // the screen is looked at once more first: read too early, it showed Spotlight's results, or a bar from
          // before yue was all in, and yue's bar a moment later.
          if (!shown.includes(letters(wanted)) && !composing(tokens, wanted) && !waited) {
            waited = true
            logLine(`typing ${piece}: ${letters(wanted)} not read composing yet, looked at again`)
            continue
          }
          if (!shown.includes(letters(wanted)) && !composing(tokens, wanted)) {
            // Read shorter than it was: 今天天气很 read as 今天天气 left only hao composing, and 很好 was taken for the
            // 很好 still wanted (今天天气很很好, on our test iPhone 15). What is left is the tail still composing.
            const chars = [...wanted]
            const tail = chars.slice(1).map((_, i) => chars.slice(i + 1).join("")).find((rest) => shown.includes(letters(rest)))
            if (tail) {
              logLine(`typing ${piece}: read short, ${tail} still composing`)
              wanted = tail
              continue
            }
            mended = true
            logLine(`typing ${piece}: ${letters(wanted)} not read composing (screen ${shown.slice(0, 80)}), one backspace and keyed again`)
            await this.input("key backspace")
            await this.input("type " + letters(wanted))
            continue
          }
        }
        if (taken !== undefined) {
          // A character taken by itself is checked in the text before going on: taken wrong, the letters of the
          // characters after it were composed into the wrong place.
          const top = keysTop(tokens) ?? 0.6
          // On a PC, read as another character of its pinyin (王 as 亡): the read-back says it is not confirmed.
          const like = (text: string) => text.includes(taken!) || (this.pc && [...text].some((c) => /[㐀-䶿一-鿿]/.test(c) && letters(c) === letters(taken!)))
          const inText = (list: Token[]) => list.some((t) => t.bottom < top - 0.09 && like(t.text))
          if (!this.placed.has(taken) && !inText(tokens) && !inText(await this.readSharp())) {
            logLine(`typing: ${taken} taken but not read above y ${(top - 0.09).toFixed(2)}: ${tokens.filter((t) => t.bottom < top).map((t) => `${t.text}@${t.bottom.toFixed(2)}`).join(" ")}`)
            await this.input("key esc")
            throw coded(new InputError(`chose "${taken}" from the candidates, but it did not show in the text afterwards: look at the field with \`manina screen\` and type what is missing. ${this.unpasted()}`), "typed_not_seen", "iphone.type")
          }
          taken = undefined
        }
        const bar = candidates(tokens)
        logLine(`typing ${piece}: wanted ${wanted}${alone ? " (first keyed alone)" : ""}, bar ${bar.map((t) => `${t.text}@${t.left.toFixed(2)}`).join(" ") || "none"}`)
        // One character composing by itself: the first of a run that no candidate began, or the last of a run whose
        // start was taken (玥 was not looked for in a bar read as "玥悦约月", as it was when keyed alone).
        const single = alone || [...wanted].length === 1
        let found = choose(bar, wanted) ?? (single ? chooseChar(bar, [...wanted][0]!) : undefined)
        if (!found) {
          // A PC's text recognition misreads small characters of the bar (王 as 亡), and a Mac's skips the first
          // candidate when it is highlighted (王 for wang on our test 13 Pro, read as nothing): the bar is read again
          // by itself (at twice its size on a PC).
          const again = await this.barAgain(tokens)
          found = choose(again, wanted) ?? (single ? chooseChar(again, [...wanted][0]!) : undefined)
          // A run read as other characters of its pinyin is not taken for it: 王悦 was taken for 王玥 on our test phone,
          // a wrong word typed. Its first character is keyed alone below instead, and the next after it.
          // A character alone that the PC cannot read at all (玥, read as 明 at any size): among the bar's single
          // characters, all of its pinyin but one, the one that is not is taken for it, typed but not confirmed.
          if (!found && single && this.pc) {
            const char = [...wanted][0]!
            const odd0 = again.flatMap((t, index) => (/^[㐀-䶿一-鿿]$/.test(t.text) && !readings(t.text).includes(letters(char)) ? [index] : []))
            // The bar read at twice its size, its boxes split at their spaces, has cells more: one that is not there
            // (回, between two candidates), or the 月 emoji the first read does not see, taken for 玥 2 times in 10 (our
            // test iPhone 15). Only a cell where the first read of the bar had a box is counted.
            const middle = (t: Token) => (t.left + t.right) / 2
            const odd = odd0.filter((index) => bar.some((t) => t.left - 0.01 <= middle(again[index]!) && middle(again[index]!) <= t.right + 0.01))
            const kin = again.filter((t) => /^[㐀-䶿一-鿿]$/.test(t.text) && readings(t.text).includes(letters(char))).length
            if (odd.length === 1 && kin >= 2) {
              found = { index: odd[0]!, token: { ...again[odd[0]!]!, text: char } }
              this.placed.add(char)
              this.unsure.add(char)
            }
          }
        }
        // A bar whose first candidate takes fewer letters than were keyed was read while they were still coming: it
        // had 辈 被 for "bei" of beijing, 北 was keyed alone, and its tap missed (our test 13 Pro). It is read once more.
        if (!found && !single && !barWaited && wanted === piece && letters(bar[0]?.text ?? "").length < letters(wanted).length) {
          barWaited = true
          logLine(`typing ${piece}: the bar is for fewer letters than keyed, looked at again`)
          continue
        }
        if (!found && !single) {
          // No candidate for the whole run begins with its first character (on the real phone, 折得真漂亮: the bar
          // had 这得真漂亮 and 者得真漂亮): that character is keyed by itself, taken, and the rest keyed after it.
          // The letters after its own are taken back with Backspace, not Esc: with nothing composing after all (the
          // bar not read), Esc closed Spotlight, and the letters went to the Home Screen's search (our test 13 Pro).
          // On a PC, Esc and the first character's letters keyed again, as before: Backspace there left the letters
          // in the text as letters (our test iPhone 15).
          alone = true
          logLine(`typing ${piece}: no candidate begins ${wanted}, its first character keyed alone`)
          if (this.pc) {
            await this.input("key esc")
            await this.input("type " + letters([...wanted][0]!))
          } else {
            const extra = letters(wanted).length - letters([...wanted][0]!).length
            for (let i = 0; i < extra; i++) await this.input("key backspace")
          }
          continue
        }
        // A rare character is not on the bar's first page: the panel of all candidates (the arrow at the bar's
        // right end) is opened and looked through.
        const panel = !found
        if (!found) found = await this.fromPanel(tokens, [...wanted][0]!)
        if (!found) {
          await this.input("key esc") // nothing half-typed stays in the field
          throw coded(new InputError(`no candidate starts "${wanted}" (saw: ${bar.map((c) => c.text).join(" ") || "none"}): look at the field with \`manina screen\`, and type what is missing in shorter parts. ${this.unpasted()}`), "candidate_not_found", "iphone.type")
        }
        // Space takes the first candidate. Right then Return did once, but in the Spotlight field of our test
        // phone (iOS 26) Return put in the letters keyed instead ("zhangwei" for 张伟). After a candidate was
        // tapped, Space moves the highlight on instead: from then on each is tapped. An emoji OCR does not
        // read can sit before the first candidate read: then it is tapped, not keyed.
        spaced = undefined
        // On the bar recovered above, Space highlighted 测试 and a second Space moved on to 测试个.
        // Before a space and an English word too: a tap on the bar that misses puts the letters in as they are, and
        // missed 2 times in 10 ("王玥 hello 北京" went in as "wangyue hello 北京" on our test 13 Pro, the pointer not
        // seen over the bar). Space followed at once by Ctrl+Space left the syllables in Notes (ceshimanina for
        // 测试 manina): the change to English waits for the candidate and reads the keyboard first (`separator`).
        if (found.index === 0 && found.token.left < 0.08 && !panel && !tapped && !reread) {
          logLine(`typing ${piece}: ${found.token.text} taken with Space`)
          await this.input("key space")
          spaced = found.token.text
        } else {
          logLine(`typing ${piece}: ${found.token.text} tapped at ${found.token.left.toFixed(2)},${found.token.top.toFixed(2)}${panel ? " in the panel" : ""}`)
          await this.tapAt(Math.round(500 * (found.token.left + found.token.right)), Math.round(500 * (found.token.top + found.token.bottom)))
          tapped = true
          // A cell of the panel missed leaves the panel open (its tabs 部首, 笔画 still showing), and everything typed
          // after went into it (on our test iPhone 15): it is closed, and typing stops there.
          if (panel) {
            await Bun.sleep(500)
            if ((await this.read()).some((t) => /^(部首|笔画|词频)$/.test(t.text.trim()))) {
              await this.input("key esc")
              throw coded(new InputError(`"${found.token.text}" was not taken from the panel of candidates: look at the field with \`manina screen\`, and type what is missing. ${this.unpasted()}`), "candidate_not_found", "iphone.type")
            }
          }
        }
        took = all(tokens)
        wanted = wanted.slice(found.token.text.length)
        if (single) taken = found.token.text
        if (alone) {
          alone = false
          if (wanted) await this.input("type " + letters(wanted))
        }
      }
    }
    // Read back: every run of Chinese, and every Latin word of some length, should now be on the screen.
    await Bun.sleep(600)
    const lost = (tokens: Token[]) => {
      const shown = tokens.map((token) => token.text).join("")
      // A character the model placed is left out of the run looked for: the PC cannot read it.
      const read = (piece: string) => readAs(piece).test(shown) || (this.placed.size > 0 && [...piece].every((c) => this.placed.has(c) || shown.includes(c)))
      return pieces.filter(([kind, piece]) => (kind === "han" || (kind === "latin" && piece.length > 2)) && !read(piece)).map(([, piece]) => piece)
    }
    // Not the bar's candidates: 你好 on the bar was taken for the 你好 of "Manina 你好" while its nihao was still
    // letters in the field (on our test iPhone 15), and typing was said to be done.
    // Late, the picture still shows the last candidate's letters, and its Space would be pressed again.
    let after = await fresh(await this.read(), text)
    const unbarred = (tokens: Token[]) => {
      const onBar = new Set(barBoxes(tokens))
      return tokens.filter((t) => !onBar.has(t))
    }
    let missing = lost(unbarred(after))
    // The Chinese read, and its pinyin left as letters, where they are: a run whose candidate was not taken shows here.
    const keyedAs = pieces.filter(([kind]) => kind === "han").map(([, piece]) => letters(piece))
    const ours = (t: Token) => /[㐀-䶿一-鿿]/.test(t.text) || keyedAs.some((keys) => t.text.toLowerCase().replace(/\s+/g, "").includes(keys))
    logLine(`typing: read back ${unbarred(after).filter(ours).map((t) => `${t.text}@${t.top.toFixed(2)}`).join(" | ") || "nothing"}${missing.length ? `; missing ${missing.map(logged).join(", ")}` : ""}`)
    // The Space that took the last candidate was once lost (on our test iPhone 15): its letters still composing, it is
    // pressed again.
    const composed = (tokens: Token[]) => tokens.map((token) => token.text).join("").toLowerCase().replace(/\s+/g, "")
    if (missing.length && spaced && composed(after).includes(letters(spaced))) {
      await this.input("key space")
      await Bun.sleep(600)
      after = await this.read()
      missing = lost(unbarred(after))
    }
    // Each part read somewhere on the screen is not the text in the field: 北京 of "北京 Beijing" was read in a
    // Spotlight result while the field held "beijing Beijing", and 王玥月 held all of 王玥 (our test phones). The
    // whole text is looked for in order on the field's line, or the lines it wraps onto.
    let held = inField(unbarred(after), text, this.placed)
    const line = fieldReads(unbarred(after), text)
    let reads = line?.text
    const unsure = new Set(this.unsure)
    if ((missing.length || !held) && this.pc) {
      // A PC's text recognition misreads small characters (王 as 亡): the screen is read again at twice its size. A
      // run whose characters are each read, placed by the model, or read only as another of the same pinyin (亡 for
      // 王) is typed, but not confirmed.
      // Not the bar's candidates: 见 among them was taken for the 见 of 我们明天见 when its jian was still letters.
      const all = await this.readSharp()
      const bar = new Set(barBoxes(all))
      const read = all.filter((t) => !bar.has(t))
      const sharp = read.map((t) => t.text).join("")
      missing = lost(read)
      // Read only as another character of its pinyin counts for a misread the PC is known to make (亡 for 王), never
      // for a whole run: 王悦 read back clearly was once said to be 王玥. The run is looked for in order, each
      // character in its place: every character of 今天天气很好 was read in 今天天气很很好, which is not it.
      const near = missing.filter((piece) => /[㐀-䶿一-鿿]/.test(piece) && nearly(piece, this.placed).test(sharp))
      for (const piece of near) unsure.add(piece)
      missing = missing.filter((piece) => !near.includes(piece))
      held ||= inField(read, text, this.placed)
      reads ??= fieldReads(read, text)?.text
    }
    if (!missing.length && !held && line) {
      // Read again by itself, the field's line: on the whole screen, our test 13 Pro's text recognition often missed
      // 王玥 in the field of "王玥 Manina2026" (read alone, it did not).
      const gray = await this.gray(await this.frame())
      const tall = (line.bottom - line.top) * gray.height
      const strip = await this.readStrip(gray, line.top * gray.height - tall, line.bottom * gray.height + tall)
      held = inField(strip, text, this.placed)
      if (!held) reads = fieldReads(strip, text)?.text ?? reads
    }
    if (missing.length) throw coded(new InputError(`typed, but not seen on the screen afterwards: ${missing.join(", ")}. Look with \`manina screen FILE --text\`: if the field had no focus, tap it, see the keyboard, and type again. ${this.unpasted()}`), "typed_not_seen", "iphone.type")
    if (!held) {
      logLine(`typing: ${[...text].length} characters not read in order on one line${reads === undefined ? "" : `; the field reads ${[...reads].length}`}`)
      return `typed "${text}", not confirmed on screen${reads === undefined ? "" : `: the field reads "${reads}"`}. Look with \`manina screen\`, and correct the field if it is not the text`
    }
    if (held === "near" && !unsure.size) unsure.add(text)
    // Taken by a guess because the PC reads it as another character no candidate of its pinyin is (玥 as 明 on the
    // bar too), and the field reads the whole text in place: it is the one typed.
    if (held === "seen") for (const char of unsure) if (SEEN_AS[char]) unsure.delete(char)
    return unsure.size ? `typed ${[...unsure].join(", ")}, not confirmed on screen` : undefined
  }

  /**
   * One character from the panel of all the candidates, opened with the arrow at the right end of the bar: a rare
   * one is not on the bar itself (玥 for "yue"). Undefined, the panel closed again, when it is not there either.
   */
  /**
   * `char` in the open panel of candidates, read one strip at a time: read whole, the panel's single characters, one
   * to a cell, mostly come back as nothing (on our test phone, 玥 among them), and read on a strip of the picture
   * by themselves, they do. Strips as tall as a character, overlapping by half, from the bar down; a piece of text
   * counts on the strip whose middle it is nearest.
   */
  private async panelStrips(frame: Uint8Array, row: number, char: string, guesses: Token[] = []): Promise<{ index: number; token: Token } | undefined> {
    const gray = await this.gray(frame)
    const tall = 0.08 * gray.width
    const step = tall / 2
    for (let top = row * gray.height - tall / 2; top + step < gray.height; top += step) {
      // At three times its size on a PC: at twice, 岳 was read as 囱 (on our test phone).
      const strip = await this.readStrip(gray, top, top + tall, this.pc ? 3 : 1)
      const inMiddle = strip.filter((t) => Math.abs((t.top + t.bottom) / 2 - 0.5) <= 0.25 + 1e-9)
      const placed = inMiddle.map((t) => ({ ...t, top: (top + t.top * tall) / gray.height, bottom: (top + t.bottom * tall) / gray.height }))
      const found = chooseChar(placed, char)
      if (found) return found
      // On a PC, a cell of one character read with another pinyin is one it may not know (玥 read as 明); an emoji's
      // cell is mostly mid grey, a character's mostly not.
      if (this.pc) guesses.push(...placed.filter((t) => /^[㐀-䶿一-鿿]$/.test(t.text) && !readings(t.text).includes(letters(char)) && !greyFilled(gray, t)))
    }
    return undefined
  }

  /**
   * The text on rows `top` to `bottom` (pixels) of a picture alone; on a PC at twice their size, where its text
   * recognition misread small characters (王 as 亡, on our test phone).
   */
  private async readStrip(gray: Gray, top: number, bottom: number, scale = this.pc ? 2 : 1): Promise<Token[]> {
    const png = pngOfRows(gray, top, bottom)
    if (scale === 1) return this.textOn(png)
    const rows = Math.max(1, Math.min(gray.height, Math.ceil(bottom)) - Math.max(0, Math.floor(top)))
    return this.textOn(await new Bun.Image(png).resize(Math.round(gray.width * scale), Math.round(rows * scale), { fit: "fill" }).png().bytes())
  }

  /** The whole screen read at twice its size on a PC (`readStrip`), in fractions of the screen as `read` gives them. */
  private async readSharp(): Promise<Token[]> {
    const gray = await this.gray(await this.frame())
    return this.readStrip(gray, 0, gray.height)
  }

  /** Read the candidate bar on its own, mapping boxes back to the screen. */
  private async barAgain(tokens: Token[], scale?: number): Promise<Token[]> {
    const keys = keysTop(tokens)
    if (keys === undefined) return []
    const gray = await this.gray(await this.frame())
    const [top, bottom] = [(keys - 0.075) * gray.height, (keys - 0.005) * gray.height]
    const strip = await this.readStrip(gray, top, bottom, scale)
    const tall = bottom - top
    return strip
      .map((t) => ({ ...t, top: (top + t.top * tall) / gray.height, bottom: (top + t.bottom * tall) / gray.height }))
      .filter((t) => /[㐀-䶿一-鿿]/.test(t.text))
      .flatMap(apart)
      .sort((a, b) => a.left - b.left)
  }

  private async fromPanel(tokens: Token[], char: string): Promise<{ index: number; token: Token } | undefined> {
    const keys = keysTop(tokens)
    if (keys === undefined) return undefined
    const bar = candidates(tokens)
    const row = bar.length ? (bar[0]!.top + bar[0]!.bottom) / 2 : keys - 0.045
    const arrow = tokens.find((t) => t.left > 0.85 && Math.abs((t.top + t.bottom) / 2 - row) < 0.025 && /^[vV∨⌄˅﹀]$/.test(t.text.trim()))
    const at: [number, number] = arrow ? [Math.round(500 * (arrow.left + arrow.right)), Math.round(500 * (arrow.top + arrow.bottom))] : [950, Math.round(1000 * row)]
    await this.tapAt(...at)
    await Bun.sleep(800)
    const shown = (await this.read()).filter((t) => t.top > row - 0.02).sort((a, b) => a.top - b.top || a.left - b.left)
    const frame = await this.frame()
    const guesses: Token[] = []
    const found = chooseChar(shown, char) ?? (await this.panelStrips(frame, row, char, guesses))
    if (found) return found
    // A PC's text recognition does not know some rare characters at all (玥, read as 明 on our test phone): the model
    // that finds things on the screen is asked for its cell.
    const spot = this.pc && this.locate ? await this.locate(frame, `the cell with exactly the Chinese character ${char} in the open panel of candidates over the keyboard`).catch(() => undefined) : undefined
    if (spot && spot[1] / 1000 > row - 0.03) {
      this.placed.add(char)
      const [x, y] = [spot[0] / 1000, spot[1] / 1000]
      return { index: -1, token: { text: char, left: x - 0.01, right: x + 0.01, top: y - 0.01, bottom: y + 0.01 } as Token }
    }
    // With no model (not signed in), or none found: the one cell read as a character of none of its readings, which
    // is not an emoji, is taken for it; the text is then said to be typed but not confirmed. With two such, neither
    // (乐 has yue among its readings, and was taken for 玥 once by the first only).
    const cells = guesses.filter((t, i) => !guesses.some((u, j) => j < i && Math.abs(u.left - t.left) < 0.02 && Math.abs(u.top - t.top) < 0.02))
    if (cells.length === 1 && cells[0]) {
      this.placed.add(char)
      this.unsure.add(char)
      return { index: -1, token: { ...cells[0], text: char } }
    }
    await this.tapAt(...at)
    await Bun.sleep(500)
    return undefined
  }
}

/** A search field's guess after the letters "ni" keyed into it: "ni — Nike", read as one box or as "ni" and "—". */
export function guessed(tokens: Token[]): boolean {
  const ni = (t: Token) => /ni$/i.test(t.text.trim())
  return tokens.some((t) => /ni\s*[—–]/i.test(t.text) || (/^[—–]/.test(t.text.trim()) && tokens.some((o) => ni(o) && Math.abs(o.top - t.top) < 0.01 && o.right <= t.left + 0.02)))
}

/** Whether a token's cell is mostly mid grey, as an emoji's is (a moon, a face); a character's strokes are thin. */
function greyFilled(g: Gray, t: Token): boolean {
  const [cx, cy, r] = [((t.left + t.right) / 2) * g.width, ((t.top + t.bottom) / 2) * g.height, 0.035 * g.width]
  let [mid, all] = [0, 0]
  for (let y = Math.max(0, Math.round(cy - r)); y < Math.min(g.height, Math.round(cy + r)); y++) {
    for (let x = Math.max(0, Math.round(cx - r)); x < Math.min(g.width, Math.round(cx + r)); x++) {
      const v = g.data[y * g.width + x]!
      if (v > 90 && v < 215) mid++
      all++
    }
  }
  return all > 0 && mid / all > 0.2
}

/**
 * The keyboard told by the small mark in the space bar's right corner: A on the English keyboard, 拼 on pinyin's.
 * The mark is looked for in the corner and told by its shape, not by how much of a fixed box it inks: on a phone
 * with a larger screen 拼 is smaller and lighter, filled the box as little as A does on another, and pinyin, already
 * up, was read as English after every press (reproduced on our test phones). 拼 is about as wide as it is high and most
 * of its lines cross three strokes or more; A is narrower than high and no line of it crosses more than two.
 * Undefined when the corner shows neither clearly (no mark, another keyboard, a space bar elsewhere): then it is
 * asked by typing.
 */
export function spaceMark(g: Gray): "english" | "pinyin" | undefined {
  const [x0, x1, y0, y1] = [Math.floor(0.64 * g.width), Math.floor(0.735 * g.width), Math.floor(0.875 * g.height), Math.floor(0.935 * g.height)]
  const [w, h] = [x1 - x0, y1 - y0]
  const at = (x: number, y: number) => g.data[(y0 + y) * g.width + x0 + x]!
  // The space bar's own gray: the middle value of the part of the corner that is on it on every phone seen.
  const box: number[] = []
  for (let y = Math.floor(0.888 * g.height) - y0; y < Math.floor(0.915 * g.height) - y0; y++) {
    for (let x = Math.floor(0.68 * g.width) - x0; x < Math.floor(0.73 * g.width) - x0; x++) box.push(at(x, y))
  }
  const bg = box.sort((a, b) => a - b)[box.length >> 1]!
  const ink = (x: number, y: number) => Math.abs(at(x, y) - bg) > 35
  // The lines of the corner that are on the bar: the longest run of lines not mostly of another gray (the bar's
  // edge, the keys over it, what is under it).
  let [top, bottom, start] = [0, 0, -1]
  for (let y = 0; y <= h; y++) {
    let other = 0
    if (y < h) for (let x = 0; x < w; x++) if (ink(x, y)) other++
    const onBar = y < h && other < 0.5 * w
    if (onBar && start < 0) start = y
    if (!onBar && start >= 0) {
      if (y - start > bottom - top) [top, bottom] = [start, y]
      start = -1
    }
  }
  let [left, right, first, last] = [w, -1, h, -1]
  for (let y = top; y < bottom; y++) {
    for (let x = 0; x < w; x++) {
      if (!ink(x, y)) continue
      if (x < left) left = x
      if (x > right) right = x
      if (y < first) first = y
      if (y > last) last = y
    }
  }
  if (right < 0) return undefined
  const [wide, high] = [right - left + 1, last - first + 1]
  if (wide > 0.06 * g.width || high > 0.03 * g.height || high < 0.006 * g.height) return undefined
  // How many of the mark's lines cross three strokes or more.
  let many = 0
  for (let y = first; y <= last; y++) {
    let [strokes, before] = [0, false]
    for (let x = left; x <= right; x++) {
      const now = ink(x, y)
      if (now && !before) strokes++
      before = now
    }
    if (strokes >= 3) many++
  }
  if (many >= 0.25 * high && wide >= 0.7 * high) return "pinyin"
  return many < 0.1 * high && wide < high ? "english" : undefined
}

/** Characters a PC's text recognition reads as another of the same pinyin, on our test phone at any size. */
const MISREAD: Record<string, string> = { 王: "亡" }
/**
 * Characters the PC's text recognition reads as another that typing them cannot give (not one of their pinyin's
 * candidates): read so, the character is there. On our test PC, 玥 came back as 明 or 圳 (ming, zhen; not
 * yue): typing said it was not confirmed, or failed, and the text was typed twice.
 */
const SEEN_AS: Record<string, string> = { 玥: "明圳" }
/** A part of typed text as server.log has it: its Chinese as it is, any other only by its length. */
const logged = (piece: string) => (/[㐀-䶿一-鿿]/.test(piece) ? piece : `${[...piece].length} letters`)

/** `text` as it may be read back, each character of SEEN_AS as itself or as what it is read as. */
function readAs(text: string): RegExp {
  return new RegExp([...text].map((c) => (SEEN_AS[c] ? `[${escape(c)}${[...SEEN_AS[c]!].map(escape).join("")}]` : escape(c))).join(""), "u")
}

const escape = (c: string) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * A run as the PC may read it back: each character as itself or as the other one it is known to be misread as (亡 for
 * 王), one placed by the model (which the PC cannot read) as any one character or none, all in the run's order.
 */
export function nearly(piece: string, placed: Set<string>): RegExp {
  return new RegExp([...piece].map((c) => (placed.has(c) ? ".?" : MISREAD[c] ? `[${escape(c)}${escape(MISREAD[c]!)}]` : escape(c))).join(""), "u")
}

/** Text as the read-back compares it: no spaces or marks, case and the letters OCR takes for one another aside. */
function squash(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "").replace(/0/g, "o").replace(/[1i]/g, "l")
}

/** The boxes read on the screen as lines, top to bottom, each left to right: a box is on the line its middle is in. */
function linesOf(tokens: Token[]): Token[][] {
  const lines: Token[][] = []
  for (const t of [...tokens].sort((a, b) => a.top - b.top)) {
    const middle = (t.top + t.bottom) / 2
    const line = lines.find((l) => middle > l[0]!.top && middle < l[0]!.bottom)
    if (line) line.push(t)
    else lines.push([t])
  }
  return lines.map((l) => l.sort((a, b) => a.left - b.left))
}

/**
 * The text of each line read on the screen, and of the lines that follow each other closely (a field's text wrapping)
 * run together: lines i..j for every such stretch, squashed.
 */
function stretches(tokens: Token[]): string[] {
  const lines = linesOf(tokens)
  const texts = lines.map((l) => squash(l.map((t) => t.text).join("")))
  const out: string[] = []
  for (let i = 0; i < lines.length; i++) {
    let text = ""
    for (let j = i; j < lines.length; j++) {
      const [last, next] = [lines[j - 1]?.[0], lines[j]![0]!]
      if (j > i && last && next.top - last.bottom > 1.2 * (last.bottom - last.top)) break
      text += texts[j]
      out.push(text)
    }
  }
  return out
}

/**
 * The whole of `text` read in order where it was typed: on one line, or on lines that follow each other closely, with
 * nothing in between (王玥月 is not 王玥). "near" when only as the PC may read it back (`nearly`): 亡 for 王, a
 * character placed by the model as any one or none.
 */
export function inField(tokens: Token[], text: string, placed: Set<string> = new Set()): "seen" | "near" | undefined {
  const wanted = squash(text)
  if (!wanted) return "seen"
  const lines = stretches(tokens)
  const read = readAs(wanted)
  if (lines.some((line) => read.test(line))) return "seen"
  const model = new RegExp([...wanted].map((c) => (placed.has(c) ? ".?" : escape(c))).join(""), "u")
  if (placed.size && lines.some((line) => model.test(line))) return "seen"
  const near = nearly(wanted, placed)
  return lines.some((line) => near.test(line)) ? "near" : undefined
}

/** The field typed into, read: the one line on the screen that ends as `text` does (its last characters), and where it is. */
export function fieldReads(tokens: Token[], text: string): { text: string; top: number; bottom: number } | undefined {
  const tail = squash(text).slice(-4)
  if (!tail) return undefined
  const ending = linesOf(tokens).filter((l) => squash(l.map((t) => t.text).join("")).endsWith(tail))
  if (ending.length !== 1) return undefined
  const line = ending[0]!
  return { text: line.map((t) => t.text.trim()).join(" "), top: Math.min(...line.map((t) => t.top)), bottom: Math.max(...line.map((t) => t.bottom)) }
}

/**
 * Chinese with Latin letters or digits in one text ("CP-2015 吸锡带 2.0mm"): on a Mac it goes through the clipboard.
 * Typed, every change between the English and pinyin keyboards could fail, and a product name's Chinese is often no
 * candidate of its pinyin (助焊膏, a product's word, is not among the first candidates for its pinyin).
 */
export function mixedHan(text: string): boolean {
  return /\p{Script=Han}/u.test(text) && /[A-Za-z0-9]/.test(text)
}

/**
 * Whether `type` puts `text` in through the clipboard where it can (a Mac's, as `paste` does): text with what no key
 * here makes (an emoji, an accented letter), or a new line inside it, which the Return key would turn into a send or
 * a field left (a profile's bio saved half written). A new line only at its end is the Return key, as it always was.
 */
export function pastedInstead(text: string): boolean {
  return runs(text).dropped.length > 0 || text.replace(/\n$/, "").includes("\n")
}

/**
 * Pasted text read back: each of its lines on the screen, read as typing is, without what OCR does not read (an
 * emoji). A line of nothing else is not looked for. Not seen when no line has anything to read.
 */
export function pastedSeen(tokens: Token[], text: string): boolean {
  const lines = readable(text)
  return lines.length > 0 && lines.every((line) => inField(tokens, line) === "seen" || (/^[\x00-\x7f]*$/.test(line) && asciiSeen(tokens, line)))
}

/** The lines of `text` OCR can read back: what no key makes taken out (an emoji), and lines with no letter or digit left out. */
function readable(text: string): string[] {
  return text
    .split("\n")
    .map((line) => {
      const skip = new Set(runs(line).dropped)
      return [...line].filter((c) => !skip.has(c)).join("").trim()
    })
    .filter((line) => /[\p{L}\p{N}]/u.test(line))
}

/** How many times, half a second apart, the screen is looked at for iOS's Allow Paste alert after Cmd+V: about 3 s. */
const PASTE_ALERT_LOOKS = 6

/**
 * The Allow Paste button of iOS's alert before a paste from another device (允许粘贴 in Chinese), never Don't Allow
 * Paste (不允许粘贴): pieces read next to each other on one line, run together. A Mac reads a word a piece ("Allow",
 * "Paste" on our test 13 Pro), and a piece standing alone was never the button.
 */
export function allowPasteButton(tokens: Token[]): Token | undefined {
  const plain = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, "")
  const next = (a: Token, b: Token) => b.left - a.right < 1.5 * (a.bottom - a.top)
  const found: Token[] = []
  for (const line of linesOf(tokens)) {
    for (let i = 0; i < line.length; i++) {
      const before = line[i - 1]
      if (before && next(before, line[i]!) && /(don['’]?t|不)$/.test(plain(before.text))) continue
      let text = ""
      for (let j = i; j < line.length && (j === i || next(line[j - 1]!, line[j]!)) && text.length < 10; j++) {
        text += plain(line[j]!.text)
        if (text !== "allowpaste" && text !== "允许粘贴") continue
        const run = line.slice(i, j + 1)
        found.push({ text: line.slice(i, j + 1).map((t) => t.text).join(" "), left: Math.min(...run.map((t) => t.left)), top: Math.min(...run.map((t) => t.top)), right: Math.max(...run.map((t) => t.right)), bottom: Math.max(...run.map((t) => t.bottom)) })
        break
      }
    }
  }
  return found.length === 1 ? found[0] : undefined
}

/** How long after this Mac's clipboard is set the phone is given before Cmd+V, in ms: it has the Mac's clipboard by then. */
const PASTE_WAIT = 6500
/** Times the clipboard is set again when something else replaced it before the paste. */
const PASTE_RESETS = 2

/** Said with a failed text: typing failed, and what is on the clipboard is not known, so tapping Paste is no way round it. */
const UNPASTED = "The clipboard's content is unknown: do not paste instead"

/** A keyboard on the screen: one with letters (any language), or the pad of digits a number field brings up. */
export function keyboardUp(tokens: Token[]): boolean {
  if (keyboardLanguage(tokens) !== undefined) return true
  // Keyboards with no letter keys to read, by their own names (on our test 13 Pro: a voice keyboard).
  if (tokens.some((t) => t.top > 0.55 && /^(?:Typeless|Tap to speak|Grammarly)$/i.test(t.text.trim()))) return true
  if (new Set(tokens.filter((t) => t.top > 0.55 && /^[0-9]$/.test(t.text.trim())).map((t) => t.text.trim())).size >= 6) return true
  return bottomRowRead(tokens)
}

/**
 * A keyboard's bottom row read where its letter keys are not: the space bar's label, and beside it on the same row the
 * key that switches to digits or the return key's label. On our test 8 Plus (iOS 16), Spotlight's keyboard lies
 * translucent over the blurred wallpaper and only "123", "space" and "search" were read of it, with two letters.
 */
function bottomRowRead(tokens: Token[]): boolean {
  const low = tokens.filter((t) => t.top > 0.8)
  const mid = (t: Token) => (t.top + t.bottom) / 2
  const space = low.find((t) => /^(?:space|空格)$/i.test(t.text.trim()))
  return Boolean(space && low.some((t) => t !== space && Math.abs(mid(t) - mid(space)) < 0.03 &&
    /^(?:123|\.\?123|search|return|go|done|next|send|join|搜索|换行|前往|完成|发送|下一项)$/i.test(t.text.trim())))
}

/**
 * A password or verification-code field on the screen: dots where its text is, or the words of such a sheet. AirPlay
 * masks secure content, so the keyboard of such a field is not in the mirrored picture; used only with none seen.
 */
export function secureField(tokens: Token[]): boolean {
  if (tokens.some((t) => /[•●∙·*]{3,}/.test(t.text.replace(/\s/g, "")))) return true
  return /\b(?:password|passcode|verification code|security code|one-time code|enter (?:the )?(?:\d-digit )?code)\b/i.test(tokens.map((t) => t.text).join(" "))
}

/** The last word of ASCII text, the one read back: what came before it may have scrolled out of the field. */
function lastWord(text: string): string {
  return text.split(/\s+/).filter((word) => word.length > 2).at(-1) ?? ""
}

/**
 * ASCII text read back on the screen: its last word of three characters or more (case, spaces, and letters OCR
 * takes for one another aside), or a run of dots where a password field hides it. True when it has no such word.
 */
export function asciiSeen(tokens: Token[], text: string): boolean {
  const word = lastWord(text)
  if (!word) return true
  if (tokens.some((t) => /[•●∙·*]{3,}/.test(t.text.replace(/\s/g, "")))) return true
  const plain = (s: string) => s.toLowerCase().replace(/\s/g, "").replace(/0/g, "o").replace(/[1i|]/g, "l")
  return plain(tokens.map((t) => t.text).join("")).includes(plain(word).slice(-12))
}

/**
 * The pinyin keyboard composing the letters keyed for `piece`: a candidate in the bar begins with a character said
 * as its first one is. Words of the page over the keys, read as the bar, do not as a rule.
 */
function composing(tokens: Token[], piece: string): boolean {
  const first = letters([...piece][0]!)
  return candidates(tokens).some((t) => letters([...t.text][0]!) === first)
}

/**
 * What `type` says of characters no key here makes. Option-key accents on a US layout were not taken up: they
 * depend on the layout chosen for each keyboard on the phone, and the read-back could not check them.
 */
function untypeable(chars: string[]): string {
  const list = [...new Set(chars)].map(shown).join(" ")
  return (
    `nothing was typed: the iPhone's keyboard cannot type ${list} from here (only English letters, ASCII marks and Chinese through pinyin). ` +
    "Type the text without them (an accented letter as its plain one); they can be added on the phone by hand"
  )
}

const same = (text: string, app: string) => text.trim().toLowerCase() === app.trim().toLowerCase()
const heading = (tokens: Token[], name: RegExp) => tokens.find((t) => name.test(t.text.trim()) && t.left < 0.12)

/**
 * In Spotlight's results, where to tap for the app `app` itself, as fractions of the screen; undefined when the
 * text read does not say. Its row heads the list "Apps" (应用); or it is the Top Hit shown as a tile, the name
 * under the icon with the app's own shortcuts beside it (the Top Hit shown as a row, "TikTok" over "Apps", may be
 * the app's page in Settings).
 */
export function appPlace(tokens: Token[], app: string): [x: number, y: number] | undefined {
  const below = (head: Token, far: number) => tokens.filter((t) => t.top > head.bottom && t.top - head.bottom < far).sort((a, b) => a.top - b.top)
  const apps = heading(tokens, /^(?:Apps?|应用|应用程序)$/)
  const row = apps && below(apps, 0.09)[0]
  if (row && same(row.text, app)) return [(row.left + row.right) / 2, (row.top + row.bottom) / 2]
  return topHit(tokens, app)
}

/**
 * Where the icon of the app `app` is when it is Spotlight's Top Hit shown as a tile: the name under the icon, with
 * the app's own shortcuts beside it. Not the Top Hit shown as a row, "TikTok" over "Apps" or "Settings": that may
 * be the app's page in Settings.
 */
export function topHit(tokens: Token[], app: string): [x: number, y: number] | undefined {
  // The text is read word by word: "Top Hit" comes as "Top" and "Hit" (taken as one, the tile was never found, and
  // "open Settings" ended as no such app every second time on the real phone).
  const top = heading(tokens, /^(?:Top(?: Hit)?|最佳.*结果|热门.*结果)$/)
  const tile = top && tokens.filter((t) => t.top > top.bottom && t.top - top.bottom < 0.13).find((t) => same(t.text, app) && t.left < 0.15)
  if (!tile) return undefined
  const kind = tokens.some((t) => /^(?:Apps?|应用|应用程序|Settings|设置)$/.test(t.text.trim()) && t.top > tile.top && t.top - tile.bottom < 0.03 && Math.abs(t.left - tile.left) < 0.06)
  return kind ? undefined : [(tile.left + tile.right) / 2, tile.top - 0.03]
}

/**
 * Whether text read off a screen is Spotlight's, up with its keyboard: the headings of its results (Top Hit,
 * Suggestions) at the left, over the keys.
 */
export function spotlightUp(tokens: Token[]): boolean {
  return (spotlightHeads(tokens) || spotlightLink(tokens)) && keyboardUp(tokens)
}

/**
 * The text of a line from `t` on, up to `words` words: a reader that gives each word alone reads "Siri" and
 * "Suggestions" apart (on our test 8 Plus), so a heading's second word can start past the left margin.
 */
function lineFrom(tokens: Token[], t: Token, words: number): string[] {
  const mid = (u: Token) => (u.top + u.bottom) / 2
  const texts = [t.text.trim()]
  for (let at = t; texts.length < words; ) {
    const next = tokens.find((u) => u !== at && u.left >= at.left && u.left - at.right < 0.03 && Math.abs(mid(u) - mid(at)) < (at.bottom - at.top) / 2)
    if (!next) break
    texts.push(next.text.trim())
    at = next
  }
  return texts.map((_, i) => texts.slice(0, i + 1).join(" "))
}

/** Spotlight's headings at the left of its results (Top Hit, Suggestions; 建议, Siri建议 with or without the space). */
export function spotlightHeads(tokens: Token[]): boolean {
  const head = /^(?:Top(?: Hit)?|Suggestions|Siri Suggestions|最佳.*结果|热门.*结果|建议|Siri\s*建议)$/
  return tokens.some((t) => t.left < 0.12 && t.top < 0.5 && lineFrom(tokens, t, 2).some((text) => head.test(text)))
}

/**
 * Spotlight's "Search in App" link at the right of a heading of its results: there with a search kept in its field
 * (on our test 8 Plus, iOS 16, whose Home Screen has no Search button to tell it was opened from there), when no
 * heading of suggestions is.
 */
function spotlightLink(tokens: Token[]): boolean {
  return tokens.some((t) => t.left > 0.5 && t.top < 0.6 && lineFrom(tokens, t, 3).some((text) => /^(?:Search in App|在\s*App\s*中搜索)$/.test(text)))
}

/** Where "Search in App" is beside the heading that is the app's name in Spotlight's results, as fractions of the screen. */
export function searchInApp(tokens: Token[], app: string): [x: number, y: number] | undefined {
  if (/^(?:settings|设置)$/i.test(app.trim())) return undefined // that heading lists the pages of Settings
  const head = tokens.find((t) => same(t.text, app) && t.left < 0.12)
  const beside = head && tokens.find((t) => /^(?:Search|搜索|在)/.test(t.text.trim()) && t.left > 0.5 && Math.abs(t.top - head.top) < 0.012)
  return beside ? [(beside.left + beside.right) / 2, (beside.top + beside.bottom) / 2] : undefined
}

/** Whether a place at height `y` (a fraction of the screen) is in the results' list headed "Settings" (设置). */
export function underSettings(tokens: Token[], y: number): boolean {
  const head = heading(tokens, /^(?:Settings|设置)$/)
  return head !== undefined && y > head.top && y - head.bottom < 0.11
}

/**
 * The question of an iOS permission alert read on the screen ("TikTok" would like to access the Camera), or
 * undefined: one that also has its Don't Allow button. iOS takes only a finger on these (on the real phone, the
 * pointer on Allow, clicked seven times, and neither the Home key nor the swipe home got out of it).
 */
export function permissionAlert(tokens: Token[]): string | undefined {
  if (!tokens.some((t) => /^(?:Don.t Allow|不允许)$/i.test(t.text.trim()))) return undefined
  const at = tokens.findIndex((t) => /would like|想(?:要)?(?:访问|使用|给你|给您|查找|添加)/i.test(t.text))
  if (at < 0) return undefined
  // The question runs over a few lines, to its full stop.
  let text = ""
  for (const t of tokens.slice(at, at + 4)) {
    text += (text && /[A-Za-z]$/.test(text) ? " " : "") + t.text.trim()
    if (/[.。?？]$/.test(text)) break
  }
  return text
}

/**
 * Whether text read off a screen is the Lock Screen's or its passcode's: "Enter Passcode" above the keypad, or the
 * line at the bottom of the Lock Screen that says to swipe up.
 */
export function lockScreen(tokens: Token[]): boolean {
  // Read a word at a time on some computers: the words are put together, in the order read.
  const text = tokens.map((t) => t.text.trim()).join(" ")
  return /\bEnter (?:iPhone )?Passcode\b|输入\s*(?:iPhone\s*)?密码|\bSwipe up to (?:open|unlock)\b|(?:向)?上\s*(?:滑|轻扫)\s*(?:以)?\s*(?:打开|解锁)/i.test(text)
}

/**
 * Whether text read off a screen is the Home Screen's: its Search button (Search, 搜索) in the middle, above the
 * Dock, as iOS 16 and later show it. Spotlight's own field is higher up, or at the top.
 */
export function homeScreen(tokens: Token[]): boolean {
  return Boolean(searchButton(tokens))
}

function searchButton(tokens: Token[]): Token | undefined {
  return tokens.find((t) => {
    const [x, y] = [(t.left + t.right) / 2, (t.top + t.bottom) / 2]
    return /^(?:[Qq]\s*)?(?:Search|搜索)$/.test(t.text.trim()) && Math.abs(x - 0.5) < 0.12 && y > 0.72 && y < 0.9
  })
}

/** The language of the Home Screen read off it, by its Search button; undefined when it is not seen. */
export function homeLanguage(tokens: Token[]): "en" | "zh" | undefined {
  const button = searchButton(tokens)
  return button && (button.text.includes("搜索") ? "zh" : "en")
}

/**
 * The keys that type an app's name in Spotlight, which takes Latin letters from the keyboard: a name in Latin
 * letters as it is, a Chinese one as its pinyin (Spotlight finds 备忘录 from "beiwanglu" on either keyboard).
 */
function keysFor(app: string): string {
  return /^[\x20-\x7e]+$/.test(app) ? app : letters(app).replace(/[^A-Za-z0-9 ]/g, "")
}

/**
 * The back button at the top left, read off the screen, in thousandths: below the status bar (where "◀ Search" goes
 * back to another app), in the left part of the bar, and looking like one: text that begins with a chevron ("<
 * Settings"), or says Back or 返回, or the name of the page before with a chevron drawn left of it (`chevronLeft`, on
 * `picture`). Never a word alone ("New", "Edit"), which would do something else; never the time.
 */
export function backButton(tokens: Token[], picture?: Gray): [number, number] | undefined {
  const near = tokens.filter((t) => {
    const y = (t.top + t.bottom) / 2
    return y > 0.055 && y < 0.115 && t.left < 0.2 && (t.left + t.right) / 2 < 0.4 && !/^\d{1,2}[:：.]\d{2}/.test(t.text)
  })
  const looksBack = (t: Token) => /^\s*[<‹〈❮←]/.test(t.text) || /^(back|返回|后退)$/i.test(t.text.trim()) || Boolean(picture && chevronLeft(picture, t))
  const t = near.sort((a, b) => a.left - b.left).find(looksBack)
  return t && [Math.round(500 * (t.left + t.right)), Math.round(500 * (t.top + t.bottom))]
}

/**
 * One aim of the pointer, as server.log says it: the place in thousandths of the screen, the travel in use and where
 * it comes from, and what the looks at the picture came to (the corrections made, and where the pointer was seen).
 */
/** Where an aim's time went: measuring the travel, bringing the pointer home, and when each round of looks began. */
export interface AimTimes {
  home: number
  measure: number
  rounds: number[]
}

/**
 * An aim's time in words, in ms: all of it, measuring (when it was), going home, the move until the first look, and
 * each round of looks with the correction after it ("in 2067 ms: home 610, move 120, looks 450 + 520").
 */
export function timeWords(t: AimTimes, start: number, end: number): string {
  const parts = [t.measure >= 50 ? `measure ${t.measure}` : "", t.home ? `home ${t.home}` : ""]
  if (t.rounds.length) {
    parts.push(`move ${Math.max(0, t.rounds[0]! - start - t.measure - t.home)}`)
    parts.push(`looks ${t.rounds.map((at, i) => (t.rounds[i + 1] ?? end) - at).join(" + ")}`)
  }
  return `in ${end - start} ms${parts.some(Boolean) ? ": " + parts.filter(Boolean).join(", ") : ""}`
}

function aimWords(place: readonly [number, number], travel: readonly number[], from: string, looks: { corrections: number; notFound: boolean; gaveUp: boolean }, at?: readonly [number, number]): string {
  const fixed = looks.corrections ? `${looks.corrections} correction${looks.corrections === 1 ? "" : "s"}` : "no correction"
  const end = at ? `on it at ${at[0]},${at[1]}` : looks.notFound ? "pointer not seen" : looks.gaveUp ? "still off after the last correction" : "not seen there"
  return `aim ${place.map(Math.round).join(",")} with travel ${travel.join(" ")} (${from}): ${fixed}, ${end}`
}
