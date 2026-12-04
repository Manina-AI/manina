import { randomBytes } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { IPhoneStatus } from "@manina/contracts"
import type { Direction } from "../../act.ts"
import type { Device, DirectDevice } from "../types.ts"
import { ocr, type Token } from "../view.ts"
import { configDir } from "../../paths.ts"
import { grayFromPng, type Gray } from "../../pixels.ts"
import { AirPlay } from "./airplay.ts"
import { iphoneHost, nativePath } from "./host.ts"
import { InputError, Pointer, shown } from "./hid.ts"
import { candidates, choose, keyboardLanguage, letters, runs } from "./pinyin.ts"
import { changedNear, differs, HOME_BOX, pointerAt, type Box } from "./pointing.ts"
import { Radio } from "./radio.ts"
import { Video } from "./video.ts"
import { coded } from "../../stats.ts"

/** iphone.json in the config dir: this computer's identity towards the phone, and the phone it is paired with. */
interface Saved {
  /** A MAC-like identity for AirPlay, made once. */
  identity: string
  /** The Bluetooth identity of the phone that paired. */
  owner?: string
  /** The address the phone mirrors from: the only one the receiver admits. */
  phoneIp?: string
  /** Bluetooth identities found not to be the phone that mirrors: they get no keyboard or pointer reports. */
  denied?: string[]
}

/** Finds one thing on a picture of the screen: its place in thousandths, or undefined when it is not there. */
export type Locator = (frame: Uint8Array, text: string) => Promise<[x: number, y: number] | undefined>

export type { IPhoneStatus } from "@manina/contracts"

const NAME = "Manina"
const PAIRING_MS = 180_000
/**
 * Pointer travel for the whole screen after `home` (which leaves the pointer 13% in from the left), in `move`
 * units, measured on an iPhone 15 Pro Max at the default tracking speed. Another phone or speed:
 * MANINA_POINTER="x0 width height".
 */
const POINTER = [-71, 543, 1177] as const
/** A place in the phone's own frame the pointer is moved to from `home`, to see which way a sideways screen turned. */
const PROBE = [300, 400] as const
/**
 * Places in the phone's own frame the pointer goes to from `home` to check that it reaches the phone that
 * mirrors: each in another direction from where `home` leaves it.
 */
const CHECKS: readonly (readonly [number, number])[] = [[500, 450], [300, 700], [850, 200]]
/** Swipes on an upright screen, in pointer units: how far it flicks. */
const FLICKS: Record<Direction, [number, number]> = { up: [0, -450], down: [0, 450], left: [-350, 0], right: [350, 0] }
/** Swipes on a sideways screen, in thousandths of the picture: where the pointer starts, and how far it flicks. */
const SIDE_FLICKS: Record<Direction, [x: number, y: number, dx: number, dy: number]> = {
  up: [500, 613, 0, -382],
  down: [500, 388, 0, 382],
  left: [675, 500, -645, 0],
  right: [325, 500, 645, 0],
}
const NOT_TAPPED =
  "nothing was tapped: the pointer could not be brought onto the place and seen there (the AssistiveTouch button or a moving screen may hide it). Look with `manina screen FILE` and try again"
const TURN_UNSEEN =
  "nothing was done: the screen is sideways, and the pointer could not be seen to tell which way the phone is turned. Look with `manina screen FILE` and try again, or turn the phone upright"
const STILL_SIDEWAYS =
  "home was tried twice and the screen still shows sideways: the app may still be open (or this phone's Home Screen turns too). Look with `manina screen FILE`"
const NOT_PRESSED =
  "nothing was pressed: the pointer could not be brought onto the place and seen there (the AssistiveTouch button or a moving screen may hide it). Look with `manina screen FILE` and try again"
const UNCHECKED =
  "the Bluetooth pointer could not be checked against the mirrored picture (the screen was sideways, turned or changed while it moved): nothing was done and nothing was turned away. Hold the phone upright on a still screen and try again"
const POINTER_UNSEEN =
  "nothing was tapped: the pointer could not be seen on the label (the AssistiveTouch button or a moving screen may hide it). Look with `manina screen FILE`, then tap the place yourself with `manina tap X Y`"
const SCREEN_TURNED = "nothing was tapped: the screen turned while the pointer was on its way. Look with `manina screen FILE --text` and try again"
const NO_PICTURE = `no picture from the iPhone: in Control Centre, choose Screen Mirroring > ${NAME}`
const NOT_ENGLISH =
  "the keyboard could not be brought to English: tap the text field and check with `manina screen` that the keyboard is up, then type again; " +
  "if it is up, add the English keyboard under Settings > General > Keyboard > Keyboards"
const NOT_PINYIN =
  "the keyboard could not be brought to Simplified Pinyin: tap the text field and check with `manina screen` that the keyboard is up, then type again; " +
  "if it is up, add Simplified Pinyin under Settings > General > Keyboard > Keyboards"
