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
import { blank, candidates, check, composing, type Field, FIRST, inPlace, keyboardLanguage, keyboardMark, letters, lit, merged, norm, pick, round, runs, type Taken, unread, type Verdict, words } from "./pinyin.ts"
import { changedNear, differs, pointerAt } from "./pointing.ts"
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
/**
 * Ctrl+Space presses before the keyboard wanted is given up on, as before: coming round to a keyboard told
 * apart ends it sooner (four keyboards read apart take four).
 */
const KEYBOARD_PRESSES = 7
const NO_PICTURE = `no picture from the iPhone: in Control Centre, choose Screen Mirroring > ${NAME}`
const NOT_ENGLISH =
  "the keyboard could not be brought to English: tap the text field and check with `manina screen` that the keyboard is up, then type again; " +
  "if it is up, add the English keyboard under Settings > General > Keyboard > Keyboards"
const NOT_PINYIN =
  "the keyboard could not be brought to Simplified Pinyin: tap the text field and check with `manina screen` that the keyboard is up, then type again; " +
  "if it is up, add Simplified Pinyin under Settings > General > Keyboard > Keyboards"
/** A picture of the screen, and the text read on it. */
type Look = { frame: Uint8Array; tokens: Token[] }
/** A part of Chinese taken from the bar: where it went, and what was taken for it. */
type Part = { verdict?: undefined; piece: string; field?: Field; taken: Taken[] }
/** A part seen wrong in its field, and how much of it to delete (see `check`). */
type Wrong = Extract<Verdict, { verdict: "wrong" }>
export const OTHER_DEVICE =
  "the Bluetooth keyboard and pointer reach another device, not the iPhone that mirrors (it was turned away): " +
  "run `manina iphone pair` and pair the mirroring iPhone with Manina under Settings > Bluetooth"

