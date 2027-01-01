import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { IPhone } from "../src/device/iphone/phone.ts"
import { aimOff, approximateReplaces, fitAmong, fitTravel, landed, plausible, pointerTurn, unitsTo, type Travel } from "../src/device/iphone/travel.ts"
import type { Gray } from "../src/pixels.ts"
import { codeOf, setStatsSink, type Value } from "../src/stats.ts"
import { fastClockInTests } from "./clock.ts"

fastClockInTests()

// Measuring a phone's pointer travel on its picture. No phone: a stand-in whose pointer moves as a real one does at
// the speed `point` moves at (in a straight line of the units sent, stopping at the edges), drawn on its picture.
const before = process.env.MANINA_CONFIG_DIR
beforeEach(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-travel-"))
})
afterAll(() => {
  if (before === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = before
})
const file = () => join(process.env.MANINA_CONFIG_DIR!, "iphone.json")
const raw = () => JSON.parse(readFileSync(file(), "utf8"))
const MAIN = { identity: "02:00:00:00:00:01", owner: "A", phoneIp: "192.168.1.9" }
const X: Travel = [-50, 481, 1034] // the iPhone X's, measured by hand

/**
 * The first phone as iphone.json has it, whose pointer really travels `real`. `screen`: what is under the pointer
 * at each look (`still`, `moving` for a video, `settling` for a final animation frame, `sheet` to hide the pointer).
 * Its keyboard was checked.
 */
function phone(real: Travel, screen: "still" | "moving" | "settling" | "sheet" = "still", { hidden, lag = 0, tick, jitter }: { hidden?: (at: [number, number]) => boolean; lag?: number; tick?: [number, number]; jitter?: () => number } = {}) {
  const [w, h] = [240, 520]
  const sent: string[] = []
  const notifications: string[][] = []
  let units: [number, number] = [0, 0]
  let looks = 0
  const state = { screen, homes: 0 }
  const at = (): [number, number] => [
    Math.min(1000, Math.max(0, ((units[0] - real[0]) * 1000) / real[1])),
    Math.min(1000, Math.max(0, (units[1] * 1000) / real[2])),
  ]
  // `lag`: the picture shows where the pointer was that long ago (ms), as a late mirrored picture does.
  const past: { time: number; at: [number, number] }[] = []
  const shown = (): [number, number] => (lag ? (past.findLast((p) => p.time <= Date.now() - lag)?.at ?? [0, 0]) : at())
  const ticked = () => Math.floor(Date.now() / 1000) % 2 === 1
  const picture = (): Gray => {
    const pointer = shown()
    const data = new Uint8Array(w * h)
    // A still screen with some rows of icons on it, or one that changes from look to look.
    const moving = state.screen === "moving" || (state.screen === "settling" && looks === 0)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = moving ? (x * 7 + y * 3 + looks * 37) % 256 : (Math.floor(y / 40) % 2) * 60 + 40
    looks++
    // `tick`: a small mark there (thousandths) that changes every second by itself, as a clock's second hand does.
    if (tick && ticked()) for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) data[(Math.floor((tick[1] * h) / 1000) + y) * w + Math.floor((tick[0] * w) / 1000) + x] = 150
    if (state.screen !== "sheet" && !hidden?.(pointer)) {
      const [cx, cy] = [(pointer[0] * w) / 1000, (pointer[1] * h) / 1000]
      const r = (w * 0.045) / 2
      for (let y = Math.floor(cy - r); y <= cy + r; y++) {
        for (let x = Math.floor(cx - r); x <= cx + r; x++) {
          if (x >= 0 && y >= 0 && x < w && y < h && Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r) data[y * w + x] = 230
        }
      }
    }
    return { width: w, height: h, data }
  }
  const fake = Object.create(IPhone.prototype) as IPhone & Record<string, any>
  Object.assign(fake, {
    saved: { ...raw(), name: "main" },
    pictureLag: 100,
    hostLag: 100,
    receiver: "Manina",
    mirroring: true,
    session: 1,
    checked: "A|1",
    checkNote: "",
    pairingUntil: 0,
    measureTries: 0,
    farAims: 0,
    drifted: false,
    measureNote: "",
    settleMs: 0,
    aim: { corrections: 0, notFound: 0, gaveUp: 0 },
    radio: { status: { ready: true, phone: "A", radio: "powered on", advertising: true, stage: "" }, owners: (ids: string[]) => notifications.push(ids), deny: () => {} },
    moves: 0,
    busy: Promise.resolve(),
    pointer: {
      run: async (command: string, args: string) => {
        sent.push((command + " " + args).trim())
        const [dx, dy] = args.split(" ")
        if (command === "home") units = [0, 0]
        else if (command === "move") units = [units[0] + Number(dx) + (jitter?.() ?? 0), units[1] + Number(dy) + (jitter?.() ?? 0)]
        // At an edge the pointer stops: units sent past it are lost, as on the phone.
        const [x, y] = at()
        units = [real[0] + (x * real[1]) / 1000, (y * real[2]) / 1000]
        past.push({ time: Date.now(), at: at() })
      },
    },
    // A new picture whenever what it shows changed.
    frame: async () => new Uint8Array(new Float64Array([...shown(), state.screen === "moving" ? looks : 0, tick && ticked() ? 1 : 0]).buffer),
    gray: async () => picture(),
    // The Home Screen: still, unless the test says what it shows.
    home: async () => {
      state.homes++
      if (state.screen === "moving") state.screen = "still"
    },
  })
  return { fake, sent, state, at, notifications }
}

