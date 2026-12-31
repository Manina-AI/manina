import { expect, test } from "bun:test"
import { liveRecipe, type LiveRecipe, type LiveSeen } from "@manina/contracts"
import { askReason, askState, aim, judgeUntil, guideContext, guideNote, guidePoint, heading, openAround, live, liveMemory, LIVE_TTL_MS, type LiveHands, type LiveTouch } from "../src/live.ts"
import { learnLive, type LearnLook } from "../src/live-learn.ts"
import { viewChanged } from "../src/shot.ts"
import { fastClockInTests } from "./clock.ts"

fastClockInTests()

/** A joystick pushed from one thing toward another, and a button held: the stick and the button were learned. */
const game: LiveRecipe = liveRecipe.parse({
  version: 1,
  targets: { hero: "the player", enemy: "the nearest enemy" },
  at: { stick: [0.15, 0.8], fire: [0.87, 0.8] },
  pointers: [
    { id: 1, drag: { anchor: "stick", from: "hero", to: "enemy", stop: 0.05 } },
    { id: 2, hold: "fire" },
  ],
  until: "the room is cleared",
})

const seen = (points: Record<string, [number, number]>): LiveSeen => ({
  points: Object.fromEntries(Object.entries(points).map(([k, [x, y]]) => [k, { x, y, confidence: 0.8 }])),
})

/** The model's time, in slices: the test clock moves on at each sleep, and the pointers' ticks come in between. */
const think = async (ms: number, signal?: AbortSignal) => {
  for (let left = ms; left > 0; left -= 10) {
    // Given up when the session is over, as a real call is.
    signal?.throwIfAborted()
    await Bun.sleep(Math.min(10, left))
  }
}

/** Hands that answer from a script of what the model sees, and write down every touch with its time. */
function hands(answers: (LiveSeen | Error)[], modelMs = 150) {
  const touches: { at: number; fingers: LiveTouch[] }[] = []
  const started = Date.now()
  let n = 0
  const h: LiveHands = {
    see: async (_recipe, signal) => {
      await think(modelMs, signal)
      const answer = answers[Math.min(n++, answers.length - 1)]!
      if (answer instanceof Error) throw answer
      return { ...answer, width: 720, height: 360 }
    },
    touch: async (fingers) => void touches.push({ at: Date.now() - started, fingers }),
  }
  return { h, touches, calls: () => n }
}
const xs = (touches: { fingers: LiveTouch[] }[], id: 1 | 2) => touches.flatMap(t => t.fingers).filter((f): f is { id: 1 | 2; x: number; y: number } => f.id === id && "x" in f).map(f => f.x)

test("a recipe names only things it has, always asks the model for one, and takes no other field", () => {
  expect(() => liveRecipe.parse({ version: 1, targets: { a: "a thing" }, pointers: [{ id: 1, hold: "b" }] })).toThrow(/not under targets, at or ask/)
  expect(() => liveRecipe.parse({ version: 1, targets: {}, at: { a: [0.5, 0.5] }, pointers: [{ id: 1, hold: "a" }] })).toThrow(/1 to 8 targets/)
  expect(() => liveRecipe.parse({ version: 1, targets: { a: "a thing" }, at: { a: [0.5, 0.5] }, pointers: [{ id: 1, hold: "a" }] })).toThrow(/one of them/)
  expect(() => liveRecipe.parse({ version: 1, targets: { a: "a thing" }, pointers: [{ id: 1, hold: "a", x: 0.5 }] })).toThrow()
  expect(() => liveRecipe.parse({ version: 1, targets: { a: "a thing" }, pointers: [{ id: 3, hold: "a" }] })).toThrow()
})

