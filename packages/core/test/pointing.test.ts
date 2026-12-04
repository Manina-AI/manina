import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"
import type { Gray } from "../src/pixels.ts"
import { png } from "./png.ts"
import { blobs, differs, follows, pointerAt } from "../src/device/iphone/pointing.ts"

// Nothing here has a phone behind it to wait for: the waits between a move and a look take no time.
let sleep: ReturnType<typeof spyOn>
beforeAll(() => void (sleep = spyOn(Bun, "sleep").mockImplementation(async () => {})))
afterAll(() => sleep.mockRestore())

/** A screen of one gray, 480 x 1040 unless said, with discs drawn on it: [x, y, diameter] in pixels. */
function screen(discs: [number, number, number][] = [], level = 40, [width, height] = [480, 1040]): Gray {
  const data = new Uint8Array(width * height).fill(level)
  for (const [cx, cy, across] of discs) {
    for (let y = Math.floor(cy - across / 2); y <= cy + across / 2; y++) {
      for (let x = Math.floor(cx - across / 2); x <= cx + across / 2; x++) {
        if (Math.hypot(x - cx, y - cy) <= across / 2) data[y * width + x] = 200
      }
    }
  }
  return { width, height, data }
}
const HOME: [number, number, number] = [62, 20, 21] // where `home` leaves the pointer: 13% in, at the top

test("the pointer is found where it landed, in thousandths", () => {
  const seen = pointerAt(screen([HOME]), screen([[250, 530, 21]]), 500, 500)!
  expect(Math.abs(seen[0] - (250 / 480) * 1000)).toBeLessThan(3)
  expect(Math.abs(seen[1] - (530 / 1040) * 1000)).toBeLessThan(3)
})

test("what is not a pointer-sized disc is not taken for the pointer", () => {
  expect(pointerAt(screen([HOME]), screen(), 500, 500)).toBeUndefined() // it left the corner and is nowhere near
  expect(pointerAt(screen([HOME]), screen([[240, 520, 60]]), 500, 500)).toBeUndefined() // the screen changed
  expect(pointerAt(screen([HOME]), screen([[62, 20, 21]]), 130, 20)).toBeUndefined() // the corner itself is ignored
  expect(pointerAt(screen(), { ...screen(), width: 240 }, 500, 500)).toBeUndefined()
})

test("two screens differ when more than a pointer and a clock moved", () => {
  const thumb = (level: number, rows = 0): Gray => {
    const data = new Uint8Array(90 * 195).fill(40)
    data.fill(level, 0, rows * 90)
    return { width: 90, height: 195, data }
  }
  expect(differs(thumb(40), thumb(200, 0))).toBe(false)
  expect(differs(thumb(40), thumb(200, 1))).toBe(true)
  expect(differs(thumb(40), thumb(55, 100))).toBe(false)
})

test("the pointer is followed only through looks that change in pointer-sized spots, and each move the way it went", () => {
  // At (100, 100), then 120 right, then 150 down.
  const at = (...places: [number, number][]) => places.map((place) => screen([[...place, 21]]))
  const path = at([100, 100], [220, 100], [220, 250])
  expect(blobs(path[0]!, path[1]!)!.map(({ x, y }) => [x, y])).toEqual([[100.5, 100.5], [220.5, 100.5]])
  expect(follows(path, [[120, 0], [0, 150]])).toEqual([[220.5, 100.5], [220.5, 250.5]])
  // The second move went up, not down: which way is known from the spot the two pairs share.
  expect(follows(path, [[120, 0], [0, -150]])).toBeUndefined()
  // With more moves, each from the second on is checked: any one of them reversed, and it did not follow.
  const square = at([150, 100], [150, 250], [300, 250], [150, 430], [50, 330])
  const steps: [number, number][] = [[0, 150], [150, 0], [-150, 180], [-100, -100]]
  expect(follows(square, steps)).toBeDefined()
  for (const i of [1, 2, 3]) expect(follows(square, steps.map(([x, y], j) => (j === i ? [-x, -y] : [x, y])))).toBeUndefined()
  // A look one move late: it shows the first move where the second should be.
  expect(follows(at([100, 100], [100, 100], [220, 100]), [[120, 0], [0, 150]])).toBeUndefined()
  // A fade shows nothing; a patch far larger than the pointer is not it.
  expect(blobs(screen([], 40), screen([], 58))).toBeUndefined()
  expect(follows([path[0]!, path[1]!, screen([[220, 250, 21]], 58)], [[120, 0], [0, 150]])).toBeUndefined()
  expect(follows(at([100, 100], [220, 100], [220, 100]).map((look, i) => (i ? screen([[220, 100 + 150 * (i - 1), 60]]) : look)), [[120, 0], [0, 150]])).toBeUndefined()
  // A look of another size.
  expect(follows([...path.slice(0, 2), screen([[220, 250, 21]], 40, [1040, 480])], [[120, 0], [0, 150]])).toBeUndefined()
})