const close = (travel: number[], to: Travel, within: number) => travel.every((n, i) => Math.abs(n - to[i]!) <= within)

/** A command that moves the pointer, as a swipe does: its check, then the pointer to the middle (`point`). */
async function moves(fake: IPhone): Promise<boolean> {
  const ok = await fake.verify()
  await (fake as unknown as { point(x: number, y: number, o: object): Promise<unknown> }).point(500, 500, { correct: false })
  return ok
}

test("a straight line through where the pointer showed is the travel; one off the line is said to be", () => {
  const samples = [[70, 140], [140, 280], [210, 420], [280, 560]].map(([ux, uy]) => ({ units: [ux, uy] as [number, number], seen: [((ux! + 50) * 1000) / 481, (uy! * 1000) / 1034] as [number, number] }))
  expect(fitTravel(samples)).toEqual({ travel: X, off: expect.any(Number) })
  expect(fitTravel(samples)!.off).toBeLessThan(0.01)
  samples[2]!.seen = [samples[2]!.seen[0] + 40, samples[2]!.seen[1]]
  expect(fitTravel(samples)!.off).toBeGreaterThan(10)
  expect(fitTravel(samples.slice(0, 2))).toBeUndefined()
  // An iPhone's travel, at any tracking speed: home in from the left, as tall as an iPhone for its width.
  expect([plausible(X), plausible([-71, 543, 1177]), plausible([50, 481, 1034]), plausible([-50, 481, 481]), plausible([-200, 481, 1034])]).toEqual([true, true, false, false, false])
  // A screen with square corners (our test iPhone 8 Plus) has home on its left edge: measured -1 531 939, then
  // 1 528 951, 0 534 950 and 0 534 951. A few units past 0 is the fit's own noise; past FIT_UNITS, home would be left
  // of the screen.
  expect([plausible([-1, 531, 939]), plausible([1, 528, 951]), plausible([0, 534, 950]), plausible([5, 534, 951]), plausible([6, 534, 951]), plausible([20, 534, 951])]).toEqual([true, true, true, true, false, false])
  expect(aimOff(X, [500, 500], [((unitsTo(X, [500, 500])[0] + 50) * 1000) / 481, 500])).toBeLessThan(1)
})

test("one look of something else is left out of the line; a round tests a travel when three places at least were seen", () => {
  const look = (ux: number, uy: number) => ({ units: [ux, uy] as [number, number], seen: [((ux + 50) * 1000) / 481, (uy * 1000) / 1034] as [number, number] })
  const samples = [look(70, 517), look(310, 517), look(190, 258), look(190, 775), look(70, 500), look(300, 520)]
  // A badge that changed, taken for the pointer.
  samples.push({ units: [190, 258], seen: [800, 900] })
  expect(fitTravel(samples)!.off).toBeGreaterThan(5)
  expect(fitAmong(samples)).toEqual({ travel: X, off: expect.any(Number) })
  expect(fitAmong(samples)!.off).toBeLessThan(0.01)
  // Of four, one is still left out; of three, nothing more is.
  expect(fitAmong([...samples.slice(0, 3), { units: [190, 258], seen: [800, 900] }])!.off).toBeLessThan(0.01)
  expect(fitAmong([...samples.slice(0, 2), { units: [190, 258], seen: [800, 900] }])!.off).toBeGreaterThan(5)
  expect([landed([1, 2, 3, Infinity]), landed([1, 2, Infinity, Infinity]), landed([1, 2, 7, 3]), landed([1, 2, 3])]).toEqual([true, false, false, true])
})