test("a lever is pushed from one thing toward another, as far up as sideways on a wide picture", () => {
  const right = aim(game, seen({ hero: [0.5, 0.5], enemy: [0.9, 0.5] }), 2, liveMemory())
  expect(right.map(a => [a.id, a.verb, a.angle])).toEqual([[1, "drag", 0], [2, "hold", undefined]])
  expect(right[0]!.from).toEqual([0.15, 0.8])
  expect(right[0]!.at[0]).toBeCloseTo(0.21)
  expect(right[0]!.at[1]).toBeCloseTo(0.8)
  // Straight up: the same 0.06 of the width is 0.12 of the height of a 2:1 picture.
  const up = aim(game, seen({ hero: [0.5, 0.5], enemy: [0.5, 0.1] }), 2, liveMemory())
  expect(up[0]!.angle).toBe(90)
  expect(up[0]!.at[0]).toBeCloseTo(0.15)
  expect(up[0]!.at[1]).toBeCloseTo(0.68)
  // gain -1 pushes the other way.
  const away = liveRecipe.parse({ ...game, pointers: [{ id: 1, drag: { anchor: "stick", from: "hero", to: "enemy", gain: -1 } }] })
  expect(aim(away, seen({ hero: [0.5, 0.5], enemy: [0.9, 0.5] }), 2, liveMemory())[0]!.angle).toBe(180)
})

test("within stop the lever rests on its anchor; a thing not in sight leaves that pointer to its next rule", () => {
  const near = aim(game, seen({ hero: [0.5, 0.5], enemy: [0.52, 0.5] }), 2, liveMemory())
  expect(near[0]!.at).toEqual([0.15, 0.8])
  expect(near[0]!.angle).toBeUndefined()
  const blind = aim(game, seen({ hero: [0.5, 0.5] }), 2, liveMemory())
  expect(blind.map(a => a.id)).toEqual([2])
  const next = liveRecipe.parse({ ...game, targets: { ...game.targets, door: "the door" }, pointers: [...game.pointers, { id: 1, drag: { anchor: "stick", from: "hero", to: "door" } }] })
  expect(aim(next, seen({ hero: [0.5, 0.5], door: [0.5, 0.9] }), 2, liveMemory()).map(a => [a.id, a.thing, a.angle])).toEqual([[2, "fire", undefined], [1, "door", -90]])
})

test("a tap is made when its thing comes into sight, or every so often", () => {
  const recipe = liveRecipe.parse({ version: 1, targets: { skip: "the Skip button" }, pointers: [{ id: 1, tap: "skip" }] })
  const m = liveMemory()
  const there = seen({ skip: [0.5, 0.9] })
  expect(aim(recipe, there, 0.5, m, 1000)).toHaveLength(1)
  expect(aim(recipe, there, 0.5, m, 1200)).toHaveLength(0)
  expect(aim(recipe, seen({}), 0.5, m, 1400)).toHaveLength(0)
  expect(aim(recipe, there, 0.5, m, 1600)).toHaveLength(1)
  const often = liveRecipe.parse({ version: 1, targets: { key: "the key" }, pointers: [{ id: 2, tap: "key", every: 500 }] })
  const m2 = liveMemory()
  expect([0, 200, 500, 900, 1000].map(t => aim(often, seen({ key: [0.5, 0.5] }), 1, m2, 10_000 + t).length)).toEqual([1, 0, 1, 0, 1])
})

test("a session keeps both pointers down between answers, and ends when the screen shows its until", async () => {
  const fight = seen({ hero: [0.5, 0.5], enemy: [0.9, 0.5] })
  const { h, touches, calls } = hands([fight])
  let asked = 0
  h.done = async (until) => (expect(until).toBe("the room is cleared"), ++asked >= 2)
  const end = await live(game, h, { watchMs: 300 })
  expect(end.why).toBe("until")
  expect(asked).toBe(2)
  expect(end.calls).toBe(calls())
  // The lever goes down on its anchor first, then is pushed; the button is held from the first answer on.
  expect(touches[0]!.fingers).toEqual([{ id: 1, x: 0.15, y: 0.8 }, { id: 2, x: 0.87, y: 0.8 }])
  expect(xs(touches, 1)[1]).toBeCloseTo(0.21)
  expect(touches.at(-1)!.fingers).toEqual([{ id: 1, up: true }, { id: 2, up: true }])
  // Pointers that do not move are sent again, so the phone keeps them down; never lifted before the end.
  expect(touches.slice(0, -1).every(t => t.fingers.every(f => !("up" in f)))).toBe(true)
})

