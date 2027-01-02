import type { Direction } from "../act.ts"
import { appLabels, appPackages } from "../apps.ts"
import { message, Scrcpy, type Decoder } from "./android/scrcpy.ts"
import { parseDump } from "./android/texts.ts"
import { BACK, HOME, keyReport, KEYS_DESCRIPTOR, KEYS_NAME, moveSteps, pressSteps, swipeSteps, tapSteps, TOUCH_DESCRIPTOR, TOUCH_NAME, touchReport, type Step } from "./android/touch.ts"
import { hasNative, iphoneHost, nativePath } from "./iphone/host.ts"
import { Video } from "./iphone/video.ts"
import { ADB_NOT_FOUND, adbProgram } from "./android/program.ts"
import { overWifi, USB_DEBUGGING, WIFI_AGAIN, WINDOWS_DRIVER, type AndroidStatus } from "@manina/contracts"
import { swipePath, UnsupportedError, type Device, type DeviceInfo, type Settled } from "./types.ts"
import { adbCommand, coded, type FailureCode } from "../stats.ts"
import type { Token } from "./view.ts"

/** What monkey prints for a package that is not on the phone, or has nothing to start. */
const NOT_THERE = /No activities found|monkey aborted/i

/** ADBKeyBoard (open source, github.com/senzhk/ADBKeyBoard) types any text sent by broadcast; `input text` is ASCII only. */
const ADB_KEYBOARD = "com.android.adbkeyboard/.AdbIME"
const NEEDS_ADB_KEYBOARD = "needs ADBKeyBoard on the phone (github.com/senzhk/ADBKeyBoard)"
/**
 * Keyboards that can hold typed letters as a composition (pinyin, wubi, zhuyin, Japanese, Korean): Sogou, Baidu,
 * iFlytek, WeChat's and QQ's (the phone makers ship these under their own package names), and Gboard (one package
 * for English and pinyin).
 */
const COMPOSING = /sogou|baidu|iflytek|pinyin|wubi|zhuyin|tencent|wetype|google\.android\.inputmethod\.latin|japanese|korean|chinese/i
const PNG = Buffer.from("\x89PNG\r\n\x1a\n", "latin1")
/**
 * The stream is let go after this long without a command. Starting it again costs the next command about 2.3 s
 * (reproduced on our Mi Note), so it is kept through the pauses of a session (voice, MCP, a person reading the
 * screen): a still screen sends next to nothing. After this long it is let go to free the phone's video encoder,
 * and the next command starts it again.
 */
export const IDLE_MS = 30 * 60_000
/** How long a picture taken now is waited for from the stream (`frame`) before the stream is let go for screenshots. */
const FRESH_MS = 1500
/** After the stream failed to start, screenshots are used for this long before it is tried again. */
const RETRY_MS = 60_000

/** What a phone says when it will not take input from the computer (Xiaomi phones until a setting is on). */
const REFUSED = /INJECT_EVENTS|SecurityException: Injecting/
export const REFUSED_HELP =
  "the phone refuses taps from this computer: on a Xiaomi, Redmi or POCO phone turn on Settings > Additional settings > Developer options > USB debugging (Security settings); on other phones check that nothing restricts USB debugging"

/** The phone refused input from this computer. */
const refusedError = () => coded(new Error(REFUSED_HELP), "inject_refused", "android.adb", { adb: "input" })

/** Runs adb with these arguments and returns its output; throws with what adb said when it fails. */
export type Adb = (args: string[], signal?: AbortSignal) => Promise<Uint8Array>

export { ADB_NOT_FOUND, adbProgram, ownPlatformTools, PLATFORM_TOOLS } from "./android/program.ts"

/** adb could not start or reach its own server on this computer. */
export const ADB_SERVER_FAILED =
  "adb could not start its server on this computer (it listens on port 5037): another program may hold that port, such as Android Studio, an emulator or a phone manager with an adb of its own. Close it, run `adb kill-server`, then try again"
/** Another adb of a different version runs its server here: each one stops the other's, and the phone's link with it. */
export const ADB_TWO_VERSIONS =
  "two adb programs of different versions are used on this computer (another one comes with Android Studio, an emulator or a phone manager): each stops the other's server, and the phone's link drops with it. Use one adb: close the other program or take its adb off the PATH, run `adb kill-server`, then try again"

/** What adb prints when the server running is another adb's, which it then stops: "adb server version (41) doesn't match this client (40); killing...". */
const OTHER_ADB = /adb server version \((\d+)\) doesn't match this client \((\d+)\)/
/** What adb prints when its server could not be started or reached. */
const NO_SERVER = /cannot connect to daemon|failed to start daemon|smartsocket|didn't ACK|failed to check server version/i
/** When adb last said it stopped another adb's server, ms since the epoch. */
let otherAdbAt = 0
/** How long another adb's server, stopped once, counts as still in use (it comes back when its program next calls). */
const OTHER_ADB_MS = 10 * 60_000

/** Whether another adb of a different version was seen using this computer's adb server lately (`ADB_TWO_VERSIONS`). */
export function otherAdbLately(now = Date.now()): boolean {
  return now - otherAdbAt < OTHER_ADB_MS
}

/** What adb printed besides its output: another adb's server it stopped is noted (`otherAdbLately`). */
export function adbNoted(err: string, now = Date.now()): void {
  if (OTHER_ADB.test(err)) otherAdbAt = now
}