test("a place where the pointer does not show (over an icon) is left out, and the travel is measured from the others", async () => {
  writeFileSync(file(), JSON.stringify(MAIN))
  const { fake } = phone(X, "still", { hidden: ([x, y]) => Math.abs(x - 500) < 40 && Math.abs(y - 750) < 40 })
  expect(await moves(fake)).toBe(true)
  expect(close(raw().measured, X, 3)).toBe(true)
})

test("the first move measures and saves the short pointer travel of an iPhone 14 Pro", async () => {
  writeFileSync(file(), JSON.stringify(MAIN))
  const real: Travel = [-20, 139, 301]
  const { fake } = phone(real, "still", { hidden: ([x, y]) => x > 750 || y > 850 })
  expect(await moves(fake)).toBe(true)
  expect(fake.status().pointer?.from).toBe("measured")
  expect(close(raw().measured, real, 3)).toBe(true)
})

test("a phone whose travel is not the default's is measured before the first command that moves the pointer, and saved; only the pointer moves", async () => {
  writeFileSync(file(), JSON.stringify(MAIN))
  const { fake, sent } = phone(X)
  expect(await moves(fake)).toBe(true)
  const measured = raw().measured
  expect(close(measured, X, 3)).toBe(true)
  expect(fake.status().pointer).toEqual({ travel: measured, from: "measured", note: expect.stringMatching(/^measured on this iPhone in [\d.]+ s$/) })
  // Nothing pressed, clicked or keyed.
  expect(sent.every((line) => /^(home|move -?\d+ -?\d+ 10)$/.test(line))).toBe(true)
  // Measured once: the next command moves the pointer (home, one move), and measures nothing.
  const before = sent.length
  expect(await moves(fake)).toBe(true)
  expect(sent.length).toBe(before + 2)
})

test("the first aim far off three taps in a row measures the travel again at the next command", async () => {
  writeFileSync(file(), JSON.stringify({ ...MAIN, measured: [-71, 543, 1177] }))
  // The person made the pointer faster: the measured travel is no longer this phone's.
  const { fake, sent } = phone([-50, 420, 905])
  expect(await fake.verify()).toBe(true)
  expect(sent).toEqual([])
  const tap = (fake as unknown as { point(x: number, y: number): Promise<unknown> }).point.bind(fake)
  for (const [x, y] of [[500, 700], [300, 500], [700, 500]]) await tap(x!, y!)
  expect(await moves(fake)).toBe(true)
  expect(close(raw().measured, [-50, 420, 905], 3)).toBe(true)
}, 10_000)

/** A tap's aim: corrected on the picture, the way `tap` and `tap --text` aim. */
const aim = (fake: IPhone) => (fake as unknown as { point(x: number, y: number): Promise<unknown> }).point(500, 500)

test("typing invalidates the position used to aim at the next key", async () => {
  writeFileSync(file(), JSON.stringify({ ...MAIN, measured: X }))
  const { fake, sent } = phone(X)
  Object.assign(fake, { thousandths: async (x: number, y: number) => [x, y] })
  await fake.tap(150, 385)
  await fake.input("type 123+456=")
  sent.length = 0
  await fake.tap(150, 785)
  expect(sent[0]).toBe("home")
  expect(sent.filter((line) => line === "click")).toHaveLength(1)
})