export const OTHER_DEVICE =
  "the Bluetooth keyboard and pointer reach another device, not the iPhone that mirrors (it was turned away): " +
  "run `manina iphone pair` and pair the mirroring iPhone with Manina under Settings > Bluetooth"

const file = () => join(configDir(), "iphone.json")

/** POINTER, or MANINA_POINTER when it is set. */
function calibration(): readonly [x0: number, width: number, height: number] {
  const custom = (process.env.MANINA_POINTER ?? "").split(/\s+/).filter(Boolean).map(Number)
  return custom.length === 3 ? (custom as [number, number, number]) : POINTER
}

/**
 * How the phone's own (portrait) frame lies on the picture. The pointer moves in that frame whichever way the
 * screen turned (tried on an iPhone 15 Pro Max, iOS 26): sideways, the phone's top is at the picture's left or
 * at its right.
 */
type Turn = "upright" | "topLeft" | "topRight"

/** A place on the picture, in thousandths, as the same place in the phone's own frame. */
function upright(turn: Turn, x: number, y: number): [number, number] {
  return turn === "topLeft" ? [1000 - y, x] : turn === "topRight" ? [y, 1000 - x] : [x, y]
}

/** A place in the phone's own frame, in thousandths, as the same place on the picture. */
function onPicture(turn: Turn, x: number, y: number): [number, number] {
  return turn === "topLeft" ? [y, 1000 - x] : turn === "topRight" ? [1000 - y, x] : [x, y]
}

/**
 * Where `home` may have left the pointer on a picture with `turn`, in thousandths of it. Sideways, both places
 * it may be: the phone may have been turned the other way since it was last seen.
 */
function homes(turn: Turn): Box[] {
  if (turn === "upright") return [HOME_BOX]
  return (["topLeft", "topRight"] as const).map((way) => {
    const [x1, y1] = onPicture(way, HOME_BOX.left, HOME_BOX.top)
    const [x2, y2] = onPicture(way, HOME_BOX.right, HOME_BOX.bottom)
    return { left: Math.min(x1, x2), top: Math.min(y1, y2), right: Math.max(x1, x2), bottom: Math.max(y1, y2) }
  })
}

/** A way across the picture, in thousandths of it, as pointer units in the phone's own frame. */
function units(turn: Turn, dx: number, dy: number): [number, number] {
  const [, width, height] = calibration()
  const [x, y] = upright(turn, dx, dy)
  const [x0, y0] = upright(turn, 0, 0)
  return [Math.round(((x - x0) * width) / 1000), Math.round(((y - y0) * height) / 1000)]
}

function load(): Saved {
  try {
    const saved = JSON.parse(readFileSync(file(), "utf8"))
    if (saved.identity) return saved
  } catch {}
  const saved: Saved = { identity: [2, ...randomBytes(5)].map((byte) => byte.toString(16).padStart(2, "0")).join(":") }
  writeFileSync(file(), JSON.stringify(saved), { mode: 0o600 })
  return saved
}

/** Whether a phone has paired with this computer. */
export function iphonePaired(): boolean {
  try {
    return Boolean(JSON.parse(readFileSync(file(), "utf8")).owner)
  } catch {
    return false
  }
}

/**
 * An iPhone driven from this computer with no extra hardware: the phone mirrors its screen here over AirPlay,
 * and this computer is its Bluetooth keyboard and pointer. What the computer itself supplies is in host.ts.
 */
export class IPhone implements Device {
  readonly id = "iphone"
  readonly source = "iphone"
  /** Set by whoever runs tasks: how apps' icons and back arrows are found. */
  locate?: Locator
  /**
   * For the usage stats, from the looks that correct the pointer's aim: how many times it was moved again to
   * correct it; was not seen, so nothing was corrected; and gave up, when the first correction still left it 6
   * pixels or more off, so the second and last was made (whether that one landed is not looked at).
   */
  readonly aim = { corrections: 0, notFound: 0, gaveUp: 0 }

  private saved = load()
  private helper: string
  private radio: Radio
  private air: AirPlay
  private video: Video
  private pointer: Pointer
  private mirroring = false
  private model = ""
  private pairingUntil = 0
  private pairingTimer?: ReturnType<typeof setTimeout>
  private pairingCheck?: ReturnType<typeof setInterval>
  /** Counts mirroring sessions: a new one may come from another phone. */
  private session = 0
  /** The Bluetooth device and mirroring session last found to be one phone. */
  private checked?: string
  private checking?: Promise<boolean>
  private checkNote = ""
  private busy: Promise<unknown> = Promise.resolve()
  /** Presses of Ctrl+Space that went from one keyboard to another, learned while typing; "now": the one in use. */
  private hops = new Map<string, number>()
  private keyboardNow?: string
  /** Which way a sideways screen is turned, for the mirroring session and picture size it was seen on. */
  private sideways?: { key: string; turn: Turn }

