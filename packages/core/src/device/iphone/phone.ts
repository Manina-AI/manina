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
import { changedNear, changedShare, differs, follows, GLOBAL, HOME_BOX, pointerAt, type Box } from "./pointing.ts"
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
/**
 * Upright, the check that the pointer reaches the phone that mirrors is main's: the pointer to a place and back,
 * and the picture must change near it both times, at the first place or the second.
 */
const UPRIGHT_PLACES = [[500, 450], [300, 700]] as const
/**
 * The same check upright on a pointer known to have connected sideways: iOS keeps it in the phone's top part then,
 * no further down than the screen's width for its height (46% on an iPhone 15 Pro Max). Main's first place is in it
 * and comes first, as on main; the second, past it, is left for two more in it. Sideways, the check's moves stay in
 * that part whichever way it connected (SIDE_STARTS).
 */
const CLAMPED_PLACES = [UPRIGHT_PLACES[0], [500, 300], [300, 400]] as const
/**
 * iOS keeps a Bluetooth pointer inside the screen as it was when the pointer connected, unrotated (tried on an
 * iPhone 15 Pro Max, iOS 26.7: connected upright, sideways reaches only the 46% at the phone's top; connected
 * sideways, upright reaches only its top 46%). So when the screen is the other way, the Bluetooth helper alone is
 * started again (mirroring stays up), and the phone connects again in the way it is now: 1.6 to 2.9 s on that
 * phone. This long at most is waited for it.
 */
const RELINK_MS = 10_000
/**
 * Sideways, the pointer is seen following moves, both to check that it reaches the phone that mirrors and, before
 * each action, to see which way the phone is turned: where it is moved from `home` (the phone's own frame,
 * thousandths, in its top part), another place each time so that a control under one does not fail every try;
 * then its moves. The last three go three ways, each another way than the one before it
 * (a picture one move late follows none of them), and no place is passed twice (where the pointer is in one look,
 * it is in no other: `follows`).
 */
const SIDE_STARTS = [[500, 80], [350, 60], [600, 100]] as const
const SIDE_STEPS: readonly (readonly [number, number])[] = [[0, 150], [250, 0], [-250, 180], [-200, -100]]
/** Swipes on an upright screen, in pointer units: how far it flicks. */
const FLICKS: Record<Direction, [number, number]> = { up: [0, -450], down: [0, 450], left: [-350, 0], right: [350, 0] }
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
const UNCHECKED =
  "the Bluetooth pointer was not seen following its moves on the mirrored picture, so nothing was done (and nothing was turned away). " +
  "An animated screen (a game, a playing video) changing around the pointer, or a control under it, can cause this: on a stiller screen, try again. " +
  "If it keeps failing, another device may have the keyboard: turn its Bluetooth off"
const RELINKING =
  "nothing was done: the screen turned, and the Bluetooth keyboard and pointer, started again to reach all of it, did not connect again in time. " +
  "Wait ten seconds and try again; if it stays so, `manina doctor` says what to do"
const TURNED_SINCE_CONNECT =
  "nothing was done: the phone turned since the Bluetooth pointer connected, and iOS keeps the pointer inside the screen as it was then. " +
  "It connects again by itself, but not while a phone may pair, nor when the phone keeps turning: finish pairing (or wait for its 3 minutes), " +
  "or turn the phone back, then try again"
const NOT_CONNECTED =
  "the iPhone is not connected as a keyboard and pointer: wait ten seconds and try again; if it stays so, `manina doctor` says what to do"
const POINTER_UNSEEN =
  "nothing was tapped: the pointer could not be seen on the label (the AssistiveTouch button or a moving screen may hide it). Look with `manina screen FILE`, then tap the place yourself with `manina tap X Y`"
const SCREEN_TURNED =
  "nothing was tapped or pressed: the screen turned (the picture is another size) after the place was taken. Look with `manina screen FILE --text` and try again"
const SCREEN_CHANGED =
  "nothing was tapped or pressed: the screen changed as a whole (it faded, turned or went to another scene) while the pointer was on its way. Look with `manina screen FILE` and try again"