test("with no answer for the ttl every pointer is lifted, and put down again when the model answers", async () => {
  const fight = seen({ hero: [0.5, 0.5], enemy: [0.9, 0.5] })
  let n = 0
  let back = Infinity
  const touches: { at: number; fingers: LiveTouch[] }[] = []
  const started = Date.now()
  const h: LiveHands = {
    // The second answer takes ten times as long as the first: the model is away.
    see: async (_recipe, signal) => {
      await think(++n === 2 ? 1500 : 150, signal)
      if (n === 2) back = Date.now() - started
      return { ...fight, width: 720, height: 360 }
    },
    touch: async (fingers) => void touches.push({ at: Date.now() - started, fingers }),
  }
  await live(game, h, { seconds: 60 })
  const lifted = touches.find(t => t.fingers.some(f => "up" in f))!
  expect(lifted.fingers).toEqual([{ id: 1, up: true }, { id: 2, up: true }])
  // Not before the ttl, and well before the model is back: late is three of its usual gaps, here its first answer's.
  expect(lifted.at).toBeGreaterThanOrEqual(LIVE_TTL_MS)
  expect(lifted.at).toBeLessThan(back)
  const again = touches.find(t => t.at > lifted.at && t.fingers.some(f => "x" in f))
  expect(again).toBeDefined()
  expect(touches.at(-1)!.fingers.every(f => "up" in f)).toBe(true)
})

test("a model that answers every 0.6 s is not late after 1 s; a recipe's ttl says otherwise", async () => {
  const fight = seen({ hero: [0.5, 0.5], enemy: [0.9, 0.5] })
  const lifts = (touches: { fingers: LiveTouch[] }[]) => touches.slice(0, -1).filter(t => t.fingers.some(f => "up" in f)).length
  // Late is three of the model's usual gaps between answers: the pointers stay down from answer to answer.
  const slow = hands([fight], 600)
  await live(game, slow.h, { seconds: 30 })
  expect(slow.calls()).toBeGreaterThan(3)
  expect(lifts(slow.touches)).toBe(0)
  // A recipe that says 0.3 s has them lifted between two such answers.
  const strict = hands([fight], 600)
  await live(liveRecipe.parse({ ...game, ttl: 0.3 }), strict.h, { seconds: 30 })
  expect(lifts(strict.touches)).toBeGreaterThan(0)
  expect(() => liveRecipe.parse({ ...game, ttl: 0.1 })).toThrow()
})

test("a model that slows to 4 s an answer does not keep the pointers down for 12 s: 3 s at most, unless the recipe says so", async () => {
  const fight = seen({ hero: [0.5, 0.5], enemy: [0.9, 0.5] })
  const lifts = (touches: { fingers: LiveTouch[] }[]) => touches.slice(0, -1).filter(t => t.fingers.some(f => "up" in f)).length
  // Three of its usual gaps would be 12 s: the pointers are lifted between two answers all the same.
  const slow = hands([fight], 4000)
  await live(game, slow.h, { seconds: 240 })
  expect(slow.calls()).toBeGreaterThan(2)
  expect(lifts(slow.touches)).toBeGreaterThan(0)
  // A recipe for a screen that slow says how long it holds.
  const said = hands([fight], 4000)
  await live(liveRecipe.parse({ ...game, ttl: 30 }), said.h, { seconds: 240 })
  expect(said.calls()).toBeGreaterThan(2)
  expect(lifts(said.touches)).toBe(0)
})

test("a touch that fails ends the whole session: no look and no check goes on behind it, and the lift is sent", async () => {
  const fight = seen({ hero: [0.5, 0.5], enemy: [0.9, 0.5] })
  const { h, touches, calls } = hands([fight])
  let sent = 0
  let checks = 0
  const record = h.touch
  h.touch = async (fingers) => {
    await record(fingers)
    if (++sent === 3) throw new Error("the iPhone changed during a touch")
  }
  h.done = async (_until, signal) => (checks++, await think(200, signal), false)
  await expect(live(game, h, { watchMs: 100 })).rejects.toThrow("the iPhone changed during a touch")
  // What was down is lifted after the failure, by a report of its own.
  expect(touches.at(-1)!.fingers).toEqual([{ id: 1, up: true }, { id: 2, up: true }])
  // The model and the planner are not asked again: a session that failed bills nothing more.
  const [looks, looked] = [calls(), checks]
  await think(3000)
  expect(calls()).toBeLessThanOrEqual(looks + 1)
  expect(checks).toBeLessThanOrEqual(looked + 1)
})