  constructor() {
    const host = iphoneHost()
    if (!host) throw coded(new Error("an iPhone is driven from a Mac: this computer can drive Android phones"), "no_phone", "iphone.host")
    // Both programs are there, or nothing is started.
    this.helper = nativePath(host.helper)
    const receiver = nativePath(host.receiver)
    this.video = new Video(this.helper)
    const [width = 480, height = 1040, fps = 5] = (process.env.MANINA_AIRPLAY ?? "").split(/\s+/).filter(Boolean).map(Number)
    this.radio = new Radio({
      host,
      name: NAME,
      owner: this.saved.owner,
      denied: this.saved.denied,
      onPaired: (id) => this.save({ owner: id }),
    })
    this.pointer = new Pointer((report, data) => this.radio.report(report, data))
    this.air = new AirPlay({
      program: receiver,
      name: NAME,
      identity: this.saved.identity,
      keyFile: join(configDir(), "airplay.pem"),
      width,
      height,
      fps,
      lanAddress: host.lanAddress(),
      onEvent: (event) => {
        if (event.type === "ready" && this.saved.phoneIp) this.air.admit(this.pairingUntil ? "any" : this.saved.phoneIp)
        else if (event.type === "owner") this.save({ phoneIp: event.ip })
        else if (event.type === "model") this.model = event.model
        else if (event.type === "mirror") {
          this.mirroring = event.on
          this.session++
          this.video.reset()
        } else if (event.type === "video") this.video.push(event.data)
        else if (event.type === "exit") this.mirroring = false
      },
    })
  }

  get name(): string {
    return this.model ? `iPhone (${this.model})` : "iPhone"
  }

  private save(change: Partial<Saved>) {
    this.saved = { ...this.saved, ...change }
    writeFileSync(file(), JSON.stringify(this.saved), { mode: 0o600 })
  }

  status(): IPhoneStatus {
    const radio = this.radio.status
    return {
      bluetooth: radio.radio,
      advertising: radio.advertising,
      paired: Boolean(this.saved.owner),
      keyboard: radio.ready,
      stage: this.checkNote || radio.stage,
      mirroring: this.mirroring,
      model: this.model,
      phoneIp: this.saved.phoneIp ?? null,
      pairingSeconds: Math.max(0, Math.ceil((this.pairingUntil - Date.now()) / 1000)),
    }
  }

  /**
   * For three minutes a new phone may pair over Bluetooth, and the first phone on the local network to start
   * mirroring becomes the one that may. After that only they are let in.
   */
  pair(): void {
    clearTimeout(this.pairingTimer)
    this.pairingUntil = Date.now() + PAIRING_MS
    this.radio.accept(true)
    this.air.admit("any")
    this.checkNote = ""
    // A phone on this Mac's Apple Account bonds with it by itself and may listen to the keyboard while another
    // phone mirrors: each device that listens is checked against the picture, and turned away if it is not that one
    clearInterval(this.pairingCheck)
    this.pairingCheck = setInterval(() => {
      if (this.radio.status.ready && this.mirroring) void this.verify().catch(() => {})
    }, 2000)
    this.pairingTimer = setTimeout(() => {
      clearInterval(this.pairingCheck)
      this.pairingUntil = 0
      this.radio.accept(false)
      if (this.saved.phoneIp) this.air.admit(this.saved.phoneIp)
      else this.air.close()
    }, PAIRING_MS)
    this.pairingTimer.unref()
  }

  /** Forget the phone: nobody is let in until `pair`. The pairing records in the Mac's and the phone's Bluetooth settings stay. */
  forget(): void {
    clearTimeout(this.pairingTimer)
    this.pairingUntil = 0
    clearInterval(this.pairingCheck)
    this.checked = undefined
    this.checkNote = ""
    this.save({ owner: undefined, phoneIp: undefined, denied: undefined })
    this.radio.forget()
    this.radio.accept(false)
    this.air.close()
  }

  async stop(): Promise<void> {
    clearTimeout(this.pairingTimer)
    clearInterval(this.pairingCheck)
    await Promise.all([this.radio.stop(), this.air.stop(), this.video.stop()])
  }

  /**
   * One keyboard or pointer command, as `Pointer.run` takes them: "click", "move 300 600", "key cmd+space", "type hello".
   * What follows "type " is the text as it is: trimming it would drop a trailing no-break space, tab or form feed
   * before `Pointer.run` could refuse it, and type the rest as if it were all.
   */
  input(line: string): Promise<void> {
    const start = line.trimStart()
    const space = start.indexOf(" ")
    const command = (space < 0 ? start : start.slice(0, space)).trimEnd()
    const rest = space < 0 ? "" : start.slice(space + 1)
    const next = this.busy.then(() => this.pointer.run(command, command === "type" ? rest : rest.trim()))
    this.busy = next.catch(() => {})
    return next
  }

