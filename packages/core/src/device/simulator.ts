import type { Subprocess } from "bun"
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Direction } from "../act.ts"
import { moveSteps, pressSteps, swipeSteps, tapSteps, type Step } from "./android/touch.ts"
import { keyboardReport } from "./iphone/hid.ts"
import { hasNative, iphoneHost, nativePath } from "./iphone/host.ts"
import { IOS_WAYS } from "./iphone/ways.ts"
import { coded } from "../stats.ts"
import { UnsupportedError, type Device, type DeviceInfo } from "./types.ts"

/**
 * An iOS Simulator on this Mac, booted by the person (Xcode, or `xcrun simctl boot`). The screen is `simctl io
 * screenshot`; touches, the Home button and keys go through the helper's `sim` command (native/macos/Sim.swift),
 * which talks to the simulator as Simulator.app does: no window needs to be open. Text that is not ASCII is put on
 * the simulator's pasteboard and pasted. Apps are opened by name from what `simctl listapps` says is installed.
 */

/** HID keyboard usages (page 7) of the characters typed without and with Shift. */
const KEYS = "abcdefghijklmnopqrstuvwxyz1234567890"
const PLAIN: Record<string, number> = { "\n": 40, "\t": 43, " ": 44, "-": 45, "=": 46, "[": 47, "]": 48, "\\": 49, ";": 51, "'": 52, "`": 53, ",": 54, ".": 55, "/": 56 }
const SHIFTED: Record<string, number> = { _: 45, "+": 46, "{": 47, "}": 48, "|": 49, ":": 51, '"': 52, "~": 53, "<": 54, ">": 55, "?": 56, "!": 30, "@": 31, "#": 32, $: 33, "%": 34, "^": 35, "&": 36, "*": 37, "(": 38, ")": 39 }
const SHIFT = 225
const COMMAND = 227
const V = 25

/** The usage of a character and whether it takes Shift; undefined for one no key types. */
export function keyFor(char: string): [usage: number, shift: boolean] | undefined {
  const lower = char.toLowerCase()
  const at = KEYS.indexOf(lower)
  if (at >= 0) return [4 + at, char !== lower]
  if (char in PLAIN) return [PLAIN[char]!, false]
  if (char in SHIFTED) return [SHIFTED[char]!, true]
  return undefined
}

/** The Xcode in /Applications ("Xcode.app" first), when there is one. */
function xcodeApp(): string | undefined {
  const apps = (() => {
    try {
      return readdirSync("/Applications").filter((app) => /^Xcode.*\.app$/.test(app)).sort()
    } catch {
      return []
    }
  })()
  const app = apps.includes("Xcode.app") ? "Xcode.app" : apps[0]
  return app && `/Applications/${app}`
}

/** The Xcode in /Applications, when `xcode-select` points at the Command Line Tools (no simctl there); worked out once. */
let developerDir: string | null | undefined
/** Why the last listing of simulators failed, when it did. */
let simctlProblem: string | undefined

/** The environment for xcrun and the helper: with DEVELOPER_DIR set to the Xcode in /Applications when the Command Line Tools are selected. */
function withXcode(): Record<string, string | undefined> | undefined {
  if (developerDir === undefined) {
    const xcode = xcodeApp()
    const dir = xcode && `${xcode}/Contents/Developer`
    const selected = () => new TextDecoder().decode(Bun.spawnSync(["xcode-select", "-p"], { stderr: "ignore" }).stdout).trim()
    developerDir = !process.env.DEVELOPER_DIR && dir && existsSync(dir) && selected().includes("CommandLineTools") ? dir : null
  }
  return developerDir ? { ...process.env, DEVELOPER_DIR: developerDir } : undefined
}

async function xcrun(args: string[], input?: string): Promise<string> {
  const child = Bun.spawn(["xcrun", "simctl", ...args], { stdout: "pipe", stderr: "pipe", stdin: input === undefined ? "ignore" : "pipe", env: withXcode() })
  if (input !== undefined) {
    child.stdin!.write(input)
    child.stdin!.end()
  }
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  if (code !== 0) throw new Error(`xcrun simctl ${args[0]}: ${err.trim() || `exit ${code}`}`)
  return out
}

/** The booted iOS Simulators; none where there is no Xcode. */
export async function simulators(): Promise<DeviceInfo[]> {
  if (process.platform !== "darwin") return []
  const out = await xcrun(["list", "devices", "booted", "-j"]).catch((error: Error) => {
    const said = error.message.replace(/^xcrun simctl list: /, "")
    const fix = /licen[cs]e/i.test(said) ? "open Xcode once to accept its license"
      : xcodeApp() ? "open Xcode once to finish its setup"
      : "install Xcode, or select the one you have with `sudo xcode-select -s PATH/Xcode.app`"
    simctlProblem = `simctl did not run (${said}): ${fix}`
    return ""
  })
  if (out) simctlProblem = undefined
  if (!out) return []
  const list: DeviceInfo[] = []
  for (const [runtime, devices] of Object.entries(JSON.parse(out).devices as Record<string, { udid: string; name: string; state: string }[]>)) {
    if (!runtime.includes("iOS")) continue
    for (const d of devices) if (d.state === "Booted") list.push({ id: d.udid, platform: "simulator", name: d.name, state: "device" })
  }
  return list
}