/**
 * An iPhone with no phone behind it: what it is sent is kept, and its screen shows `first` (the look the place is
 * taken on, and the one after `home`), then the pointer at each place in `seen` in turn ([x, y] in pixels, or
 * nothing). A look more than those fails, as a frame that cannot be read.
 */
async function aimed(
  seen: ([number, number] | undefined)[],
  exact = false,
  first = screen([HOME]),
  confirmed: { signal?: AbortSignal; check?: (frame: Uint8Array) => Promise<void>; onInput?: (line: string) => void } = {},
) {
  const { IPhone } = await import("../src/device/iphone/phone.ts")
  const phone = Object.create(IPhone.prototype) as InstanceType<typeof IPhone> & Record<string, unknown>
  const sent: string[] = []
  const looks = [first, first, ...seen.map((at) => screen(at ? [[...at, 21]] : []))]
  Object.assign(phone, {
    aim: { corrections: 0, notFound: 0, gaveUp: 0 },
    input: async (line: string) => {
      sent.push(line)
      confirmed.onInput?.(line)
    },
    frame: async () => blank,
    gray: async () => {
      const look = looks.shift()
      if (!look) throw new Error("the mirrored picture could not be read")
      return look
    },
  })
  // the frame's size makes (240, 520) on it the place (500, 500) in thousandths
  const error = await (exact
    ? phone.tapConfirmed(240, 520, [480, 1040], confirmed.signal, confirmed.check)
    : (phone as unknown as { tapAt(x: number, y: number): Promise<void> }).tapAt(500, 500)
  ).catch((error: Error) => error)
  return { aim: phone.aim, sent, error }
}
/** A 480 x 1040 PNG: the size `tapConfirmed` turns its pixels into thousandths with. */
const blank = png(480, 1040)

test("the pointer's aim is corrected twice at most, from one look each, and the stats count only what those looks saw", async () => {
  // Off twice: two corrections, and given up; no third look (it would fail here), so what follows is done as before.
  const off = await aimed([[275, 555], [275, 555]])
  expect(off.aim).toEqual({ corrections: 2, notFound: 0, gaveUp: 1 })
  expect(off.sent.filter((line) => line.startsWith("move"))).toHaveLength(3)
  expect(off.sent.at(-2)).toBe(off.sent.at(-3))
  expect(off.sent.at(-1)).toBe("click")
  // Right after one correction: no more looks, not given up.
  expect((await aimed([[275, 555], [240, 520]])).aim).toEqual({ corrections: 1, notFound: 0, gaveUp: 0 })
  // Right at once.
  expect((await aimed([[240, 520]])).aim).toEqual({ corrections: 0, notFound: 0, gaveUp: 0 })
  // Not seen at first, or after a correction: nothing more is corrected.
  expect((await aimed([undefined])).aim).toEqual({ corrections: 0, notFound: 1, gaveUp: 0 })
  expect((await aimed([[275, 555], undefined])).aim).toEqual({ corrections: 1, notFound: 1, gaveUp: 0 })
}, 10_000)

test("a tap that must land on its place clicks only once a look sees the pointer there", async () => {
  // The mirrored picture does not change at all (another device's pointer, or a frozen picture): no click.
  const frozen = await aimed([undefined], true, screen())
  expect(frozen.error).toBeInstanceOf(Error)
  expect(frozen.error?.message).toContain("nothing was tapped")
  expect(frozen.error?.message).toContain("manina tap X Y")
  expect(frozen.sent).not.toContain("click")
  // Still off after both corrections: a look is added for this, and it is off too.
  const off = await aimed([[275, 555], [275, 555], [275, 555]], true)
  expect([off.error?.message, off.sent.includes("click")]).toEqual([expect.stringContaining("nothing was tapped"), false])
  expect(off.aim).toEqual({ corrections: 2, notFound: 0, gaveUp: 1 })
  // The second correction landed: the added look sees it, and it clicks.
  const landed = await aimed([[275, 555], [275, 555], [240, 520]], true)
  expect([landed.error, landed.sent.at(-1)]).toEqual([undefined, "click"])
  // Right at once.
  expect((await aimed([[240, 520]], true)).sent.at(-1)).toBe("click")
}, 10_000)

test("a tap that must land on its place clicks nothing once cancelled, or when the picture with the pointer fails its check", async () => {
  // Cancelled while the pointer is on its way: no look after, and no click.
  const stop = new AbortController()
  const cancelled = await aimed([[240, 520]], true, screen([HOME]), { signal: stop.signal, onInput: (line) => line.startsWith("move ") && stop.abort() })
  expect([cancelled.error?.name, cancelled.sent.includes("click")]).toEqual(["AbortError", false])
  // Cancelled during the check of that picture: still no click.
  const late = new AbortController()
  const checked = await aimed([[240, 520]], true, screen([HOME]), { signal: late.signal, check: async () => late.abort() })
  expect([checked.error?.name, checked.sent.includes("click")]).toEqual(["AbortError", false])
  // The check is given the frame that showed the pointer there, and refusing there clicks nothing.
  const given: Uint8Array[] = []
  const refused = await aimed([[240, 520]], true, screen([HOME]), {
    check: async (frame) => {
      given.push(frame)
      throw new Error("not the label")
    },
  })
  expect([refused.error?.message, refused.sent.includes("click"), given]).toEqual(["not the label", false, [blank]])
  // passing it, the click is made
  expect((await aimed([[240, 520]], true, screen([HOME]), { check: async () => {} })).sent.at(-1)).toBe("click")
}, 10_000)