  async frame(): Promise<Uint8Array> {
    const picture = await this.video.frame()
    if (!picture) throw coded(new Error(NO_PICTURE), "mirroring_lost", "iphone.frame")
    return picture
  }

  /** A preview belongs to the mirroring session it was requested from, even if the decoder answers later. */
  async mirroredFrame(): Promise<Uint8Array | undefined> {
    if (!this.mirroring) return undefined
    const session = this.session
    const picture = await this.video.frame()
    if (this.mirroring && this.session === session) return picture
  }

  private async gray(picture: Uint8Array, thumb = false): Promise<Gray> {
    const image = new Bun.Image(picture)
    return grayFromPng(await (thumb ? image.resize(90, 195, { fit: "fill" }) : image).png().bytes())
  }

  /** The text on the screen now, read by the helper with the computer's own text recognition. */
  private async read(): Promise<Token[]> {
    return ocr(this.helper, await this.frame())
  }

  /** A place on the frame now, in its pixels, as thousandths of the screen. */
  private async thousandths(x: number, y: number): Promise<[number, number]> {
    const { width, height } = await new Bun.Image(await this.frame()).metadata()
    return [Math.round((x * 1000) / width), Math.round((y * 1000) / height)]
  }

  private async sizeNow(): Promise<[number, number]> {
    const { width, height } = await new Bun.Image(await this.frame()).metadata()
    return [width, height]
  }

  /** The pointer from where `home` leaves it to a place in the phone's own frame, in thousandths. */
  private moveTo(x: number, y: number): Promise<void> {
    const [x0, width, height] = calibration()
    return this.input(`move ${x0 + Math.floor((x * width) / 1000)} ${Math.floor((y * height) / 1000)} 10`)
  }

  /**
   * Which way the phone's own frame lies on a picture of `size` (else of the picture now), and whether that was
   * remembered rather than seen now. Upright when the picture is taller than wide.
   * Sideways, the pointer goes from `home` to PROBE and is looked for where each way would show it. What is
   * found is remembered for the mirroring session and picture size, until an aim fails or an upright picture is
   * seen; `fresh` looks again, for what cannot see where the pointer went (a swipe, `home`, the edge swipe).
   */
  private async turnOf(size?: readonly [number, number], fresh = false): Promise<{ turn: Turn; remembered: boolean }> {
    const [width, height] = size ?? (await this.sizeNow())
    if (width <= height) {
      this.sideways = undefined
      return { turn: "upright", remembered: false }
    }
    const key = `${this.session}|${width}x${height}`
    if (!fresh && this.sideways?.key === key) return { turn: this.sideways.turn, remembered: true }
    this.sideways = undefined
    await this.input("home")
    await Bun.sleep(300)
    const before = await this.gray(await this.frame())
    await this.moveTo(...PROBE)
    await Bun.sleep(300)
    const after = await this.gray(await this.frame())
    const found = (["topLeft", "topRight"] as const).filter((turn) => pointerAt(before, after, ...onPicture(turn, ...PROBE), homes(turn)))
    if (found.length !== 1 || [before, after].some((look) => look.width !== width || look.height !== height)) {
      throw coded(new InputError(TURN_UNSEEN), "pointer_unseen", "iphone.input")
    }
    this.sideways = { key, turn: found[0]! }
    return { turn: found[0]!, remembered: false }
  }

  /**
   * Bring the pointer to a place given in thousandths of the screen. With `correct`, the mirrored picture
   * corrects the aim: pointer acceleration makes a long move land a little off. What comes back is the look that
   * saw the pointer on the place, where on it the pointer is, in thousandths, and which way the screen is turned:
   * never without `correct`, and not after the last correction unless `confirm` adds a look for it. With `size`,
   * every frame looked at must be that many pixels across and down: otherwise the screen turned, and it stops
   * there. `signal` stops it between two steps. The move and every correction are made in the phone's own frame
   * (`turn`, else `turnOf`); when a remembered way is not borne out, the way is looked for again, once.
   */
  private async point(
    x: number,
    y: number,
    options: { correct?: boolean; confirm?: boolean; signal?: AbortSignal; size?: readonly [number, number]; turn?: Turn } = {},
  ): Promise<{ frame: Uint8Array; at: [number, number]; turn: Turn } | undefined> {
    if (options.turn) return this.aimAt(x, y, options.turn, options)
    options.signal?.throwIfAborted()
    const { turn, remembered } = await this.turnOf(options.size)
    const there = await this.aimAt(x, y, turn, options)
    if (there || !remembered || options.correct === false) return there
    // The phone may have been turned the other way since: the pointer went elsewhere.
    options.signal?.throwIfAborted()
    return this.aimAt(x, y, (await this.turnOf(options.size, true)).turn, options)
  }

