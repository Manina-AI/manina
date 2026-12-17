// What Skydive says to do, as it says it for a computer (move, click, drag, press, hotkey, scroll), turned into
// what is done on a phone. Nothing here touches a phone.

import type { SkydiveDrawing } from "@manina/contracts"

/** The session cannot go on, with why, in words for the person. */
export class Halt extends Error {}

/** One thing done on the phone, with places in the pixels of the phone's own frame. */
export type Action =
  | { op: "tap" | "double" | "pointer"; x: number; y: number }
  | { op: "hold"; x: number; y: number; ms: number }
  | { op: "drag" | "swipe"; path: [number, number][]; hold: number; duration: number }
  | { op: "home" | "apps" | "back" | "spotlight" }
  | { op: "key"; key: string }
  | { op: "type"; text: string }
  | { op: "combo"; keys: string[]; ms: number }
  /** Nothing is done for this long. */
  | { op: "pause"; ms: number }
  /** Skydive ended the task. */
  | { op: "end" }
  /** A mark drawn over the screen for the person to see, on a page that shows it; none when it could not be read. */
  | { op: "overlay"; drawing?: SkydiveDrawing }
  /** Something of the computer's own (a window, a confirmation), by its name. */
  | { op: "system"; name: string }

type Size = readonly [width: number, height: number]
type Point = [x: number, y: number]
/** A command as it comes: `type` is "computer." and what to do, the rest depends on it. */
export type Command = Record<string, unknown>

export const KEYS = new Set(["enter", "esc", "tab", "space", "backspace", "up", "down", "left", "right"])
const NAVIGATION: Record<string, string> = { home: "Home", back: "Back", spotlight: "Spotlight", apps: "App Switcher" }
const DIRECTIONS: Record<string, Point> = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }
const DRAW = new Set(["box", "rect", "line", "circle", "arc", "fill", "polyline", "canvas", "angle", "platter", "label", "clear", "clear_annotations", "canvas_list", "ink", "drawing", "annotation", "draw"])
const SYSTEM = new Set(["finish", "stop", "hangup", "inspect", "confirm", "cancel_confirmation", "activate", "dismiss"])
const CHORDS: Record<string, string> = {
  copy: "cmd+c", paste: "cmd+v", cut: "cmd+x", undo: "cmd+z", redo: "cmd+shift+z", select_all: "cmd+a", find: "cmd+f", search: "cmd+space", close: "esc",
  switch_app: "cmd+tab", app_switcher: "cmd+tab", show_home: "cmd+h", back: "cmd+[", spotlight: "cmd+space", home: "cmd+h",
}
const KEY_NAMES: Record<string, string> = { command: "cmd", control: "ctrl", option: "alt", escape: "esc", return: "enter", " ": "space" }

export function valid(test: unknown, why = "Unsupported action. No input sent."): asserts test {
  if (!test) throw new Halt(why)
}

function number(x: unknown, low: number, high: number): number {
  valid(typeof x === "number" && Number.isFinite(x) && low <= x && x <= high)
  return x
}

/** A mark Skydive draws, as it says it on the video, on the phone's frame. */
function drawing(c: Command, shape: string, size: Size, original: Size): SkydiveDrawing {
  const [sx, sy] = [original[0] / size[0], original[1] / size[1]]
  const val = (n: unknown) => number(n && typeof n === "object" ? ((n as { absolute?: unknown }).absolute ?? 0) : (n ?? 0), -20000, 20000)
  const pos = (d: unknown): Point => {
    if (Array.isArray(d) && d.length === 2) return [val(d[0]), val(d[1])]
    if (!d || typeof d !== "object") return [0, 0]
    const o = d as Command
    return [val(o.x ?? 0), val(o.y ?? 0)]
  }
  const points = c.points || c.path || []
  valid(Array.isArray(points))
  const rect = c.rect && typeof c.rect === "object" ? (c.rect as Command) : c
  const [x, y] = pos(c.origin || c.from || c.center || rect)
  const wh = c.size && typeof c.size === "object" ? (c.size as Command) : rect
  let [w, h] = [val(wh.width ?? 0), val(wh.height ?? 0)]
  if (c.to != null) {
    const [toX, toY] = pos(c.to)
    ;[w, h] = [toX - x, toY - y]
  }
  const [X, Y] = [(n: number) => Math.round(n * sx), (n: number) => Math.round(n * sy)]
  return {
    shape,
    x: X(x),
    y: Y(y),
    width: X(w),
    height: Y(h),
    radius: X(val(c.radius ?? 0)),
    start: val(c.start_degrees ?? 0),
    end: val(c.end_degrees ?? 360),
    points: points.slice(0, 256).map((p: unknown) => {
      const [px, py] = pos(p)
      return [X(px), Y(py)] as [number, number]
    }),
    text: String(c.text || c.title || "").slice(0, 140),
  }
}