type Turn = "topLeft" | "topRight" | "upright"
/**
 * The phone as tried: its pointer moves in the phone's own upright frame (in thousandths of it, from where `home`
 * leaves it), and the picture, 1040 x 480 sideways, shows that frame with its top at the picture's left or right
 * (480 x 1040 upright). A first move after `home` lands 4% long, as pointer acceleration does, unless `exact`
 * (and `home` leaves it at the very top, where moves are measured from). `stuck`: no move after that one gets
 * through. `deaf`: nothing gets through (another device listens). The pointer stays in the screen as it was when it
 * connected (`sim.connected`, at first the way it starts): the other way, it goes no further down its own frame
 * than 461 thousandths, the picture's height for its width. Starting the Bluetooth helper again (`makeRadio`)
 * connects it the way the screen is then, after `sim.beforeConnect` (`sim.relinks` counts them). `upright`: a flick turns the screen upright.
 * `hidden`: the pointer never shows; `visible`: whether it shows at a place on the picture, in pixels, at the
 * nth look. `spots`: more discs on the nth look ([x, y, diameter] in pixels). `fade`: each look 18 levels
 * brighter. `lag`: "home", the first look after `home` shows the picture from before it; "all", every look shows
 * it from before the last command. `onInput` sees each line first and `onLook` each look after it is taken; both
 * may turn the phone (`sim.turn`, `sim.size`), and tests change `sim.lag` as they go. Moves go by
 * MANINA_POINTER when it is set.
 */
async function simulated(
  start: Turn,
  {
    stuck = false,
    deaf = false,
    upright = false,
    hidden = false,
    exact = false,
    fade = false,
    lag = undefined as "home" | "all" | undefined,
    visible = (_x: number, _y: number, _look: number): boolean => true,
    spots = (_look: number): [number, number, number][] => [],
    onInput = (_line: string): void => {},
    onLook = (_look: number): void => {},
  } = {},
) {
  const { IPhone } = await import("../src/device/iphone/phone.ts")
  const phone = Object.create(IPhone.prototype) as InstanceType<typeof IPhone> & Record<string, unknown>
  const custom = (process.env.MANINA_POINTER ?? "").split(/\s+/).filter(Boolean).map(Number)
  const [x0, across, down] = custom.length === 3 ? custom : [-71, 543, 1177]
  const home = (): [number, number] => [(-x0! * 1000) / across!, exact ? 0 : 20]
  const way = (size: [number, number]) => (size[0] > size[1] ? "sideways" : "upright")
  const sim = {
    turn: start,
    size: (start === "upright" ? [480, 1040] : [1040, 480]) as [number, number],
    lag,
    connected: start === "upright" ? "upright" : "sideways",
    relinks: 0,
    beforeConnect: undefined as (() => void) | undefined,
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
    at = [Math.max(0, Math.min(1000, at[0] + (dx * long * 1000) / across!)), Math.max(0, Math.min(way(sim.size) === sim.connected ? 1000 : (1000 * 480) / 1040, at[1] + (dy * long * 1000) / down!))]
  }
  const pictures = { wide: png(1040, 480), tall: png(480, 1040) }
  const radioNow = () => ({ status: { phone: "aa:bb:cc:dd", ready: true, connects: 1 }, deny: (device: string) => denied.push(device), stop: async () => {} })
  const radio = radioNow()
  Object.assign(phone, {
    aim: { corrections: 0, notFound: 0, gaveUp: 0 },
    session: 1,
    tries: 0,
    mirroring: true,
    saved: { identity: "test", owner: "aa:bb:cc:dd" },
    save: (change: unknown) => void saved.push(change),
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
      if (deaf) return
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
    frame: async () => (sim.size[0] > sim.size[1] ? pictures.wide : pictures.tall),
    gray: async () => {
      const look = looks++
      const state = late ?? now()
      late = undefined
      const place = shownOf(state)
      const pointer: [number, number, number][] = hidden || !visible(...place, look) ? [] : [[...place, 21]]
      const picture = screen([...pointer, ...spots(look)], fade ? Math.min(250, 40 + 18 * look) : 40, state.size)
      onLook(look)
      return picture
    },
  })
  return { phone, sim, radio, sent, clicks, presses, flicks, denied, saved }
}
const sideways = (turn: "topLeft" | "topRight", options: Parameters<typeof simulated>[1] = {}) => simulated(turn, options)
const message = (promise: Promise<unknown>) => promise.then(() => undefined, (error: Error) => error.message)
const far = (clicks: [number, number][], x: number, y: number, by: number) => clicks.filter(([cx, cy]) => Math.hypot(cx - x, cy - y) > by)