test("a lost aim starts over from home and clicks only after finding the pointer", async () => {
  writeFileSync(file(), JSON.stringify({ ...MAIN, measured: X }))
  const { fake, sent, state, at } = phone(X)
  Object.assign(fake, { thousandths: async (x: number, y: number) => [x, y] })
  await fake.tap(150, 385)
  sent.length = 0
  state.screen = "sheet"
  const input = fake.input.bind(fake)
  fake.input = async (line) => {
    if (line === "home") state.screen = "still"
    return input(line)
  }
  await fake.tap(150, 785)
  expect(sent[0]).toStartWith("move ")
  expect(sent).toContain("home")
  expect(sent[sent.indexOf("home") + 1]).toEndWith(" 10")
  expect(Math.abs(at()[1] - 785)).toBeLessThan(5)
  expect(sent.filter((line) => line === "click")).toHaveLength(1)
  fake.input = input
  state.screen = "sheet"
  sent.length = 0
  const error = await fake.tap(150, 785).catch((e: unknown) => e)
  expect(codeOf(error)?.code).toBe("pointer_unseen")
  expect(sent).not.toContain("click")
})

test("a tap on a phone whose travel is the default measures it first on the screen as it is, and taps when that works", async () => {
  writeFileSync(file(), JSON.stringify(MAIN))
  const { fake, state } = phone(X)
  expect(await fake.verify()).toBe(true)
  expect(fake.calibration()).toBe("default")
  await aim(fake)
  expect(close(raw().measured, X, 3)).toBe(true)
  expect(state.homes).toBe(0)
  expect(fake.calibration()).toBe("auto")
})

test("a tap whose travel cannot be measured goes on with the default travel, and says how to measure it", async () => {
  writeFileSync(file(), JSON.stringify(MAIN))
  const { fake, state, sent } = phone(X, "sheet")
  expect(await fake.verify()).toBe(true)
  await aim(fake)
  expect(state.homes).toBe(0)
  // The next aim is not held up by another measurement (MEASURE_AGAIN): one move, no sweep.
  const before = sent.length
  await aim(fake)
  expect(sent.length - before).toBeLessThan(6)
  expect(raw().measured).toBeUndefined()
  expect(fake.calibration()).toBe("failed")
  expect(fake.status().pointer).toEqual({ travel: [-71, 543, 1177], from: "default", note: expect.stringContaining("manina iphone pointer main measure") })
}, 20_000)

test("when an animation ends during the first look, a task measures the pointer without leaving the app", async () => {
  writeFileSync(file(), JSON.stringify(MAIN))
  const { fake, state } = phone(X, "settling")
  await fake.calibrate()
  expect(state.homes).toBe(0)
  expect(fake.calibration()).toBe("auto")
  expect(close(raw().measured, X, 3)).toBe(true)
})

test.each(["timeout", "cancel", "session", "resize", "motion"])("a failed stillness recheck never aims or saves a travel (%s)", async (cause) => {
  writeFileSync(file(), JSON.stringify(MAIN))
  const { fake, sent, state } = phone(X, "moving")
  const stop = new AbortController()
  const { gray } = fake as unknown as { gray(): Promise<Gray> }
  let looks = 0
  Object.assign(fake, {
    home: async () => { looks = 0 },
    gray: async () => {
      state.screen = ++looks <= 2 || cause === "motion" ? "moving" : "still"
      const frame = await gray()
      if (looks === 4) {
        if (cause === "timeout") await Bun.sleep(30_001)
        if (cause === "cancel") stop.abort()
        if (cause === "session") Object.assign(fake, { session: 2 })
        if (cause === "resize") return { ...frame, height: frame.height - 1 }
      }
      return frame
    },
  })
  const error = await fake.calibrate(stop.signal).catch((e: unknown) => e)
  expect(sent.every((line) => line === "home")).toBe(true)
  expect(raw().measured).toBeUndefined()
  if (cause === "cancel") expect(error).toBe(stop.signal.reason)
  else expect(codeOf(error)?.code).toBe(cause === "session" ? "mirroring_lost" : "calibration_failed")
})

