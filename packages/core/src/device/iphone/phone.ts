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
import { iphoneHost, nativePath, type Host } from "./host.ts"
import { InputError, Pointer, shown } from "./hid.ts"
import { candidates, choose, keyboardLanguage, letters, lineOf, runs } from "./pinyin.ts"
import { changedNear, differs, pointerAt } from "./pointing.ts"
import { follows, HOME_BOX, sidePointerAt, type Box } from "./pointing.ts"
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
const FLICKS: Record<Direction, [number, number]> = { up: [0, -450], down: [0, 450], left: [-350, 0], right: [350, 0] }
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

// Sideways (the screen turned), what main does not do: nothing of main's below is changed for it, except one line
// at the top of each function that would go wrong sideways, sending it to its sideways counterpart.

/**
 * iOS keeps a Bluetooth pointer inside the screen as it was when the pointer connected, unrotated (tried on an
 * iPhone 15 Pro Max, iOS 26.7: connected upright, sideways reaches only the 46% at the phone's top; connected
 * sideways, upright reaches only its top 46%). So when the screen is the other way, the Bluetooth helper alone is
 * started again (mirroring stays up), and the phone connects again in the way it is now: 1.6 to 2.9 s on that
 * phone. This long at most is waited for it.
 */
const RELINK_MS = 10_000
/**
 * The longest a sideways function waits for a picture (the helper keeps the current one: it comes at once). Without
 * one in time, it does what main does: main's function, as it starts; refused (`mirroring_lost`), once it has begun.
 */
const LOOK_MS = 1000
/**
 * Sideways, before each pointer action, the pointer is seen following moves to tell which way the phone is turned:
 * where it is moved from `home` (the phone's own frame,
 * thousandths, in its top part), another place each time so that a control under one does not fail every try;
 * then its moves. The last three go three ways, each another way than the one before it
 * (a picture one move late follows none of them), and no place is passed twice (where the pointer is in one look,
 * it is in no other: `follows`).
 */
const SIDE_STARTS = [[500, 80], [350, 60], [600, 100]] as const
const SIDE_STEPS: readonly (readonly [number, number])[] = [[0, 150], [250, 0], [-250, 180], [-200, -100]]
/** Swipes on a sideways screen, in thousandths of the picture: where the pointer starts, and how far it flicks. */
const SIDE_FLICKS: Record<Direction, [x: number, y: number, dx: number, dy: number]> = {
  up: [500, 613, 0, -382],
  down: [500, 388, 0, 382],
  left: [675, 500, -645, 0],
  right: [325, 500, 645, 0],
}
const TURN_UNSEEN =
  "nothing was done: the screen is sideways, and the pointer could not be seen following its moves to tell which way the phone is turned. " +
  "An animated screen (a game, a playing video) can hide it where it changes around the pointer: pause a video with `manina iphone input key space`, " +
  "or wait for a stiller moment. Look with `manina screen FILE` and try again, or turn the phone upright"
const STILL_SIDEWAYS =
  "home flicked twice and the screen still shows sideways: the app may still be open (or this phone's Home Screen turns too). Look with `manina screen FILE`"
const RELINKING =
  "nothing was done: the screen turned, and the Bluetooth keyboard and pointer, started again to reach all of it, did not connect again in time. " +
  "Wait ten seconds and try again; if it stays so, `manina doctor` says what to do"
const TURNED_SINCE_CONNECT =
  "nothing was done: the phone turned since the Bluetooth pointer connected, and iOS keeps the pointer inside the screen as it was then. " +
  "It connected again, but the phone kept turning meanwhile: hold it still one way, then try again"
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

/** A picture's size, in pixels. */
type Size = { width: number; height: number }

/**
 * What a sideways action is worked out on: the size of the picture it was taken from, and the pointer's connection
 * then (its helper, and how many times a device had begun to listen to it).
 */
type Plan = Size & { radio: Radio; connects: number }

/** Which way a picture is: sideways when wider than tall. */
type Way = "upright" | "sideways"
const wayOf = ({ width, height }: Size): Way => (width > height ? "sideways" : "upright")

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

/** A box around a place where the pointer is, in thousandths of a picture like `look`: a little more than its disc. */
function around([x, y]: readonly [number, number], look: Size): Box {
  const reach = Math.min(look.width, look.height) * 0.035
  const [rx, ry] = [(reach * 1000) / look.width, (reach * 1000) / look.height]
  return { left: x - rx, top: y - ry, right: x + rx, bottom: y + ry }
}

/** A way across the picture, in thousandths of it, as pointer units in the phone's own frame. */
function units(turn: Turn, dx: number, dy: number): [number, number] {
  const [, width, height] = calibration()
  const [x, y] = upright(turn, dx, dy)
  const [x0, y0] = upright(turn, 0, 0)
  return [Math.round(((x - x0) * width) / 1000), Math.round(((y - y0) * height) / 1000)]
}