  private async aimAt(
    x: number,
    y: number,
    turn: Turn,
    { correct = true, confirm = false, signal, size }: { correct?: boolean; confirm?: boolean; signal?: AbortSignal; size?: readonly [number, number] },
  ): Promise<{ frame: Uint8Array; at: [number, number]; turn: Turn } | undefined> {
    const [, width, height] = calibration()
    const look = async (frame: Uint8Array) => {
      const gray = await this.gray(frame)
      if (size && (gray.width !== size[0] || gray.height !== size[1])) {
        this.sideways = undefined
        throw coded(new InputError(SCREEN_TURNED), "text_moving", "iphone.input")
      }
      return gray
    }
    // An aim that fails sideways may have taken the wrong way: the next one looks again.
    const missed = () => {
      if (turn !== "upright") this.sideways = undefined
      return undefined
    }
    signal?.throwIfAborted()
    await this.input("home")
    const before = correct ? await look(await this.frame()) : undefined
    signal?.throwIfAborted()
    const [ux, uy] = upright(turn, x, y)
    await this.moveTo(ux, uy)
    if (!before) return undefined
    // Two corrections at most, each from one look at the screen. The usage stats count from what these looks
    // show and nothing else (no look is added for them, and nothing they count changes what is done). The look
    // `confirm` adds after the last correction is not counted.
    for (let round = 0; ; round++) {
      await Bun.sleep(300)
      signal?.throwIfAborted()
      const frame = await this.frame()
      // Only a pointer that arrived counts: sideways, where `home` may have left it is not looked at.
      const seen = pointerAt(before, await look(frame), x, y, homes(turn))
      if (!seen) {
        if (round < 2) this.aim.notFound++
        return missed()
      }
      const [sx, sy] = upright(turn, ...seen)
      const dx = Math.round(((ux - sx) * width) / 1000)
      const dy = Math.round(((uy - sy) * height) / 1000)
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return { frame, at: seen, turn }
      if (round === 2) return missed()
      signal?.throwIfAborted()
      await this.input(`move ${dx} ${dy} 10`)
      this.aim.corrections++
      // The second and last correction: the first left the pointer off, and no more are made after this one.
      if (round === 1) {
        this.aim.gaveUp++
        if (!confirm) return missed()
      }
    }
  }

  /**
   * Whether the keyboard and pointer reach the phone that mirrors, checked once per Bluetooth device and
   * mirroring session: the pointer goes to each of CHECKS and back, and the mirrored picture must change there
   * both times, every time, at the places one way of the screen puts them. Nothing is clicked or typed before
   * that. A device is turned away for good only on firm evidence: an upright picture that stayed one size from
   * before the first move to the last look, and nothing changing near any of the places. Anything else (sideways,
   * turning, or something changing that is not the pointer going to each place) turns nothing away and throws,
   * to be checked again.
   */
  verify(): Promise<boolean> {
    this.checking ??= this.check().finally(() => (this.checking = undefined))
    return this.checking
  }

  private async check(): Promise<boolean> {
    const device = this.radio.status.phone
    if (!device || !this.radio.status.ready || !this.mirroring) return false
    const key = `${device}|${this.session}`
    if (this.checked === key) return true
    // The picture before anything moves: the screen may turn while the pointer does.
    const start = await this.gray(await this.frame())
    const { width, height } = start
    const looks: { place: readonly [number, number]; away: Gray; there: Gray; back: Gray }[] = []
    for (const place of CHECKS) {
      await this.input("home")
      await Bun.sleep(500)
      const away = await this.gray(await this.frame())
      await this.moveTo(...place)
      await Bun.sleep(500)
      const there = await this.gray(await this.frame())
      await this.input("home")
      await Bun.sleep(500)
      looks.push({ place, away, there, back: await this.gray(await this.frame()) })
    }
    const steady = looks.every(({ away, there, back }) => [away, there, back].every((look) => look.width === width && look.height === height))
    const upright = width <= height
    const disc = (Math.min(width, height) * 0.02) ** 2
    const turns: Turn[] = upright ? ["upright"] : ["topLeft", "topRight"]
    if (steady) {
      for (const turn of turns) {
        const tracked = looks.every(({ place, away, there, back }) => {
          const [x, y] = onPicture(turn, ...place)
          return changedNear(away, there, x, y) >= disc && changedNear(there, back, x, y) >= disc
        })
        if (tracked) {
          this.checked = key
          this.checkNote = ""
          return true
        }
      }
    }
    const still = looks.every(({ place, away, there, back }) => changedNear(away, there, ...place) < disc && changedNear(there, back, ...place) < disc)
    if (!steady || !upright || !still) {
      this.checkNote = "the pointer could not be checked: hold the phone upright on a still screen"
      throw coded(new InputError(UNCHECKED), "pointer_unseen", "iphone.input")
    }
    if (this.radio.status.phone === device) {
      this.radio.deny(device)
      this.save({
        denied: [...new Set([...(this.saved.denied ?? []), device])],
        owner: this.saved.owner === device ? undefined : this.saved.owner,
      })
      this.checkNote = `turned away Bluetooth device ${device.slice(0, 8)}: its pointer did not move the mirrored picture`
    }
    return false
  }