test("before a task, the default travel is measured where the screen is, then once more from the Home Screen, and before every task; a travel set by hand is not", async () => {
  writeFileSync(file(), JSON.stringify(MAIN))
  // A moving screen: measured on the Home Screen at the second try (it is still).
  const moved = phone(X, "moving")
  expect(await moved.fake.verify()).toBe(true)
  await moved.fake.calibrate()
  expect(moved.state.homes).toBe(1)
  expect(close(raw().measured, X, 3)).toBe(true)
  // A pointer that never shows: both tries fail, the error says what to do, and the next task tries again.
  writeFileSync(file(), JSON.stringify(MAIN))
  const hidden = phone(X, "sheet")
  expect(await hidden.fake.verify()).toBe(true)
  const error = await hidden.fake.calibrate().catch((e: unknown) => e)
  expect(codeOf(error)?.code).toBe("calibration_failed")
  expect((error as Error).message).toContain("manina iphone pointer main measure")
  const sent = hidden.sent.length
  expect(codeOf(await hidden.fake.calibrate().catch((e: unknown) => e))?.code).toBe("calibration_failed")
  expect(hidden.sent.length).toBeGreaterThan(sent)
  writeFileSync(file(), JSON.stringify({ ...MAIN, pointer: X }))
  const byHand = phone(X, "sheet")
  expect(await byHand.fake.verify()).toBe(true)
  await byHand.fake.calibrate()
  expect(byHand.state.homes).toBe(0)
  expect(byHand.fake.calibration()).toBe("manual")
}, 20_000)

test("a tap given up for an unseen pointer says whether the travel was never measured, or measuring failed", async () => {
  writeFileSync(file(), JSON.stringify(MAIN))
  const kept = phone(X, "sheet")
  expect(await kept.fake.verify()).toBe(true)
  expect(kept.fake.unseenCode()).toBe("uncalibrated")
  await kept.fake.calibrate().catch(() => {})
  expect(kept.fake.unseenCode()).toBe("calibration_failed")
  writeFileSync(file(), JSON.stringify({ ...MAIN, pointer: X }))
  expect(phone(X).fake.unseenCode()).toBe("pointer_unseen")
}, 20_000)

test("for the usage stats, a task that starts unmeasured says so, and a measurement that fails says when and why", async () => {
  const sent: [string, Record<string, Value>][] = []
  setStatsSink((event, props) => sent.push([event, props]))
  try {
    writeFileSync(file(), JSON.stringify(MAIN))
    const kept = phone(X, "sheet")
    expect(await kept.fake.verify()).toBe(true)
    await kept.fake.calibrate().catch(() => {})
    expect(sent).toEqual([
      ["uncalibrated", { when: "run", calibration: "default" }],
      ["calibration_failed", expect.objectContaining({ when: "run", reason: "pointer_unseen", tries: 2, had_travel: false, seen: 0, settings: false })],
    ])
    // At a tap, by itself: the same, said to be a tap's.
    sent.length = 0
    writeFileSync(file(), JSON.stringify(MAIN))
    const tapped = phone(X, "moving")
    expect(await tapped.fake.verify()).toBe(true)
    await aim(tapped.fake).catch(() => {})
    expect(sent).toContainEqual(["calibration_failed", expect.objectContaining({ when: "tap", reason: "screen_moving", tries: 1, had_travel: false })])
  } finally {
    setStatsSink(undefined)
  }
}, 20_000)

test("a tap with the default travel still (measuring failed) clicks nothing where the pointer is not seen, and gives the command to measure it", async () => {
  for (const pc of [false, true]) {
    writeFileSync(file(), JSON.stringify(MAIN))
    const { fake, sent } = phone(X, "sheet")
    Object.assign(fake, { pc, thousandths: async (x: number, y: number) => [x, y] })
    expect(await fake.verify()).toBe(true)
    const error = await fake.tap(500, 500).catch((e: unknown) => e)
    expect(codeOf(error)?.code).toBe("pointer_unseen")
    expect((error as Error).message).toContain("manina iphone pointer main measure")
    expect(sent).not.toContain("click")
  }
}, 30_000)

test("an already homed pointer waits for its first move on a slow mirror, even with a ticking icon", async () => {
  writeFileSync(file(), JSON.stringify(MAIN))
  const { fake, sent } = phone(X, "still", { lag: 2066, tick: [850, 400] })
  Object.assign(fake, { fps: 30, settleMs: 300, homedAt: { moves: 0, time: Date.now() } })
  const measured = await fake.remeasure()
  expect(close(measured.travel, X, 3)).toBe(true)
  expect((fake as Record<string, any>).pictureLag).toBeGreaterThanOrEqual(2066)
  expect(sent.filter(s => s.startsWith("move "))).toHaveLength(7)
  expect(sent).not.toContain("click")
})

