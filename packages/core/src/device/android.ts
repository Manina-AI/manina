import type { Direction } from "../act.ts"
import { appPackages } from "../apps.ts"
import { swipePath, UnsupportedError, type Device, type DeviceInfo } from "./types.ts"

/** ADBKeyBoard (open source, github.com/senzhk/ADBKeyBoard) types any text sent by broadcast; `input text` is ASCII only. */
const ADB_KEYBOARD = "com.android.adbkeyboard/.AdbIME"
const PNG = Buffer.from("\x89PNG\r\n\x1a\n", "latin1")

/** Runs adb with these arguments and returns its output; throws with what adb said when it fails. */
export type Adb = (args: string[], signal?: AbortSignal) => Promise<Uint8Array>

export const adb: Adb = async (args, signal) => {
  let child
  try {
    child = Bun.spawn(["adb", ...args], { stdout: "pipe", stderr: "pipe", signal })
  } catch {
    throw new Error("adb not found: install Android platform-tools and put adb on the PATH (developer.android.com/tools/adb)")
  }
  const [out, err, code] = await Promise.all([new Response(child.stdout).bytes(), new Response(child.stderr).text(), child.exited])
  if (code !== 0) throw new Error(`adb ${args.join(" ")}: exit ${code} ${err.trim()}`)
  return out
}

/** Android phones adb sees, ready or not. */
export async function androidDevices(run: Adb = adb, signal?: AbortSignal): Promise<DeviceInfo[]> {
  const out = new TextDecoder().decode(await run(["devices", "-l"], signal))
  const list: DeviceInfo[] = []
  for (const line of out.split("\n")) {
    const m = /^(\S+)\s+(device|unauthorized|offline|no permissions)\b(.*)$/.exec(line.trim())
    if (!m) continue
    const model = /model:(\S+)/.exec(m[3]!)?.[1]?.replaceAll("_", " ")
    list.push({ id: m[1]!, platform: "android", name: model, state: m[2] })
  }
  return list
}

/** The Android phone with this serial, or the only one plugged in. */
export async function openAndroid(serial = "", run: Adb = adb, signal?: AbortSignal): Promise<Device> {
  const phones = await androidDevices(run, signal)
  if (phones.some((p) => p.id === serial && p.state === "unauthorized")) {
    throw new Error("this computer isn't allowed yet: unlock the phone and tap Allow on the USB debugging prompt")
  }
  const ready = phones.filter((p) => p.state === "device" && (!serial || p.id === serial))
  if (ready.length === 0 && serial) throw new Error(`no Android phone ${serial}`)
  if (ready.length === 0) throw new Error("no Android phone: plug it in with USB debugging on (Settings > Developer options)")
  if (ready.length > 1) throw new Error("several Android phones: pick one with --phone android:SERIAL (see `manina devices`)")
  return new Android(ready[0]!.id, ready[0]!.name ?? "", run)
}

class Android implements Device {
  readonly source = "adb"
  constructor(private serial: string, private model: string, private run: Adb) {}

  get id() {
    return "android-" + this.serial
  }
  get name() {
    return ("Android " + this.model).trim()
  }

  private adb(args: string[], signal?: AbortSignal) {
    return this.run(["-s", this.serial, ...args], signal)
  }
  private async shell(args: string[], signal?: AbortSignal) {
    await this.adb(["shell", ...args], signal)
  }

  async frame(signal?: AbortSignal) {
    const out = Buffer.from(await this.adb(["exec-out", "screencap", "-p"], signal))
    // Some phones print linker warnings before the image.
    const at = out.indexOf(PNG)
    if (at < 0) throw new Error("screencap did not return a PNG (is the screen secure, or the phone locked?)")
    return out.subarray(at)
  }

  tap(x: number, y: number, signal?: AbortSignal) {
    return this.shell(["input", "tap", String(x), String(y)], signal)
  }

  /** A swipe that goes nowhere is a press held for as long as the swipe takes. */
  press(x: number, y: number, ms: number, signal?: AbortSignal) {
    return this.shell(["input", "swipe", String(x), String(y), String(x), String(y), String(ms)], signal)
  }

  /** A slow swipe: the press is held for `hold` before it moves, and the move takes most of a second. */
  drag(x: number, y: number, toX: number, toY: number, hold: number, signal?: AbortSignal) {
    return this.shell(["input", "swipe", String(x), String(y), String(toX), String(toY), String(hold + 600)], signal)
  }

  swipe(direction: Direction, w: number, h: number, signal?: AbortSignal) {
    return this.shell(["input", "swipe", ...swipePath(direction, w, h).map(String), "320"], signal)
  }

  back(signal?: AbortSignal) {
    return this.shell(["input", "keyevent", "KEYCODE_BACK"], signal)
  }
  home(signal?: AbortSignal) {
    return this.shell(["input", "keyevent", "KEYCODE_HOME"], signal)
  }

  async type(text: string, signal?: AbortSignal) {
    if (!text) return
    if (/^[\x20-\x7e]+$/.test(text)) {
      const escaped = text.replace(/[\\'"`$&|;<>()*?!#~{}[\]^]/g, (c) => "\\" + c).replaceAll(" ", "%s")
      return this.shell(["input", "text", escaped], signal)
    }
    // Chinese, emoji: through ADBKeyBoard, then back to the keyboard the person had.
    const text_ = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
    const list = await this.adb(["shell", "ime", "list", "-s"], signal).then(text_, () => "")
    if (!list.includes(ADB_KEYBOARD)) throw new Error("typing non-ASCII text needs ADBKeyBoard on the phone (github.com/senzhk/ADBKeyBoard)")
    const before = (await this.adb(["shell", "settings", "get", "secure", "default_input_method"], signal).then(text_, () => "")).trim()
    await this.shell(["ime", "set", ADB_KEYBOARD], signal)
    await Bun.sleep(300)
    try {
      await this.shell(["am", "broadcast", "-a", "ADB_INPUT_B64", "--es", "msg", Buffer.from(text).toString("base64")], signal)
    } finally {
      if (before && before !== ADB_KEYBOARD && before !== "null") {
        await Bun.sleep(300)
        await this.shell(["ime", "set", before]).catch(() => {})
      }
    }
  }

  async open(app: string, signal?: AbortSignal) {
    const packages = appPackages(app)
    if (packages.length === 0) throw new UnsupportedError()
    let last: unknown
    for (const pkg of packages) {
      try {
        return await this.shell(["monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1"], signal)
      } catch (error) {
        last = error
      }
    }
    throw last
  }
}