/** A move in the phone's own frame, in thousandths of it, as the way it goes on a picture like `look`, in its pixels. */
function onScreen(turn: Turn, [dx, dy]: readonly [number, number], look: Size): [number, number] {
  const [x1, y1] = onPicture(turn, dx, dy)
  const [x0, y0] = onPicture(turn, 0, 0)
  return [((x1 - x0) * look.width) / 1000, ((y1 - y0) * look.height) / 1000]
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
  // Sideways.
  private host!: Host
  /** The size of the newest picture taken (`frame`), and the mirroring session it was taken in. */
  private seen?: Size
  private seenIn = 0
  /**
   * The pointer's current connection: the way of the newest picture before it was made, and once a picture is taken
   * after it, which way it was made, when both pictures say the same (`connected`, `saw`).
   */
  private link?: { radio: Radio; connects: number; session: number; before?: Way; way?: Way; decided: boolean }
  /** While main's own function runs for a sideways one, the branches at the top of main's functions are not taken (`asMain`). */
  private plain = false
  /** The device and mirroring session a sideways check is checking, while it runs (`send`). */
  private probing?: string
  /** Sideways looks for which way the phone is turned: each starts at another place. */
  private tries = 0

  constructor() {
    const host = iphoneHost()
    if (!host) throw coded(new Error("an iPhone is driven from a Mac: this computer can drive Android phones"), "no_phone", "iphone.host")
    // Both programs are there, or nothing is started.
    this.helper = nativePath(host.helper)
    const receiver = nativePath(host.receiver)
    this.video = new Video(this.helper)
    const [width = 480, height = 1040, fps = 5] = (process.env.MANINA_AIRPLAY ?? "").split(/\s+/).filter(Boolean).map(Number)
    this.host = host
    this.radio = new Radio({
      host,
      name: NAME,
      owner: this.saved.owner,
      denied: this.saved.denied,
      onPaired: (id) => this.save({ owner: id }),
      onConnect: () => this.connected(this.radio),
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
      if (this.radio.status.ready && this.mirroring) void this.verify()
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
    this.saw(picture)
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

  /**
   * Bring the pointer to a place given in thousandths of the screen. With `correct`, the mirrored picture
   * corrects the aim: pointer acceleration makes a long move land a little off. What comes back is the look that
   * saw the pointer on the place, and where on it the pointer is, in thousandths: never without `correct`, and
   * not after the last correction unless `confirm` adds a look for it. With `size`, every frame looked at must
   * be that many pixels across and down: otherwise the screen turned, and it stops there. `signal` stops it
   * between two steps.
   */
  private async point(
    x: number,
    y: number,
    { correct = true, confirm = false, signal, size }: { correct?: boolean; confirm?: boolean; signal?: AbortSignal; size?: readonly [number, number] } = {},
  ): Promise<{ frame: Uint8Array; at: [number, number] } | undefined> {
    if (correct && this.aside()) return this.sidePoint(x, y, { confirm, signal, size })
    const custom = (process.env.MANINA_POINTER ?? "").split(/\s+/).filter(Boolean).map(Number)
    const [x0, width, height] = custom.length === 3 ? (custom as [number, number, number]) : POINTER
    const look = async (frame: Uint8Array) => {
      const gray = await this.gray(frame)
      if (size && (gray.width !== size[0] || gray.height !== size[1])) throw coded(new InputError(SCREEN_TURNED), "text_moving", "iphone.input")
      return gray
    }
    signal?.throwIfAborted()
    await this.input("home")
    const before = correct ? await look(await this.frame()) : undefined
    signal?.throwIfAborted()
    await this.input(`move ${x0 + Math.floor((x * width) / 1000)} ${Math.floor((y * height) / 1000)} 10`)
    if (!before) return undefined
    // Two corrections at most, each from one look at the screen. The usage stats count from what these looks
    // show and nothing else (no look is added for them, and nothing they count changes what is done). The look
    // `confirm` adds after the last correction is not counted.
    for (let round = 0; ; round++) {
      await Bun.sleep(300)
      signal?.throwIfAborted()
      const frame = await this.frame()
      const seen = pointerAt(before, await look(frame), x, y)
      if (!seen) {
        if (round < 2) this.aim.notFound++
        return undefined
      }
      const dx = Math.round(((x - seen[0]) * width) / 1000)
      const dy = Math.round(((y - seen[1]) * height) / 1000)
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return { frame, at: seen }
      if (round === 2) return undefined
      signal?.throwIfAborted()
      await this.input(`move ${dx} ${dy} 10`)
      this.aim.corrections++
      // The second and last correction: the first left the pointer off, and no more are made after this one.
      if (round === 1) {
        this.aim.gaveUp++
        if (!confirm) return undefined
      }
    }
  }

  /**
   * Whether the keyboard and pointer reach the phone that mirrors, checked once per Bluetooth device and
   * mirroring session: the pointer goes to a place and back, and the mirrored picture must change there both
   * times. Nothing is clicked or typed before that. A device that fails is turned away for good.
   */
  verify(): Promise<boolean> {
    this.checking ??= this.check().finally(() => (this.checking = undefined))
    return this.checking
  }

  private async check(): Promise<boolean> {
    if (this.aside()) return this.sideCheck()
    const device = this.radio.status.phone
    if (!device || !this.radio.status.ready || !this.mirroring) return false
    const key = `${device}|${this.session}`
    if (this.checked === key) return true
    for (const [x, y] of [[500, 450], [300, 700]] as const) {
      await this.input("home")
      await Bun.sleep(500)
      const away = await this.gray(await this.frame())
      await this.point(x, y, { correct: false })
      await Bun.sleep(500)
      const there = await this.gray(await this.frame())
      await this.input("home")
      await Bun.sleep(500)
      const back = await this.gray(await this.frame())
      const { width } = away
      const disc = (width * 0.02) ** 2
      if (changedNear(away, there, x, y) >= disc && changedNear(there, back, x, y) >= disc) {
        this.checked = key
        this.checkNote = ""
        return true
      }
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

  /** Tap at a place given in thousandths of the screen. */
  private async tapAt(x: number, y: number): Promise<void> {
    await this.point(x, y)
    await this.input("click")
  }

  async tap(x: number, y: number): Promise<void> {
    await this.tapAt(...(await this.thousandths(x, y)))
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
    await this.point(...(await this.thousandths(x, y)))
    await this.input(`press_for ${ms}`)
    await Bun.sleep(ms + 150) // the button is let go by a timer: the next command waits for it
  }

  /**
   * The pointer to (x, y), the button held down, then moved to (toX, toY) at the speed `point` is measured at
   * (no acceleration there: the distance comes out as asked), and let go.
   */
  async drag(x: number, y: number, toX: number, toY: number, hold: number): Promise<void> {
    if (this.aside()) return this.sideDrag(x, y, toX, toY, hold)
    const { width, height } = await new Bun.Image(await this.frame()).metadata()
    const custom = (process.env.MANINA_POINTER ?? "").split(/\s+/).filter(Boolean).map(Number)
    const [, across, down] = custom.length === 3 ? (custom as [number, number, number]) : POINTER
    await this.point(Math.round((x * 1000) / width), Math.round((y * 1000) / height))
    try {
      await this.input("press")
      await Bun.sleep(hold)
      await this.input(`move ${Math.round(((toX - x) * across) / width)} ${Math.round(((toY - y) * down) / height)} 10`)
      await Bun.sleep(150)
    } finally {
      await this.input("release")
    }
  }

  async swipe(direction: Direction): Promise<void> {
    if (this.sidewaysSeen()) return this.sideSwipe(direction)
    const [dx, dy] = FLICKS[direction]
    await this.point(500 - Math.floor(dx / 2), 500 - Math.floor(dy / 4), { correct: false })
    await this.input(`flick ${dx} ${dy} 10`)
  }

  /** A fast flick up from the home bar: iOS ignores the Home key and Cmd+H from a Bluetooth keyboard. */
  async home(): Promise<void> {
    if (this.aside()) return this.sideHome()
    await this.point(500, 1000, { correct: false })
    await this.input("move 0 120 10") // into the bottom edge, where the bar takes the press
    await this.input("flick 0 -1000 40")
  }

  back(): Promise<void> {
    return this.goBack(this.locate)
  }

  private async goBack(locate?: Locator): Promise<void> {
    if (this.sidewaysSeen()) return this.sideBack(locate)
    // The back arrow when one is seen: in a pager (a photo preview) the edge swipe turns the page instead.
    const spot = await locate?.(await this.frame(), "the back arrow or close button at the top left corner")
    if (spot) return this.tapAt(...spot)
    await this.point(0, 500, { correct: false })
    await this.input("flick 400 0 20") // the edge swipe that goes back
  }

  // Sideways (the screen turned): the counterparts main's functions are sent to, and what they need. Every line they
  // send to the pointer and keyboard goes out through `send`, the only caller of `input` from here on. What they leave
  // to main is main's own function, run whole (`asMain`), or main's own click after its `point`.

  /** Which way the newest picture taken was; undefined before any. */
  private seenWay(): Way | undefined {
    return this.seen && wayOf(this.seen)
  }

  /**
   * A picture taken: its size, from its own header (nothing decoded). The first taken after the pointer connected
   * says which way it connected: the way of the newest picture before the connection, when this one is that way too
   * (`connected`); otherwise that stays unknown.
   */
  private saw(picture: Uint8Array): void {
    const size = pictureSize(picture)
    if (!size) return
    ;[this.seen, this.seenIn] = [size, this.session]
    const link = this.link
    if (link && !link.decided) Object.assign(link, { decided: true, way: link.session === this.session && link.before === wayOf(size) ? link.before : undefined })
  }

  /** The pointer connected (again): which way the screen was then is told by the pictures either side of it (`saw`). No picture is taken for it. */
  private connected(radio: Radio): void {
    const before = this.mirroring && this.seenIn === this.session ? this.seenWay() : undefined
    this.link = { radio, connects: radio.status.connects, session: this.session, before, decided: false }
  }

  /** Which way the screen was when the pointer's current connection was made; undefined when that is not known. */
  private connectedWay(): Way | undefined {
    const link = this.link
    return link && link.radio === this.radio && link.connects === this.radio.status.connects ? link.way : undefined
  }

  /**
   * Evidence that main's code would go wrong, for the branch at the top of `point`, `check`, `drag` and `home`: the
   * newest picture taken is sideways, or the pointer is known to have connected sideways. None while main's own
   * function runs for a sideways one (`asMain`).
   */
  private aside(): boolean {
    return !this.plain && (this.seenWay() === "sideways" || this.connectedWay() === "sideways")
  }

  /** The same for `swipe` and `goBack`: the newest picture taken is sideways. */
  private sidewaysSeen(): boolean {
    return !this.plain && this.seenWay() === "sideways"
  }

  /** Main's own function, run from a sideways one: while it runs, the branches at the top of main's functions are not taken. */
  private async asMain<T>(run: () => Promise<T>): Promise<T> {
    const was = this.plain
    this.plain = true
    try {
      return await run()
    } finally {
      this.plain = was
    }
  }

  /**
   * The one way out to the pointer and keyboard from here on. Right before a line goes, what was found is checked
   * again, and nothing goes if it changed. The device listening is the one checked (main's key: the device and the
   * mirroring session; while a check runs, the one it checks). With `plan`, what the action was worked out on: the
   * newest picture taken is still that size, and if the pointer connected again since, it is not known to have
   * connected with the screen the other way (one not known either way is no evidence of a turn). A release always
   * goes: it only lets go.
   */
  private async send(line: string, plan?: Plan): Promise<void> {
    if (line !== "release") {
      const known = this.probing ?? this.checked
      const phone = this.radio.status.phone
      if (known && phone && known !== `${phone}|${this.session}`) throw otherDevice()
      if (plan && (this.seen?.width !== plan.width || this.seen?.height !== plan.height)) throw turned()
      const again = plan && (this.radio !== plan.radio || this.radio.status.connects !== plan.connects)
      const linked = again ? this.connectedWay() : undefined
      if (plan && linked && linked !== wayOf(plan)) throw turnedSinceConnect()
    }
    return this.input(line)
  }

  /** A plan on a picture like `ref`, with the pointer's connection now. */
  private plan(ref: Size): Plan {
    return { width: ref.width, height: ref.height, radio: this.radio, connects: this.radio.status.connects }
  }

  /**
   * The picture now, as `frame` takes it: when the helper has none yet (mirroring just started), asked again every
   * 100 ms. A refusal (`mirroring_lost`) when none comes within LOOK_MS: nothing here waits longer for one.
   */
  private async frameWithin(): Promise<Uint8Array> {
    const none = () => coded(new Error(NO_PICTURE), "mirroring_lost", "iphone.frame")
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, fail) => (timer = setTimeout(() => fail(none()), LOOK_MS)))
    try {
      for (let waited = 0; ; waited += 100) {
        const picture = await Promise.race([this.video.frame(), late])
        if (picture) {
          this.saw(picture)
          return picture
        }
        if (waited >= LOOK_MS) throw none()
        await Promise.race([Bun.sleep(100), late])
      }
    } finally {
      clearTimeout(timer)
    }
  }

  /** The picture now, as gray levels (`frameWithin`). */
  private async look(): Promise<Gray> {
    return this.gray(await this.frameWithin())
  }

  /**
   * The picture a sideways function goes by, taken as it starts: the picture that sent it here may be old. Undefined
   * when none comes in time or it cannot be read: then main's function runs, as on main. Not so while the pointer
   * is known to have connected sideways, which holds as long as that connection does: main's would go wrong, and
   * the refusal stands.
   */
  private async entryFrame(): Promise<Uint8Array | undefined> {
    try {
      return await this.frameWithin()
    } catch (error) {
      if (this.connectedWay() === "sideways") throw error
    }
  }

  /** `entryFrame`, as gray levels. */
  private async entry(): Promise<Gray | undefined> {
    const picture = await this.entryFrame()
    return picture && this.gray(picture)
  }

  /** Whether `ref`, a picture just taken, says main's code would go wrong: it is sideways, or the pointer is known to have connected sideways. */
  private sideways(ref: Size): boolean {
    return wayOf(ref) === "sideways" || this.connectedWay() === "sideways"
  }

  /** The Bluetooth keyboard and pointer, its helper started again: as the constructor makes it. */
  private makeRadio(): Radio {
    const radio: Radio = new Radio({
      host: this.host,
      name: NAME,
      owner: this.saved.owner,
      denied: this.saved.denied,
      onPaired: (id) => this.save({ owner: id }),
      onConnect: () => this.connected(radio),
    })
    return radio
  }

  /**
   * Before the pointer is used on a screen that is `way`: while its connection is known to have been made with the
   * screen the other way, the Bluetooth helper alone is started again (mirroring stays up, and a phone may still
   * pair if it could) and the phone connects again as it is now (`relink`), twice at most: a phone that keeps turning
   * is refused (`bluetooth_turned`); a screen that turned meanwhile is not the one the place was taken on
   * (`text_moving`). A connection whose way is not known is left as it is: that is no evidence of a turn.
   */
  private async reach(way: Way): Promise<void> {
    for (let relinked = 0; ; relinked++) {
      const linked = this.connectedWay()
      if (!linked || linked === way) return
      if (relinked === 2) throw turnedSinceConnect()
      if ((await this.relink()) !== way) throw turned()
    }
  }

  /**
   * The Bluetooth helper alone started again, and waited for until the phone listens (RELINK_MS at most). A picture
   * taken as it does says which way it connected, and that way comes back.
   */
  private async relink(): Promise<Way> {
    await this.radio.stop()
    const radio = (this.radio = this.makeRadio())
    if (this.pairingUntil) radio.accept(true)
    const until = Date.now() + RELINK_MS
    while (!radio.status.ready) {
      if (Date.now() > until) throw coded(new InputError(RELINKING), "bluetooth_not_connected", "iphone.radio")
      await Bun.sleep(100)
    }
    const way = wayOf(await this.look())
    if (this.link?.radio === radio) Object.assign(this.link, { decided: true, way })
    return way
  }

  /** The pointer from where `home` leaves it to a place in the phone's own frame, in thousandths. */
  private moveTo(x: number, y: number, plan?: Plan): Promise<void> {
    const [x0, width, height] = calibration()
    return this.send(`move ${x0 + Math.floor((x * width) / 1000)} ${Math.floor((y * height) / 1000)} 10`, plan)
  }

  /** `home`, then the pointer to a place given in thousandths of a picture turned `turn`, with no look. */
  private async place(x: number, y: number, turn: Turn, plan?: Plan): Promise<void> {
    await this.send("home", plan)
    await this.moveTo(...upright(turn, x, y), plan)
  }

  /**
   * `home`, the pointer to `start`, and a look there and after each of `steps`, `wait` ms after each: places
   * and moves in the phone's own frame, in thousandths.
   */
  private async follow(start: readonly [number, number], steps: readonly (readonly [number, number])[], wait: number, plan: Plan, signal?: AbortSignal): Promise<Gray[]> {
    await this.send("home", plan)
    await this.moveTo(...start, plan)
    const looks: Gray[] = []
    for (const step of [undefined, ...steps]) {
      if (step) await this.send(`move ${units("upright", ...step).join(" ")} 10`, plan)
      await Bun.sleep(wait)
      signal?.throwIfAborted()
      looks.push(await this.look())
    }
    return looks
  }

  /**
   * Sideways, which way the phone is turned on a picture like `ref`: the pointer is moved from `home` and must be
   * seen following SIDE_STEPS (`follows`), exactly one way fitting them. With it comes the last look, and where the
   * pointer is on it in thousandths. Each of SIDE_STARTS is tried in turn; undefined when no one way fits any.
   */
  private async sideTurn(ref: Gray, wait: number, plan: Plan, signal?: AbortSignal): Promise<{ turn: Turn; look: Gray; at: [number, number] } | undefined> {
    for (let attempt = 0; attempt < SIDE_STARTS.length; attempt++) {
      const looks = await this.follow(SIDE_STARTS[this.tries++ % SIDE_STARTS.length]!, SIDE_STEPS, wait, plan, signal)
      if (looks.some((look) => look.width !== ref.width || look.height !== ref.height)) return undefined // it turned
      const found = (["topLeft", "topRight"] as const).flatMap((turn) => {
        const places = follows(looks, SIDE_STEPS.map((step) => onScreen(turn, step, ref)))
        return places ? [{ turn, place: places.at(-1)! }] : []
      })
      if (found.length !== 1) continue
      const { turn, place } = found[0]!
      return { turn, look: looks.at(-1)!, at: [(place[0] * 1000) / ref.width, (place[1] * 1000) / ref.height] }
    }
  }

  /**
   * Which way the phone's own frame lies on `ref`, after `reach`: sideways, seen by `sideTurn`, or it throws. With it,
   * the plan the action goes by: `ref`'s size and the connection after `reach`.
   */
  private async turnOf(ref: Gray, signal?: AbortSignal): Promise<{ turn: Turn; look: Gray; at?: [number, number]; plan: Plan }> {
    const way = wayOf(ref)
    await this.reach(way)
    const plan = this.plan(ref)
    if (way === "upright") return { turn: "upright", look: ref, plan }
    const found = await this.sideTurn(ref, 300, plan, signal)
    if (!found) throw coded(new InputError(TURN_UNSEEN), "pointer_unseen", "iphone.input")
    return { ...found, plan }
  }

  /**
   * `point`'s aim with the screen turned `turn`: the move and every correction in the phone's own frame, from where
   * `home` leaves the pointer, or with `from` from where a look showed it (that look then the one it is found
   * against). Every frame looked at must be the size of `plan`. What comes back is the look that saw the pointer on the place.
   */
  private async aimTurned(
    x: number,
    y: number,
    turn: Turn,
    { confirm = false, signal, plan, from }: { confirm?: boolean; signal?: AbortSignal; plan: Plan; from?: { look: Gray; at: [number, number] } },
  ): Promise<{ frame: Uint8Array; at: [number, number] } | undefined> {
    const [, width, height] = calibration()
    const look = async (frame: Uint8Array) => {
      const gray = await this.gray(frame)
      if (gray.width !== plan.width || gray.height !== plan.height) throw turned()
      return gray
    }
    signal?.throwIfAborted()
    if (!from) await this.send("home", plan)
    const before = from?.look ?? (await look(await this.frameWithin()))
    signal?.throwIfAborted()
    const [ux, uy] = upright(turn, x, y)
    if (from) {
      const [fx, fy] = upright(turn, ...from.at)
      await this.send(`move ${Math.round(((ux - fx) * width) / 1000)} ${Math.round(((uy - fy) * height) / 1000)} 10`, plan)
    } else await this.moveTo(ux, uy, plan)
    // Where the pointer was before it moved is not looked at: it leaving there is not it arriving.
    const away = from ? [...homes(turn), around(from.at, before)] : homes(turn)
    for (let round = 0; ; round++) {
      await Bun.sleep(300)
      signal?.throwIfAborted()
      const frame = await this.frameWithin()
      const seen = sidePointerAt(before, await look(frame), x, y, away)
      if (!seen) {
        if (round < 2) this.aim.notFound++
        return undefined
      }
      const [sx, sy] = upright(turn, ...seen)
      const dx = Math.round(((ux - sx) * width) / 1000)
      const dy = Math.round(((uy - sy) * height) / 1000)
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return { frame, at: seen }
      if (round === 2) return undefined
      signal?.throwIfAborted()
      await this.send(`move ${dx} ${dy} 10`, plan)
      this.aim.corrections++
      if (round === 1) {
        this.aim.gaveUp++
        if (!confirm) return undefined
      }
    }
  }

  /**
   * The aim when main's would go wrong, for a place in thousandths of `ref`, the picture taken as the function
   * started: the pointer is brought there in the phone's own frame, after `turnOf`. Nothing comes back while another
   * device than the one checked listens (`other_device`): main's click follows.
   */
  private async aimAside(
    x: number,
    y: number,
    ref: Gray,
    { confirm = false, signal }: { confirm?: boolean; signal?: AbortSignal } = {},
  ): Promise<{ turn: Turn; plan: Plan; seen?: { frame: Uint8Array; at: [number, number] } }> {
    signal?.throwIfAborted()
    const { turn, look: since, at, plan } = await this.turnOf(ref, signal)
    const seen = await this.aimTurned(x, y, turn, { confirm, signal, plan, from: at && { look: since, at } })
    const phone = this.radio.status.phone
    if (this.checked && phone && this.checked !== `${phone}|${this.session}`) throw otherDevice()
    return { turn, plan, seen }
  }

  /**
   * The picture taken as a sideways function starts, checked against the one its place was taken on (`shown`, the
   * newest before it): another size, and the screen turned (`text_moving`).
   */
  private async startFrom(shown?: readonly [number, number]): Promise<Gray | undefined> {
    const ref = await this.entry()
    if (ref && shown && (ref.width !== shown[0] || ref.height !== shown[1])) throw turned()
    return ref
  }

  /** `point`'s counterpart: what `aimAside` saw, as `point` gives it; main's `point` when nothing says sideways now. */
  private async sidePoint(x: number, y: number, options: { confirm?: boolean; signal?: AbortSignal; size?: readonly [number, number] }) {
    const ref = await this.startFrom(options.size ?? (this.seen && [this.seen.width, this.seen.height]))
    if (!ref || !this.sideways(ref)) return this.asMain(() => this.point(x, y, options))
    return (await this.aimAside(x, y, ref, options)).seen
  }

  /** `drag`'s counterpart: the move made in the phone's own frame, as the screen is turned. */
  private async sideDrag(x: number, y: number, toX: number, toY: number, hold: number): Promise<void> {
    const ref = await this.startFrom(this.seen && [this.seen.width, this.seen.height])
    if (!ref || !this.sideways(ref)) return this.asMain(() => this.drag(x, y, toX, toY, hold))
    const { width, height } = ref
    const { turn, plan } = await this.aimAside(Math.round((x * 1000) / width), Math.round((y * 1000) / height), ref)
    const [, across, down] = calibration()
    const way = turn === "upright" ? [Math.round(((toX - x) * across) / width), Math.round(((toY - y) * down) / height)] : units(turn, ((toX - x) * 1000) / width, ((toY - y) * 1000) / height)
    try {
      await this.send("press", plan)
      await Bun.sleep(hold)
      await this.send(`move ${way.join(" ")} 10`, plan)
      await Bun.sleep(150)
    } finally {
      await this.send("release")
    }
  }

  /**
   * `check`'s counterpart. It goes by a picture taken as it starts: none in time, or upright, and main's check runs
   * as main makes it (a device that fails it is turned away). Sideways, main's probes first, then the pointer seen
   * following moves, sent home and seen leaving where it was (as main's check sees it leave its place): a device
   * that took over meanwhile cannot do that, and every line goes out (`send`) only while the device checked listens.
   * A device that fails here is not turned away: the screen being sideways is reason enough to fail.
   */
  private async sideCheck(): Promise<boolean> {
    const device = this.radio.status.phone
    if (!device || !this.radio.status.ready || !this.mirroring) return false
    const key = `${device}|${this.session}`
    if (this.checked === key) return true
    const ref = await this.entry()
    if (!ref || wayOf(ref) === "upright") return this.asMain(() => this.check())
    this.probing = key
    try {
      if ((await this.probed()) && this.radio.status.phone === device) {
        this.checked = key
        this.checkNote = ""
        return true
      }
    } catch (error) {
      if (!(error instanceof InputError)) throw error
    } finally {
      this.probing = undefined
    }
    this.checkNote = "the pointer was not seen moving the mirrored picture: try again on a still screen"
    return false
  }

  /** The sideways check's moves and looks: whether the pointer was seen arriving at a place and leaving it. */
  private async probed(): Promise<boolean> {
    let last: Gray | undefined
    for (const [x, y] of [[500, 450], [300, 700]] as const) {
      await this.send("home")
      await Bun.sleep(500)
      const away = await this.look()
      await this.place(x, y, "upright")
      await Bun.sleep(500)
      const there = await this.look()
      await this.send("home")
      await Bun.sleep(500)
      last = await this.look()
      const disc = (away.width * 0.02) ** 2
      if (changedNear(away, there, x, y) >= disc && changedNear(there, last, x, y) >= disc) return true
    }
    if (wayOf(last!) !== "sideways") return false
    const plan = this.plan(last!)
    const found = await this.sideTurn(last!, 500, plan)
    if (!found) return false
    await this.send("home", plan)
    await Bun.sleep(500)
    const back = await this.look()
    // As main's check, with the disc a sideways pointer makes (its size goes by the picture's short side).
    return changedNear(found.look, back, ...found.at) >= (Math.min(back.width, back.height) * 0.02) ** 2
  }

  /** `swipe`'s counterpart: the flick along the picture as named, in the phone's own frame. */
  private async sideSwipe(direction: Direction): Promise<void> {
    const ref = await this.entry()
    if (!ref || !this.sideways(ref)) return this.asMain(() => this.swipe(direction))
    const { turn, plan } = await this.turnOf(ref)
    if (turn === "upright") return this.asMain(() => this.swipe(direction))
    const [x, y, dx, dy] = SIDE_FLICKS[direction]
    await this.place(x, y, turn, plan)
    await this.send(`flick ${units(turn, dx, dy).join(" ")} 10`, plan)
  }

  /**
   * `home`'s counterpart: a flick up from the bottom middle of the picture. An app that has the screen to itself (a
   * game, a video) takes the first only to show the bar and goes home on a second within about 2 s (tried in Brawl
   * Stars): twice at most, and it throws when the screen still shows sideways. No picture after a flick: done, as
   * main's flick is.
   */
  private async sideHome(): Promise<void> {
    const ref = await this.entry()
    if (!ref || !this.sideways(ref)) return this.asMain(() => this.home())
    const { turn, plan } = await this.turnOf(ref)
    if (turn === "upright") return this.asMain(() => this.home())
    for (let attempt = 0; ; attempt++) {
      await this.place(500, 1000, turn, plan)
      await this.send(`move ${units(turn, 0, 102).join(" ")} 10`, plan)
      await this.send(`flick ${units(turn, 0, -850).join(" ")} 40`, plan)
      await Bun.sleep(1000)
      const now = await this.look().catch(() => undefined)
      if (!now || wayOf(now) === "upright") return
      if (attempt === 1) throw coded(new InputError(STILL_SIDEWAYS), "phone_error", "iphone.input")
    }
  }

  /** `goBack`'s counterpart: the back arrow when one is seen, else the edge swipe from the picture's left edge. */
  private async sideBack(locate?: Locator): Promise<void> {
    const picture = await this.entryFrame()
    if (!picture) return this.asMain(() => this.goBack(locate))
    const spot = await locate?.(picture, "the back arrow or close button at the top left corner")
    if (spot) return this.tapAt(...spot)
    const ref = await this.gray(picture)
    if (wayOf(ref) === "upright") return this.asMain(() => this.goBack())
    const { turn, plan } = await this.turnOf(ref)
    await this.place(0, 500, turn, plan)
    await this.send(`flick ${units(turn, 737, 0).join(" ")} 20`, plan)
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
    let field: { top: number; bottom: number } | undefined // the line the last part of Chinese composed on
    // ASCII with Chinese next on another keyboard: Ctrl+Space follows, so its last key is seen in first.
    const keyed = (i: number, piece: string) => (pieces[i + 1]?.[0] === "han" && this.keyboardNow !== "pinyin" ? this.keysShown(piece, field) : this.keys(piece))
    for (const [i, [kind, piece]] of pieces.entries()) {
      if (kind === "plain") {
        await keyed(i, piece) // ASCII marks and digits go in as they are on either keyboard
        continue
      }
      if (kind === "latin") {
        // On the English keyboard: on pinyin, Return committed "Mac" as "Ma车" once a candidate had been
        // taken with the keys before it.
        if (!(await this.setKeyboard("english"))) throw coded(new InputError(NOT_ENGLISH), "keyboard_not_english", "iphone.keyboard")
        await keyed(i, piece)
        continue
      }
      if (!(await this.setKeyboard("pinyin"))) throw coded(new InputError(NOT_PINYIN), "keyboard_not_pinyin", "iphone.keyboard")
      await this.input("type " + letters(piece))
      let wanted = piece
      let mended = false
      while (wanted) {
        await Bun.sleep(600)
        const tokens = await this.read()
        if (wanted === piece) field = lineOf(tokens, letters(piece)) ?? field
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

/** A picture's size from its own header (PNG or JPEG), with nothing decoded; undefined when it cannot be read so. */
function pictureSize(picture: Uint8Array): Size | undefined {
  const at = (i: number) => (picture[i]! << 8) | picture[i + 1]!
  if (picture[0] === 0x89 && picture[1] === 0x50) return { width: (at(16) << 16) | at(18), height: (at(20) << 16) | at(22) }
  if (picture[0] !== 0xff || picture[1] !== 0xd8) return undefined
  for (let i = 2; i + 9 < picture.length; ) {
    if (picture[i] !== 0xff) return undefined
    const marker = picture[i + 1]!
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { width: at(i + 7), height: at(i + 5) }
    i += 2 + at(i + 2)
  }
  return undefined
}

/** A refusal for a screen turned since the Bluetooth pointer connected, when it cannot connect again now. */
function turnedSinceConnect(): Error {
  return coded(new InputError(TURNED_SINCE_CONNECT), "bluetooth_turned", "iphone.radio")
}

/** A refusal for another device than the one checked listening now. */
function otherDevice(): Error {
  return coded(new InputError(OTHER_DEVICE), "other_device", "iphone.input")
}

/** A refusal for a screen that turned since the place was taken: nothing is clicked or pressed. */
function turned(): Error {
  return coded(new InputError(SCREEN_TURNED), "text_moving", "iphone.input")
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
