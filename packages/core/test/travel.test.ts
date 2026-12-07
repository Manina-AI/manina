import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { IPhone } from "../src/device/iphone/phone.ts"
import { aimOff, fitAmong, fitTravel, landed, plausible, unitsTo, type Travel } from "../src/device/iphone/travel.ts"
import type { Gray } from "../src/pixels.ts"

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
 * at each look (`still`, `moving`: a video, `sheet`: something that hides the pointer). Its keyboard was checked.
 */
function phone(real: Travel, screen: "still" | "moving" | "sheet" = "still", { hidden }: { hidden?: (at: [number, number]) => boolean } = {}) {
  const [w, h] = [240, 520]
  const sent: string[] = []
  let units: [number, number] = [0, 0]
  let looks = 0
  const at = (): [number, number] => [
    Math.min(1000, Math.max(0, ((units[0] - real[0]) * 1000) / real[1])),
    Math.min(1000, Math.max(0, (units[1] * 1000) / real[2])),
  ]
  const picture = (): Gray => {
    const data = new Uint8Array(w * h)
    // A still screen with some rows of icons on it, or one that changes from look to look.
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = screen === "moving" ? (x * 7 + y * 3 + looks * 37) % 256 : (Math.floor(y / 40) % 2) * 60 + 40
    looks++
    if (screen !== "sheet" && !hidden?.(at())) {
      const [cx, cy] = [(at()[0] * w) / 1000, (at()[1] * h) / 1000]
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
    radio: { status: { ready: true, phone: "A", radio: "powered on", advertising: true, stage: "" }, owners: () => {}, deny: () => {} },
    input: async (line: string) => {
      sent.push(line)
      const [command, dx, dy] = line.split(" ")
      if (command === "home") units = [0, 0]
      else if (command === "move") units = [units[0] + Number(dx), units[1] + Number(dy)]
      // At an edge the pointer stops: units sent past it are lost, as on the phone.
      const [x, y] = at()
      units = [real[0] + (x * real[1]) / 1000, (y * real[2]) / 1000]
    },
    frame: async () => new Uint8Array(),
    gray: async () => picture(),
  })
  return { fake, sent }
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
  // Four left: nothing more is left out.
  expect(fitAmong([...samples.slice(0, 3), { units: [190, 258], seen: [800, 900] }])!.off).toBeGreaterThan(5)
  expect([landed([1, 2, 3, Infinity]), landed([1, 2, Infinity, Infinity]), landed([1, 2, 7, 3]), landed([1, 2, 3])]).toEqual([true, false, false, true])
})

test("a place where the pointer does not show (over an icon) is left out, and the travel is measured from the others", async () => {
  writeFileSync(file(), JSON.stringify(MAIN))
  const { fake } = phone(X, "still", { hidden: ([x, y]) => Math.abs(x - 500) < 40 && Math.abs(y - 750) < 40 })
  expect(await moves(fake)).toBe(true)
  expect(close(raw().measured, X, 3)).toBe(true)
})

test("a command that only looks (`screen`, `wait`) never measures: it is as quick as before", async () => {
  writeFileSync(file(), JSON.stringify(MAIN))
  const { fake, sent } = phone(X)
  for (let command = 0; command < 3; command++) expect(await fake.verify()).toBe(true)
  expect([sent, raw().measured, fake.status().pointer!.from]).toEqual([[], undefined, "default"])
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

test("a screen that moves, or hides the pointer, saves nothing: tried again at later commands, three times at most", async () => {
  for (const screen of ["moving", "sheet"] as const) {
    writeFileSync(file(), JSON.stringify(MAIN))
    const { fake, sent } = phone(X, screen)
    for (let command = 0; command < 3; command++) expect(await moves(fake)).toBe(true)
    // Three tries, at three commands: none after that (each command sends its own home and move only).
    const tried = sent.length
    expect(tried).toBeGreaterThan(6)
    for (let command = 0; command < 2; command++) expect(await moves(fake)).toBe(true)
    expect([sent.length, (fake as Record<string, unknown>).measureTries]).toEqual([tried + 4, 3])
    expect(raw().measured).toBeUndefined()
    expect(fake.status().pointer).toMatchObject({ travel: [-71, 543, 1177], from: "default", note: expect.stringContaining("not measured") })
    expect(fake.status().pointer!.note).toContain(screen === "moving" ? "moved by itself" : "showed at 0 of 4 places")
    expect(fake.status().pointer!.note).toContain("not tried again until the server restarts")
  }
})

test("numbers set by hand are not measured over; `default` goes back to measuring; `measure` measures on request", async () => {
  writeFileSync(file(), JSON.stringify({ ...MAIN, pointer: [-64, 493, 1066] }))
  const { fake, sent } = phone(X)
  expect(await moves(fake)).toBe(true)
  expect(sent.length).toBe(2)
  expect(fake.status().pointer).toEqual({ travel: [-64, 493, 1066], from: "saved" })
  // On request: measured and kept, and still the numbers set by hand are the ones in use.
  const asked = await fake.remeasure()
  expect(close(asked.travel, X, 3)).toBe(true)
  // Three of the four places tested in the last round (-1: the one not aimed at), each within 6 units.
  expect(asked.off.filter((units) => units >= 0).length).toBeGreaterThanOrEqual(3)
  expect(asked.off.every((units) => units < 6)).toBe(true)
  // With the numbers set by hand, the first round's aim was off (the iPhone 12's numbers on an iPhone X).
  expect(asked.before).toMatchObject({ travel: [-64, 493, 1066] })
  expect(Math.max(...asked.before.off)).toBeGreaterThan(6)
  expect(raw()).toMatchObject({ pointer: [-64, 493, 1066], measured: asked.travel })
  expect(fake.status().pointer!.from).toBe("saved")
  // `default`: both dropped, and the next command measures.
  fake.setPointer(undefined)
  expect(raw().pointer).toBeUndefined()
  expect(raw().measured).toBeUndefined()
  expect(await moves(fake)).toBe(true)
  expect(fake.status().pointer!.from).toBe("measured")
})

test("the 15 Pro Max's own travel measures as itself; a slower tracking speed as a larger one", async () => {
  writeFileSync(file(), JSON.stringify(MAIN))
  const main = phone([-66, 550, 1207])
  expect(await moves(main.fake)).toBe(true)
  expect(close(raw().measured, [-66, 550, 1207], 3)).toBe(true)
  writeFileSync(file(), JSON.stringify(MAIN))
  const slow = phone([-90, 700, 1505])
  expect(await moves(slow.fake)).toBe(true)
  expect(close(raw().measured, [-90, 700, 1505], 4)).toBe(true)
})

test("the first aim far off three taps in a row measures the travel again at the next command", async () => {
  writeFileSync(file(), JSON.stringify({ ...MAIN, measured: [-71, 543, 1177] }))
  // The person made the pointer faster: the measured travel is no longer this phone's.
  const { fake, sent } = phone([-50, 420, 905])
  expect(await fake.verify()).toBe(true)
  expect(sent).toEqual([])
  const tap = (fake as unknown as { point(x: number, y: number): Promise<unknown> }).point.bind(fake)
  for (let i = 0; i < 3; i++) await tap(500, 700)
  expect(await moves(fake)).toBe(true)
  expect(close(raw().measured, [-50, 420, 905], 3)).toBe(true)
}, 10_000)