test("sideways, a tap lands on its place whichever way the phone is turned, after seeing which way", async () => {
  for (const [turn, places] of [["topLeft", [[300, 150], [150, 400]]], ["topRight", [[740, 330], [900, 100]]]] as const) {
    const { phone, clicks } = await sideways(turn)
    for (const [x, y] of places) {
      await phone.tap(x, y)
      expect(far(clicks.slice(-1), x, y, 8)).toEqual([])
    }
    expect(clicks).toHaveLength(2)
  }
}, 30_000)

test("sideways, nothing is clicked when the way the phone is turned is not seen; once it is, a tap clicks as upright does", async () => {
  const deaf = await sideways("topRight", { deaf: true })
  expect(await message(deaf.phone.tap(740, 330))).toContain("which way the phone is turned")
  const hidden = await sideways("topLeft", { hidden: true })
  expect(await message(hidden.phone.drag(300, 150, 300, 300, 0))).toContain("which way the phone is turned")
  expect([...deaf.sent, ...hidden.sent].filter((line) => ["click", "press"].includes(line))).toEqual([])
  // The pointer melts into the control under it at the place (it is not seen there): clicked, as upright.
  const melted = await sideways("topLeft", { visible: (x, y) => Math.hypot(x - 300, y - 150) > 30 })
  await melted.phone.tap(300, 150)
  expect(melted.clicks).toHaveLength(1)
  expect(far(melted.clicks, 300, 150, 30)).toEqual([])
}, 30_000)

test("sideways on an animated screen (a game lobby), the pointer is found by its motion, and nothing is done without it", async () => {
  // Every look: big patches that move and pulse, a pointer-sized spot that blinks, and one that drifts one way.
  const animated = (look: number): [number, number, number][] => [
    [150 + 30 * (look % 3), 420, 70 + 10 * (look % 2)],
    [800 - 25 * (look % 4), 200, 120],
    [700, 400 - 20 * (look % 5), 60],
    ...(look % 2 ? [[60, 60, 21] as [number, number, number]] : []),
    [520 + 40 * (look % 6), 440, 21],
  ]
  const lobby = await sideways("topLeft", { spots: animated })
  expect(await lobby.phone.verify()).toBe(true)
  await lobby.phone.tap(300, 150)
  expect([lobby.clicks.length, far(lobby.clicks, 300, 150, 8)]).toEqual([1, []])
  // The same lobby with the pointer on another device: nothing in it is taken for the pointer.
  const deaf = await sideways("topLeft", { spots: animated, deaf: true })
  expect(await message(deaf.phone.verify())).toContain("animated screen")
  expect(await message(deaf.phone.tap(300, 150))).toContain("animated screen")
  expect(deaf.sent.filter((line) => line === "click")).toEqual([])
}, 30_000)

test("a swipe moves along the picture as named, sideways either way and upright as before", async () => {
  for (const turn of ["topLeft", "topRight"] as const) {
    const { phone, flicks } = await sideways(turn)
    for (const direction of ["up", "down", "left", "right"] as const) await phone.swipe(direction)
    const moved = flicks.map(({ from, to }) => [Math.sign(Math.round(to[0] - from[0])), Math.sign(Math.round(to[1] - from[1]))])
    expect(moved).toEqual([[0, -1], [0, 1], [-1, 0], [1, 0]])
  }
}, 30_000)

test("sideways, home flicks up from the bottom middle, twice at most a second apart, and says so when the screen stays sideways", async () => {
  const left = await sideways("topRight", { upright: true })
  await left.phone.home()
  expect(left.flicks).toHaveLength(1)
  const { from, to } = left.flicks[0]!
  expect([from[1] > 400, to[1] < from[1] - 100, Math.abs(to[0] - from[0]) < 2]).toEqual([true, true, true])
  // In a game the first flick only shows the bar: the second, from the same bottom middle (from elsewhere on that
  // edge it did nothing), after the 1 s wait (within 2 s it goes home).
  const waits: number[] = []
  sleep.mockImplementation(async (ms: number) => void waits.push(ms))
  const stayed = await sideways("topLeft")
  expect(await message(stayed.phone.home())).toContain("still shows sideways")
  sleep.mockImplementation(async () => {})
  // (the middle is 520 across; the first move from `home` lands 4% long here)
  expect(stayed.flicks.map(({ from }) => [Math.abs(from[0] - 520) < 50, from[1] > 470])).toEqual([[true, true], [true, true]])
  expect(waits.filter((ms) => ms === 1000)).toHaveLength(2)
}, 30_000)