test("a sideways phone needs a fit on both axes, in exactly one direction", () => {
  const samples = [[33, 294], [169, 294], [101, 147], [101, 441]].map(([dx, dy]) => ({
    units: [dx!, dy!] as [number, number],
    seen: [dy! * 1000 / X[1], 1000 - (dx! - X[0]) * 1000 / X[2]] as [number, number],
  }))
  expect(pointerTurn(samples)).toBe("right")
  expect(pointerTurn(samples.map(({ units, seen: [x, y] }) => ({ units, seen: [1000 - x, 1000 - y] })))).toBe("left")
  expect(pointerTurn(samples.slice(0, 2))).toBeUndefined()
  expect(pointerTurn(samples.map(s => ({ ...s, seen: [s.seen[0], 500] })))).toBeUndefined()
  samples[0]!.seen[0] -= 150
  expect(pointerTurn(samples)).toBeUndefined()
})

test("a quarter turn restarts measurement and needs fresh evidence after reconnecting", async () => {
  writeFileSync(file(), JSON.stringify(MAIN))
  const { fake, sent } = phone(X)
  const inside = fake as Record<string, any>
  const pointer = inside.pointer
  const run = pointer.run
  pointer.run = async (command: string, args: string) => {
    if (pointer.turn === "right") return run(command, args)
    if (command === "home") {
      await run("home", "")
      return run("move", "-50 984 10")
    }
    const [dx, dy] = args.split(" ").map(Number)
    if (command === "move") return run(command, `${dy} ${-dx!} 10`)
    return run(command, args)
  }
  const measured = await fake.remeasure()
  expect(close(measured.travel, X, 3)).toBe(true)
  expect(pointer.turn).toBe("right")
  expect(sent).not.toContain("click")
  expect(fake.calibration()).toBe("auto")
  expect(phone(X).fake.calibration()).toBe("default")
})

test("a picture that comes much later than the computer's usual lag is waited for, and the travel is measured", async () => {
  for (const lag of [600, 1200]) {
    writeFileSync(file(), JSON.stringify(MAIN))
    const { fake } = phone(X, "still", { lag })
    Object.assign(fake, { settleMs: 300 })
    const measured = await fake.remeasure()
    expect(close(measured.travel, X, 3)).toBe(true)
  }
}, 30_000)

test("on a PC, a tap waits for a picture that comes late, with no measurement in the session, and is confirmed", async () => {
  writeFileSync(file(), JSON.stringify({ ...MAIN, measured: X }))
  const { fake, sent } = phone(X, "still", { lag: 1200 })
  Object.assign(fake, { pc: true, pictureLag: 250, hostLag: 250, thousandths: async (x: number, y: number) => [x, y] })
  expect(await fake.verify()).toBe(true)
  await fake.tap(700, 600)
  expect(fake.aim.notFound + fake.aim.gaveUp).toBe(0)
  expect(sent.filter((line) => line === "click")).toHaveLength(1)
}, 30_000)

test("on a PC, a pointer lifted at the bottom edge is clicked on the place, not where the lift left it", async () => {
  // As on our test iPhone 15 over a PC: a tab at the bottom, the pointer not seen on its first pictures there, lifted;
  // then a late picture from before the lift shows it on the tab (`late`), or it shows nowhere after the lift either.
  // Clicked where the lift left it, the click went 7% of the screen above the tab.
  for (const after of ["late", "unseen"] as const) {
    writeFileSync(file(), JSON.stringify({ ...MAIN, measured: X }))
    let hides = 0
    const hidden = (p: [number, number]) => (after === "unseen" ? p[1] > 820 : Math.abs(p[1] - 940) < 20 && hides-- > 0)
    const { fake, sent, at } = phone(X, "still", { lag: 450, hidden })
    Object.assign(fake, { pc: true, pictureLag: 250, hostLag: 250, thousandths: async (x: number, y: number) => [x, y] })
    expect(await fake.verify()).toBe(true)
    let clicked: [number, number] | undefined
    const pointer = (fake as Record<string, any>).pointer
    const run = pointer.run
    pointer.run = async (command: string, args: string) => {
      if (command === "click") clicked = at()
      return run(command, args)
    }
    hides = 3
    if (after === "unseen") {
      await expect(fake.tap(500, 940)).rejects.toThrow()
      expect(sent).not.toContain("click")
      continue
    }
    await fake.tap(500, 940)
    expect(sent.some((line) => /^move 0 -\d+ 10$/.test(line))).toBe(true)
    expect(sent.filter((line) => line === "click")).toHaveLength(1)
    expect(Math.abs(clicked![1] - 940)).toBeLessThan(15)
  }
  // On a Mac the pointer may still be hidden after lifting it.
  writeFileSync(file(), JSON.stringify({ ...MAIN, measured: X }))
  const mac = phone(X, "still", { hidden: (p) => p[1] > 820 })
  Object.assign(mac.fake, { thousandths: async (x: number, y: number) => [x, y] })
  expect(await mac.fake.verify()).toBe(true)
  await expect(mac.fake.tap(500, 940)).rejects.toThrow()
  const lift = mac.sent.findIndex((line) => /^move 0 -\d+ 10$/.test(line))
  expect(lift).toBeGreaterThan(-1)
  expect(mac.sent).not.toContain("click")
}, 30_000)