/**
 * The usage stats' code for what adb said when it failed: its server not started, another adb's in the way, the
 * phone not allowing this computer, gone offline, or not there at all (unplugged, or none plugged in); undefined for
 * anything else.
 */
export function adbSaid(said: string): FailureCode | undefined {
  if (OTHER_ADB.test(said)) return "adb_version_mismatch"
  if (NO_SERVER.test(said)) return "adb_server_failed"
  if (/unauthorized|failed to authenticate/i.test(said)) return "unauthorized"
  if (/offline/i.test(said)) return "offline"
  if (/device '[^']*' not found|no devices\/emulators found/i.test(said)) return "no_phone"
  return undefined
}

export const adb: Adb = async (args, signal) => {
  const program = adbProgram()
  if (!program) throw coded(new Error(ADB_NOT_FOUND), "adb_not_found", "android.adb", { adb: adbCommand(args) })
  const once = async () => {
    let child
    try {
      child = Bun.spawn([program, ...args], { stdout: "pipe", stderr: "pipe", windowsHide: true, signal })
    } catch {
      throw coded(new Error(ADB_NOT_FOUND), "adb_not_found", "android.adb", { adb: adbCommand(args) })
    }
    const [out, err, code] = await Promise.all([new Response(child.stdout).bytes(), new Response(child.stderr).text(), child.exited])
    adbNoted(err)
    return { out, err, code }
  }
  let { out, err, code } = await once()
  // A server that was ending as this asked (`adb kill-server` a moment before, or another adb stopping it) is started
  // again by the next command: asked again once, a second later (on our test Mac, the first ask after a kill failed so).
  if (code !== 0 && adbSaid(err) === "adb_server_failed" && !signal?.aborted) {
    await Bun.sleep(1000)
    ;({ out, err, code } = await once())
  }
  // A phone seen a moment ago that adb does not find now (replugged, or adb listing it again) is waited for, and asked
  // again once: a command adb could not give it never reached it.
  const serial = args[0] === "-s" && args[2] !== "wait-for-device" ? args[1] : undefined
  const gone = adbSaid(err)
  const waited = code !== 0 && serial && (gone === "no_phone" || gone === "offline") && !signal?.aborted && seenLately(serial)
  if (waited && (await cameBack(serial, adb, signal))) ({ out, err, code } = await once())
  if (code === 0 && serial) seenReady.set(serial, Date.now())
  if (code !== 0 && waited && adbSaid(err) === gone) throw coded(new Error(lostPhone(serial)), gone, "android.adb", { adb: adbCommand(args) })
  if (code !== 0) {
    // Another adb in the way, said by this command or seen lately: what to do about it, then what adb said.
    const said = adbSaid(err) ?? (otherAdbLately() ? "adb_version_mismatch" : undefined)
    const why = said === "adb_server_failed" ? `${ADB_SERVER_FAILED}. ` : said === "adb_version_mismatch" ? `${ADB_TWO_VERSIONS}. ` : ""
    const error = new Error(`${why}adb ${args.join(" ")}: exit ${code} ${err.trim()}`)
    throw said ? coded(error, said, "android.adb", { adb: adbCommand(args) }) : error
  }
  return out
}

/** The live link to the phone (scrcpy.ts), as the phone uses it. */
export type Link = Pick<Scrcpy, "send" | "frame" | "fresh" | "settle" | "changed" | "setClipboard" | "clipboard" | "nextLine" | "alive" | "close" | "log">

/** Starts the live link to a phone; undefined when this computer has nothing to decode its stream with. */
export type Connect = (serial: string) => Promise<Link | undefined>

/** The computer's helper decodes the stream (the `video` command the iPhone's mirroring uses); without one, screenshots. */
export const connectStream: Connect = async (serial) => {
  if (process.env.MANINA_ANDROID_STREAM === "0") return undefined
  const host = iphoneHost()
  if (!host || !hasNative(host.helper)) return undefined
  const decoder: Decoder = new Video(nativePath(host.helper))
  return Scrcpy.start(serial, decoder)
}

/** When adb last had each phone ready, by serial. */
const seenReady = new Map<string, number>()

/** A phone adb had ready this recently, and no longer has, is waited for (`cameBack`) before a command fails. */
const SEEN_LATELY_MS = 60_000

/** How long a phone that just went is waited for: 8 s, as an iPhone's dropped link is (LINK_BACK_MS). */
const BACK_MS = 8_000

const seenLately = (serial: string) => Date.now() - (seenReady.get(serial) ?? -Infinity) < SEEN_LATELY_MS

/**
 * Whether the phone `serial`, ready a moment ago, is ready again within BACK_MS: a cable plugged out and in again,
 * or adb listing its phones again, leaves it out of `adb devices` for a few seconds, and a command at that moment
 * failed with "no Android phone".
 */
async function cameBack(serial: string, run: Adb, signal?: AbortSignal): Promise<boolean> {
  if (!seenLately(serial)) return false
  const limit = AbortSignal.timeout(BACK_MS)
  return run(["-s", serial, "wait-for-device"], signal ? AbortSignal.any([signal, limit]) : limit).then(() => true, () => false)
}

/**
 * What is said of a phone adb had ready a moment ago and has not found again in BACK_MS. On our Mi Note, `adb
 * reconnect` left it out of adb's list for good while it stayed on USB: only the phone plugged in again (or adb
 * started again) brings it back.
 */