  /**
   * Tap at a place given in thousandths of the screen: only once a look sees the pointer within reach of it,
   * after the corrections. Otherwise nothing is clicked and it throws. `size` as for `point`.
   */
  private async tapAt(x: number, y: number, size?: readonly [number, number]): Promise<void> {
    const there = await this.point(x, y, { confirm: true, size })
    if (!there) throw coded(new InputError(NOT_TAPPED), "pointer_unseen", "iphone.input")
    await this.input("click")
  }

  async tap(x: number, y: number): Promise<void> {
    const size = await this.sizeNow()
    await this.tapAt(Math.round((x * 1000) / size[0]), Math.round((y * 1000) / size[1]), size)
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
  ): Promise<void> {
    const there = await this.point((x * 1000) / width, (y * 1000) / height, { confirm: true, signal, size: [width, height] })
    if (!there) throw coded(new InputError(POINTER_UNSEEN), "pointer_unseen", "iphone.input")
    // What is under the pointer is checked on the very picture that showed it there, and nothing waits after that.
    await check?.(there.frame, [(there.at[0] * width) / 1000, (there.at[1] * height) / 1000])
    signal?.throwIfAborted()
    await this.input("click")
  }

  /** The phone for a client that chooses its own actions. Back uses the edge swipe. */
  unaided(): DirectDevice {
    return {
      name: this.name,
      id: this.id,
      source: this.source,
      verify: () => this.verify(),
      frame: () => this.frame(),
      tap: (x, y) => this.tap(x, y),
      tapConfirmed: (x, y, size, signal, check) => this.tapConfirmed(x, y, size, signal, check),
      press: (x, y, ms) => this.press(x, y, ms),
      drag: (x, y, toX, toY, hold) => this.drag(x, y, toX, toY, hold),
      swipe: (direction) => this.swipe(direction),
      back: () => this.goBack(),
      home: () => this.home(),
      type: (text) => this.type(text),
    }
  }

  async press(x: number, y: number, ms: number): Promise<void> {
    const there = await this.point(...(await this.thousandths(x, y)), { confirm: true })
    if (!there) throw coded(new InputError(NOT_PRESSED), "pointer_unseen", "iphone.input")
    await this.input(`press_for ${ms}`)
    await Bun.sleep(ms + 150) // the button is let go by a timer: the next command waits for it
  }

  /**
   * The pointer to (x, y), the button held down, then moved to (toX, toY) at the speed `point` is measured at
   * (no acceleration there: the distance comes out as asked), and let go. Nothing is pressed unless a look sees
   * the pointer on (x, y).
   */
  async drag(x: number, y: number, toX: number, toY: number, hold: number): Promise<void> {
    const { width, height } = await new Bun.Image(await this.frame()).metadata()
    const there = await this.point(Math.round((x * 1000) / width), Math.round((y * 1000) / height), { confirm: true, size: [width, height] })
    if (!there) throw coded(new InputError(NOT_PRESSED), "pointer_unseen", "iphone.input")
    const [, across, down] = calibration()
    const way =
      there.turn === "upright"
        ? [Math.round(((toX - x) * across) / width), Math.round(((toY - y) * down) / height)]
        : units(there.turn, ((toX - x) * 1000) / width, ((toY - y) * 1000) / height)
    try {
      await this.input("press")
      await Bun.sleep(hold)
      await this.input(`move ${way.join(" ")} 10`)
      await Bun.sleep(150)
    } finally {
      await this.input("release")
    }
  }

  /**
   * A flick across the picture: `swipe left` moves what is on it to the left, whichever way the screen is turned.
   * Sideways, which way it is turned is looked for each time: a flick shows nothing of where the pointer went.
   */
  async swipe(direction: Direction): Promise<void> {
    const { turn } = await this.turnOf(undefined, true)
    if (turn === "upright") {
      const [dx, dy] = FLICKS[direction]
      await this.point(500 - Math.floor(dx / 2), 500 - Math.floor(dy / 4), { correct: false, turn })
      await this.input(`flick ${dx} ${dy} 10`)
      return
    }
    const [x, y, dx, dy] = SIDE_FLICKS[direction]
    await this.point(x, y, { correct: false, turn })
    await this.input(`flick ${units(turn, dx, dy).join(" ")} 10`)
  }