test("turned the other way in one session, with the picture a frame late after home, a tap lands or clicks nothing", async () => {
  // Review: tapped (300, 150), turned over, then (740, 330) clicked at (300, 149).
  for (const lag of [undefined, "home", "all"] as const) {
    const { phone, sim, clicks, flicks } = await sideways("topLeft", { lag })
    const tapped = async (x: number, y: number) => {
      const before = clicks.length
      await message(phone.tap(x, y))
      expect([lag, x, far(clicks.slice(before), x, y, 30)]).toEqual([lag, x, []])
    }
    await tapped(300, 150)
    sim.turn = "topRight"
    await tapped(740, 330)
    sim.turn = "topLeft"
    await tapped(150, 400)
    if (lag !== "all") expect(clicks).toHaveLength(3)
    sim.turn = "topRight"
    await message(phone.swipe("up"))
    await message(phone.swipe("up"))
    for (const { from, to } of flicks) expect(to[1]).toBeLessThan(from[1] - 100)
  }
}, 60_000)

test("the gate refuses when the screen turns or fades on the way, upright and sideways", async () => {
  const turn = (sim: { turn: Turn; size: [number, number] }, to: Turn) => {
    sim.turn = to
    sim.size = to === "upright" ? [480, 1040] : [1040, 480]
  }
  // Review: press(240, 260, 100) upright, turned sideways right after the first look.
  const pressed = await simulated("upright", { onLook: (look) => look === 0 && turn(pressed.sim, "topLeft") })
  expect(await message(pressed.phone.press(240, 260, 100))).toContain("the screen turned")
  expect(pressed.presses).toEqual([])
  const tapped = await simulated("upright", { onLook: (look) => look === 1 && turn(tapped.sim, "topLeft") })
  expect(await message(tapped.phone.tap(240, 260))).toContain("the screen turned")
  // Sideways, turned upright once the way it was turned was seen, while the pointer is on its way.
  const side = await sideways("topLeft", { onLook: (look) => look === 5 && turn(side.sim, "upright") })
  expect(await message(side.phone.tap(300, 150))).toContain("the screen turned")
  // The whole screen fades: upright, the screen changed; sideways, the turn cannot be seen.
  const faded = await simulated("upright", { fade: true })
  expect(await message(faded.phone.tap(240, 520))).toContain("the screen changed as a whole")
  const fadedSide = await sideways("topRight", { fade: true })
  expect(await message(fadedSide.phone.drag(740, 330, 740, 200, 0))).toMatch(/which way the phone is turned|changed as a whole/)
  for (const { sent } of [pressed, tapped, side, faded, fadedSide]) expect(sent.filter((line) => ["click", "press"].includes(line) || line.startsWith("press_for"))).toEqual([])
}, 60_000)

test("the pointer check passes for the phone that mirrors, upright and either way sideways", async () => {
  for (const turn of ["upright", "topLeft", "topRight"] as const) {
    const { phone, sent } = await (turn === "upright" ? simulated(turn) : sideways(turn))
    expect(await phone.verify()).toBe(true)
    const moved = sent.length
    expect(await phone.verify()).toBe(true) // remembered: no more moves
    expect(sent.length).toBe(moved)
  }
}, 60_000)

test("a pointer check that is not borne out turns nothing away, keeps the pairing, and is tried again", async () => {
  const failing: [Awaited<ReturnType<typeof simulated>>, string][] = [
    // Another device listens: upright, on a still screen and on one that fades as a whole; sideways, fading.
    [await simulated("upright", { deaf: true }), "nothing was turned away"],
    [await simulated("upright", { deaf: true, fade: true }), "changed as a whole"],
    [await sideways("topLeft", { deaf: true, fade: true }), "nothing was turned away"],
    // A spot on the first look only.
    [await simulated("upright", { deaf: true, spots: (look) => (look === 0 ? [[240, 468, 28]] : []) }), "nothing was turned away"],
  ]
  // Started sideways, turned upright on the first move, the pointer hidden.
  const turned = await sideways("topLeft", { hidden: true, onInput: (line) => line === "home" && Object.assign(turned.sim, { turn: "upright", size: [480, 1040] }) })
  failing.push([turned, "nothing was turned away"])
  for (const [{ phone, denied, saved }, why] of failing) {
    expect(await message(phone.verify())).toContain(why)
    expect(await message(phone.verify())).toContain(why) // not remembered as passed
    expect([denied, saved]).toEqual([[], []])
  }
}, 120_000)

test("review: after the check, a portrait tap with a late first look clicks where main did, with no correction", async () => {
  // `tap 260 490`: the first look after `home` is the picture from before it, and the pointer melts into the
  // control at 250-330 across, 480-560 down. Main clicked at (259.9, 489.5); the check had left the pointer near
  // (240, 468), and its disc leaving there was taken for the landing: two corrections, a click at (298.8, 531.9).
  const { phone, sim, sent, clicks } = await simulated("upright", { exact: true, visible: (x, y) => !(x >= 250 && x <= 330 && y >= 480 && y <= 560) })
  expect(await phone.verify()).toBe(true)
  const checked = sent.length
  sim.lag = "home"
  await phone.tap(260, 490)
  expect(sent.slice(checked).map((line) => line.split(" ")[0])).toEqual(["home", "move", "click"])
  expect(far(clicks, 260, 490, 2)).toEqual([])
}, 30_000)