const lostPhone = (serial: string) =>
  `Android phone ${serial} was ready a moment ago and adb has not found it again in ${BACK_MS / 1000} s: ${overWifi(serial) ? WIFI_AGAIN : "unplug it and plug it in again (adb can lose a phone that stays plugged in)"}`

/** Android phones adb sees, ready or not. */
export async function androidDevices(run: Adb = adb, signal?: AbortSignal): Promise<DeviceInfo[]> {
  const listed = await run(["devices", "-l"], signal).catch((error: unknown) => {
    throw coded(error, "adb_failed", "android.adb", { adb: "devices" })
  })
  const out = new TextDecoder().decode(listed)
  const list: DeviceInfo[] = []
  for (const line of out.split("\n")) {
    const m = /^(\S+)\s+(device|unauthorized|offline|no permissions)\b(.*)$/.exec(line.trim())
    if (!m) continue
    const model = /model:(\S+)/.exec(m[3]!)?.[1]?.replaceAll("_", " ")
    list.push({ id: m[1]!, platform: "android", name: model, state: m[2] })
    if (m[2] === "device") seenReady.set(m[1]!, Date.now())
  }
  return list
}

/**
 * Several phones ready and none named: each one's exact --phone, so the next command names one and is not the same
 * command again. Phones offline or not allowed are never among them: with one ready, that one is used.
 */
export function severalAndroid(ready: readonly DeviceInfo[]): string {
  const each = ready.map((p) => `--phone android:${p.id}${p.name ? ` (${p.name})` : ""}`).join(", ")
  return `${ready.length} Android phones are ready, so this command needs to say which one: add ${each}. It fails the same way until one is named (in \`manina\`: /phone android:${ready[0]!.id})`
}

/** Phones opened with the real adb, kept so their stream outlives one command. */
const held = new Map<string, Android>()

/** The Android phone with this serial, or the only one plugged in. `connect` is for tests. */
export async function openAndroid(serial = "", run: Adb = adb, signal?: AbortSignal, connect?: Connect): Promise<Device> {
  // The phone named, or with none named every phone: when none of them is ready, what the first not ready lacks.
  const look = async () => (await androidDevices(run, signal)).filter((p) => !serial || p.id === serial)
  let meant = await look()
  let ready = meant.filter((p) => p.state === "device")
  // None ready, and the one meant (or the only one ready lately) was ready a moment ago: it is waited for.
  const lately = (serial ? [serial] : [...seenReady.keys()]).filter(seenLately)
  const waited = !ready.length && lately.length === 1
  if (waited && (await cameBack(lately[0]!, run, signal))) {
    meant = await look()
    ready = meant.filter((p) => p.state === "device")
  }
  if (!ready.length && waited && !meant.some((p) => p.state === "unauthorized" || p.state === "no permissions")) {
    throw coded(new Error(lostPhone(lately[0]!)), meant.length ? "offline" : "no_phone", "android.adb", { adb: "devices" })
  }
  if (!ready.length) {
    const state = (s: string) => meant.some((p) => p.state === s)
    if (state("unauthorized")) {
      throw coded(new Error("this computer isn't allowed yet: unlock the phone and tap Allow on its USB debugging prompt (no prompt: unplug the phone and plug it in again)"), "unauthorized", "android.adb", { adb: "devices" })
    }
    if (state("no permissions")) {
      throw coded(new Error("this computer may not open the phone's USB port (adb: no permissions): add the udev rules for Android phones (the android-udev-rules package), then plug the phone in again"), "unauthorized", "android.adb", { adb: "devices" })
    }
    if (state("offline")) {
      const id = serial || meant.find((p) => p.state === "offline")!.id
      throw coded(new Error(`Android phone ${id} is offline: ${overWifi(id) ? WIFI_AGAIN : "unplug it and plug it in again"}`), "offline", "android.adb", { adb: "devices" })
    }
    if (serial) throw coded(new Error(`no Android phone ${serial}`), "no_phone", "android.adb", { adb: "devices" })
    const driver = process.platform === "win32" ? `; ${WINDOWS_DRIVER}` : ""
    throw coded(new Error(`no Android phone: ${USB_DEBUGGING}, then plug it in with a USB cable that carries data and tap Allow when it asks${driver}; or ${WIFI_AGAIN}`), "no_phone", "android.adb", { adb: "devices" })
  }
  if (ready.length > 1) throw coded(new Error(severalAndroid(ready)), "several_phones", "android.adb", { adb: "devices" })
  const { id, name = "" } = ready[0]!
  if (run !== adb || connect) return new Android(id, name, run, connect)
  let phone = held.get(id)
  if (!phone) held.set(id, (phone = new Android(id, name, run, connectStream)))
  return phone
}

/** A phone this file drives, which can say how (`report`). */
export function isAndroid(device: unknown): device is Device & { report(signal?: AbortSignal): Promise<AndroidStatus> } {
  return device instanceof Android
}

/** Lets every held phone's stream go: the server is stopping. */
export async function closeAndroid(): Promise<void> {
  await Promise.all([...held.values()].map((phone) => phone.close()))
  held.clear()
}

/** The input reader's section of `dumpsys input` for the device with this name (not EventHub's list, which comes first). */
export function deviceSection(dump: string, name: string): string | undefined {
  const at = ("\n" + dump).search(new RegExp(`\\n\\s*Device -?\\d+: ${name}\\n`))
  if (at < 0) return undefined
  const rest = dump.slice(at)
  const next = rest.slice(1).search(/\n\s*Device -?\d+: /)
  return next < 0 ? rest : rest.slice(0, next + 1)
}

