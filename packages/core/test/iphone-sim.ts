import type { Gray } from "../src/pixels.ts"
import { coded } from "../src/stats.ts"
import { png } from "./png.ts"

/** A screen of one gray, 480 x 1040 unless said, with discs drawn on it: [x, y, diameter] in pixels. */
export function screen(discs: [number, number, number][] = [], level = 40, [width, height] = [480, 1040]): Gray {
  const data = new Uint8Array(width * height).fill(level)
  for (const [cx, cy, across] of discs) {
    for (let y = Math.floor(cy - across / 2); y <= cy + across / 2; y++) {
      for (let x = Math.floor(cx - across / 2); x <= cx + across / 2; x++) {
        if (x >= 0 && y >= 0 && x < width && y < height && Math.hypot(x - cx, y - cy) <= across / 2) data[y * width + x] = 200
      }
    }
  }
  return { width, height, data }
}

export type Turn = "topLeft" | "topRight" | "upright" | "upsideDown"
type Way = "upright" | "sideways"

/**
 * An iPhone class's own code with no phone behind it: any `IPhone` (this checkout's, or main's for comparing). Its
 * pointer moves in the phone's own upright frame (in thousandths of it, from where `home` leaves it), and the
 * picture, 1040 x 480 sideways, shows that frame with its top at the picture's left or right (480 x 1040 upright).
 * A first move after `home` lands 4% long, as pointer acceleration does, unless `exact` (and `home` leaves it at the
 * very top, where moves are measured from). `stuck`: no move after that one gets through. `sim.deaf`: nothing gets
 * through (another device listens). The pointer stays in the screen as it was when it connected (`sim.connected`,
 * at first the way it starts): the other way, it goes no further down its own frame than 461 thousandths, the
 * picture's height for its width. Starting the Bluetooth helper again (`makeRadio`) connects it the way the screen
 * is then, after `sim.beforeConnect` (`sim.relinks` counts them). `upright`: a flick turns the screen upright;
 * `goesHome`: one up from the bottom of the picture does (the app is left).
 * The pointer is a disc `across` pixels wide (21). `sim.hidden`: the pointer never shows; `visible`: whether it shows at a place on the picture, in pixels, at the
 * nth look, at `clock.now` ms. `spots`: more discs on the nth look ([x, y, diameter] in pixels); `paint` may change
 * any look's pixels after. `fade`: each look
 * 18 levels brighter. `lag`: "home", the first look after `home` shows the picture from before it; "all", every
 * look shows it from before the last command. Pictures come from a video helper (`video.frame`) as on the phone:
 * `sim.firstFrameAt`: before that (`clock.now`) it has none yet; `sim.helperGone`: it stopped; `sim.silent`: it
 * never answers; `sim.delayNext`: its next answer comes that many real ms late. `sideSize`: the sideways picture's
 * size (1040 x 480), upright its other way round. What reaches the phone is kept by effect: `typed` (keys, by the
 * device that took them, `sim.receiver`: one that is not "aa:bb:cc:dd" gets the pointer too, so the picture does
 * not move: deaf), `clicks`, `presses`, `drags` (where the button went down and came up) and `flicks`. `onInput`
 * sees each line first and `onLook` each look after it is taken; both may turn the phone (`sim.turn`, `sim.size`).
 * Moves go by MANINA_POINTER when it is set. `upsideDown` is upright turned over (the picture the same size): the
 * pointer's moves go the other way on it.
 *
 * The keyboard is up, English at first (`keyboard`): ctrl+space goes to pinyin and back, keys typed on pinyin compose
 * until Return takes the first candidate, and `read` (the text on the screen, `onRead` told first) shows its keys,
 * the field and the candidate bar. What the device that is not "aa:bb:cc:dd" was sent besides keys is in `elsewhere`.
 */