/** A place a command names outright, on the video. */
function xy(c: Command, size: Size): Point {
  const axis = (key: "x" | "y", n: number) => {
    let z = c[key]
    if (z && typeof z === "object") z = (z as { absolute?: unknown }).absolute
    valid(Number.isInteger(z), "Expected absolute coordinates.")
    return Math.max(1, Math.min(n - 2, number(z, 0, n - 1)))
  }
  return [axis("x", size[0]), axis("y", size[1])]
}

/** Text to put in: one line of up to 256 characters that can be seen. */
export function textAction(value: unknown): Action {
  valid(typeof value === "string" && [...value].length >= 1 && [...value].length <= 256 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(value), "Use a single line of up to 256 characters.")
  return { op: "type", text: value }
}

/**
 * A swipe of the finger by (dx, dy) of a wheel, on a screen of `size`: the content follows the finger, so a wheel
 * turned down (dy under 0) moves the finger up. From `anchor` when the pointer was just put somewhere.
 */
export function swipe(dx: number, dy: number, size: Size, anchor?: Point): Action & { op: "swipe" } {
  const [w, h] = size
  if (Math.abs(dx) > Math.abs(dy)) dy = 0
  else dx = 0
  valid(dx || dy)
  const axis = dx ? 0 : 1
  const signed = dx || dy
  const delta = Math.sign(signed) * Math.min(0.53, Math.max(0.18, Math.abs(signed) / size[axis]!))
  const p: Point = anchor ? [Math.max(0.19, Math.min(0.81, anchor[0] / w)), Math.max(0.19, Math.min(0.81, anchor[1] / h))] : [0.5, 0.5]
  p[axis] = Math.max(0.14 - Math.min(0, delta), Math.min(0.86 - Math.max(0, delta), anchor ? p[axis]! : 0.5 - delta / 2))
  const end: Point = [...p]
  end[axis]! += delta
  return { op: "swipe", path: [p, end].map(([x, y]) => [Math.round(x * w), Math.round(y * h)] as Point), hold: 22, duration: Math.round(105 + Math.abs(delta) * 130) }
}

/** A swipe up from the bar at the bottom is the Home gesture, which the pointer does not make reliably: Home is pressed. */
export function phoneGesture(action: Action, size: Size): Action {
  if (action.op !== "drag" && action.op !== "swipe") return action
  const [[x, y], [endX, endY]] = [action.path[0]!, action.path.at(-1)!]
  const [w, h] = size
  if (y >= h * 0.95 && w * 0.25 < x && x < w * 0.75 && y - endY > h * 0.1 && Math.abs(x - endX) < w * 0.18) return { op: "home" }
  return action
}

/** A swipe one way across the screen. */
function swipeTo(direction: unknown, size: Size): Action {
  valid(typeof direction === "string" && direction in DIRECTIONS)
  const [dx, dy] = DIRECTIONS[direction]!
  return swipe(dx * size[0] * 0.47, dy * size[1] * 0.42, size)
}

