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

export type Turn = "topLeft" | "topRight" | "upright"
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
 * is then, after `sim.beforeConnect` (`sim.relinks` counts them). `upright`: a flick turns the screen upright.
 * The pointer is a disc `across` pixels wide (21). `sim.hidden`: the pointer never shows; `visible`: whether it shows at a place on the picture, in pixels, at the
 * nth look, at `clock.now` ms. `spots`: more discs on the nth look ([x, y, diameter] in pixels). `fade`: each look
 * 18 levels brighter. `lag`: "home", the first look after `home` shows the picture from before it; "all", every
 * look shows it from before the last command. `sim.firstFrameAt`: before that (`clock.now`) there is no picture
 * yet; `sim.helperGone`: the video helper stopped. `onInput` sees each line first and `onLook` each look after it is
 * taken; both may turn the phone (`sim.turn`, `sim.size`). Moves go by MANINA_POINTER when it is set.
 */
export async function simulate<P extends object>(
  IPhone: { prototype: P },
  start: Turn,
  {
    stuck = false,
    deaf = false,
    upright = false,
    hidden = false,
    exact = false,
    fade = false,
    lag = undefined as "home" | "all" | undefined,
    clock = { now: 0 },
    across: disc = 21,
    visible = (_x: number, _y: number, _look: number, _now: number): boolean => true,
    spots = (_look: number): [number, number, number][] => [],
    onInput = (_line: string): void => {},
    onLook = (_look: number): void => {},
  } = {},
) {
  const phone = Object.create(IPhone.prototype) as P & Record<string, unknown>
  const custom = (process.env.MANINA_POINTER ?? "").split(/\s+/).filter(Boolean).map(Number)
  const [x0, across, down] = custom.length === 3 ? custom : [-71, 543, 1177]
  const home = (): [number, number] => [(-x0! * 1000) / across!, exact ? 0 : 20]
  const way = (size: [number, number]): Way => (size[0] > size[1] ? "sideways" : "upright")
  const sim = {
    turn: start,
    size: (start === "upright" ? [480, 1040] : [1040, 480]) as [number, number],
    lag,
    connected: (start === "upright" ? "upright" : "sideways") as Way,
    relinks: 0,
    beforeConnect: undefined as (() => void) | undefined,
    accepting: false,
    deaf,
    hidden,
    firstFrameAt: 0,
    helperGone: false,
  }
  let at = home()
  let moves = 0
  let looks = 0
  type State = { at: [number, number]; turn: Turn; size: [number, number] }
  const now = (): State => ({ at: [...at], turn: sim.turn, size: [...sim.size] })
  const shownOf = ({ at: [ax, ay], turn, size }: State): [number, number] => {
    const [x, y] = turn === "topLeft" ? [ay, 1000 - ax] : turn === "topRight" ? [1000 - ay, ax] : [ax, ay]
    return [(x * size[0]) / 1000, (y * size[1]) / 1000]
  }
  const shown = () => shownOf(now())
  let late: State | undefined
  const sent: string[] = []
  const clicks: [number, number][] = []
  const presses: [number, number][] = []
  const flicks: { from: [number, number]; to: [number, number] }[] = []
  const denied: string[] = []
  const saved: unknown[] = []
  const go = (dx: number, dy: number) => {
    const long = moves++ === 0 && !exact ? 1.04 : 1
    if (stuck && long === 1 && moves > 1) return
    const reach = way(sim.size) === sim.connected ? 1000 : (1000 * 480) / 1040
    at = [Math.max(0, Math.min(1000, at[0] + (dx * long * 1000) / across!)), Math.max(0, Math.min(reach, at[1] + (dy * long * 1000) / down!))]
  }
  const pictures = { wide: png(1040, 480), tall: png(480, 1040) }
  const radioNow = () => ({
    status: { phone: "aa:bb:cc:dd", ready: true, connects: 1 },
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
    read: async () => [],
    radio,
    link: { radio, connects: 1, way: sim.connected },
    makeRadio: () => {
      sim.relinks++
      const started = radioNow()
      started.status.ready = false
      // It connects soon after, the way the screen is by then: the phone's callback notes it, and it listens.
      queueMicrotask(async () => {
        sim.beforeConnect?.()
        sim.beforeConnect = undefined
        sim.connected = way(sim.size)
        await (phone as unknown as { linked(radio: unknown): Promise<void> }).linked(started)
        started.status.ready = true
      })
      return started
    },
    input: async (line: string) => {
      sent.push(line)
      onInput(line)
      if (sim.lag === "all" || (sim.lag === "home" && line === "home")) late = now()
      if (sim.deaf) return
      const [command, dx = 0, dy = 0] = line.split(" ").map((word, i) => (i ? Number(word) : word)) as [string, number, number]
      if (command === "home") [at, moves] = [home(), 0]
      else if (command === "move") go(dx, dy)
      else if (command === "click") clicks.push(shown())
      else if (command === "press_for" || command === "press") presses.push(shown())
      else if (command === "flick") {
        const from = shown()
        go(dx, dy)
        flicks.push({ from, to: shown() })
        if (upright) [sim.turn, sim.size] = ["upright", [480, 1040]]
      }
    },
    frame: async () => {
      if (sim.helperGone) throw coded(new Error("the video helper stopped"), "video_helper_stopped", "iphone.video")
      if (clock.now < sim.firstFrameAt) throw coded(new Error("no picture from the iPhone"), "mirroring_lost", "iphone.frame")
      return sim.size[0] > sim.size[1] ? pictures.wide : pictures.tall
    },
    gray: async () => {
      const look = looks++
      const state = late ?? now()
      late = undefined
      const place = shownOf(state)
      const pointer: [number, number, number][] = sim.hidden || !visible(...place, look, clock.now) ? [] : [[...place, disc]]
      const picture = screen([...pointer, ...spots(look)], fade ? Math.min(250, 40 + 18 * look) : 40, state.size)
      onLook(look)
      return picture
    },
  })
  return { phone, sim, radio, sent, clicks, presses, flicks, denied, saved }
}