test("review: a small blinking spot does not fail the portrait check or stop the taps after it", async () => {
  // A 21 px disc at (30, 960) shows on every other look.
  const { phone, clicks } = await simulated("upright", { exact: true, spots: (look) => (look % 2 ? [[30, 960, 21]] : []) })
  expect(await phone.verify()).toBe(true)
  for (let i = 0; i < 3; i++) await phone.tap(100, 850)
  expect([clicks.length, far(clicks, 100, 850, 8)]).toEqual([3, []])
}, 30_000)

test("when the screen turns, the pointer connects again first, and then reaches all of it; mirroring stays", async () => {
  // Connected upright. Sideways, the right of the picture (a game's buttons) is out of the pointer's reach until it
  // connects again; then upright again, the lower half is, until it connects again.
  const { phone, sim, clicks } = await simulated("upright", { exact: true })
  expect(await phone.verify()).toBe(true)
  ;[sim.turn, sim.size] = ["topLeft", [1040, 480]]
  await phone.tap(900, 400)
  expect([sim.relinks, far(clicks, 900, 400, 8)]).toEqual([1, []])
  ;[sim.turn, sim.size] = ["upright", [480, 1040]]
  await phone.tap(240, 900)
  expect([sim.relinks, far(clicks.slice(1), 240, 900, 8), clicks.length]).toEqual([2, [], 2])
  // No more while it stays that way; the mirroring session is the same throughout.
  await phone.tap(100, 800)
  expect([sim.relinks, clicks.length, phone["session"], phone["mirroring"]]).toEqual([2, 3, 1, true])
  // Connected before mirroring, the way unknown: it counts as upright. Upright, nothing is started again (as on
  // main); the first picture sideways is the other way.
  const unknown = await simulated("upright")
  unknown.phone["link"] = undefined
  expect(await unknown.phone.verify()).toBe(true)
  await unknown.phone.tap(240, 520)
  expect(unknown.sim.relinks).toBe(0)
  ;[unknown.sim.turn, unknown.sim.size, unknown.sim.connected] = ["topLeft", [1040, 480], "upright"]
  await unknown.phone.tap(900, 400)
  expect([unknown.sim.relinks, far(unknown.clicks.slice(1), 900, 400, 8)]).toEqual([1, []])
}, 60_000)

test("review: while a phone may pair, nothing is clicked through a pointer connected with the screen the other way", async () => {
  // Paired and checked upright, turned sideways with the pairing window open: `tap 900 400` clicked (480, 400).
  const upright = await simulated("upright")
  expect(await upright.phone.verify()).toBe(true)
  upright.phone["pairingUntil"] = Date.now() + 180_000
  ;[upright.sim.turn, upright.sim.size] = ["topLeft", [1040, 480]]
  expect(await message(upright.phone.tap(900, 400))).toContain("finish pairing")
  // And the other way: connected sideways, turned upright, `tap 240 800` clicked (240, 480).
  const side = await sideways("topLeft")
  expect(await side.phone.verify()).toBe(true)
  side.phone["pairingUntil"] = Date.now() + 180_000
  ;[side.sim.turn, side.sim.size] = ["upright", [480, 1040]]
  expect(await message(side.phone.tap(240, 800))).toContain("finish pairing")
  expect([upright.clicks, side.clicks, upright.sim.relinks, side.sim.relinks]).toEqual([[], [], 0, 0])
}, 30_000)

test("review: typing does not wait on which way the pointer connected, nor connect it again", async () => {
  // Checked upright, turned sideways while a phone may pair: `type hello` went out on main, and was refused here.
  const { phone, sim, sent } = await simulated("upright")
  Object.assign(phone, { read: async () => [], hops: new Map() })
  expect(await phone.verify()).toBe(true)
  phone["pairingUntil"] = Date.now() + 180_000
  ;[sim.turn, sim.size] = ["topLeft", [1040, 480]]
  expect(await phone.verify()).toBe(true) // what holding the phone for a command does first
  await phone.type("hello")
  expect([sent.at(-1), sim.relinks]).toEqual(["type hello", 0])
  // Without the pairing window too: no connecting again for keys alone.
  phone["pairingUntil"] = 0
  await phone.input("key space")
  expect(sim.relinks).toBe(0)
}, 30_000)

test("review: back upright after connecting sideways, the check probes where the pointer reaches; only the tap connects again", async () => {
  // Connected sideways, then upright with the pointer melting at the check's first place (240, 468): its second
  // place, (300, 700) down, is past where the sideways connection lets it go, and `tap 100 300` and `type hello`
  // were refused. The check now probes inside that part, with no reconnect; typing goes out; the tap connects again.
  const { phone, sim, sent, clicks } = await sideways("topLeft", { exact: true, visible: (x, y) => Math.hypot(x - 240, y - 468) > 20 })
  Object.assign(phone, { read: async () => [], hops: new Map() })
  expect(await phone.verify()).toBe(true)
  ;[sim.turn, sim.size] = ["upright", [480, 1040]]
  expect(await phone.verify()).toBe(true) // what holding the phone for a command does first
  await phone.type("hello")
  expect([sim.relinks, sent.at(-1)]).toEqual([0, "type hello"])
  await phone.tap(100, 300)
  expect([sim.relinks, far(clicks, 100, 300, 8), clicks.length]).toEqual([1, [], 1])
}, 30_000)