const TOUCHSCREEN = 0x1002
const KEYBOARD = 0x101

/** A device's input sources from its section: a number on older Android, names on newer. */
export function sources(section = ""): number {
  const line = /Sources: ([^\n]*)/.exec(section)?.[1] ?? ""
  if (/^0x[0-9a-f]+/i.test(line)) return parseInt(line, 16)
  return (line.includes("TOUCHSCREEN") ? TOUCHSCREEN : 0) | (line.includes("KEYBOARD") ? KEYBOARD : 0)
}

/** The size of a PNG or JPEG; undefined for anything else. */
export function pictureSize(bytes: Uint8Array): [number, number] | undefined {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (b.length >= 24 && b.subarray(0, 8).equals(PNG)) return [b.readUInt32BE(16), b.readUInt32BE(20)]
  if (b[0] !== 0xff || b[1] !== 0xd8) return undefined
  for (let at = 2; at + 9 < b.length; ) {
    if (b[at] !== 0xff) return undefined
    const marker = b[at + 1]!
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return [b.readUInt16BE(at + 7), b.readUInt16BE(at + 5)]
    at += 2 + b.readUInt16BE(at + 2)
  }
  return undefined
}

class Android implements Device {
  readonly source = "adb"
  /** The live link once its touch screen is made and input asked about: what every action waits for. */
  private link?: Promise<Link | undefined>
  /** The same link as soon as it is connected: a picture needs nothing more. */
  private view?: Promise<Link | undefined>
  private failedAt = -Infinity
  private noStream = false
  /** Why the last stream did not start. */
  private failure = ""
  /** Whether the stream has a touch screen of its own on the phone (touch.ts), or injects touches. */
  private touchscreen = false
  /** And whether its Back and Home keys came up as a keyboard. */
  private hidKeys = false
  /** The phone cannot have one: its /dev/uhid is closed to adb, or making one ended the stream. */
  private noTouchscreen = false
  /**
   * The phone refused input when the stream started. The stream injects without waiting for an answer, so a refusal
   * never comes back through it (reproduced on our Android 6 test phone): `input` is asked instead.
   */
  private refusing = false
  private idle?: ReturnType<typeof setTimeout>
  /** The size of the last picture given: places to tap are in its pixels. */
  private size?: [number, number]
  private sdk?: number
  private adbIme?: Promise<boolean>
  /** The person's keyboard being put back after a text typed with ADBKeyBoard. */
  private restoring?: Promise<void>

  constructor(private serial: string, private model: string, private run: Adb, private connect?: Connect) {}

  get id() {
    return "android-" + this.serial
  }
  get name() {
    return ("Android " + this.model).trim()
  }

  /** adb for this phone; what fails is `code` for the usage stats, unless adb said more (`adbSaid`, in `adb`). */
  private adb(args: string[], signal?: AbortSignal, code: FailureCode = "adb_failed") {
    return this.run(["-s", this.serial, ...args], signal).catch((error: unknown) => {
      throw coded(error, code, "android.adb", { adb: adbCommand(args) })
    })
  }
  /**
   * `adb shell`, whose exit code Android 6 and earlier do not pass on: what it printed is checked instead. Later ones
   * pass it on, and adb's error then holds what the command said.
   */
  private async shell(args: string[], signal?: AbortSignal, code?: FailureCode) {
    const said = await this.adb(["shell", ...args], signal, code).catch((error: Error) => {
      throw REFUSED.test(String(error?.message)) ? refusedError() : error
    })
    const out = new TextDecoder().decode(said)
    if (REFUSED.test(out)) throw refusedError()
    return out
  }

  /**
   * `input` on the phone. A phone that refuses it says so on Android 7 and later; on Android 6 and earlier `input` dies
   * of it with nothing printed and an exit code adb does not pass on (killed, 137: reproduced on our MIUI test phone),
   * and the reason is only in the crash log, which is read then, in the same shell.
   */
  private async input(args: string[], signal?: AbortSignal) {
    const sdk = await this.sdkLevel(signal)
    const crashed = sdk > 0 && sdk < 24 ? ["|| { [ $? = 137 ] && logcat -d -b crash -t 20 | grep -m1 INJECT_EVENTS; }"] : []
    await this.shell(["input", ...args, ...crashed], signal)
  }

  private async sdkLevel(signal?: AbortSignal): Promise<number> {
    this.sdk ??= Number((await this.shell(["getprop", "ro.build.version.sdk"], signal).catch(() => "")).trim()) || 0
    return this.sdk
  }

  /**
   * The live link, started when first wanted; undefined when there is none and screenshots and `input` are used.
   * `look` takes it as soon as it is connected, while its touch screen is still being made: only actions wait for that.
   */
  private async stream(look = false): Promise<Link | undefined> {
    if (!this.connect || this.noStream) return undefined
    clearTimeout(this.idle)
    this.idle = setTimeout(() => void this.close(), IDLE_MS)
    this.idle.unref?.()
    const seen = look ? await this.view : undefined
    if (seen?.alive) return seen
    const current = await this.link
    if (current?.alive) return current
    if (performance.now() - this.failedAt < RETRY_MS) return undefined
    const connected = this.connect(this.serial).then(
      (link) => {
        if (!link) this.noStream = true
        return link
      },
      (error: Error) => this.failed(error),
    )
    this.view = connected
    this.link = connected.then((link) => link && this.ready(link))
    return look ? this.view : this.link
  }