const CHECK_CHANGED =
  "nothing was done: the screen changed as a whole (it faded, turned or played) while the pointer was checked. Wait until it is still, look with `manina screen FILE`, and try again"
const NO_PICTURE = `no picture from the iPhone: in Control Centre, choose Screen Mirroring > ${NAME}`
const NOT_ENGLISH =
  "the keyboard could not be brought to English: tap the text field and check with `manina screen` that the keyboard is up, then type again; " +
  "if it is up, add the English keyboard under Settings > General > Keyboard > Keyboards"
const NOT_PINYIN =
  "the keyboard could not be brought to Simplified Pinyin: tap the text field and check with `manina screen` that the keyboard is up, then type again; " +
  "if it is up, add Simplified Pinyin under Settings > General > Keyboard > Keyboards"
export const OTHER_DEVICE =
  "the Bluetooth keyboard and pointer could not be found to reach the iPhone that mirrors: " +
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

/** A picture's size, in pixels. */
type Size = { width: number; height: number }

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
  private host: Host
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
  /**
   * What the pointer check last passed for (`keyOf`): the Bluetooth device and its connection, the mirroring
   * session and the way of the screen. Any check of something else clears it first, passed or not.
   */
  private checked?: string
  private checking?: Promise<boolean>
  private checkNote = ""
  private busy: Promise<unknown> = Promise.resolve()
  /** Presses of Ctrl+Space that went from one keyboard to another, learned while typing; "now": the one in use. */
  private hops = new Map<string, number>()
  private keyboardNow?: string
  /** Sideways looks for which way the phone is turned: each starts at another place. */
  private tries = 0
  /** Whether a pointer check was made: from then on, every action is made only where `checked` still holds. */
  private everChecked = false
  /** How many times the Bluetooth helper was started again (`relink`). */
  private relinks = 0
  /** The way the screen was when the pointer's current connection was made, when that was seen. */
  private link?: { radio: Radio; connects: number; way: Way }

  constructor() {
    const host = iphoneHost()
    if (!host) throw coded(new Error("an iPhone is driven from a Mac: this computer can drive Android phones"), "no_phone", "iphone.host")
    // Both programs are there, or nothing is started.
    this.helper = nativePath(host.helper)
    const receiver = nativePath(host.receiver)
    this.video = new Video(this.helper)
    const [width = 480, height = 1040, fps = 5] = (process.env.MANINA_AIRPLAY ?? "").split(/\s+/).filter(Boolean).map(Number)
    this.host = host
    this.radio = this.makeRadio()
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

  /** The Bluetooth keyboard and pointer: its helper, started now. */
  private makeRadio(): Radio {
    const radio: Radio = new Radio({
      host: this.host,
      name: NAME,
      owner: this.saved.owner,
      denied: this.saved.denied,
      onPaired: (id) => this.save({ owner: id }),
      onConnect: () => void this.linked(radio).catch(() => {}),
    })
    return radio
  }

  /** The phone connected (again) as a keyboard and pointer: which way the screen is then sets where the pointer reaches. */
  private async linked(radio: Radio): Promise<void> {
    const connects = radio.status.connects
    if (!this.mirroring) return
    const [width, height] = await this.sizeNow()
    if (this.radio === radio && radio.status.connects === connects) this.link = { radio, connects, way: wayOf({ width, height }) }
  }

  /**
   * Which way the screen was when the pointer's current connection was made: only `linked` (the connect callback)
   * says. A connection made when no picture showed which way (before mirroring) counts as upright, as upright stays
   * as on main; so one made sideways before mirroring, with the phone upright now, is not seen.
   */
  private connectedWay(): Way {
    const link = this.link
    return link && link.radio === this.radio && link.connects === this.radio.status.connects ? link.way : "upright"
  }

  /**
   * Before the pointer is used on a screen that is `way`: while the pointer's connection was made with the screen
   * the other way, nothing is done through it. The Bluetooth helper alone is started again (mirroring stays up) and
   * the phone connects again as it is now, so the pointer reaches all of the screen (`relink`); twice at most, and
   * not while a phone may pair (that window is for pairing): then it is refused (`bluetooth_turned`). A screen that
   * turned meanwhile is not the one the place was taken on (`text_moving`).
   */
  private async reach(way: Way): Promise<void> {
    for (let relinked = 0; this.connectedWay() !== way; relinked++) {
      if (this.pairingUntil || relinked === 2) throw turnedSinceConnect()
      await this.relink()
      const [width, height] = await this.sizeNow()
      if (wayOf({ width, height }) !== way) throw turned()
    }
  }

  /**
   * The Bluetooth helper alone started again, and waited for until the phone listens and `linked` has said which way
   * the screen was as it connected (RELINK_MS at most; listening with that not said, it counts as upright).
   */
  private async relink(): Promise<void> {
    this.relinks++
    this.checked = undefined
    await this.radio.stop()
    const radio = (this.radio = this.makeRadio())
    const until = Date.now() + RELINK_MS
    while (!radio.status.ready || this.link?.radio !== radio) {
      if (Date.now() > until) {
        if (radio.status.ready) return
        throw coded(new InputError(RELINKING), "bluetooth_not_connected", "iphone.radio")
      }
      await Bun.sleep(100)
    }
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
    // phone mirrors: each device that listens is checked against the picture, and nothing is done through one
    // that does not pass (it is not turned away: only `forget` drops a pairing)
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
  input(line: string, signal?: AbortSignal): Promise<void> {
    const start = line.trimStart()
    const space = start.indexOf(" ")
    const command = (space < 0 ? start : start.slice(0, space)).trimEnd()
    const rest = space < 0 ? "" : start.slice(space + 1)
    // With `signal`, the very last thing before the report goes out: once it is aborted, nothing is sent.
    const next = this.busy.then(() => {
      signal?.throwIfAborted()
      return this.pointer.run(command, command === "type" ? rest : rest.trim())
    })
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

  /** The picture now, as gray levels. */
  private async look(): Promise<Gray> {
    return this.gray(await this.frame())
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

  /** `home`, then the pointer to a place given in thousandths of a picture turned `turn`, with no look. */
  private async place(x: number, y: number, turn: Turn): Promise<void> {
    await this.input("home")
    await this.moveTo(...upright(turn, x, y))
  }

  /**
   * `home`, the pointer to `start`, and a look there and after each of `steps`, `wait` ms after each: places
   * and moves in the phone's own frame, in thousandths.
   */
  private async follow(start: readonly [number, number], steps: readonly (readonly [number, number])[], wait: number, signal?: AbortSignal): Promise<Gray[]> {
    await this.input("home")
    await this.moveTo(...start)
    const looks: Gray[] = []
    for (const step of [undefined, ...steps]) {
      if (step) await this.input(`move ${units("upright", ...step).join(" ")} 10`)
      await Bun.sleep(wait)
      signal?.throwIfAborted()
      looks.push(await this.look())
    }
    return looks
  }

  /**
   * Sideways, which way the phone is turned on a picture like `ref`: the pointer is moved from `home` and must be
   * seen following SIDE_STEPS (`follows`), exactly one way fitting them. With it comes the last look, and where the
   * pointer is on it in thousandths (a look the moves show is not late). On an animated screen the pointer may pass
   * where it changes: each of SIDE_STARTS is tried in turn, and it is undefined when no one way fits any of them.
   */
  private async sideTurn(ref: Size, wait: number, signal?: AbortSignal): Promise<{ turn: Turn; look: Gray; at: [number, number] } | undefined> {
    for (let attempt = 0; attempt < SIDE_STARTS.length; attempt++) {
      const looks = await this.follow(SIDE_STARTS[this.tries++ % SIDE_STARTS.length]!, SIDE_STEPS, wait, signal)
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
   * Which way the phone's own frame lies on a picture like `ref`, and the last look that showed it. The pointer
   * must have connected with the screen this way (`reach`: after a turn the Bluetooth helper starts again). Once a
   * pointer check was made, a check that holds for its way, the Bluetooth connection and the mirroring session must have passed:
   * after a turn or a reconnect it is made again first, also in a run that holds the phone, and an action is refused
   * until it passes. Upright when the picture is taller than wide, with no move. Sideways, `sideTurn` every time, or
   * it throws and nothing is done; then `at` is where the pointer is on that look, in thousandths.
   */
  private async turnOf(ref: Gray, signal?: AbortSignal): Promise<{ turn: Turn; look: Gray; at?: [number, number] }> {
    const way = wayOf(ref)
    await this.reach(way)
    if (this.everChecked && this.checked !== this.keyOf(way)) await this.verify()
    if (way === "upright") return { turn: "upright", look: ref }
    const found = await this.sideTurn(ref, 300, signal)
    if (!found) throw coded(new InputError(TURN_UNSEEN), "pointer_unseen", "iphone.input")
    return found
  }

  /**
   * Bring the pointer to a place given in thousandths of the screen turned `turn`, and correct the aim from the
   * mirrored picture: pointer acceleration makes a long move land a little off. What comes back is the last look
   * taken, and the look that saw the pointer on the place with where on it the pointer is, in thousandths: not
   * after the last correction unless `confirm` adds a look for it. Every frame looked at must be `size`:
   * otherwise the screen turned, and it throws. `signal` stops it between two steps. The move and every correction
   * are made in the phone's own frame. It moves from where `home` leaves the pointer, or with `from` from where a
   * look showed it (in thousandths), that look then being the one the pointer is found against. Upright (no
   * `from`), this is main's aim, report for report.
   */
  private async point(
    x: number,
    y: number,
    turn: Turn,
    { confirm = false, signal, size, from }: { confirm?: boolean; signal?: AbortSignal; size: readonly [number, number]; from?: { look: Gray; at: [number, number] } },
  ): Promise<{ last: Gray; seen?: { frame: Uint8Array; at: [number, number] } }> {
    const [, width, height] = calibration()
    const look = async (frame: Uint8Array) => {
      const gray = await this.gray(frame)
      if (gray.width !== size[0] || gray.height !== size[1]) throw turned()
      return gray
    }
    signal?.throwIfAborted()
    if (!from) await this.input("home")
    const before = from?.look ?? (await look(await this.frame()))
    signal?.throwIfAborted()
    const [ux, uy] = upright(turn, x, y)
    if (from) {
      const [fx, fy] = upright(turn, ...from.at)
      await this.input(`move ${Math.round(((ux - fx) * width) / 1000)} ${Math.round(((uy - fy) * height) / 1000)} 10`)
    } else await this.moveTo(ux, uy)
    // Where the pointer was before it moved is not looked at: it leaving there is not it arriving.
    const away = from ? [...homes(turn), around(from.at, before)] : homes(turn)
    // Two corrections at most, each from one look at the screen. The usage stats count from what these looks
    // show and nothing else (no look is added for them, and nothing they count changes what is done). The look
    // `confirm` adds after the last correction is not counted.
    for (let round = 0; ; round++) {
      await Bun.sleep(300)
      signal?.throwIfAborted()
      const frame = await this.frame()
      const last = await look(frame)
      // Only a pointer that arrived counts: sideways, where `home` may have left it is not looked at.
      const seen = pointerAt(before, last, x, y, away)
      if (!seen) {
        if (round < 2) this.aim.notFound++
        return { last }
      }
      const [sx, sy] = upright(turn, ...seen)
      const dx = Math.round(((ux - sx) * width) / 1000)
      const dy = Math.round(((uy - sy) * height) / 1000)
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return { last, seen: { frame, at: seen } }
      if (round === 2) return { last }
      signal?.throwIfAborted()
      await this.input(`move ${dx} ${dy} 10`)
      this.aim.corrections++
      // The second and last correction: the first left the pointer off, and no more are made after this one.
      if (round === 1) {
        this.aim.gaveUp++
        if (!confirm) return { last }
      }
    }
  }

  /** A look at the screen now, to take a place on: when `size` is given (the size the caller took it on), it must be that size. */
  private async reference(size?: readonly [number, number]): Promise<Gray> {
    const ref = await this.look()
    if (size && (ref.width !== size[0] || ref.height !== size[1])) throw turned()
    return ref
  }

  /**
   * The one gate every click, press and drag goes through before its button goes down, for a place given in
   * thousandths of `ref`, the look it was taken on. Upright, it is main's: the pointer is brought there and its aim
   * corrected (`point`), and the button may go down where it is even when it was not seen at the end (only `confirm`
   * asks to see it there, and `check` is then given that look). It adds two refusals, upright and sideways
   * (`text_moving`): a look from `ref` to the last one has another size (the screen turned), or the last one changed
   * as a whole (more than half its pixels: a fade, another page). The last look is the final picture: the size, the
   * whole-screen change and `check` are all decided on it, and nothing waits for a newer one, so the button goes down
   * no later than main's. Sideways, which way the phone is turned is seen in this picture first (`turnOf`). Either
   * way, after a turn the pointer connects again first (`reach`), and nothing is pressed while it is known to have
   * connected with the screen the other way (`bluetooth_turned`), checked on the final picture too. The button goes
   * down through `input` with the same `signal`: once it is aborted, nothing is pressed.
   */
  private async ready(
    x: number,
    y: number,
    ref: Gray,
    { confirm = false, signal, check }: { confirm?: boolean; signal?: AbortSignal; check?: (frame: Uint8Array, pointer: [x: number, y: number]) => Promise<void> } = {},
  ): Promise<Turn> {
    signal?.throwIfAborted()
    const { turn, look: since, at } = await this.turnOf(ref, signal)
    const { last, seen } = await this.point(x, y, turn, { confirm, signal, size: [ref.width, ref.height], from: at && { look: since, at } })
    if (confirm && !seen) throw coded(new InputError(POINTER_UNSEEN), "pointer_unseen", "iphone.input")
    if (changedShare(ref, last) > GLOBAL || changedShare(since, last) > GLOBAL) throw coded(new InputError(SCREEN_CHANGED), "text_moving", "iphone.input")
    // What is under the pointer is checked on the very picture that showed it there (with `confirm`, `last`).
    if (check) await check(seen!.frame, [(seen!.at[0] * ref.width) / 1000, (seen!.at[1] * ref.height) / 1000])
    // Never a button down through a pointer connected with the screen the other way (it would stop at the edge of
    // the screen as it was then): on the final picture too, as for its size.
    if (this.connectedWay() !== wayOf(last)) throw turnedSinceConnect()
    signal?.throwIfAborted()
    return turn
  }

  /**
   * Whether the keyboard and pointer reach the phone that mirrors, checked once per Bluetooth device, mirroring
   * session and way the screen is (upright or sideways), and again before the next action once the screen turned.
   * Upright, it is main's check (`reaches`); sideways, the pointer must be seen following moves (`sideTurn`).
   * Nothing is clicked or typed before that, and nothing is remembered from a check that did not pass. It never
   * turns a device away or drops the pairing: it passes, or throws to be tried again (only `forget` drops a pairing).
   */
  verify(): Promise<boolean> {
    this.checking ??= this.check().finally(() => (this.checking = undefined))
    return this.checking
  }

  private async check(): Promise<boolean> {
    const device = this.radio.status.phone
    if (!device || !this.radio.status.ready) throw coded(new InputError(NOT_CONNECTED), "bluetooth_not_connected", "iphone.radio")
    if (!this.mirroring) throw coded(new InputError(NO_PICTURE), "not_mirroring", "iphone.frame")
    const [width, height] = await this.sizeNow()
    // It never connects the pointer again (only pointer actions do, in `turnOf`): it probes where the pointer reaches
    // on the connection it has, so a check that passed holds, and typing never waits on a reconnect.
    const way = wayOf({ width, height })
    const key = this.keyOf(way)
    this.everChecked = true
    if (this.checked !== key) {
      this.checked = undefined // another way, connection or session: what passed before holds no more
      let found: "passed" | "changed" | "unseen"
      if (way === "upright") found = await this.reaches(this.connectedWay() === "upright" ? UPRIGHT_PLACES : CLAMPED_PLACES)
      else {
        found = (await this.sideTurn({ width, height }, 500)) ? "passed" : "unseen"
        await this.input("home") // the pointer is left where `home` leaves it, as upright
      }
      if (found !== "passed") {
        this.checkNote = "the pointer was not seen reaching the mirrored picture: try again on a still screen"
        if (found === "changed") throw coded(new InputError(CHECK_CHANGED), "text_moving", "iphone.input")
        throw coded(new InputError(UNCHECKED), "pointer_unseen", "iphone.input")
      }
      this.checked = key
    }
    this.checkNote = ""
    return true
  }

  /**
   * What a pointer check holds for: the Bluetooth device and its connection (of this start of the helper), the
   * mirroring session, the way of the screen.
   */
  private keyOf(way: Way): string {
    return `${this.radio.status.phone}|${this.relinks}.${this.radio.status.connects}|${this.session}|${way}`
  }

  /**
   * Main's check, upright: at each place in turn the pointer goes there from `home` and back, and the picture must
   * change near it both times by about a disc's worth. It ends with the pointer where `home` leaves it. A place
   * whose looks changed as a whole (more than half the pixels) or turned counts for nothing.
   */
  private async reaches(places: readonly (readonly [number, number])[]): Promise<"passed" | "changed" | "unseen"> {
    let changed = false
    for (const [x, y] of places) {
      await this.input("home")
      await Bun.sleep(500)
      const away = await this.look()
      await this.place(x, y, "upright")
      await Bun.sleep(500)
      const there = await this.look()
      await this.input("home")
      await Bun.sleep(500)
      const back = await this.look()
      if (changedShare(away, there) > GLOBAL || changedShare(there, back) > GLOBAL) {
        changed = true
        continue
      }
      const disc = (away.width * 0.02) ** 2
      if (changedNear(away, there, x, y) >= disc && changedNear(there, back, x, y) >= disc) return "passed"
    }
    return changed ? "changed" : "unseen"
  }

  /** Tap at a place given in thousandths of `ref` (else of the picture now), through `ready`. */
  private async tapAt(x: number, y: number, ref?: Gray, signal?: AbortSignal): Promise<void> {
    await this.ready(x, y, ref ?? (await this.look()), { signal })
    await this.input("click", signal)
  }

  /**
   * `size`: the size of the frame (x, y) was taken on; when the screen is no longer that size, nothing is tapped.
   * Nor is anything once `signal` is aborted.
   */
  async tap(x: number, y: number, signal?: AbortSignal, size?: readonly [number, number]): Promise<void> {
    const ref = await this.reference(size)
    await this.tapAt(Math.round((x * 1000) / ref.width), Math.round((y * 1000) / ref.height), ref, signal)
  }

  /**
   * A tap at (x, y) on a frame of `size`, the size the caller found its place on. It clicks only once a look
   * of that size shows the pointer on the place, and `check` (when given) passes on that look and on where the
   * pointer is on it, in its pixels: the click lands there. When a frame on the way has another size, the
   * pointer cannot be found there or is still off after the corrections, `ready` refuses, `check` throws, or
   * `signal` is aborted before the click, nothing is clicked.
   */
  async tapConfirmed(
    x: number,
    y: number,
    [width, height]: readonly [number, number],
    signal?: AbortSignal,
    check?: (frame: Uint8Array, pointer: [x: number, y: number]) => Promise<void>,
  ): Promise<void> {
    const ref = await this.reference([width, height])
    await this.ready((x * 1000) / width, (y * 1000) / height, ref, { confirm: true, signal, check })
    await this.input("click", signal)
  }

  /** The phone for a client that chooses its own actions. Back uses the edge swipe. */
  unaided(): DirectDevice {
    return {
      name: this.name,
      id: this.id,
      source: this.source,
      verify: () => this.verify(),
      frame: () => this.frame(),
      tap: (x, y, signal, size) => this.tap(x, y, signal, size),
      tapConfirmed: (x, y, size, signal, check) => this.tapConfirmed(x, y, size, signal, check),
      press: (x, y, ms, signal, size) => this.press(x, y, ms, signal, size),
      drag: (x, y, toX, toY, hold, signal, size) => this.drag(x, y, toX, toY, hold, signal, size),
      swipe: (direction) => this.swipe(direction),
      back: () => this.goBack(),
      home: () => this.home(),
      type: (text) => this.type(text),
    }
  }

  /** `signal` and `size`: as for `tap`. */
  async press(x: number, y: number, ms: number, signal?: AbortSignal, size?: readonly [number, number]): Promise<void> {
    const ref = await this.reference(size)
    await this.ready(Math.round((x * 1000) / ref.width), Math.round((y * 1000) / ref.height), ref, { signal })
    await this.input(`press_for ${ms}`, signal)
    await Bun.sleep(ms + 150) // the button is let go by a timer: the next command waits for it
  }

  /**
   * The pointer to (x, y) through `ready`, the button held down, then moved to (toX, toY) at the speed `point`
   * is measured at (no acceleration there: the distance comes out as asked), and let go. `signal` and `size`: as
   * for `tap` (once the button is down, it is let go).
   */
  async drag(x: number, y: number, toX: number, toY: number, hold: number, signal?: AbortSignal, size?: readonly [number, number]): Promise<void> {
    const ref = await this.reference(size)
    const { width, height } = ref
    const turn = await this.ready(Math.round((x * 1000) / width), Math.round((y * 1000) / height), ref, { signal })
    const [, across, down] = calibration()
    const way =
      turn === "upright"
        ? [Math.round(((toX - x) * across) / width), Math.round(((toY - y) * down) / height)]
        : units(turn, ((toX - x) * 1000) / width, ((toY - y) * 1000) / height)
    // The button is let go whatever happens once it may have gone down, also when that report is refused.
    try {
      await this.input("press", signal)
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
    const { turn } = await this.turnOf(await this.look())
    if (turn === "upright") {
      const [dx, dy] = FLICKS[direction]
      await this.place(500 - Math.floor(dx / 2), 500 - Math.floor(dy / 4), turn)
      await this.input(`flick ${dx} ${dy} 10`)
      return
    }
    const [x, y, dx, dy] = SIDE_FLICKS[direction]
    await this.place(x, y, turn)
    await this.input(`flick ${units(turn, dx, dy).join(" ")} 10`)
  }

  /**
   * A fast flick up from the home bar: iOS ignores the Home key and Cmd+H from a Bluetooth keyboard. Sideways,
   * an app that has the screen to itself (a video) may take the first flick only to show the bar: it flicks
   * twice at most, and throws when the screen still shows sideways (the Home Screen is upright on the phones
   * tried).
   */
  async home(): Promise<void> {
    const { turn } = await this.turnOf(await this.look())
    if (turn === "upright") {
      await this.place(500, 1000, turn)
      await this.input("move 0 120 10") // into the bottom edge, where the bar takes the press
      await this.input("flick 0 -1000 40")
      return
    }
    // An app that has the screen to itself (a game, a video) takes the first flick only to show the bar, and goes
    // home on a second within about 2 s (tried in Brawl Stars). Both start at the bottom middle, where the bar is:
    // from elsewhere on that edge they did nothing.
    for (let attempt = 0; ; attempt++) {
      await this.place(500, 1000, turn)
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
    const shot = locate && (await this.frame())
    const spot = shot && (await locate!(shot, "the back arrow or close button at the top left corner"))
    if (spot) return this.tapAt(...spot, await this.gray(shot))
    const { turn } = await this.turnOf(await this.look())
    await this.place(0, 500, turn)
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
    const shot = await this.frame()
    const spot = await this.locate?.(shot, `the app icon of "${app}" in the search results`)
    if (spot) await this.tapAt(...spot, await this.gray(shot))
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

/** A refusal for a screen turned since the Bluetooth pointer connected, when it cannot connect again now. */
function turnedSinceConnect(): Error {
  return coded(new InputError(TURNED_SINCE_CONNECT), "bluetooth_turned", "iphone.radio")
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