const file = () => join(configDir(), "iphone.json")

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
    return this.readOf(await this.frame())
  }

  /** The text on a picture already taken. */
  private async readOf(picture: Uint8Array): Promise<Token[]> {
    return ocr(this.helper, picture)
  }

  /** A place on the frame now, in its pixels, as thousandths of the screen. */
  private async thousandths(x: number, y: number): Promise<[number, number]> {
    const { width, height } = await new Bun.Image(await this.frame()).metadata()
    return [Math.round((x * 1000) / width), Math.round((y * 1000) / height)]
  }

  /**
   * Bring the pointer to a place given in thousandths of the screen. With `correct`, the mirrored picture
   * corrects the aim: pointer acceleration makes a long move land a little off. What comes back is the last
   * look, with where on it the pointer is, in thousandths (`at`: undefined when it is not seen), and whether
   * that is on the place (`on`): never without `correct`, and not after the last correction unless `confirm`
   * adds a look for it. With `size`, every frame looked at must be that many pixels across and down: otherwise
   * the screen turned, and it stops there. `signal` stops it between two steps.
   */
  private async point(
    x: number,
    y: number,
    { correct = true, confirm = false, signal, size }: { correct?: boolean; confirm?: boolean; signal?: AbortSignal; size?: readonly [number, number] } = {},
  ): Promise<{ frame: Uint8Array; at?: [number, number]; on: boolean } | undefined> {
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
        return { frame, on: false }
      }
      const dx = Math.round(((x - seen[0]) * width) / 1000)
      const dy = Math.round(((y - seen[1]) * height) / 1000)
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return { frame, at: seen, on: true }
      if (round === 2) return { frame, at: seen, on: false }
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
    if (!there?.on) throw coded(new InputError(POINTER_UNSEEN), "pointer_unseen", "iphone.input")
    // What is under the pointer is checked on the very picture that showed it there, and nothing waits after that.
    await check?.(there.frame, [(there.at![0] * width) / 1000, (there.at![1] * height) / 1000])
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
    const [dx, dy] = FLICKS[direction]
    await this.point(500 - Math.floor(dx / 2), 500 - Math.floor(dy / 4), { correct: false })
    await this.input(`flick ${dx} ${dy} 10`)
  }

  /** A fast flick up from the home bar: iOS ignores the Home key and Cmd+H from a Bluetooth keyboard. */
  async home(): Promise<void> {
    await this.point(500, 1000, { correct: false })
    await this.input("move 0 120 10") // into the bottom edge, where the bar takes the press
    await this.input("flick 0 -1000 40")
  }

  back(): Promise<void> {
    return this.goBack(this.locate)
  }

  private async goBack(locate?: Locator): Promise<void> {
    // The back arrow when one is seen: in a pager (a photo preview) the edge swipe turns the page instead.
    const spot = await locate?.(await this.frame(), "the back arrow or close button at the top left corner")
    if (spot) return this.tapAt(...spot)
    await this.point(0, 500, { correct: false })
    await this.input("flick 400 0 20") // the edge swipe that goes back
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
   * Bring the on-screen keyboard to English or pinyin with Ctrl+Space, or throw before anything is typed; what
   * comes back is the screen that showed it there. `screen`: a read since the keyboard last changed, looked at
   * instead of reading again. With `bare`, a screen with nothing of a keyboard read for sure on it is left as
   * it is: ASCII goes in as it is, as before.
   *
   * On a pinyin keyboard the letters of an English sentence are taken for syllables and every space picks a
   * candidate. Ctrl+Space goes to the next input source, and the space bar says which one is in use. Each text
   * reads the keyboard anew, and each press is read: on the real phone (Pinyin, English, Emoji, Japanese) it
   * stopped on Emoji, which has nothing to read, and on Japanese, and went on from there. A keyboard not read for
   * sure is never taken for the one wanted, and after a press the one wanted is read twice before anything is
   * typed. A keyboard read again, told apart by its language and the words on its keys (`round`: English and
   * German are two), means it came round: the one wanted is not in the list, and it goes on to the keyboard it
   * started on before it throws. When that cannot be told (Emoji has nothing to read), it stops at the most
   * presses.
   */
  private async setKeyboard(want: "english" | "pinyin", bare = false, screen?: Token[]): Promise<Token[]> {
    screen ??= await this.read()
    const start = keyboardLanguage(screen)
    if (start === want || (start === undefined && bare)) return screen
    const seen: (string | undefined)[] = [start]
    const marks = [keyboardMark(screen)]
    for (let pressed = 1; pressed <= KEYBOARD_PRESSES; pressed++) {
      await this.input("key ctrl+space")
      await Bun.sleep(2600) // until the list is gone from over the keys
      let tokens = await this.read()
      let now = keyboardLanguage(tokens)
      if (now === want) {
        tokens = await this.read()
        now = keyboardLanguage(tokens)
        if (now === want) return tokens
      }
      seen.push(now)
      marks.push(keyboardMark(tokens))
      const presses = round(marks)
      if (presses) {
        for (let back = (presses - (pressed % presses)) % presses; back > 0; back--) {
          await this.input("key ctrl+space")
          await Bun.sleep(300)
        }
        break
      }
    }
    const name = { english: "english", pinyin: "pinyin", other: "another language", unknown: "one not read for sure (handwriting, Emoji)" } as const
    const names = [...new Set(seen.map((now) => (now === undefined ? "none to read" : name[now as keyof typeof name])))]
    const message = `${want === "english" ? NOT_ENGLISH : NOT_PINYIN} (Ctrl+Space went through: ${names.join(", ")})`
    throw coded(new InputError(message), want === "english" ? "keyboard_not_english" : "keyboard_not_pinyin", "iphone.keyboard")
  }

  /** A picture of the screen now, and the text read on it. */
  private async look(): Promise<Look> {
    const frame = await this.frame()
    return { frame, tokens: await this.readOf(frame) }
  }

  /**
   * Take the candidate at `index` of the bar with the keys: Right moves a highlight along the bar from its first
   * candidate, and Return takes the one highlighted. Return comes only once the highlight is seen on the
   * candidate's box, on a picture taken after the presses, against `frame`, the one the bar was read on. False:
   * it was not, and nothing was taken (a click then still takes the one clicked).
   */
  private async keyCandidate(frame: Uint8Array, bar: Token[], index: number): Promise<boolean> {
    for (let i = 0; i <= index; i++) await this.input("key right")
    await Bun.sleep(150)
    if (!(await this.highlighted(frame, bar, index))) return false
    await this.input("key enter")
    return true
  }

  /** An empty field seen empty: nothing read on its line, and nothing drawn there (`unread`, `blank`). */
  private async blank(tokens: Token[], frame: Uint8Array, field: Field): Promise<boolean> {
    return unread(tokens, field) && blank(await this.gray(frame), field)
  }

  private async highlighted(frame: Uint8Array, bar: Token[], index: number): Promise<boolean> {
    return lit(await this.gray(frame), await this.gray(await this.frame()), bar, index)
  }

  /**
   * Click a candidate of the bar. Over the bar the pointer may turn into a highlight and not show, so it need
   * not be seen at the end (a click after the corrections landed 20 times in 20 on the real phone); but one
   * seen anywhere is where the click lands, and one seen outside the candidate's box is aimed again, once.
   * Nothing is clicked unless the picture with the pointer on it (the last look on the way) has the candidate
   * under the place the click lands, where the pointer is seen or else where it was aimed (`inPlace`): the one
   * next to it is another word that sounds the same (公 and 工, 图 and 吐 on the real phone).
   */
  private async clickCandidate(bar: Token[], token: Token): Promise<boolean> {
    const x = Math.round(500 * (token.left + token.right))
    const y = Math.round(500 * (token.top + token.bottom))
    for (let attempt = 0; attempt < 2; attempt++) {
      const there = (await this.point(x, y, { confirm: true }))!
      const [px, py] = there.at ?? [x, y]
      if (px < token.left * 1000 || px > token.right * 1000 || py < token.top * 1000 || py > token.bottom * 1000) continue
      if (!inPlace(bar, await this.readOf(there.frame), token, [px / 1000, py / 1000])) return false
      await this.input("click")
      return true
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
   * Key `piece` as pinyin and take candidates from the bar until all of it is in, each only once it is known to
   * be the one wanted: the first by keys as soon as its box is first; another by keys when the highlight is seen
   * on it, and else by a click on it, still in its place. When none can be, the pinyin is let go with Esc and
   * the rest keyed again in two halves (a shorter run is more often a first candidate); a single character that
   * still cannot be taken stops it there. `previous`: the part of Chinese just before, not yet checked: the first
   * look, with this part's pinyin composing after it, checks it, and when it is seen wrong this part's pinyin is
   * let go and that is what comes back.
   */
  private async compose(piece: string, previous?: Part): Promise<Part | Wrong> {
    const keys = letters(piece)
    await this.input("type " + keys)
    const taken: Taken[] = []
    let field: Field | undefined
    let wanted = piece
    let mended = false
    for (let looks = 0; wanted; looks++) {
      await Bun.sleep(600)
      let seen = await this.look()
      if (looks === 0) {
        field = composing(seen.tokens, keys)
        if (previous) {
          const verdict = await this.confirm(previous, seen, keys)
          if (verdict.verdict === "wrong") {
            await this.input("key esc") // this part's pinyin, and any left of the one before with it
            return { ...verdict, composing: false }
          }
          seen = verdict.seen ?? seen
        }
      } else if (!mended && !norm(seen.tokens.map((t) => t.text).join("")).includes(letters(wanted))) {
        // Part is in. The rest shows as its letters while it is still being composed; gone, the candidate taken
        // held more than was read of it (an emoji OCR does not see): that extra is deleted and the rest keyed
        // again, once.
        mended = true
        await this.input("key backspace")
        await this.input("type " + letters(wanted))
        continue
      }
      const bar = candidates(seen.tokens)
      const found = pick(bar, wanted)
      let took = false
      if (found?.first) {
        // Right then Return takes the first candidate. Space does too, but after a candidate was tapped it moved
        // the highlight on instead.
        await this.input("key right")
        await this.input("key enter")
        took = true
      } else if (found) {
        // Keys by its place only when the bar is read from its left edge: nothing unread is before it.
        took = (found.index > 0 && bar[0]!.left < FIRST && (await this.keyCandidate(seen.frame, bar, found.index))) || (await this.clickCandidate(bar, found.token))
      }
      if (took) {
        taken.push({ text: found!.text, others: words(bar).filter((word) => word !== found!.text) })
        wanted = wanted.slice(found!.text.length)
        continue
      }
      await this.input("key esc") // nothing half-typed stays in the field
      const chars = [...wanted]
      if (chars.length > 1) {
        const half = Math.ceil(chars.length / 2)
        for (const part of [chars.slice(0, half).join(""), chars.slice(half).join("")]) taken.push(...((await this.compose(part)) as Part).taken)
        break
      }
      const saw = bar.map((c) => c.text).join(" | ") || "none"
      if (!found && bar.some(merged)) throw coded(new InputError(`nothing was taken for "${wanted}": the candidate bar was read as one text (${saw}), so where each candidate is is not known. Look at the field with \`manina screen\`, and type what is missing in shorter parts`), "candidate_not_found", "iphone.type")
      if (!found) throw coded(new InputError(`no candidate starts "${wanted}" (saw: ${saw}): look at the field with \`manina screen\`, and type what is missing in shorter parts`), "candidate_not_found", "iphone.type")
      throw coded(new InputError(`nothing was taken for "${wanted}": the candidate "${found.text}" moved, or the pointer was seen off it, and the one next to it may be another word. Look at the field with \`manina screen\`, and type what is missing again`), "pointer_unseen", "iphone.type")
    }
    return { piece, field, taken }
  }

  /**
   * Check a part of Chinese where it went in, on its field's own line (`check`): on `seen` when given (read with
   * `next`, the next part's pinyin, composing after it), else on a new look. When that is not ok it is looked at
   * again, and it is wrong only when two looks in a row see the same wrong, with the same to delete (a third
   * look when the second is the first wrong): one misread never changes the field. Anything else is trusted,
   * its candidates having been taken for sure. A part whose field was not found is trusted unread. What comes
   * back with ok is the last look.
   */
  private async confirm(part: Part, seen?: Look, next = ""): Promise<{ verdict: "ok"; seen?: Look } | Wrong> {
    if (!part.field) return { verdict: "ok", seen }
    if (!seen) {
      await Bun.sleep(600)
      seen = await this.look()
    }
    const field = part.field
    // Unclear on an empty field seen blank: nothing went in (a click that let the pinyin go).
    const judge = async ({ tokens, frame }: Look): Promise<Verdict> => {
      const verdict = check(field, tokens, part.taken, next)
      return verdict.verdict === "unclear" && (await this.blank(tokens, frame, field)) ? { verdict: "wrong", erase: 0, composing: false } : verdict
    }
    let last = await judge(seen)
    if (last.verdict === "ok") return { verdict: "ok", seen }
    for (let looks = 1; looks < 3; looks++) {
      await Bun.sleep(300)
      seen = await this.look()
      const verdict = await judge(seen)
      if (verdict.verdict !== "wrong") break
      if (last.verdict === "wrong" && verdict.erase === last.erase && verdict.composing === last.composing) return verdict
      last = verdict
    }
    return { verdict: "ok", seen }
  }

  /**
   * Put right a part seen wrong: all that went in is deleted (pinyin left composing with Esc, characters with
   * Backspace) and the part keyed once more. It is checked against the field as it was before the part first
   * went in, so a delete that left some behind reads as more than wanted, which is wrong. Seen wrong again, it is
   * deleted and `type` stops.
   */
  private async mend(part: Part, wrong: Wrong): Promise<Look | undefined> {
    for (let attempt = 0; ; attempt++) {
      if (wrong.composing) await this.input("key esc")
      for (let i = 0; i < wrong.erase; i++) await this.input("key backspace")
      if (attempt === 1)
        throw coded(new InputError(`"${part.piece}" went into the field as other characters twice, and was deleted. Look at the field with \`manina screen\`, and type it in shorter parts`), "typed_not_seen", "iphone.type")
      const again = (await this.compose(part.piece)) as Part
      const verdict = await this.confirm({ ...again, field: part.field })
      if (verdict.verdict === "ok") return verdict.seen
      wrong = verdict
    }
  }

  /**
   * Type text in English and Chinese. Latin words go through the English keyboard and Chinese through the
   * pinyin one, keyed in parts of up to eight characters (`compose`). Nothing is typed unless all of it can be:
   * what no key makes would otherwise be left out of a text that reads as done. Each part of Chinese is then
   * checked on the field's own line, with the next part's pinyin when one follows at once (no extra look):
   * seen wrong, it is put right once; unclear, it is trusted, and typing goes on.
   */
  async type(text: string): Promise<void> {
    text = text.replace(/\r\n?/g, "\n").normalize("NFC")
    const { pieces, dropped } = runs(text)
    if (dropped.length) throw coded(new InputError(untypeable(dropped)), "input_invalid", "iphone.type")
    if (/^[\x00-\x7f]*$/.test(text)) {
      await this.setKeyboard("english", true)
      return this.keys(text)
    }
    let screen: Token[] | undefined // read since the keyboard last changed
    let pending: Part | undefined // the last part of Chinese, not yet checked
    const settle = async (part: Part) => {
      const verdict = await this.confirm(part)
      return (verdict.verdict === "ok" ? verdict.seen : await this.mend(part, verdict))?.tokens
    }
    for (const [kind, piece] of pieces) {
      if (kind !== "han" && pending) {
        screen = (await settle(pending)) ?? screen
        pending = undefined
      }
      if (kind === "plain") {
        await this.keys(piece) // ASCII marks and digits go in as they are on either keyboard
        if (/[\t\n]/.test(piece)) screen = undefined // Tab and Return may leave the field, and its keyboard
        continue
      }
      if (kind === "latin") {
        // On the English keyboard: on pinyin, Return committed "Mac" as "Ma车" once a candidate had been
        // taken with the keys before it.
        screen = await this.setKeyboard("english", false, screen)
        await this.keys(piece)
        continue
      }
      screen = await this.setKeyboard("pinyin", false, screen)
      let part = await this.compose(piece, pending)
      if (part.verdict === "wrong") {
        await this.mend(pending!, part)
        part = await this.compose(piece)
      }
      pending = part as Part
    }
    if (pending) await settle(pending)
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