  /**
   * A fast flick up from the home bar: iOS ignores the Home key and Cmd+H from a Bluetooth keyboard. Sideways,
   * an app that has the screen to itself (a video) may take the first flick only to show the bar: it flicks
   * twice at most, and throws when the screen still shows sideways (the Home Screen is upright on the phones
   * tried).
   */
  async home(): Promise<void> {
    const { turn } = await this.turnOf(undefined, true)
    if (turn === "upright") {
      await this.point(500, 1000, { correct: false, turn })
      await this.input("move 0 120 10") // into the bottom edge, where the bar takes the press
      await this.input("flick 0 -1000 40")
      return
    }
    for (let attempt = 0; ; attempt++) {
      await this.point(500, 1000, { correct: false, turn })
      await this.input(`move ${units(turn, 0, 102).join(" ")} 10`)
      await this.input(`flick ${units(turn, 0, -850).join(" ")} 40`)
      await Bun.sleep(1000)
      const [width, height] = await this.sizeNow()
      if (width <= height) return
      if (attempt === 1) throw coded(new InputError(STILL_SIDEWAYS), "phone_error", "iphone.input")
    }
  }

  back(): Promise<void> {
    return this.goBack(this.locate)
  }

  private async goBack(locate?: Locator): Promise<void> {
    // The back arrow when one is seen: in a pager (a photo preview) the edge swipe turns the page instead.
    const spot = await locate?.(await this.frame(), "the back arrow or close button at the top left corner")
    if (spot) return this.tapAt(...spot)
    const { turn } = await this.turnOf(undefined, true)
    await this.point(0, 500, { correct: false, turn })
    await this.input(`flick ${turn === "upright" ? "400 0" : units(turn, 737, 0).join(" ")} 20`) // the edge swipe that goes back
  }

  /** Home, Spotlight, the app's name on the keyboard, then a tap on its icon in the results. */
  async open(app: string): Promise<void> {
    // Spotlight takes Latin letters from the keyboard: a name in Latin letters as it is, a Chinese one as its
    // pinyin (Spotlight finds 备忘录 from "beiwanglu" on either keyboard).
    const name = /^[\x20-\x7e]+$/.test(app) ? app : letters(app).replace(/[^A-Za-z0-9 ]/g, "")
    if (!name) throw coded(new InputError(`no keys for the app "${app}"`), "no_keys_for_app", "iphone.open")
    // Cmd+Space brings Spotlight up on the Home Screen only, and one flick may just close a sheet.
    for (let attempt = 0; ; attempt++) {
      if (attempt === 3) throw coded(new InputError("Spotlight did not come up"), "spotlight_failed", "iphone.open", { retries: 2 })
      await this.home()
      await Bun.sleep(1200)
      const before = await this.gray(await this.frame(), true)
      await this.input("key cmd+space")
      await Bun.sleep(1200)
      if (differs(before, await this.gray(await this.frame(), true))) break
    }
    await this.input("type " + name)
    await Bun.sleep(1800)
    const spot = await this.locate?.(await this.frame(), `the app icon of "${app}" in the search results`)
    if (spot) await this.tapAt(...spot)
    else await this.input("key enter")
  }

  /**
   * Bring the on-screen keyboard to English or pinyin with Ctrl+Space; false when it cannot be had.
   *
   * On a pinyin keyboard the letters of an English sentence are taken for syllables and every space picks a
   * candidate. Ctrl+Space goes to the next input source, and the space bar says which one is in use. The list
   * of sources stays up for two seconds after a press; presses within it move on through the list, so a known
   * distance is one wait.
   */
  private async setKeyboard(want: "english" | "pinyin"): Promise<boolean> {
    if (this.keyboardNow === want) return true
    const known = this.hops.get(`${this.keyboardNow}>${want}`)
    if (known) {
      // Within one text the keyboard is where this left it, and the way to the other is known: no reading,
      // and no waiting for the list to go (the read-back at the end checks the text).
      for (let i = 0; i < known; i++) {
        await this.input("key ctrl+space")
        await Bun.sleep(300)
      }
      await Bun.sleep(500)
      this.keyboardNow = want
      return true
    }
    const start = keyboardLanguage(await this.read())
    let now = start
    for (let pressed = 0; pressed < 7; pressed++) {
      if (now === want) {
        if (pressed) this.hops.set(`${start}>${want}`, pressed)
        this.keyboardNow = want
        return true
      }
      // No keyboard to read: ASCII goes in as it is, Chinese cannot.
      if (now === undefined) return want === "english"
      await this.input("key ctrl+space")
      await Bun.sleep(2600) // until the list is gone from over the keys
      now = keyboardLanguage(await this.read())
    }
    return false
  }