/** Why booted simulators could not be listed, said where Xcode is installed (else most Macs would hear of it). */
export function simulatorProblem(): string | undefined {
  return xcodeApp() ? simctlProblem : undefined
}

/** A photo or a video into the Photos of the booted simulator with this UDID. */
export async function addToSimulator(udid: string, file: string): Promise<void> {
  await xcrun(["addmedia", udid, file])
}

const held = new Map<string, Simulator>()

/** The booted simulator with this UDID, or the only one. */
export async function openSimulator(udid = ""): Promise<Device> {
  const booted = await simulators()
  const ready = booted.filter((d) => !udid || d.id.toUpperCase() === udid.toUpperCase())
  if (ready.length === 0) throw new Error(simctlProblem ?? (udid ? `no booted simulator ${udid} (\`xcrun simctl list devices booted\`)` : "no booted iOS Simulator: boot one in Xcode or with `xcrun simctl boot NAME`"))
  if (ready.length > 1) throw new Error("several booted simulators: pick one with --phone simulator:UDID (see `manina devices`)")
  const { id, name = "" } = ready[0]!
  let simulator = held.get(id)
  if (!simulator) held.set(id, (simulator = new Simulator(id, name)))
  return simulator
}

/** Lets every simulator's helper go: the server is stopping. */
export async function closeSimulators(): Promise<void> {
  await Promise.all([...held.values()].map((s) => s.close()))
  held.clear()
}

class Simulator implements Device {
  readonly source = "simulator"
  readonly ways = IOS_WAYS
  readonly noKeyboard = true
  private helper?: { child: Subprocess<"pipe", "pipe", "inherit">; lines: AsyncIterator<string> }
  private queue: Promise<unknown> = Promise.resolve()
  private size?: [number, number]

  constructor(private udid: string, private model: string) {}

  get id() {
    return "simulator-" + this.udid
  }
  get name() {
    return ("iOS Simulator " + this.model).trim()
  }

  /** The helper's `sim` for this simulator, started when first wanted. */
  private async started() {
    if (this.helper && this.helper.child.exitCode === null) return this.helper
    const host = iphoneHost()
    if (!host || !hasNative(host.helper)) throw new Error("driving a simulator needs the Mac helper (./native/build.sh, or a release for macOS)")
    const child = Bun.spawn([nativePath(host.helper), "sim", this.udid], { stdin: "pipe", stdout: "pipe", stderr: "inherit", env: withXcode() })
    const lines = (async function* () {
      let rest = ""
      for await (const chunk of child.stdout) {
        rest += new TextDecoder().decode(chunk)
        const parts = rest.split("\n")
        rest = parts.pop()!
        yield* parts
      }
    })()
    const first = await lines.next()
    const ready = first.done ? undefined : (JSON.parse(first.value) as { ok: boolean; error?: string })
    if (!ready?.ok) throw new Error(`the simulator's input did not start: ${ready?.error ?? "the helper stopped"}`)
    this.helper = { child, lines }
    return this.helper
  }

  /** One command to the helper, answered in order. */
  private command(fields: Record<string, unknown>): Promise<void> {
    const next = this.queue.then(async () => {
      const { child, lines } = await this.started()
      child.stdin.write(JSON.stringify(fields) + "\n")
      child.stdin.flush()
      const line = await lines.next()
      if (line.done) throw new Error("the simulator's input helper stopped")
      const answer = JSON.parse(line.value) as { ok: boolean; error?: string }
      if (!answer.ok) throw new Error(`the simulator refused it: ${answer.error}`)
    })
    this.queue = next.catch(() => {})
    return next
  }