test("the pointers lift when the time is up, not when a look or an until check on its way returns", async () => {
  const fight = seen({ hero: [0.5, 0.5], enemy: [0.9, 0.5] })
  const touches: { at: number; fingers: LiveTouch[] }[] = []
  const started = Date.now()
  let n = 0
  let back = false
  const h: LiveHands = {
    // The model answers, then is away for longer than the session lasts and does not hear the stop.
    see: async () => {
      await think(++n > 3 ? 60_000 : 150)
      if (n > 3) back = true
      return { ...fight, width: 720, height: 360 }
    },
    touch: async (fingers) => void touches.push({ at: Date.now() - started, fingers }),
    done: async () => (await think(60_000), false),
  }
  const end = await live(liveRecipe.parse({ ...game, ttl: 30 }), h, { seconds: 4, watchMs: 100 })
  expect(end.why).toBe("seconds")
  expect(back).toBe(false)
  expect(touches.at(-1)!.fingers).toEqual([{ id: 1, up: true }, { id: 2, up: true }])
  expect(touches.at(-1)!.at).toBeLessThan(4000 + 200)
})

test("with none of the recipe's targets in sight no rule acts, not even one whose things were all learned", () => {
  // A fire button learned at its place, tapped twice a second: on another screen that place is something else.
  const recipe = liveRecipe.parse({ version: 1, targets: { hero: "the player" }, at: { fire: [0.87, 0.8] }, pointers: [{ id: 2, tap: "fire", every: 500 }, { id: 1, hold: "fire" }] })
  expect(aim(recipe, seen({ hero: [0.5, 0.5] }), 2, liveMemory()).map(a => [a.id, a.verb])).toEqual([[2, "tap"], [1, "hold"]])
  expect(aim(recipe, seen({}), 2, liveMemory())).toEqual([])
  expect(aim(recipe, { points: { hero: undefined } }, 2, liveMemory())).toEqual([])
})

test("a model call that fails lifts the pointers and is the session's error", async () => {
  const fight = seen({ hero: [0.5, 0.5], enemy: [0.9, 0.5] })
  const { h, touches } = hands([fight, new Error("402 insufficient_balance")])
  await expect(live(game, h)).rejects.toThrow("insufficient_balance")
  expect(touches.at(-1)!.fingers).toEqual([{ id: 1, up: true }, { id: 2, up: true }])
})

test("a thing carried travels to its mark step by step, is let go there, and is not picked up again", async () => {
  const recipe = liveRecipe.parse({ version: 1, targets: { icon: "the Notes icon", spot: "the empty spot on the dock" }, pointers: [{ id: 1, drag: { anchor: "icon", to: "spot" } }] })
  // The model finds the icon where the pointer has it: at the spot from the third answer on.
  const before = seen({ icon: [0.2, 0.2], spot: [0.8, 0.2] })
  const after = seen({ icon: [0.8, 0.2], spot: [0.8, 0.2] })
  const { h, touches } = hands([before, before, after])
  await live(recipe, h, { seconds: 4 })
  const path = xs(touches, 1)
  expect(path[0]).toBe(0.2)
  expect(path.at(-1)).toBeCloseTo(0.8)
  // No jump: it is carried there in many small steps, then lifted once.
  expect(path.length).toBeGreaterThan(10)
  expect(Math.max(...path.slice(1).map((x, i) => x - path[i]!))).toBeLessThan(0.06)
  expect(touches.filter(t => t.fingers.some(f => "up" in f))).toHaveLength(1)
})