test("review: upright on a pointer connected sideways, the check still tries main's first place", async () => {
  // Connected sideways, now upright (the pointer goes no lower than 480 px). It melts into one control only, at
  // 125-260 across, 290-435 down, where both of the check's places in that part were: main typed and tapped, twice.
  const { phone, sim, sent, clicks } = await sideways("topLeft", { exact: true, visible: (x, y) => !(x >= 125 && x <= 260 && y >= 290 && y <= 435) })
  Object.assign(phone, { read: async () => [], hops: new Map() })
  ;[sim.turn, sim.size] = ["upright", [480, 1040]]
  for (const text of ["hello", "hello"]) {
    expect(await phone.verify()).toBe(true)
    await phone.type(text)
  }
  expect([sent.filter((line) => line === "type hello").length, sim.relinks]).toEqual([2, 0])
  for (let i = 0; i < 2; i++) {
    expect(await phone.verify()).toBe(true)
    await phone.tap(100, 300)
  }
  expect([clicks.length, far(clicks, 100, 300, 8), sim.relinks]).toEqual([2, [], 1])
}, 30_000)

test("review: a check that passed holds for typing when the pairing window ends: keys never connect the pointer again", async () => {
  // Connected upright, turned sideways while a phone may pair: checked, typed. Then the pointer cannot be seen any
  // more, and the window ends: `type` connected again, dropped the check, could not check again, and typed nothing.
  let shown = true
  const { phone, sim, sent } = await simulated("upright", { visible: () => shown })
  Object.assign(phone, { read: async () => [], hops: new Map() })
  expect(await phone.verify()).toBe(true)
  phone["pairingUntil"] = Date.now() + 180_000
  ;[sim.turn, sim.size] = ["topLeft", [1040, 480]]
  expect(await phone.verify()).toBe(true)
  await phone.type("one")
  shown = false
  phone["pairingUntil"] = 0
  expect(await phone.verify()).toBe(true)
  await phone.type("two")
  expect([sent.filter((line) => line.startsWith("type ")), sim.relinks]).toEqual([["type one", "type two"], 0])
}, 30_000)

test("review: a turn while the pointer connects again is what is noted, and the next tap connects it again", async () => {
  // Connected sideways, turned upright: the tap starts the helper again, and the phone turns back sideways before
  // it connects. That tap is refused (the screen turned); upright again, `tap 240 800` clicked (240, 480).
  const { phone, sim, clicks } = await sideways("topLeft", { exact: true })
  expect(await phone.verify()).toBe(true)
  ;[sim.turn, sim.size] = ["upright", [480, 1040]]
  sim.beforeConnect = () => ([sim.turn, sim.size] = ["topLeft", [1040, 480]])
  expect(await message(phone.tap(240, 800))).toContain("the screen turned")
  ;[sim.turn, sim.size] = ["upright", [480, 1040]]
  await phone.tap(240, 800)
  expect([sim.relinks, clicks.length, far(clicks, 240, 800, 8)]).toEqual([2, 1, []])
}, 30_000)

test("review: typing sideways after a check upright goes out, wherever the pointer cannot be seen", async () => {
  // Connected and checked upright (`type one`), turned sideways; the pointer melts into one control, across every
  // way a sideways check moves it (review: 205-275 across, 175-325 down on its picture; here 200-300 by 150-340).
  // `type two` and `type three` were refused (the turn dropped the check, and the check could not pass again);
  // main typed both. A check that passed holds for this device and mirroring session, as on main.
  const { phone, sim, sent } = await simulated("upright", { visible: (x, y) => !(x >= 200 && x <= 300 && y >= 150 && y <= 340) })
  Object.assign(phone, { read: async () => [], hops: new Map() })
  expect(await phone.verify()).toBe(true)
  await phone.type("one")
  ;[sim.turn, sim.size] = ["topLeft", [1040, 480]]
  for (const text of ["two", "three"]) {
    expect(await phone.verify()).toBe(true)
    await phone.type(text)
  }
  expect([sent.filter((line) => line.startsWith("type ")), sim.relinks]).toEqual([["type one", "type two", "type three"], 0])
}, 30_000)