  /** ASCII through the keyboard as it is, a space, a tab and a new line as their keys. */
  private async keys(text: string): Promise<void> {
    for (const part of text.match(/[ \t\n]|[^ \t\n]{1,40}/g) ?? []) {
      await this.input(part === " " ? "key space" : part === "\t" ? "key tab" : part === "\n" ? "key enter" : "type " + part)
    }
  }

  /**
   * Type text in English and Chinese. Latin words go through the English keyboard and Chinese through the
   * pinyin one: a run of characters is keyed as pinyin at once, then the bar is read and the candidate that
   * is the next characters wanted is taken, Right and Return for the first, a tap for another, until the run
   * is in. Nothing is typed unless all of it can be: what no key makes would otherwise be left out of a text
   * that reads as done.
   */
  async type(text: string): Promise<void> {
    text = text.replace(/\r\n?/g, "\n").normalize("NFC")
    const { pieces, dropped } = runs(text)
    if (dropped.length) throw coded(new InputError(untypeable(dropped)), "input_invalid", "iphone.type")
    this.keyboardNow = undefined // anyone may have changed the keyboard since the last text
    if (/^[\x00-\x7f]*$/.test(text)) {
      if (!(await this.setKeyboard("english"))) throw coded(new InputError(NOT_ENGLISH), "keyboard_not_english", "iphone.keyboard")
      return this.keys(text)
    }
    for (const [kind, piece] of pieces) {
      if (kind === "plain") {
        await this.keys(piece) // ASCII marks and digits go in as they are on either keyboard
        continue
      }
      if (kind === "latin") {
        // On the English keyboard: on pinyin, Return committed "Mac" as "Ma车" once a candidate had been
        // taken with the keys before it.
        if (!(await this.setKeyboard("english"))) throw coded(new InputError(NOT_ENGLISH), "keyboard_not_english", "iphone.keyboard")
        await this.keys(piece)
        continue
      }
      if (!(await this.setKeyboard("pinyin"))) throw coded(new InputError(NOT_PINYIN), "keyboard_not_pinyin", "iphone.keyboard")
      await this.input("type " + letters(piece))
      let wanted = piece
      let mended = false
      while (wanted) {
        await Bun.sleep(600)
        const tokens = await this.read()
        if (wanted !== piece && !mended) {
          // Part is in. The rest shows as its letters while it is still being composed; gone, the candidate
          // taken held more than was read of it (an emoji OCR does not see): that extra is deleted and the
          // rest keyed again, once.
          const shown = tokens.map((token) => token.text).join("").toLowerCase()
          if (!shown.includes(letters(wanted))) {
            mended = true
            await this.input("key backspace")
            await this.input("type " + letters(wanted))
            continue
          }
        }
        const bar = candidates(tokens)
        const found = choose(bar, wanted)
        if (!found) {
          await this.input("key esc") // nothing half-typed stays in the field
          throw coded(new InputError(`no candidate starts "${wanted}" (saw: ${bar.map((c) => c.text).join(" ") || "none"}): look at the field with \`manina screen\`, and type what is missing in shorter parts`), "candidate_not_found", "iphone.type")
        }
        // Right then Return takes the first candidate. Space does too, but after a candidate was tapped it
        // moved the highlight on instead. An emoji OCR does not read can sit before the first candidate
        // read: then it is tapped, not keyed.
        if (found.index === 0 && found.token.left < 0.08) {
          await this.input("key right")
          await this.input("key enter")
        } else {
          await this.tapAt(Math.round(500 * (found.token.left + found.token.right)), Math.round(500 * (found.token.top + found.token.bottom)))
        }
        wanted = wanted.slice(found.token.text.length)
      }
    }
    // Read back: every run of Chinese, and every Latin word of some length, should now be on the screen.
    await Bun.sleep(600)
    const shown = (await this.read()).map((token) => token.text).join("")
    const missing = pieces.filter(([kind, piece]) => (kind === "han" || (kind === "latin" && piece.length > 2)) && !shown.includes(piece)).map(([, piece]) => piece)
    if (missing.length) throw coded(new InputError(`typed, but not seen on the screen afterwards: ${missing.join(", ")}. Look with \`manina screen FILE --text\`: if the field had no focus, tap it, see the keyboard, and type again`), "typed_not_seen", "iphone.type")
  }
}

/**
 * What `type` says of characters no key here makes. Option-key accents on a US layout were not taken up: they
 * depend on the layout chosen for each keyboard on the phone, and the read-back could not check them.
 */
function untypeable(chars: string[]): string {
  const list = [...new Set(chars)].map(shown).join(" ")
  return (
    `nothing was typed: the iPhone's keyboard cannot type ${list} from here (only English letters, ASCII marks and Chinese through pinyin). ` +
    "Type the text without them (an accented letter as its plain one), or ask the person to add them on the phone"
  )
}