export async function simulate<P extends object>(
  IPhone: { prototype: P },
  start: Turn,
  {
    stuck = false,
    deaf = false,
    upright = false,
    goesHome = false,
    hidden = false,
    exact = false,
    fade = false,
    lag = undefined as "home" | "all" | undefined,
    clock = { now: 0 },
    across: disc = 21,
    sideSize = [1040, 480] as [number, number],
    visible = (_x: number, _y: number, _look: number, _now: number): boolean => true,
    spots = (_look: number): [number, number, number][] => [],
    paint = (_picture: Gray, _look: number): void => {},
    onInput = (_line: string): void => {},
    onLook = (_look: number): void => {},
    onRead = (): void => {},
  } = {},
) {
  const phone = Object.create(IPhone.prototype) as P & Record<string, unknown>
  const custom = (process.env.MANINA_POINTER ?? "").split(/\s+/).filter(Boolean).map(Number)
  const [x0, across, down] = custom.length === 3 ? custom : [-71, 543, 1177]
  const home = (): [number, number] => [(-x0! * 1000) / across!, exact ? 0 : 20]
  const way = (size: [number, number]): Way => (size[0] > size[1] ? "sideways" : "upright")
  const sim = {
    turn: start,
    size: (start === "upright" ? [sideSize[1], sideSize[0]] : [...sideSize]) as [number, number],
    lag,
    connected: (start === "upright" ? "upright" : "sideways") as Way,
    relinks: 0,
    beforeConnect: undefined as (() => void) | undefined,
    accepting: false,
    deaf,
    hidden,
    firstFrameAt: 0,
    helperGone: false,
    silent: false,
    delayNext: 0,
    receiver: "aa:bb:cc:dd",
  }
  let at = home()
  let moves = 0
  let looks = 0
  type State = { at: [number, number]; turn: Turn; size: [number, number] }
  const now = (): State => ({ at: [...at], turn: sim.turn, size: [...sim.size] })
  const shownOf = ({ at: [ax, ay], turn, size }: State): [number, number] => {
    const [x, y] = turn === "topLeft" ? [ay, 1000 - ax] : turn === "topRight" ? [1000 - ay, ax] : turn === "upsideDown" ? [1000 - ax, 1000 - ay] : [ax, ay]
    return [(x * size[0]) / 1000, (y * size[1]) / 1000]
  }
  const shown = () => shownOf(now())
  let late: State | undefined
  const sent: string[] = []
  const clicks: [number, number][] = []
  const presses: [number, number][] = []
  /** How long each press was held, in ms (`press_for`), in order. */
  const pressed: number[] = []
  const flicks: { from: [number, number]; to: [number, number] }[] = []
  const drags: { from: [number, number]; to: [number, number] }[] = []
  const typed: Record<string, string> = {}
  let held: [number, number] | undefined
  const denied: string[] = []
  const saved: unknown[] = []
  const elsewhere: string[] = []
  const keyboard = { now: "english" as "english" | "pinyin", composing: "", field: "" }
  const CANDIDATES: Record<string, string[]> = { nihao: ["你好", "你", "尼"] }
  const box = (text: string, left: number, top: number, across = 0.06) => ({ text, left, top, right: left + across, bottom: top + 0.03 })
  /** The text on the screen as OCR gives it: the keyboard's keys, its language, the field and the candidate bar. */
  const tokens = () => [
    ...[..."qwertyuiop"].map((key, i) => box(key, 0.05 + i * 0.09, 0.75)),
    ...[..."asdfghjkl"].map((key, i) => box(key, 0.09 + i * 0.09, 0.82)),
    keyboard.now === "pinyin" ? box("拼音", 0.45, 0.95, 0.1) : box("space", 0.4, 0.95, 0.2),
    ...(keyboard.field + keyboard.composing ? [box(keyboard.field + keyboard.composing, 0.05, 0.3, 0.8)] : []),
    ...(keyboard.now === "pinyin" && keyboard.composing ? (CANDIDATES[keyboard.composing] ?? []).map((text, i) => box(text, 0.02 + i * 0.15, 0.7, 0.1)) : []),
  ]
  const go = (dx: number, dy: number) => {
    const long = moves++ === 0 && !exact ? 1.04 : 1
    if (stuck && long === 1 && moves > 1) return
    const reach = way(sim.size) === sim.connected ? 1000 : (1000 * Math.min(...sim.size)) / Math.max(...sim.size)
    at = [Math.max(0, Math.min(1000, at[0] + (dx * long * 1000) / across!)), Math.max(0, Math.min(reach, at[1] + (dy * long * 1000) / down!))]
  }
  const pictures = new Map<string, Uint8Array>()
  const picture = () => pictures.get(`${sim.size}`) ?? (pictures.set(`${sim.size}`, png(...sim.size)), pictures.get(`${sim.size}`)!)
  const radioNow = () => ({
    status: { phone: "aa:bb:cc:dd" as string | undefined, ready: true, connects: 1 },
    deny: (device: string) => denied.push(device),
    stop: async () => {},
    accept: (on: boolean) => void (sim.accepting = on),
  })
  const radio = radioNow()
  Object.assign(phone, {
    aim: { corrections: 0, notFound: 0, gaveUp: 0 },
    session: 1,
    tries: 0,
    mirroring: true,
    hops: new Map(),
    saved: { identity: "test", owner: "aa:bb:cc:dd" },
    save: (change: unknown) => void saved.push(change),
    read: async () => (onRead(), tokens()),
    radio,
    link: { radio, connects: 1, before: sim.connected, way: sim.connected, decided: true },
    makeRadio: () => {
      sim.relinks++
      const started = radioNow()
      started.status.ready = false
      // It connects soon after, the way the screen is by then: it listens, and the phone's callback is told.
      queueMicrotask(() => {
        sim.beforeConnect?.()
        sim.beforeConnect = undefined
        sim.connected = way(sim.size)
        started.status.ready = true
        ;(phone as unknown as { connected(radio: unknown): void }).connected(started)
      })
      return started
    },
    input: async (line: string) => {
      sent.push(line)
      onInput(line)
      if (sim.lag === "all" || (sim.lag === "home" && line === "home")) late = now()
      if (line.startsWith("type ")) typed[sim.receiver] = (typed[sim.receiver] ?? "") + line.slice(5)
      if (line.startsWith("key ")) typed[sim.receiver] = (typed[sim.receiver] ?? "") + `<${line.slice(4)}>`
      if (sim.deaf) return
      if (sim.receiver !== "aa:bb:cc:dd") return void (line.startsWith("type ") || line.startsWith("key ") || elsewhere.push(line))
      if (line === "key ctrl+space") [keyboard.now, keyboard.composing] = [keyboard.now === "english" ? "pinyin" : "english", ""]
      else if (line.startsWith("type ") && keyboard.now === "pinyin") keyboard.composing += line.slice(5)
      else if (line.startsWith("type ")) keyboard.field += line.slice(5)
      else if (line === "key space") keyboard.field += " "
      else if (line === "key esc") keyboard.composing = ""
      else if (line === "key enter" && keyboard.composing) {
        keyboard.field += CANDIDATES[keyboard.composing]?.[0] ?? keyboard.composing
        keyboard.composing = ""
      }
      const [command, dx = 0, dy = 0] = line.split(" ").map((word, i) => (i ? Number(word) : word)) as [string, number, number]
      if (command === "home") [at, moves] = [home(), 0]
      else if (command === "move") go(dx, dy)
      else if (command === "click") clicks.push(shown())
      else if (command === "press_for" || command === "press") {
        presses.push(shown())
        if (command === "press_for") pressed.push(dx)
        if (command === "press") held = shown()
      } else if (command === "release" && held) {
        drags.push({ from: held, to: shown() })
        held = undefined
      }
      else if (command === "flick") {
        const from = shown()
        go(dx, dy)
        const to = shown()
        flicks.push({ from, to })
        // `goesHome`: a flick up from the bottom of the picture leaves the app, and the Home Screen is upright.
        const home = goesHome && from[1] > 0.8 * sim.size[1] && from[1] - to[1] >= 60
        if (upright || home) [sim.turn, sim.size] = ["upright", [Math.min(...sim.size), Math.max(...sim.size)]]
      }
    },
    video: {
      frame: async () => {
        if (sim.silent) return new Promise<never>(() => {})
        if (sim.delayNext) await new Promise((done) => setTimeout(done, sim.delayNext))
        sim.delayNext = 0
        if (sim.helperGone) throw coded(new Error("the video helper stopped"), "video_helper_stopped", "iphone.video")
        if (clock.now < sim.firstFrameAt) return undefined
        return picture()
      },
    },
    gray: async () => {
      const look = looks++
      const state = late ?? now()
      late = undefined
      const place = shownOf(state)
      const pointer: [number, number, number][] = sim.hidden || !visible(...place, look, clock.now) ? [] : [[...place, disc]]
      const picture = screen([...pointer, ...spots(look)], fade ? Math.min(250, 40 + 18 * look) : 40, state.size)
      paint(picture, look)
      onLook(look)
      return picture
    },
  })
  return { phone, sim, radio, sent, clicks, presses, pressed, flicks, drags, typed, denied, saved, elsewhere, keyboard }
}