test("a pinch puts both pointers on a thing and moves them apart", async () => {
  const recipe = liveRecipe.parse({ version: 1, targets: { map: "the map" }, pointers: [{ pinch: "map", scale: 2 }] })
  const { h, touches } = hands([seen({ map: [0.5, 0.5] })])
  await live(recipe, h, { seconds: 2 })
  expect(touches[0]!.fingers).toEqual([{ id: 1, x: 0.42, y: 0.5 }, { id: 2, x: 0.58, y: 0.5 }])
  expect(Math.min(...xs(touches, 1))).toBeCloseTo(0.34)
  expect(Math.max(...xs(touches, 2))).toBeCloseTo(0.66)
  // Done once: the thing has not gone out of sight and come back.
  expect(touches.filter(t => t.fingers.some(f => f.id === 1 && "up" in f))).toHaveLength(1)
})

test("learning keeps the place of a thing that stays put and asks again for one that moves", () => {
  const draft = liveRecipe.parse({
    version: 1,
    targets: { stick: "the virtual joystick", fire: "the attack button", hero: "the player", enemy: "the nearest enemy", door: "the exit" },
    pointers: [{ id: 1, drag: { anchor: "stick", from: "hero", to: "enemy" } }, { id: 2, hold: "fire" }, { id: 1, drag: { anchor: "stick", from: "hero", to: "door" } }],
  })
  const looks: LearnLook[] = [0, 1, 2, 3, 4, 5].map(n => ({
    moved: n > 0, aspect: 2,
    points: {
      stick: { x: 0.15 + 0.01 * (n % 2), y: 0.8, sure: true },
      // Found at its place in four pictures of six, unsure in two: the same place again and again is the check.
      fire: n === 2 || n === 4 ? { x: 0.5, y: 0.3, sure: false } : { x: 0.87, y: 0.8, sure: n % 2 === 0 },
      // It stays in the middle of the screen, and still it is asked for: the lever is led from it.
      hero: { x: 0.5, y: 0.5, sure: true },
      enemy: { x: 0.2 + 0.1 * n, y: 0.3, sure: true },
      door: { x: 0.1 * n, y: 0.9 - 0.15 * n, sure: false },
    },
  }))
  const learned = learnLive(draft, looks)
  expect(learned.live).toBe(true)
  expect(learned.recipe!.at).toEqual({ stick: [0.16, 0.8], fire: [0.87, 0.8] })
  expect(Object.keys(learned.recipe!.targets)).toEqual(["hero", "enemy", "door"])
  expect(learned.things.door!.kept).toBe("not found")
  expect(learned.why).toBe("the model does not find: door")
  // A screen that stood still (a quiet moment) is learned from all the same, and said.
  const quiet = learnLive(draft, looks.map(l => ({ ...l, moved: false })))
  expect(quiet.live).toBe(false)
  expect(quiet.recipe!.at).toEqual({ stick: [0.16, 0.8], fire: [0.87, 0.8] })
  expect(quiet.why).toBe("the model does not find: door; the screen stood still while it was learned from")
})

test("the planner's answer to a recipe's ask is a place to head for: a direction from the middle, or a point", () => {
  expect(guidePoint("1. DONE: up", 2)).toEqual({ x: 0.5, y: 0.5 - 0.2 * 2, dx: 0, dy: -1 })
  expect(guidePoint("DONE: right. NOTE: the door on the left is where I came from", 2)).toEqual({ x: 0.7, y: 0.5, dx: 1, dy: 0 })
  const diagonal = guidePoint("DONE: down-left", 2)!
  expect(diagonal.x).toBeCloseTo(0.5 - 0.2 / Math.SQRT2)
  expect(diagonal.y).toBeCloseTo(0.5 + (0.2 / Math.SQRT2) * 2)
  expect(guidePoint("DONE: upper right", 1)!.x).toBeGreaterThan(0.5)
  expect(guidePoint("DONE: 0.42, 0.1", 2)).toEqual({ x: 0.42, y: 0.1 })
  expect(guidePoint("DONE: none", 2)).toBeUndefined()
  expect(guidePoint("1. Tap the button", 2)).toBeUndefined()
  // A thing the planner is asked for is named by a rule like any other, and not under targets or at as well.
  const recipe = { version: 1, targets: { hero: "the player" }, at: { stick: [0.2, 0.8] }, ask: { way: "Which way is the way out?" }, pointers: [{ id: 1, drag: { anchor: "stick", from: "hero", to: "way" } }] }
  expect(liveRecipe.safeParse(recipe).success).toBe(true)
  expect(liveRecipe.safeParse({ ...recipe, ask: { hero: "Where?" } }).success).toBe(false)
  const memory = liveMemory()
  expect(aim(liveRecipe.parse(recipe), { points: { hero: { x: 0.5, y: 0.5, confidence: 1 } } }, 2, memory)).toEqual([])
  const [pushed] = aim(liveRecipe.parse(recipe), { points: { hero: { x: 0.5, y: 0.5, confidence: 1 }, way: { ...guidePoint("DONE: up", 2)!, confidence: 1 } } }, 2, memory)
  expect(pushed!.angle).toBe(90)
})