test("with the pointer seen nowhere and no turn since it connected, every command does what main does", async () => {
  // Upright, checked, then the pointer cannot be seen at all (a control or the AssistiveTouch button over it, a
  // picture that hides it): main sent every gesture and click blind, and typed. So does this, report for report.
  const [x0, across, down] = [-71, 543, 1177]
  const point = (x: number, y: number) => ["home", `move ${x0 + Math.floor((x * across) / 1000)} ${Math.floor((y * down) / 1000)} 10`]
  let shown = true
  const upright = await simulated("upright", { exact: true, visible: () => shown })
  Object.assign(upright.phone, { read: async () => [], hops: new Map() })
  expect(await upright.phone.verify()).toBe(true)
  shown = false
  const checked = upright.sent.length
  await upright.phone.swipe("up")
  await upright.phone.home()
  await upright.phone.back()
  await upright.phone.tap(240, 520)
  await upright.phone.press(240, 520, 100)
  await upright.phone.drag(240, 520, 300, 700, 0)
  await upright.phone.type("hello")
  expect(upright.sent.slice(checked)).toEqual([
    ...point(500, 500 - Math.floor(-450 / 4)), "flick 0 -450 10",
    ...point(500, 1000), "move 0 120 10", "flick 0 -1000 40",
    ...point(0, 500), "flick 400 0 20",
    ...point(500, 500), "click",
    ...point(500, 500), "press_for 100",
    ...point(500, 500), "press", `move ${Math.round((60 * across) / 480)} ${Math.round((180 * down) / 1040)} 10`, "release",
    "type hello",
  ])
  // Never checked, the pointer seen nowhere: main's check fails, and nothing is done (main: refused, as here).
  const fresh = await simulated("upright", { hidden: true })
  expect(await message(fresh.phone.verify())).toContain("nothing was done")
  // Sideways, connected sideways, checked, then seen nowhere: keys go out as on main. (A tap there is refused when
  // the turn cannot be seen: the sideways picture itself says main's upright moves would land elsewhere.)
  const side = await sideways("topLeft", { visible: () => shown })
  Object.assign(side.phone, { read: async () => [], hops: new Map() })
  shown = true
  expect(await side.phone.verify()).toBe(true)
  shown = false
  expect(await side.phone.verify()).toBe(true)
  await side.phone.type("hello")
  await side.phone.input("key space")
  expect([side.sent.slice(-2), side.sim.relinks]).toEqual([["type hello", "key space"], 0])
}, 30_000)

test("upright, every gesture and every click decision is what main made, with any MANINA_POINTER", async () => {
  const saved = process.env.MANINA_POINTER
  try {
    for (const custom of [undefined, "-71 600 1200", "-60 500 1100", "-80 543 1177"]) {
      if (custom) process.env.MANINA_POINTER = custom
      else delete process.env.MANINA_POINTER
      const [x0, across, down] = custom ? custom.split(" ").map(Number) : [-71, 543, 1177]
      // What main sent: `point` moves from home, then each gesture its own reports.
      const point = (x: number, y: number) => ["home", `move ${x0! + Math.floor((x * across!) / 1000)} ${Math.floor((y * down!) / 1000)} 10`]
      const flicks = { up: [0, -450], down: [0, 450], left: [-350, 0], right: [350, 0] } as const
      const drag = `move ${Math.round((60 * across!) / 480)} ${Math.round((180 * down!) / 1040)} 10`
      const expected = [
        ...(["up", "down", "left", "right"] as const).flatMap((d) => {
          const [dx, dy] = flicks[d]
          return [...point(500 - Math.floor(dx / 2), 500 - Math.floor(dy / 4)), `flick ${dx} ${dy} 10`]
        }),
        ...point(500, 1000), "move 0 120 10", "flick 0 -1000 40",
        ...point(0, 500), "flick 400 0 20",
        ...point(500, 500), "click",
        ...point(500, 500), "press_for 100",
        ...point(500, 500), "press", drag, "release",
      ]
      const { phone, sent } = await simulated("upright", { exact: true })
      for (const direction of ["up", "down", "left", "right"] as const) await phone.swipe(direction)
      await phone.home()
      await phone.back()
      await phone.tap(240, 520)
      await phone.press(240, 520, 100)
      await phone.drag(240, 520, 300, 700, 0)
      expect([custom, sent]).toEqual([custom, expected])
      // The pointer not seen at all (under the AssistiveTouch button, or melted into a control): main clicked,
      // pressed and dragged where it was all the same.
      const hidden = await simulated("upright", { exact: true, hidden: true })
      await hidden.phone.tap(240, 520)
      await hidden.phone.press(240, 520, 100)
      await hidden.phone.drag(240, 520, 300, 700, 0)
      expect([custom, hidden.sent]).toEqual([custom, [...point(500, 500), "click", ...point(500, 500), "press_for 100", ...point(500, 500), "press", drag, "release"]])
      // Still off after both corrections (they did not get through): main clicked after the second.
      const stuck = await simulated("upright", { stuck: true })
      await stuck.phone.tap(240, 520)
      expect(stuck.sent.slice(0, 2)).toEqual(point(500, 500))
      expect(stuck.sent.slice(2)).toEqual([stuck.sent[2]!, stuck.sent[2]!, "click"])
      expect(stuck.sent[2]).toMatch(/^move -?\d+ -?\d+ 10$/)
    }
  } finally {
    if (saved === undefined) delete process.env.MANINA_POINTER
    else process.env.MANINA_POINTER = saved
  }
}, 120_000)