  private failed(error: Error): undefined {
    this.failedAt = performance.now()
    this.failure = error.message
    console.error(`android ${this.serial}: ${error.message}; using screenshots`)
    return undefined
  }

  /** Asks whether the phone refuses input and makes the link's touch screen, both at once; a link the latter ended is started again. */
  private async ready(link: Link): Promise<Link | undefined> {
    try {
      this.touchscreen = false
      const [refusing, touch] = await Promise.all([this.refuses(), !this.noTouchscreen && this.makeTouchscreen(link)])
      this.refusing = refusing
      if (touch || link.alive) return link
      const again = await this.connect!(this.serial)
      this.view = Promise.resolve(again)
      return again
    } catch (error) {
      this.view = undefined
      void link.close().catch(() => {})
      return this.failed(error as Error)
    }
  }

  /** Makes the phone's own touch screen and keys for this link (touch.ts); false when the phone does not have them. */
  private async makeTouchscreen(link: Link): Promise<boolean> {
    if (!(await this.shell(["[ -w /dev/uhid ] && echo yes"]).catch(() => "")).includes("yes")) {
      this.noTouchscreen = true
      return false
    }
    link.send(message.uhidCreate(1, TOUCH_NAME, TOUCH_DESCRIPTOR))
    link.send(message.uhidCreate(2, KEYS_NAME, KEYS_DESCRIPTOR))
    for (let i = 0; i < 10; i++) {
      await Bun.sleep(150)
      if (!link.alive) break
      let input = await this.shell(["dumpsys", "input"]).catch(() => "")
      if (!(sources(deviceSection(input, TOUCH_NAME)) & TOUCHSCREEN)) continue
      this.touchscreen = true
      // The keys come up a moment after the touch screen; Android may list both as one device, under either name.
      for (let j = 0; j < 5 && !this.hidKeys; j++) {
        this.hidKeys = ((sources(deviceSection(input, TOUCH_NAME)) | sources(deviceSection(input, KEYS_NAME))) & KEYBOARD) === KEYBOARD
        if (!this.hidKeys) input = await Bun.sleep(150).then(() => this.shell(["dumpsys", "input"])).catch(() => "")
      }
      return true
    }
    this.noTouchscreen = true
    if (link.alive) for (const id of [1, 2]) link.send(message.uhidDestroy(id))
    return false
  }

  /** The screen's size in the pixels places are given in: the last picture's. */
  private async screen(signal?: AbortSignal): Promise<[number, number]> {
    if (!this.size) await this.frame(signal)
    return this.size!
  }

  /** Plays a gesture with the stream's touch screen, or injected through it; false without a stream. */
  private async gesture(steps: Step[], signal?: AbortSignal): Promise<boolean> {
    const link = await this.stream()
    if (!link) return false
    const [w, h] = await this.screen(signal)
    for (const [i, step] of steps.entries()) {
      if (step.wait > 0) await Bun.sleep(step.wait)
      if (this.touchscreen) {
        link.send(message.uhidInput(1, touchReport(step.down, step.x, step.y, w, h, step.pressure)))
        continue
      }
      const action = i === 0 ? 0 : step.down ? 2 : 1
      link.send(message.touch(action, Math.round(step.x), Math.round(step.y), w, h, step.down ? Math.max(step.pressure, 0.5) : 0))
    }
    if (!this.touchscreen) await this.refused(link)
    return true
  }

  /** Use the symbolic name because Android 6 can interpret a numeric zero as the digit key. */
  private refuses(signal?: AbortSignal): Promise<boolean> {
    return this.input(["keyevent", "KEYCODE_UNKNOWN"], signal).then(() => false, (error: Error) => error.message === REFUSED_HELP)
  }

  /** Throws when the phone refused what was injected just now: it did at the stream's start and still does, or the server said so. */
  private async refused(link: Link) {
    if (this.refusing && (this.refusing = await this.refuses())) throw refusedError()
    if (await link.nextLine((line) => REFUSED.test(line) || line.includes("Could not inject"), 60)) throw refusedError()
  }

  /**
   * The screen, taken after `since` (Date.now()) and after the last action: a stream's picture from before them is
   * not given (`Link.fresh`); a screenshot always is taken now.
   */
  async frame(signal?: AbortSignal, since = 0) {
    const link = await this.stream(true)
    const streamed = link && (await link.fresh(since, FRESH_MS, signal)) ? await link.frame(3000, signal) : undefined
    // No picture when asked is a stream that sends no video at all: the phone's video encoder can get stuck so that
    // even its own screenrecord hangs (reproduced on our Mi Note after days up), and each look waited again. It is
    // let go and screenshots used, as when the stream does not start, until it is tried again in a minute.
    if (link && !streamed && link.alive && !signal?.aborted) this.noVideo(link)
    const picture = streamed && link?.alive ? streamed : await this.screenshot(signal)
    this.size = pictureSize(picture) ?? this.size
    return picture
  }

  private noVideo(link: Link) {
    this.failedAt = performance.now()
    this.failure = "the phone sent no picture when asked; if it stays so, restarting the phone frees its video encoder"
    console.error(`android ${this.serial}: ${this.failure}; using screenshots`)
    // A touch screen still being made on it is let finish first: closed under it, the phone would be taken as having none.
    const ready = this.link
    this.link = this.view = undefined
    void Promise.resolve(ready).then((made) => Promise.all([link.close(), made?.close()])).catch(() => {})
  }