test("the planner is told its last answers, a picture that did not move, and going back and forth; a rule may wait for another thing", () => {
  expect(guideContext([], true)).toBe("")
  expect(guideContext(["1. DONE: up"], true)).toBe(" Your answers so far, oldest first: up.")
  expect(guideContext(["DONE: up", "DONE: right"], false)).toContain('Since "right" the picture has hardly changed: that way is blocked')
  expect(guideContext(["DONE: none"], false)).toContain("name a way to go")
  expect(guideContext(["DONE: left", "DONE: left", "DONE: right"], true)).toContain("back and forth")
  expect(guideContext(["DONE: up", "DONE: up-left"], true)).not.toContain("back and forth")
  // Held only while the other thing is in sight.
  const recipe = liveRecipe.parse({ version: 1, targets: { enemy: "an enemy" }, at: { fire: [0.9, 0.8] }, pointers: [{ id: 2, hold: "fire", when: "enemy" }] })
  expect(aim(recipe, { points: {} }, 2, liveMemory())).toEqual([])
  expect(aim(recipe, { points: { enemy: { x: 0.3, y: 0.3, confidence: 1 } } }, 2, liveMemory())[0]!.verb).toBe("hold")
})

test("a direction from the planner pushes a lever that way wherever its from is, and its note comes back with the next question", () => {
  const recipe = liveRecipe.parse({ version: 1, targets: { hero: "the player" }, at: { stick: [0.2, 0.8] }, ask: { way: "Which way?" }, pointers: [{ id: 1, drag: { anchor: "stick", from: "hero", to: "way" } }] })
  // The player is right of the point that "right" stands for: still pushed right.
  const [pushed] = aim(recipe, { points: { hero: { x: 0.8, y: 0.5, confidence: 1 }, way: { ...guidePoint("DONE: right", 2)!, confidence: 1 } } }, 2, liveMemory())
  expect(pushed!.angle).toBe(0)
  expect(guideNote("DONE: up. NOTE: heading for the top door; came from the left")).toBe("heading for the top door; came from the left")
  expect(guideNote("DONE: up")).toBeUndefined()
  expect(guideContext(["DONE: up. NOTE: top door next"], true)).toBe(' Your answers so far, oldest first: up. Your note to yourself from the last look: "top door next".')
})

