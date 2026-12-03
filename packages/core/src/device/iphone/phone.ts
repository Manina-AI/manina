import { randomBytes } from "node:crypto"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { IPhoneStatus } from "@manina/contracts"
import type { Direction } from "../../act.ts"
import type { Device } from "../types.ts"
import { configDir } from "../../paths.ts"
import { grayFromPng, type Gray } from "../../pixels.ts"
import { AirPlay } from "./airplay.ts"
import { iphoneHost, nativePath } from "./host.ts"
import { InputError, Pointer } from "./hid.ts"
import { candidates, choose, keyboardLanguage, letters, runs, type Token } from "./pinyin.ts"
import { changedNear, differs, pointerAt } from "./pointing.ts"
import { Radio } from "./radio.ts"
import { spotlightApps, type SpotlightApps } from "./spotlight.ts"
import { Video } from "./video.ts"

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
const NO_PICTURE = `no picture from the iPhone: in Control Centre, choose Screen Mirroring > ${NAME}`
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

  constructor() {
    const host = iphoneHost()
    if (!host) throw new Error("an iPhone is driven from a Mac: this computer can drive Android phones")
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

  /** One keyboard or pointer command, as `Pointer.run` takes them: "click", "move 300 600", "key cmd+space", "type hello". */
  input(line: string): Promise<void> {
    const [command = "", ...rest] = line.trim().split(" ")
    const next = this.busy.then(() => this.pointer.run(command, rest.join(" ")))
    this.busy = next.catch(() => {})
    return next
  }

  async frame(): Promise<Uint8Array> {
    const picture = await this.video.frame()
    if (!picture) throw new Error(NO_PICTURE)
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
    const path = join(tmpdir(), `manina-${process.pid}-${Date.now()}.jpg`)
    writeFileSync(path, await this.frame(), { mode: 0o600 })
    try {
      const done = Bun.spawnSync([this.helper, "ocr", path], { timeout: 30_000 })
      if (done.exitCode !== 0) throw new Error("reading the screen failed: " + done.stderr.toString().trim())
      return JSON.parse(done.stdout.toString())
    } finally {
      rmSync(path, { force: true })
    }
  }

  /**
   * Bring the pointer to a place given in thousandths of the screen. With `correct`, the mirrored picture
   * corrects the aim: pointer acceleration makes a long move land a little off.
   */
  private async point(x: number, y: number, correct = true): Promise<void> {
    const custom = (process.env.MANINA_POINTER ?? "").split(/\s+/).filter(Boolean).map(Number)
    const [x0, width, height] = custom.length === 3 ? (custom as [number, number, number]) : POINTER
    await this.input("home")
    const before = correct ? await this.gray(await this.frame()) : undefined
    await this.input(`move ${x0 + Math.floor((x * width) / 1000)} ${Math.floor((y * height) / 1000)} 10`)
    for (let round = 0; before && round < 2; round++) {
      await Bun.sleep(300)
      const seen = pointerAt(before, await this.gray(await this.frame()), x, y)
      if (!seen) return
      const dx = Math.round(((x - seen[0]) * width) / 1000)
      const dy = Math.round(((y - seen[1]) * height) / 1000)
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return
      await this.input(`move ${dx} ${dy} 10`)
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
      await this.point(x, y, false)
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
    const { width, height } = await new Bun.Image(await this.frame()).metadata()
    await this.tapAt(Math.round((x * 1000) / width), Math.round((y * 1000) / height))
  }

  /**
   * This phone with no model looking anything up, for whoever looks at the screen themselves: back is the edge
   * swipe, and open reads the app name from Spotlight locally.
   */
  unaided(): Device {
    return {
      name: this.name,
      id: this.id,
      source: this.source,
      verify: () => this.verify(),
      frame: () => this.frame(),
      tap: (x, y) => this.tap(x, y),
      press: (x, y, ms) => this.press(x, y, ms),
      swipe: (direction) => this.swipe(direction),
      back: () => this.goBack(),
      home: () => this.home(),
      type: (text) => this.type(text),
      open: (app) => this.openApp(app),
    }
  }

  async press(x: number, y: number, ms: number): Promise<void> {
    const { width, height } = await new Bun.Image(await this.frame()).metadata()
    await this.point(Math.round((x * 1000) / width), Math.round((y * 1000) / height))
    await this.input(`press_for ${ms}`)
    await Bun.sleep(ms + 150) // the button is let go by a timer: the next command waits for it
  }

  async swipe(direction: Direction): Promise<void> {
    const [dx, dy] = FLICKS[direction]
    await this.point(500 - Math.floor(dx / 2), 500 - Math.floor(dy / 4), false)
    await this.input(`flick ${dx} ${dy} 10`)
  }

  /** A fast flick up from the home bar: iOS ignores the Home key and Cmd+H from a Bluetooth keyboard. */
  async home(): Promise<void> {
    await this.point(500, 1000, false)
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
    await this.point(0, 500, false)
    await this.input("flick 400 0 20") // the edge swipe that goes back
  }

  /** Home, Spotlight, the app's name on the keyboard, then a tap on its icon in the results. */
  open(app: string): Promise<void> {
    return this.openApp(app, this.locate)
  }

  private async openApp(app: string, locate?: Locator): Promise<void> {
    // Spotlight takes Latin letters from the keyboard: a name in Latin letters as it is, a Chinese one as its
    // pinyin (Spotlight finds 备忘录 from "beiwanglu" on either keyboard).
    const name = /^[\x20-\x7e]+$/.test(app) ? app : letters(app).replace(/[^A-Za-z0-9 ]/g, "")
    if (!name) throw new InputError(`no keys for the app "${app}"`)
    // Cmd+Space brings Spotlight up on the Home Screen only, and one flick may just close a sheet.
    for (let attempt = 0; ; attempt++) {
      if (attempt === 3) throw new InputError("Spotlight did not come up")
      await this.home()
      await Bun.sleep(1200)
      const before = await this.gray(await this.frame(), true)
      await this.input("key cmd+space")
      await Bun.sleep(1200)
      if (differs(before, await this.gray(await this.frame(), true))) break
    }
    // Spotlight may come back with the last search in the field: what is typed would be added to it.
    await this.input("key cmd+a")
    await this.input("key backspace")
    await this.input("type " + name)
    await Bun.sleep(1800)
    if (!locate) return this.tapApp(app)
    const spot = await locate(await this.frame(), `the app icon of "${app}" in the search results`)
    if (spot) await this.tapAt(...spot)
    else await this.input("key enter")
  }

  /**
   * With nobody looking, the app of exactly this name where Spotlight lists apps (`spotlightApps`), tapped once
   * two readings agree on its place, and done when Spotlight no longer lists it; otherwise nothing is
   * tapped and the error says what was shown. Enter is no way in: with the pinyin keyboard up it commits the
   * letters typed instead of opening the first result.
   */
  private async tapApp(app: string): Promise<void> {
    const near = (a: [number, number], b: [number, number]) => Math.abs(a[0] - b[0]) <= 15 && Math.abs(a[1] - b[1]) <= 15
    let now: SpotlightApps | undefined
    let seen: [number, number] | undefined // where it was last seen: a reading may miss it
    for (let look = 0; look < 4; look++) {
      if (look) await Bun.sleep(seen ? 400 : 1000) // the results may still be coming in, or moving
      now = spotlightApps(await this.read(), app)
      if (now.spot && seen && near(now.spot, seen)) {
        let spot: [number, number] | undefined = now.spot
        for (let tap = 0; spot && tap < 2; tap++) {
          await this.tapAt(...spot)
          await Bun.sleep(1500)
          spot = spotlightApps(await this.read(), app).spot // still listed: the tap did not take
        }
        if (!spot) return
        throw new InputError(`"${app}" was tapped twice in Spotlight and Spotlight still shows it: look at the screen`)
      }
      seen = now.spot ?? seen
    }
    const shown = !now?.field
      ? "Spotlight's search field was not seen"
      : seen
        ? "it was not seen in the same place twice"
        : now.apps.length
          ? `the apps Spotlight shows are ${now.apps.map((name) => `"${name}"`).join(", ")}`
          : "Spotlight shows no app"
    throw new InputError(
      `"${app}" was not opened: ${shown}. Nothing was tapped, and Spotlight is left open. An app is opened by the name the phone shows under its icon (in the phone's language), and only when Spotlight lists it as an app; otherwise look at the screen and tap it yourself`,
    )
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

  /** ASCII through the keyboard as it is, a space and a new line as their keys. */
  private async keys(text: string): Promise<void> {
    for (const part of text.match(/ |\n|[^ \n]{1,40}/g) ?? []) {
      await this.input(part === " " ? "key space" : part === "\n" ? "key enter" : "type " + part)
    }
  }

  /**
   * Type text in English and Chinese. Latin words go through the English keyboard and Chinese through the
   * pinyin one: a run of characters is keyed as pinyin at once, then the bar is read and the candidate that
   * is the next characters wanted is taken, Right and Return for the first, a tap for another, until the run
   * is in.
   */
  async type(text: string): Promise<void> {
    this.keyboardNow = undefined // anyone may have changed the keyboard since the last text
    if (/^[\x00-\x7f]*$/.test(text)) {
      if (!(await this.setKeyboard("english"))) throw new InputError("the keyboard could not be brought to English")
      return this.keys(text)
    }
    const { pieces } = runs(text)
    for (const [kind, piece] of pieces) {
      if (kind === "plain") {
        await this.keys(piece) // ASCII marks and digits go in as they are on either keyboard
        continue
      }
      if (kind === "latin") {
        // On the English keyboard: on pinyin, Return committed "Mac" as "Ma车" once a candidate had been
        // taken with the keys before it.
        if (!(await this.setKeyboard("english"))) throw new InputError("the keyboard could not be brought to English")
        await this.keys(piece)
        continue
      }
      if (!(await this.setKeyboard("pinyin"))) throw new InputError("the keyboard could not be brought to Simplified Pinyin (add it in the iPhone's keyboard settings)")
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
          throw new InputError(`no candidate starts "${wanted}" (saw: ${bar.map((c) => c.text).join(" ") || "none"})`)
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
    if (missing.length) throw new InputError("typed, but not seen on the screen afterwards: " + missing.join(", "))
  }
}