  private async screenshot(signal?: AbortSignal) {
    const out = Buffer.from(await this.adb(["exec-out", "screencap", "-p"], signal, "screencap_failed"))
    const at = out.indexOf(PNG)
    if (at < 0) throw coded(new Error("screencap did not return a PNG (is the screen secure, or the phone locked?)"), "screencap_failed", "android.adb", { adb: "screencap" })
    return out.subarray(at)
  }

  async live() {
    const link = this.link && (await this.link)
    return Boolean(link?.alive)
  }

  /** Waits for the screen to stop changing after an action, at most `most` ms; without a stream, `most` ms. */
  async settle(most: number, signal?: AbortSignal, _keypad = false, early = false): Promise<Settled> {
    const link = this.link && (await this.link)
    if (link?.alive) return link.settle(most, signal, undefined, undefined, early)
    await Bun.sleep(most)
    return "limit"
  }

  /** Waits for the screen to start changing, at most `most` ms; without a stream, `most` ms and false. */
  async change(most: number, signal?: AbortSignal): Promise<boolean> {
    const link = this.link && (await this.link)
    if (link?.alive) return link.changed(performance.now(), most, signal)
    await Bun.sleep(most)
    return false
  }

  async tap(x: number, y: number, signal?: AbortSignal) {
    if (await this.gesture(tapSteps(x, y), signal)) return
    await this.input(["tap", String(x), String(y)], signal)
  }

  /** A swipe that goes nowhere is a press held for as long as the swipe takes. */
  async press(x: number, y: number, ms: number, signal?: AbortSignal) {
    if (await this.gesture(pressSteps(x, y, ms), signal)) return
    await this.input(["swipe", String(x), String(y), String(x), String(y), String(ms)], signal)
  }

  /**
   * Without a stream (on our Android 6 test phone, which has no `input draganddrop` either): `input swipe` from one
   * place to the other, as slow as the hold and the move take, so that what it presses comes along (a time wheel's
   * column, an icon) rather than being flung.
   */
  async drag(x: number, y: number, toX: number, toY: number, hold: number, signal?: AbortSignal) {
    if (await this.gesture(moveSteps(x, y, toX, toY, 400, hold), signal)) return
    await this.input(["swipe", ...[x, y, toX, toY].map((v) => String(Math.round(v))), String(hold + 400)], signal)
  }

  async swipe(direction: Direction, w: number, h: number, signal?: AbortSignal) {
    if (await this.gesture(swipeSteps(direction, w, h), signal)) return
    await this.input(["swipe", ...swipePath(direction, w, h).map(String), "320"], signal)
  }

  /**
   * A key over the stream, in milliseconds, where `input keyevent` starts a Java process (a second on old phones).
   * Only Back and Home are on our own key device (`bit`); the others are injected through the stream.
   */
  private async key(bit: number | undefined, keycode: number, name: string, signal?: AbortSignal) {
    const link = await this.stream()
    if (link && bit && this.hidKeys) {
      link.send(message.uhidInput(2, keyReport(bit)))
      await Bun.sleep(40)
      link.send(message.uhidInput(2, keyReport(0)))
    } else if (link) {
      link.send(message.key(0, keycode))
      link.send(message.key(1, keycode))
      await this.refused(link)
    } else await this.input(["keyevent", name], signal)
  }

  back(signal?: AbortSignal) {
    return this.key(BACK, 4, "KEYCODE_BACK", signal)
  }
  home(signal?: AbortSignal) {
    return this.key(HOME, 3, "KEYCODE_HOME", signal)
  }
  async doubleTap(x: number, y: number, signal?: AbortSignal) {
    await this.tap(x, y, signal)
    await Bun.sleep(60)
    await this.tap(x, y, signal)
  }

  /** A finger from the first place of `path` to its last in `duration` ms, after `hold` ms there: the places between are not gone through. */
  async stroke(path: readonly (readonly [number, number])[], hold: number, duration: number, signal?: AbortSignal, carry = false) {
    const [from, to] = [path[0], path.at(-1)]
    if (!from || !to || path.length < 2) throw new UnsupportedError()
    if (await this.gesture(moveSteps(from[0], from[1], to[0], to[1], duration, hold, Math.random, !carry), signal)) return
    await this.input(["swipe", ...[...from, ...to].map(String), String(hold + duration)], signal)
  }

  switcher(signal?: AbortSignal) {
    return this.key(undefined, 187, "KEYCODE_APP_SWITCH", signal)
  }

  pressKey(key: "enter" | "backspace", signal?: AbortSignal) {
    return key === "enter" ? this.key(undefined, 66, "KEYCODE_ENTER", signal) : this.key(undefined, 67, "KEYCODE_DEL", signal)
  }