test("a lever that keeps clear bends to open ground and away from an edge; a push that moves nothing is turned off that way", () => {
  // Ground: light, with a dark band along the bottom and an opening in it to the lower left.
  const [w, h] = [90, 195]
  const data = new Uint8Array(w * h).fill(140)
  for (let y = Math.floor(h * 0.7); y < h; y++) for (let x = 0; x < w; x++) if (x < w * 0.25 || x > w * 0.4) data[y * w + x] = 20
  const far = openAround({ width: w, height: h, data }, 0.5, 0.4, 1)
  expect(far).toHaveLength(16)
  expect(far[0]!).toBeGreaterThan(0.3)            // right: open
  expect(far[4]!).toBeGreaterThan(0.25)           // down: the band, still far off
  // Wanted: down, and the ground goes on that way for more than twice the margin: straight down, no bending yet.
  expect(heading([0, 1], far, 0.09)).toEqual([0, 1])
  // Nearer the band: the push bends to the opening on the lower left, not into the band.
  const open = openAround({ width: w, height: h, data }, 0.5, 0.58, 1)
  expect(open[4]!).toBeLessThan(0.18)
  const [x, y] = heading([0, 1], open, 0.09)
  expect(x).toBeLessThan(-0.2)
  expect(y).toBeGreaterThan(0)
  // A floor of two lightnesses (tiles) is one ground: it does not end at the first tile of the other lightness.
  const tiles = new Uint8Array(w * h).map((_, i) => ((Math.floor((i % w) / 6) + Math.floor(Math.floor(i / w) / 6)) % 2 ? 90 : 60))
  expect(Math.min(...openAround({ width: w, height: h, data: tiles }, 0.5, 0.5, 1))).toBeGreaterThan(0.3)
  // An edge close on the right: a push wanted up leans left, away from it.
  const edge = open.map((far, i) => (i === 0 || i === 1 || i === 15 ? 0.03 : 0.35))
  expect(heading([0, -1], edge, 0.09)[0]).toBeLessThan(-0.1)
  // Nothing known about the ground: the wanted way, or turned off a way just found blocked.
  expect(heading([1, 0], undefined, undefined)).toEqual([1, 0])
  expect(Math.abs(heading([1, 0], undefined, undefined, 0, 1)[0])).toBeLessThan(0.2)
  // Three looks with the picture still while pushed: the next push is not that way.
  const recipe = liveRecipe.parse({ version: 1, targets: { hero: "the player", door: "the door" }, at: { stick: [0.2, 0.8] }, pointers: [{ id: 1, drag: { anchor: "stick", from: "hero", to: "door" } }] })
  const memory = liveMemory()
  const seen = { points: { hero: { x: 0.5, y: 0.5, confidence: 1 }, door: { x: 0.9, y: 0.5, confidence: 1 } } }
  expect(aim(recipe, seen, 2, memory)[0]!.angle).toBe(0)
  for (let n = 0; n < 2; n++) expect(aim(recipe, { ...seen, still: true }, 2, memory)[0]!.angle).toBe(0)
  expect(Math.abs(aim(recipe, { ...seen, still: true }, 2, memory)[0]!.angle!)).toBeGreaterThan(80)
})

test("a picture that turns ends the session: the app was left, nothing more is pressed", async () => {
  const recipe = liveRecipe.parse({ version: 1, targets: { key: "the key" }, pointers: [{ id: 1, hold: "key" }] })
  const touched: LiveTouch[][] = []
  let looks = 0
  const end = await live(recipe, {
    // Two looks in landscape, then the phone shows a portrait picture.
    see: async () => (await Bun.sleep(80), ++looks <= 2) ? { points: { key: { x: 0.5, y: 0.5, confidence: 1 } }, width: 720, height: 332 } : { points: { key: { x: 0.5, y: 0.5, confidence: 1 } }, width: 332, height: 720 },
    touch: async (pointers) => void touched.push(pointers),
  }, { seconds: 5 })
  expect(end.why).toBe("lost")
  expect(touched.at(-1)).toEqual([{ id: 1, up: true }])
})

test("the planner may name a thing the model follows, and a view that stays at one place is told from one that moves on", () => {
  // A name of the recipe's things: the way is to that thing, wherever the model sees it on each look.
  expect(guidePoint("1. DONE: portal 2. NOTE: the portal is in sight", 2, ["enemy", "portal"])?.thing).toBe("portal")
  expect(guidePoint("DONE: to the portal.", 2, ["enemy", "portal"])?.thing).toBe("portal")
  expect(guidePoint("DONE: up-left", 2, ["enemy", "portal"])?.thing).toBeUndefined()
  expect(guidePoint("DONE: portal", 2)?.thing).toBeUndefined()
  // A textured view: slid by two pixels with a few pixels flickering it is the same place; another view is not.
  const [w, h] = [90, 195]
  const view = (seed: number) => {
    let n = seed
    const blocks = Array.from({ length: 15 * 33 }, () => ((n = (n * 1103515245 + 12345) >>> 0), 30 + ((n >>> 16) % 160)))
    return { width: w, height: h, data: new Uint8Array(w * h).map((_, i) => blocks[Math.floor((i % w) / 6) + 15 * Math.floor(Math.floor(i / w) / 6)]!) }
  }
  const here = view(7)
  const shaken = { width: w, height: h, data: here.data.map((_, i) => (i % 97 === 0 ? 255 : here.data[Math.min(here.data.length - 1, i + 2 * w + 2)]!)) }
  expect(viewChanged(here, shaken)).toBeLessThan(0.2)
  expect(viewChanged(here, view(8))).toBeGreaterThan(0.6)
})