  async frame(signal?: AbortSignal) {
    signal?.throwIfAborted()
    const dir = mkdtempSync(join(tmpdir(), "manina-sim-"))
    try {
      const file = join(dir, "screen.jpg")
      await xcrun(["io", this.udid, "screenshot", "--type=jpeg", file])
      const picture = new Uint8Array(readFileSync(file))
      const { width, height } = await new Bun.Image(picture).metadata()
      this.size = [width, height]
      return picture
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  private async screen(signal?: AbortSignal): Promise<[number, number]> {
    if (!this.size) await this.frame(signal)
    return this.size!
  }

  /** A gesture's points, as touches at 0..1 of the screen. */
  private async gesture(steps: Step[], signal?: AbortSignal) {
    const [w, h] = await this.screen(signal)
    for (const step of steps) {
      if (step.wait > 0) await Bun.sleep(step.wait)
      await this.command({ op: "touch", x: Math.max(0, Math.min(1, step.x / w)), y: Math.max(0, Math.min(1, step.y / h)), down: step.down, edge: 0 })
    }
  }

  tap(x: number, y: number, signal?: AbortSignal) {
    return this.gesture(tapSteps(x, y), signal)
  }
  press(x: number, y: number, ms: number, signal?: AbortSignal) {
    return this.gesture(pressSteps(x, y, ms), signal)
  }
  drag(x: number, y: number, toX: number, toY: number, hold: number, signal?: AbortSignal) {
    return this.gesture(moveSteps(x, y, toX, toY, 400, hold), signal)
  }
  swipe(direction: Direction, w: number, h: number, signal?: AbortSignal) {
    return this.gesture(swipeSteps(direction, w, h), signal)
  }
  async doubleTap(x: number, y: number, signal?: AbortSignal) {
    await this.gesture(tapSteps(x, y), signal)
    await Bun.sleep(60)
    await this.gesture(tapSteps(x, y), signal)
  }
  /** A finger from the first place of `path` to its last in `duration` ms, after `hold` ms there. */
  stroke(path: readonly (readonly [number, number])[], hold: number, duration: number, signal?: AbortSignal) {
    const [from, to] = [path[0], path.at(-1)]
    if (!from || !to || path.length < 2) throw new UnsupportedError()
    return this.gesture(moveSteps(from[0], from[1], to[0], to[1], duration, hold), signal)
  }

  /** Keys pressed together on the simulator's keyboard ("cmd+space"): its modifiers down, the keys, all let go. */
  async chord(combo: string) {
    let report: Uint8Array
    try {
      report = keyboardReport(combo)
    } catch {
      throw new UnsupportedError()
    }
    const modifiers = [0, 1, 2, 3].filter((bit) => report[0]! & (1 << bit)).map((bit) => 224 + bit)
    const keys = [...report.slice(2)].filter(Boolean)
    for (const usage of [...modifiers, ...keys]) await this.command({ op: "key", usage, down: true })
    for (const usage of [...keys, ...[...modifiers].reverse()]) await this.command({ op: "key", usage, down: false })
  }

  /** iOS has no Back key: the swipe from the left edge that goes back in most apps. It moves at an even speed to
   * near the right edge, so it is still moving when it lifts: an eased swipe that slows to a stop is put back. */
  async back(signal?: AbortSignal) {
    const [w, h] = await this.screen(signal)
    const steps: Step[] = [{ wait: 0, x: w * 0.005, y: h * 0.6, down: true, pressure: 0.4 }]
    for (let i = 1; i <= 20; i++) steps.push({ wait: 16, x: w * (0.005 + 0.9 * (i / 20)), y: h * 0.6, down: true, pressure: 0.4 })
    steps.push({ wait: 8, x: w * 0.905, y: h * 0.6, down: false, pressure: 0 })
    await this.gesture(steps, signal)
  }

  async home() {
    await this.command({ op: "button", name: "home", down: true })
    await this.command({ op: "button", name: "home", down: false })
  }

  private async key(usage: number, shift = false, command = false) {
    if (command) await this.command({ op: "key", usage: COMMAND, down: true })
    if (shift) await this.command({ op: "key", usage: SHIFT, down: true })
    await this.command({ op: "key", usage, down: true })
    await this.command({ op: "key", usage, down: false })
    if (shift) await this.command({ op: "key", usage: SHIFT, down: false })
    if (command) await this.command({ op: "key", usage: COMMAND, down: false })
  }

  /** Return (a field's own key: search, go, send) or delete, on the simulator's keyboard. */
  pressKey(key: "enter" | "backspace") {
    return this.key(key === "enter" ? 40 : 42)
  }

  /**
   * Text with no lowercase letter (digits, a code) is typed on the keyboard; other text is put on the simulator's
   * pasteboard and pasted (Command-V), as it is: typed, the simulator's hardware keyboard capitalizes and corrects it
   * (on our test simulator, "tomsmith" typed into a login form came out "Tomsmith", and the sign-in failed).
   */
  async type(text: string, signal?: AbortSignal) {
    const keys = [...text].map(keyFor)
    if (keys.every(Boolean) && !/[a-z]/.test(text)) {
      for (const [usage, shift] of keys as [number, boolean][]) {
        signal?.throwIfAborted()
        await this.key(usage, shift)
      }
      return
    }
    await xcrun(["pbcopy", this.udid], text)
    await this.key(V, false, true)
  }

  /** An installed app whose name is `app`, or begins with it, is launched by its bundle id. */
  async open(app: string) {
    const plist = await xcrun(["listapps", this.udid])
    const convert = Bun.spawn(["plutil", "-convert", "json", "-o", "-", "-"], { stdin: "pipe", stdout: "pipe" })
    convert.stdin.write(plist)
    convert.stdin.end()
    const apps = JSON.parse(await new Response(convert.stdout).text()) as Record<string, { CFBundleDisplayName?: string; CFBundleName?: string }>
    const wanted = app.trim().toLowerCase()
    const names = Object.entries(apps).map(([id, info]) => [id, (info.CFBundleDisplayName ?? info.CFBundleName ?? "").toLowerCase()] as const)
    const found = names.find(([, name]) => name === wanted) ?? names.find(([, name]) => name.startsWith(wanted))
    if (!found) throw coded(new Error(`${app.trim()} is not on the phone`), "app_not_found", "run.phone")
    await xcrun(["launch", this.udid, found[0]])
  }

  async close() {
    this.helper?.child.stdin.end()
    this.helper = undefined
  }
}