  /**
   * A Chinese keyboard (pinyin and the like) takes typed letters into its candidate bar and leaves the field empty
   * (reproduced on our Mi Note with Sogou as its keyboard). So text is typed with ADBKeyBoard when the phone has it,
   * which commits it straight into the field; without it, such a keyboard gets the text pasted (Android 7+).
   */
  async type(text: string, signal?: AbortSignal) {
    if (!text) return
    // A keyboard still being put back from the text before is let finish first: it is read below.
    await this.restoring
    const ascii = /^[\x20-\x7e]+$/.test(text)
    const link = await this.stream()
    if (await this.hasAdbKeyboard(signal)) return this.withAdbKeyboard(text, ascii, link, signal)
    const composing = ascii && COMPOSING.test(await this.keyboardNow(signal))
    if (link && ascii && !composing) {
      for (let at = 0; at < text.length; at += 300) link.send(message.text(text.slice(at, at + 300)))
      return this.refused(link)
    }
    if (link && (await this.sdkLevel(signal)) >= 24) return this.throughClipboard(link, text)
    if (composing) throw coded(new Error(`the phone's keyboard keeps typed letters in its candidate bar, so the field stays empty: typing ${NEEDS_ADB_KEYBOARD}, or an English keyboard chosen on the phone`), "keyboard_not_english", "android.adb")
    if (ascii) {
      const escaped = text.replace(/[\\'"`$&|;<>()*?!#~{}[\]^]/g, (c) => "\\" + c).replaceAll(" ", "%s")
      await this.input(["text", escaped], signal)
      return
    }
    throw coded(new Error(`typing non-ASCII text on Android 6 and earlier ${NEEDS_ADB_KEYBOARD}`), "helper_missing", "android.adb")
  }

  /**
   * The keyboard in use. `dumpsys` is a program of the phone's own, about 0.1 s on our Mi Note, where `settings`
   * starts a Java process and takes a second.
   */
  private async keyboardNow(signal?: AbortSignal): Promise<string> {
    const out = await this.shell(["dumpsys input_method | grep -m1 mCurMethodId"], signal).catch(() => "")
    const id = /mCurMethodId=(\S+)/.exec(out)?.[1]
    if (id && id !== "null") return id
    return (await this.shell(["settings", "get", "secure", "default_input_method"], signal).catch(() => "")).trim()
  }

  /** Whether ADBKeyBoard is on the phone, enabled or not; asked once. */
  private async hasAdbKeyboard(signal?: AbortSignal): Promise<boolean> {
    this.adbIme ??= this.shell([`dumpsys package ${ADB_KEYBOARD.split("/")[0]} | grep -m1 versionName`], signal).then((out) => out.includes("versionName"), () => false)
    return this.adbIme
  }

  /** Text through the clipboard and the Paste key; what the clipboard held before is put back. */
  private async throughClipboard(link: Link, text: string) {
    const before = await link.clipboard()
    await link.setClipboard(text, true)
    await this.refused(link)
    if (before === undefined) return
    await Bun.sleep(150)
    await link.setClipboard(before, false).catch(() => {})
  }

  /**
   * ADBKeyBoard is chosen only when another keyboard is in use (`ime` starts a Java process: a second on old phones),
   * and enabled only if it cannot be chosen as it is. With it in use, ASCII goes over the stream as keys, which it
   * passes on untouched (60 ms where its broadcast, `am`, took a second); anything else is pasted (Android 7+) or
   * broadcast. The person's keyboard is put back afterwards without the step waiting for it, and before the next
   * text is typed or the phone let go; a text that failed puts it back too.
   */
  private async withAdbKeyboard(text: string, ascii: boolean, link: Link | undefined, signal?: AbortSignal) {
    const before = await this.keyboardNow(signal)
    let enabled = false
    if (before !== ADB_KEYBOARD) {
      // Not cut short by a stop: what it chose is put back below.
      const said = await this.shell([`s=$(ime set ${ADB_KEYBOARD}); case "$s" in *selected*) ;; *) ime enable ${ADB_KEYBOARD}; ime set ${ADB_KEYBOARD} ;; esac; sleep 0.3`])
      if (/Unknown id|unknown input method/i.test(said)) {
        this.adbIme = undefined
        throw coded(new Error(`ADBKeyBoard was not there to type with: type again`), "helper_missing", "android.adb")
      }
      enabled = said.includes("now enabled")
    }
    try {
      if (link && ascii) {
        for (let at = 0; at < text.length; at += 300) link.send(message.text(text.slice(at, at + 300)))
        await this.refused(link)
      } else if (link && (await this.sdkLevel(signal)) >= 24) await this.throughClipboard(link, text)
      else await this.shell([`am broadcast -a ADB_INPUT_B64 --es msg ${Buffer.from(text).toString("base64")} >/dev/null`])
    } finally {
      if (before && before !== "null" && before !== ADB_KEYBOARD) this.restoring = this.putBack(before, enabled)
    }
  }

  /** The person's keyboard back, once the keys sent have been taken (they go through the keyboard in use). */
  private async putBack(keyboard: string, disable: boolean) {
    await Bun.sleep(300)
    const back = [`ime set ${keyboard} >/dev/null`, ...(disable ? [`ime disable ${ADB_KEYBOARD} >/dev/null`] : [])].join("; ")
    await this.shell([back]).catch((error: Error) => console.error(`android ${this.serial}: putting the keyboard back failed: ${error.message}`))
  }

  /**
   * An app the table in apps.ts knows is started by its package; with a stream, any other is looked for by the
   * start of its name as the phone shows it (also by the Chinese names an English one stands for: "Photos" is 相册
   * on a phone in Chinese), and without one by its name in the package names the phone has ("Test Feed" is
   * ai.test.feed, "Instagram" com.instagram.android). Only the stream can rule out an app by its displayed name.
   */
  async open(app: string, signal?: AbortSignal) {
    const packages = appPackages(app)
    const link = await this.stream()
    if (link) {
      // Every package and every name answered "No app found": none of them is on the phone.
      let none = true
      for (const name of [...packages, ...appLabels(app).map((label) => "?" + label)]) {
        const said = link.nextLine((line) => /Starting app|No app found|No unique app/.test(line), name.startsWith("?") ? 20_000 : 5000)
        const sent = performance.now()
        link.send(message.startApp(name))
        const line = await said
        if (!line?.includes("Starting app")) {
          if (!line?.includes("No app found")) none = false
          continue
        }
        // An app can take longer to show than the run waits after a step: the next look would still see where it was started from.
        await link.changed(sent, 2500, signal)
        return
      }
      if (none) throw coded(new Error(`${app.trim()} is not on the phone`), "app_not_found", "android.adb")
      throw new UnsupportedError()
    }
    if (packages.length === 0) packages.push(...(await this.packagesNamed(app, signal)))
    let last: unknown
    for (const pkg of packages) {
      try {
        const out = await this.shell(["monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"], signal)
        if (!NOT_THERE.test(out)) return
      } catch (error) {
        // Android 7 and later pass monkey's exit code on, and its words go with it only to stdout, which adb's error
        // leaves out (reproduced on our Android 13 test phone): the phone is asked whether the package is there.
        const there = NOT_THERE.test(String((error as Error)?.message)) ? false : await this.shell(["pm", "path", pkg], signal).then((out) => out.includes("package:"), () => false)
        if (there) last = error
      }
    }
    // Another maker's Messages may have a different package. Let the planner look for it on screen.
    throw last ?? new UnsupportedError()
  }

  /**
   * The packages on the phone whose name holds every word of `app` (letters and digits, two or more), shortest first,
   * three at most: an app's own package is usually the shortest. None for a name with no such word (测试视频).
   */
  private async packagesNamed(app: string, signal?: AbortSignal): Promise<string[]> {
    const words = app.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 2)
    if (words.length === 0) return []
    const listed = (await this.shell(["pm", "list", "packages"], signal)).split("\n").map((line) => line.trim().replace(/^package:/, ""))
    return listed.filter((pkg) => pkg && words.every((word) => pkg.toLowerCase().includes(word))).sort((a, b) => a.length - b.length).slice(0, 3)
  }

  /** The text on the screen, from the phone's accessibility tree (texts.ts). */
  async texts(signal?: AbortSignal): Promise<Token[]> {
    const path = "/sdcard/manina-ui.xml"
    const out = await this.shell([`uiautomator dump ${path} >/dev/null 2>&1; cat ${path}; rm -f ${path}`], signal, "ui_dump_failed")
    if (!out.includes("<hierarchy")) throw coded(new Error("the phone did not say what is on its screen (uiautomator dump): look at the picture instead"), "ui_dump_failed", "android.adb", { adb: "uiautomator" })
    return parseDump(out)
  }

  /**
   * Whether a PIN, pattern or password lock screen shows, which only the person gets past; a screen asleep (or
   * dozing) is woken first, and "woke" said when it is not locked. A lock screen with no secure lock is swiped away
   * (also "woke"). The keyguard shown but occluded (the camera opened from it, a call, an alarm) is not locked. Asked only where the run is stuck or checks the screen. Anything adb cannot
   * say counts as not locked.
   */
  async locked(signal?: AbortSignal): Promise<boolean | "woke"> {
    try {
      const woke = /mWakefulness=(Asleep|Dozing)/.test(await this.shell(["dumpsys", "power"], signal))
      if (woke) await this.shell(["input", "keyevent", "KEYCODE_WAKEUP"], signal)
      const out = await this.shell(["dumpsys", "window"], signal)
      // KeyguardServiceDelegate's own lines (`showing=`, `occluded=`, `secure=`), on Android 6 as on newer ones.
      const at = out.indexOf("KeyguardServiceDelegate")
      const keyguard = at < 0 ? "" : out.slice(at, at + 800)
      if (/\bshowing=true\b/.test(keyguard) && !/\boccluded=true\b/.test(keyguard)) {
        if (/\bsecure=true\b/.test(keyguard)) return true
        // A lock screen with no PIN, pattern or password is swiped away (`wm dismiss-keyguard` is Android 7 on).
        const [w, h] = await this.screen(signal)
        await this.swipe("up", w, h, signal)
        return "woke"
      }
      return woke ? "woke" : false
    } catch {
      return false
    }
  }

  /** How this phone is driven now: input allowed, stream or screenshots, its own touch screen or injected touches. */
  async report(signal?: AbortSignal): Promise<AndroidStatus> {
    const sdk = await this.sdkLevel(signal)
    const link = await this.stream()
    // Starting a stream checks input too. Report the check made after startup or reconnection.
    const help = await this.input(["keyevent", "KEYCODE_UNKNOWN"], signal).then(
      () => undefined,
      (error: unknown) => error instanceof Error && error.message.trim() ? error.message : "Could not check Android input. Run manina android status again.",
    )
    const note = link
      ? undefined
      : process.env.MANINA_ANDROID_STREAM === "0"
        ? "MANINA_ANDROID_STREAM=0 turns the stream off"
        : this.noStream
          ? "this computer has no Manina helper to decode the phone's video (a Mac release has one): each look is a screenshot, about a second or more"
          : `the video stream did not start (${this.failure}): each look is a screenshot until it is tried again in a minute`
    return { phone: "android:" + this.serial, name: this.name, sdk, input: !help, ...(help ? { help } : {}), screen: link ? "stream" : "screenshots", ...(note ? { note } : {}), touchscreen: Boolean(link) && this.touchscreen }
  }

  async close() {
    clearTimeout(this.idle)
    await this.restoring
    const link = this.link && (await this.link)
    this.link = this.view = undefined
    await link?.close()
  }
}