test("a lever near the thing it is going to goes straight at it, though the ground ends there", () => {
  const recipe = liveRecipe.parse({ version: 1, targets: { hero: "the player", gate: "the gate" }, at: { stick: [0.2, 0.8] }, pointers: [{ id: 1, drag: { anchor: "stick", from: "hero", to: "gate", clear: 0.09 } }] })
  // The ground ends 0.03 to the right of the player: that is where the gate is.
  const open = Array.from({ length: 16 }, (_, i) => (i === 0 || i === 1 || i === 15 ? 0.03 : 0.35))
  const hero = { x: 0.5, y: 0.5, confidence: 1 }
  // Far from it, the push leans away from the edge on the right; near it, it goes straight at the gate.
  const far = aim(recipe, { points: { hero, gate: { x: 0.95, y: 0.5, confidence: 1 } }, open: { hero: open } }, 2, liveMemory())[0]!
  const near = aim(recipe, { points: { hero, gate: { x: 0.6, y: 0.5, confidence: 1 } }, open: { hero: open } }, 2, liveMemory())[0]!
  expect(Math.abs(far.angle!)).toBeGreaterThan(20)
  expect(near.angle).toBe(0)
})

test("the planner is asked only for a reason: nothing to go on, a lever stuck, another sight, or an old answer", () => {
  const push = [{ id: 1 as const, verb: "drag" as const, thing: "way", at: [0.3, 0.8] as const, angle: 0, rule: 0 }]
  const rest = [{ id: 1 as const, verb: "drag" as const, thing: "enemy", at: [0.2, 0.8] as const, rule: 2 }]
  const state = askState()
  // Before the first answer it is asked at once.
  expect(askReason(state, { still: false, sight: "hero" }, 10_000, 1_000)).toBe("no answer yet")
  state.answeredAt = 1_000
  // Moving on the answer, the same things in sight: no question, look after look, until the answer is old.
  for (let n = 1; n <= 20; n++) expect(askReason(state, { still: false, sight: "hero", aims: push }, 10_000, 1_000 + n * 300)).toBeUndefined()
  expect(askReason(state, { still: false, sight: "hero", aims: push }, 10_000, 11_000)).toBe("the last answer is old")
  state.answeredAt = 11_000
  // A lever pushed and the view not moving for three looks: the way leads nowhere.
  expect([1, 2, 3].map(n => askReason(state, { still: true, sight: "hero", aims: push }, 10_000, 11_000 + n * 300))).toEqual([undefined, undefined, "the view has not moved"])
  // Resting on its anchor (within `stop` of the thing) is not being stuck, however long the picture stands still.
  for (let n = 1; n <= 10; n++) expect(askReason(state, { still: true, sight: "hero", aims: rest }, 10_000, 12_000 + n * 300)).toBeUndefined()
  // Something came into sight and stayed for two more looks: another state of the screen.
  expect([1, 2, 3].map(n => askReason(state, { still: false, sight: "enemy,hero", aims: push }, 10_000, 15_000 + n * 300))).toEqual([undefined, undefined, "what is seen changed"])
  // No rule with anything to act on for two looks.
  expect([1, 2].map(n => askReason(state, { still: false, sight: "enemy,hero", aims: [] }, 10_000, 17_000 + n * 300))).toEqual([undefined, "nothing to go on"])
})

test("a picture that stands still is judged for until once as it stands, then not again until it changes", () => {
  const state = { settled: false }
  // Changing: judged each time. A banner still coming in gets a "no".
  expect([false, false].map(same => judgeUntil(state, same))).toEqual([true, true])
  // It stands now: judged once more as it stands, and no planner call after that while nothing changes.
  expect([true, true, true].map(same => judgeUntil(state, same))).toEqual([true, false, false])
  expect([false, true, true].map(same => judgeUntil(state, same))).toEqual([true, true, false])
})