/** Keys pressed together: the ones iOS has its own gesture for become that. */
export function combo(given: unknown[], ms = 40): Action {
  valid(given.every((k) => typeof k === "string"))
  const keys = (given as string[]).map((k) => KEY_NAMES[k] ?? k)
  valid(keys.length >= 1 && keys.length <= 5 && keys.slice(0, -1).every((k) => ["cmd", "ctrl", "shift", "alt"].includes(k)))
  const key = keys.at(-1)!
  valid(KEYS.has(key) || /^[a-z0-9.,;='[\]/-]$/.test(key))
  const joined = keys.join("+")
  if (joined === "cmd+[" || joined === "cmd+left") return { op: "back" }
  if (joined === "cmd+h") return { op: "home" }
  if (joined === "cmd+space") return { op: "spotlight" }
  if (joined === "cmd+tab") return { op: "apps" }
  return { op: "combo", keys, ms: Math.round(number(ms, 30, 3000)) }
}

/** What an action is, in a few words for the person. */
export function label(a: Action): string {
  if (a.op in NAVIGATION) return NAVIGATION[a.op]!
  if (a.op === "tap") return `Tap (${a.x}, ${a.y})`
  if (a.op === "hold") return `Hold ${a.ms} ms at (${a.x}, ${a.y})`
  if (a.op === "drag" || a.op === "swipe") {
    const [p, q] = [a.path[0]!, a.path.at(-1)!]
    return `${a.op === "drag" ? "Drag" : "Swipe"} (${p[0]}, ${p[1]}) → (${q[0]}, ${q[1]})`
  }
  if (a.op === "double") return `Double tap (${a.x}, ${a.y})`
  if (a.op === "pointer") return "Move pointer"
  if (a.op === "combo") return "Press " + a.keys.join(" + ")
  if (a.op === "key") return "Press " + a.key[0]!.toUpperCase() + a.key.slice(1)
  if (a.op === "type") return `Type “${a.text}”`
  throw new Halt("Unsupported operation.")
}

/**
 * The commands of one gesture, taken one at a time: a click is a move and then a click, a drag a press, moves and a
 * release, a key combination holds, a press and a release. `decode` gives the action once it is whole.
 */
export class Decoder {
  /** Where the pointer was last put (on the video), and the time of the frame that was on. */
  last?: [Point, number]
  drag?: { path: Point[]; hold: number; extra: number }
  private cmd?: { keys: string[]; ms: number; pressed: boolean }
  /** Where this command moved the pointer to, on the video. */
  moved?: Point
  cursor?: Point

  /**
   * `ntp`: the time of the frame the command was made on, in NTP's ms. `size`: the video's size, which the command's
   * places are on; `original`: the phone's frame, which the action's are on. `monotonic`: this program's clock, in
   * seconds, which a wait is told against.
   */
  decode(c: Command, ntp: number, size: Size, original: Size, monotonic = () => performance.now() / 1000): Action | undefined {
    const full = c.type
    this.moved = undefined
    valid(Number.isInteger(ntp), "Missing frame time.")
    valid(typeof full === "string" && full.startsWith("computer."))
    const k = full.slice(9)
    const scale = (p: Point): Point => [0, 1].map((i) => Math.max(1, Math.min(original[i]! - 2, Math.round((p[i]! * original[i]!) / size[i]!)))) as Point
    const pos = () => {
      valid(this.last && Math.abs(ntp - this.last[1]) <= 3200, "No recent target.")
      return scale(this.last[0])
    }

    const kind = k.split(".").at(-1)!
    if (["finish", "stop", "hangup"].includes(kind)) return { op: "end" }
    if (DRAW.has(kind) || ["drawing.", "annotation.", "canvas.", "draw."].some((prefix) => k.startsWith(prefix))) {
      // A mark that cannot be read is only not shown: nothing is done on the phone for it either way.
      try {
        return { op: "overlay", drawing: drawing(c, kind, size, original) }
      } catch {
        return { op: "overlay" }
      }
    }
    if (SYSTEM.has(kind)) {
      if (kind === "dismiss") return { op: "key", key: "esc" }
      // A window of the computer's names no app on a phone: the app cards are shown, and the next frame says which.
      if (kind === "activate") return { op: "apps" }
      return { op: "system", name: kind }
    }
    if (this.cmd) {
      if ((k === "press" || k === "hold") && !this.cmd.pressed) {
        const key = c.character || c.key
        valid(typeof key === "string")
        this.cmd.keys.push(key)
        this.cmd.pressed = k === "press"
        return
      }
      if (k === "sleep") {
        this.cmd.ms += number(c.ms ?? 0, 0, 3000)
        return
      }
      valid(k === "release", "Incomplete key combination.")
      const q = this.cmd
      this.cmd = undefined
      return combo(q.keys, Math.max(40, q.ms))
    }
    if (k === "move") {
      const coord: Command = {}
      for (const [i, name] of (["x", "y"] as const).entries()) {
        let comp = c[name]
        if (comp && typeof comp === "object" && "relative" in comp) {
          valid(this.cursor, "Missing pointer position.")
          comp = { absolute: Math.round(this.cursor[i]! + number((comp as { relative: unknown }).relative, -size[i]!, size[i]!)) }
        }
        coord[name] = comp
      }
      const p = xy(coord, size)
      this.cursor = p
      this.last = [p, ntp]
      this.moved = p
      if (this.drag) {
        const path = this.drag.path
        const at = scale(p)
        if (path.at(-1)![0] !== at[0] || path.at(-1)![1] !== at[1]) {
          valid(path.length < 120, "Path too long.")
          path.push(at)
        }
      }
      return
    }
    if (k === "wait" || k === "sleep") {
      if (this.drag) {
        const ms = Math.round(number(c.ms ?? 0, 0, 3000))
        if (this.drag.path.length === 1) this.drag.hold += ms
        else this.drag.extra += ms
      } else if (k === "sleep") return { op: "pause", ms: number(c.ms ?? 0, 0, 10_000) }
      else return { op: "pause", ms: Math.round(1000 * Math.max(0, Math.min(8, number(c.timestamp ?? 0, 0, 1e12) - monotonic()))) }
      return
    }
    if (this.drag) {
      valid(k === "release", "Incomplete drag.")
      const d = this.drag
      this.drag = undefined
      this.last = undefined
      const path = d.path
      const ms = d.hold
      valid(ms <= 3000)
      const [first] = path as [Point, ...Point[]]
      if (Math.max(...path.map((p) => Math.hypot(p[0] - first[0], p[1] - first[1]))) < 12) {
        valid(ms >= 300, "Unclear press duration.")
        return { op: "hold", x: first[0], y: first[1], ms }
      }
      let length = 0
      for (let i = 1; i < path.length; i++) length += Math.hypot(path[i]![0] - path[i - 1]![0], path[i]![1] - path[i - 1]![1])
      return { op: "drag", path, hold: Math.min(ms, 2000), duration: Math.min(3600, Math.max(125, Math.round(length * 0.65) + d.extra)) }
    }
    if (k === "drag" && c.button === "left") {
      this.drag = { path: [pos()], hold: 0, extra: 0 }
      return
    }
    if (["click", "double_click", "tap", "double_tap", "long_press"].includes(k)) {
      const button = c.button ?? "left"
      valid(button === "left" || button === "right")
      if ("x" in c || "y" in c) {
        this.cursor = xy(c, size)
        this.last = [this.cursor, ntp]
      }
      const [x, y] = pos()
      if (k === "long_press") return { op: "hold", x, y, ms: Math.round(number(c.ms ?? 680, 300, 3000)) }
      if (button === "right") return { op: "hold", x, y, ms: 680 }
      return { op: k === "double_click" || k === "double_tap" || c.count === 2 ? "double" : "tap", x, y }
    }
    if (k === "swipe") {
      if ("from" in c && "to" in c) {
        valid([c.from, c.to].every((t) => t && typeof t === "object"))
        return { op: "swipe", path: [scale(xy(c.from as Command, size)), scale(xy(c.to as Command, size))], hold: 22, duration: Math.round(number(c.ms ?? 200, 65, 3600)) }
      }
      return swipeTo(c.direction, original)
    }
    if (k === "scroll") {
      const [dx, dy] = [number(c.dx ?? 0, -10_000, 10_000), number(c.dy ?? 0, -10_000, 10_000)]
      const anchor = this.last && Math.abs(ntp - this.last[1]) < 3200 ? this.last[0] : undefined
      this.last = undefined
      const a = swipe(dx, dy, size, anchor)
      return { ...a, path: a.path.map(scale) }
    }
    this.last = undefined
    if (k === "text" || k === "type") return textAction(c.text)
    if (k === "press") {
      if (c.character !== undefined && c.character !== null) return textAction(c.character)
      const key = c.key === "escape" ? "esc" : c.key
      if (typeof key === "string" && KEYS.has(key)) return { op: "key", key }
      if (typeof key === "string" && [...key].length === 1) return textAction(key)
      if (key === "home" || key === "back") return { op: key }
    }
    if (k === "hotkey" && Array.isArray(c.keys)) return combo(c.keys)
    if (k in CHORDS || k === "hotkey") {
      const name = k === "hotkey" ? c.name : k
      valid(typeof name === "string")
      return combo((CHORDS[name] ?? name).split("+"))
    }
    if (k === "hold") {
      const key = c.key || c.character
      valid(typeof key === "string")
      this.cmd = { keys: [key], ms: 0, pressed: false }
      return
    }
    if (k === "release") return { op: "pause", ms: 0 }
    if (k in NAVIGATION) return { op: k as "home" | "apps" | "back" | "spotlight" }
    throw new Halt("Unsupported input. Control paused.")
  }
}