test("on a PC, a tap at the bottom edge aims from home, not from where the last tap left the pointer; a Mac's as before", async () => {
  // On our test iPhone 15 over a PC, aims at a tab bar from the last tab were never confirmed (0 in 30) and the tap
  // took a second aim from home; from home, 16 in 16.
  for (const pc of [true, false]) {
    writeFileSync(file(), JSON.stringify({ ...MAIN, measured: X }))
    const { fake, sent } = phone(X)
    Object.assign(fake, { pc, ...(pc ? { pictureLag: 250, hostLag: 250 } : {}), thousandths: async (x: number, y: number) => [x, y] })
    expect(await fake.verify()).toBe(true)
    await fake.tap(300, 930)
    const before = sent.length
    await fake.tap(700, 930)
    expect(sent.slice(before).includes("home")).toBe(pc)
    expect(sent.at(-1)).toBe("click")
  }
}, 30_000)

test("a late pointer on a PC settles even when each new picture differs by a few pixels", async () => {
  writeFileSync(file(), JSON.stringify({ ...MAIN, measured: X }))
  const { fake } = phone(X)
  let frames = 0
  Object.assign(fake, {
    pc: true, pictureLag: 250, hostLag: 250,
    frame: async () => Uint8Array.of(++frames),
    gray: async (frame: Uint8Array) => {
      const data = new Uint8Array(100 * 200)
      if (frame[0]) data.fill(255, 0, 16) // The pointer left the corner.
      data[500] = frame[0]! % 2 ? 100 : 0
      return { data, width: 100, height: 200 }
    },
  })
  const inside = fake as Record<string, any>
  await inside.pictureChanged(Uint8Array.of(0), Date.now() - 750, () => {
    if (frames > 25) throw new Error("still waiting for a stationary pointer")
  }, [0, 0])
  expect(inside.pictureLag).toBeGreaterThan(750)
})

test("on a PC, a mark that changes by itself every second is not taken for the pointer, and does not make every wait longer", async () => {
  // As the Home Screen's Clock icon on our test iPhone 15 over a PC: its second hand moved after the pointer was sent,
  // that change was taken for the pointer up to 1.3 s after the move, and every later wait was made that long.
  writeFileSync(file(), JSON.stringify({ ...MAIN, measured: X }))
  const { fake, sent } = phone(X, "still", { lag: 450, tick: [850, 400] })
  Object.assign(fake, { pc: true, pictureLag: 250, hostLag: 250, thousandths: async (x: number, y: number) => [x, y] })
  expect(await fake.verify()).toBe(true)
  const inside = fake as Record<string, any>
  for (const [x, y] of [[300, 600], [700, 300], [400, 800], [600, 500]] as const) {
    inside.lastAt = undefined
    await fake.tap(x, y)
  }
  expect(inside.pictureLag).toBe(250)
  expect(sent.filter((line) => line === "click")).toHaveLength(4)
}, 30_000)

test("on a PC, taps that move nothing undo the check, and the next command says plainly that nothing reaches the iPhone", async () => {
  // As on our test PC: the server said the iPhone listened to the keyboard and pointer while nothing it sent reached
  // the phone, and every tap clicked nothing.
  for (const pc of [true, false]) {
    writeFileSync(file(), JSON.stringify({ ...MAIN, measured: X }))
    const { fake } = phone(X)
    Object.assign(fake, { pc, ...(pc ? { pictureLag: 250, hostLag: 250 } : {}), thousandths: async (x: number, y: number) => [x, y] })
    expect(await fake.verify()).toBe(true)
    await fake.tap(300, 600)
    // From now on nothing sent reaches the phone.
    const pointer = (fake as Record<string, any>).pointer
    pointer.run = async () => {}
    await expect(fake.tap(700, 400)).rejects.toThrow()
    await expect(fake.tap(400, 300)).rejects.toThrow()
    const again = await fake.verify().catch((error: Error) => error)
    if (pc) {
      expect(again).toBeInstanceOf(Error)
      expect((again as Error).message).toContain("nothing sent from this computer reached iphone:main")
      expect([fake.status().keyboard, fake.status().stage]).toEqual([false, expect.stringContaining("nothing sent from this computer reached")])
    } else expect(again).toBe(true)
  }
}, 30_000)

test("`manina iphone pointer NAME measure` goes to the Home Screen first", async () => {
  writeFileSync(file(), JSON.stringify(MAIN))
  const { fake, state } = phone(X)
  const measured = await fake.remeasure()
  expect(state.homes).toBe(1)
  expect(close(measured.travel, X, 3)).toBe(true)
})

test("a failed measurement requires a new look even at the last tap's coordinates", async () => {
  writeFileSync(file(), JSON.stringify(MAIN))
  const { fake, sent, state } = phone(X, "sheet")
  Object.assign(fake, { thousandths: async (x: number, y: number) => [x, y] })
  expect(await fake.verify()).toBe(true)
  await fake.tap(500, 500).catch(() => {})
  expect(fake.calibration()).toBe("failed")
  state.screen = "still"
  await fake.tap(500, 500)
  expect(sent.filter((s) => s === "click")).toHaveLength(1)
  // Another pointer moves the cursor while the screen hides it.
  state.screen = "sheet"
  await (fake as any).pointer.run("move", "0 80 10")
  const error = await fake.tap(500, 500).catch((e: unknown) => e)
  expect(sent.filter((s) => s === "click")).toHaveLength(1)
  expect(codeOf(error)?.code).toBe("pointer_unseen")
}, 30_000)

test("an approximate measurement never replaces a travel measured exactly", () => {
  // Measured exactly before: it stays (a re-measure while the pointer was not seen saved -2 835 1644 over 1 529 947).
  expect(approximateReplaces("measured", false)).toBe(false)
  expect(approximateReplaces("measured", undefined)).toBe(false)
  // Approximate before, the default, or nothing of this phone's: the approximate line is still the better start.
  expect(approximateReplaces("measured", true)).toBe(true)
  expect(approximateReplaces("default")).toBe(true)
})

/** A pointer that lands up to `units` off where it was sent, the same way each time the test runs. */
function shaky(units: number): () => number {
  let seed = 7
  return () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * units
}

test("a pointer that lands unevenly gets an approximate travel, which a travel measured exactly is never replaced by", async () => {
  type Measures = { measure(budget?: number): Promise<{ travel: Travel }>; travel(): readonly number[]; calibration(): string }
  // Nothing of this phone's yet: the approximate line is saved, as before.
  writeFileSync(file(), JSON.stringify(MAIN))
  await (phone(X, "still", { jitter: shaky(14) }).fake as unknown as Measures).measure()
  expect(raw().approximate).toBe(true)
  expect(close(raw().measured, X, 12)).toBe(true)
  // Measured exactly before: measuring again comes out approximate, is said, and the exact travel stays, saved and in use.
  writeFileSync(file(), JSON.stringify({ ...MAIN, measured: [1, 529, 947] }))
  const again = phone(X, "still", { jitter: shaky(14) }).fake as unknown as Measures
  const error = await again.measure().then(() => undefined, (e: Error) => e)
  expect(error?.message).toContain("only approximately")
  expect(error?.message).toContain("the measured 1 529 947 is kept")
  expect(raw().measured).toEqual([1, 529, 947])
  expect(raw().approximate).toBeUndefined()
  expect(again.travel()).toEqual([1, 529, 947])
  expect(again.calibration()).toBe("auto")
  // An approximate travel saved before is still replaced by a new approximate one.
  writeFileSync(file(), JSON.stringify({ ...MAIN, measured: [1, 529, 947], approximate: true }))
  await (phone(X, "still", { jitter: shaky(14) }).fake as unknown as Measures).measure()
  expect(close(raw().measured, X, 12)).toBe(true)
}, 30_000)
