import { thingsOf, type LiveRecipe, type LiveSeen } from "@manina/contracts"
import type { Gray } from "./pixels.ts"

/**
 * Live mode: a screen that needs fingers kept down and moving (a video's timeline, a map, a slider, a drag, a game).
 * The model is asked several times a second where the recipe's targets are (`see`); between its answers the two
 * pointers are kept down and moved here, every LIVE_TICK_MS. With no answer for LIVE_TTL_MS (or TTL_LOOKS times as
 * long as the answers have been taking, when that is longer, LIVE_TTL_MAX_MS at most; or the recipe's `ttl`) every
 * pointer is lifted: nothing is pressed that the model has not just looked at. Beside those calls, every
 * LIVE_WATCH_MS, the recipe's `until` is looked for (`done`), which ends the session; that look never holds a
 * pointer up.
 */
export const LIVE_TTL_MS = 1000
/** A model that answers every 0.5 s is not late after 1 s: late is this many of its usual gaps between answers. */
const TTL_LOOKS = 3
/**
 * And never later than this unless the recipe says so (`ttl`): a model that slows to 3 s an answer does not leave a
 * lever pushed for 9 s on what it last saw.
 */
export const LIVE_TTL_MAX_MS = 3000
export const LIVE_TICK_MS = 33
export const LIVE_WATCH_MS = 5000
/** A pointer that has not moved is sent again this often, so the phone keeps it down. */
const KEEP_MS = 500
/** How far a lever is pushed, and how fast a carried thing travels (a second), of the picture's width. */
const REACH = 0.06
const CARRY = 0.6
/** How near its mark a carried thing is let go, and half the width a pinch starts from. */
const STOP = 0.02
const PINCH = 0.08
const TAP_MS = 60
/** After a thing was let go, the picture may still show it where it was: it is not picked up again this soon. */
const SETTLE_MS = 1000

/** A lever's push is blocked when the picture stood still for this many looks while it was pushed; that way is then left alone this long. */
const BLOCKED_LOOKS = 3
const AVOID_MS = 2500
/** How near the way that was blocked counts as that way, how far a push is turned off it, and how far from the wanted way a push may bend toward open ground. */
const AVOID = (50 * Math.PI) / 180
const TURN = (100 * Math.PI) / 180
const WIDE = (68 * Math.PI) / 180
/** How far the ground is looked along (of the picture's width), in how many directions. */
const FAR = 0.35
const RAYS = 16

type Point = readonly [number, number]
export type LiveTouch = { id: 1 | 2; x: number; y: number } | { id: 1 | 2; up: true }

/** What a live session is run with: the model looking at the screen, and the pointers. */
export interface LiveHands {
  /** One model call on the picture now: where the recipe's targets are, with the picture's size. */
  see(recipe: LiveRecipe, signal?: AbortSignal): Promise<LiveSeen & { width: number; height: number }>
  /** Each pointer down or moved to x, y (0..1 of the picture), or lifted. */
  touch(pointers: LiveTouch[]): Promise<void>
  /** Whether the screen now shows what the recipe runs `until`; undefined when nothing here can say. */
  done?(until: string, signal?: AbortSignal): Promise<boolean | undefined>
}

/** What a pointer is doing, for the terminal. */
export interface LiveAim {
  id: 1 | 2
  verb: "hold" | "drag" | "tap" | "pinch"
  thing: string
  at: Point
  /** A lever's push, in degrees: 0 right, 90 up. */
  angle?: number
  /** Where the pointer goes down first (a lever's anchor, the thing carried). */
  from?: Point
  /** Carried there at CARRY, not put there at once. */
  carried?: boolean
  /** Lifted once (a tap), or when it has arrived (a thing carried to its mark, a pinch). */
  once?: boolean
  rule: number
}

export interface LiveTick {
  ms: number
  calls: number
  /** Model calls answered a second, over the last three seconds. */
  perSecond: number
  modelMs: number
  /** Planner calls so far, when the recipe asks the planner where to go. */
  planner?: number
  aims: LiveAim[]
}

export interface LiveEnd {
  /** `lost`: the screen is no longer the one the session began on (the picture turned: the app was left or turned). */
  why: "until" | "seconds" | "aborted" | "lost"
  ms: number
  calls: number
  planner?: number
}

const WAYS: Record<string, readonly [number, number]> = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }
/** How far from the middle of the picture a direction's point is put, of its width. */
const WAY = 0.2

const OPPOSITE: Record<string, string> = { up: "down", down: "up", left: "right", right: "left" }

/**
 * What the planner is told with a recipe's question when it has answered before: its last answers, whether the
 * picture has moved since the last one (a way that changes nothing on the screen is blocked or leads nowhere), and
 * whether it has been sending the pointers back and forth. Any app: nothing here knows what is on the screen.
 */
export function guideContext(answers: readonly string[], moved: boolean): string {
  const said = answers.map(a => (/DONE\s*[:：]\s*(.+)/i.exec(a)?.[1] ?? a).replace(/[.;,]?\s*(?:\d+\.\s*)?NOTE\s*[:：][^]*$/i, "").trim().toLowerCase().slice(0, 20)).filter(Boolean).slice(-6)
  if (!said.length) return ""
  const note = guideNote(answers.at(-1) ?? "")
  const last = said.at(-1)!
  const ways = new Set(said.slice(-4).flatMap(a => a.match(/up|down|left|right/g) ?? []))
  const backAndForth = [...ways].some(w => ways.has(OPPOSITE[w]!))
  return ` Your answers so far, oldest first: ${said.join(", ")}.` +
    (note ? ` Your note to yourself from the last look: "${note}".` : "") +
    (moved ? "" : ` Since "${last}" the picture has hardly changed: ${last === "none" ? "nothing is happening, so name a way to go" : "that way is blocked or leads nowhere, so choose a different way round"}.`) +
    (backAndForth ? " You have gone back and forth between opposite ways without getting anywhere: choose a way not tried yet, or the way through an opening or a door." : "")
}

/** The planner's note to itself in an answer ("DONE: up. NOTE: heading for the door at the top, came from the left"): given back with the next question, so it remembers. */
export function guideNote(answer: string): string | undefined {
  return /NOTE\s*[:：]\s*(.+)/i.exec(answer)?.[1]?.trim().slice(0, 200) || undefined
}

/**
 * How far the ground reaches from a place in the picture, in RAYS directions clockwise from right, in widths of the
 * picture (FAR at most). The ground is the range of lightness found on three rings around the place (a tiled or
 * patterned floor has more than one); along each direction it ends where the picture is outside that range for
 * OVER steps in a row (a thin line, a small thing lying on it, is stepped over). Any picture seen from above: a
 * floor plan, a map, a board.
 */
export function openAround(gray: Gray, x: number, y: number, aspect: number): number[] {
  const at = (u: number, v: number) => gray.data[Math.min(gray.height - 1, Math.max(0, Math.floor(v * gray.height))) * gray.width + Math.min(gray.width - 1, Math.max(0, Math.floor(u * gray.width)))]!
  const near = [0.035, 0.05, 0.065].flatMap(r => Array.from({ length: 12 }, (_, i) => at(x + r * Math.cos((i * Math.PI) / 6), y + r * Math.sin((i * Math.PI) / 6) * aspect))).sort((a, b) => a - b)
  const [low, high] = [near[Math.floor(near.length * 0.15)]!, near[Math.floor(near.length * 0.85)]!]
  const slack = Math.max(12, 0.5 * (high - low))
  const [step, OVER] = [0.008, 5]
  return Array.from({ length: RAYS }, (_, i) => {
    const a = (2 * Math.PI * i) / RAYS
    let [far, off] = [0, 0]
    while (far < FAR) {
      far += step
      const [u, v] = [x + far * Math.cos(a), y + far * Math.sin(a) * aspect]
      if (u < 0 || u > 1 || v < 0 || v > 1) break
      const light = at(u, v)
      off = light < low - slack || light > high + slack ? off + 1 : 0
      if (off >= OVER) return Math.max(0, far - OVER * step)
    }
    return Math.min(far, FAR)
  })
}

const apart = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))

/**
 * The way a lever is pushed, from the way wanted (a unit vector, y down): bent toward the most open ground within
 * WIDE of it, away from ground that ends nearer than `clear`, and off a way that was just found blocked (`avoid`, an
 * angle; `turn` is the side it is turned to when the picture says nothing about the ground).
 */
export function heading(want: Point, open: readonly number[] | undefined, clear: number | undefined, avoid?: number, turn = 1): Point {
  const wanted = Math.atan2(want[1], want[0])
  const turned = (): Point => (avoid === undefined || apart(wanted, avoid) > AVOID ? want : [Math.cos(avoid + turn * TURN), Math.sin(avoid + turn * TURN)])
  if (!open?.length || clear === undefined) return turned()
  let [best, top] = [undefined as number | undefined, -1]
  open.forEach((far, i) => {
    const a = (2 * Math.PI * i) / open.length
    const off = apart(a, wanted)
    if (off > WIDE || (avoid !== undefined && apart(a, avoid) <= AVOID)) return
    const score = Math.min(far, FAR) * (1 - (0.4 * off) / WIDE)
    if (score > top) [best, top] = [a, score]
  })
  // Open for twice the margin where it is wanted: the wanted way itself, not the nearest of the directions looked along.
  const nearest = open[Math.round((((wanted + 2 * Math.PI) % (2 * Math.PI)) / (2 * Math.PI)) * open.length) % open.length]!
  const go: Point = best === undefined ? turned() : nearest >= 2 * clear && (avoid === undefined || apart(wanted, avoid) > AVOID) ? want : [Math.cos(best), Math.sin(best)]
  // Away from ground that ends nearer than the margin, never by more than 0.7 of the push: an edge bends it, it does not turn it round.
  let [rx, ry] = [0, 0]
  open.forEach((far, i) => {
    if (far >= clear) return
    const a = (2 * Math.PI * i) / open.length
    rx -= (1 - far / clear) * Math.cos(a)
    ry -= (1 - far / clear) * Math.sin(a)
  })
  const push = Math.hypot(rx, ry)
  const k = push > 0 ? Math.min(0.7, 0.35 * push) / push : 0
  const [x, y] = [go[0] + k * rx, go[1] + k * ry]
  const length = Math.hypot(x, y)
  return length < 0.2 ? go : [x / length, y / length]
}

/**
 * Where the planner says to go, from its answer to a recipe's `ask`: a point ("0.4, 0.1", 0..1 of the picture), or a
 * direction ("up", "down-left", "upper right"), which becomes a point that way from the middle, or the name of one of
 * `names` (things the model is asked for on every look: the planner chooses what to go to, the model that looks many
 * times a second says where it is). Undefined: it said none, or nothing that can be read.
 */
export function guidePoint(answer: string, aspect: number, names: readonly string[] = []): { x: number; y: number; dx?: number; dy?: number; thing?: string } | undefined {
  const said = (/DONE\s*[:：]\s*(.+)/i.exec(answer)?.[1] ?? answer).replace(/[.;,]?\s*(?:\d+\.\s*)?NOTE\s*[:：][^]*$/i, "").trim().toLowerCase()
  // The name of a thing the model is asked for on every look: the way is to wherever that thing is seen, look by look.
  const thing = names.find(name => said.replace(/^(?:the|to the|to)\s+/, "").replace(/[\s.,;]+$/, "") === name.toLowerCase())
  if (thing) return { x: 0.5, y: 0.5, thing }
  const point = /^\(?\s*(0?\.\d+|[01](?:\.0+)?)\s*[, ]\s*(0?\.\d+|[01](?:\.0+)?)\s*\)?/.exec(said)
  if (point) return { x: Number(point[1]), y: Number(point[2]) }
  let [dx, dy] = [0, 0]
  for (const word of said.replace(/upper|top|north/g, "up").replace(/lower|bottom|south/g, "down").replace(/west/g, "left").replace(/east/g, "right").match(/up|down|left|right/g) ?? []) {
    dx += WAYS[word]![0]
    dy += WAYS[word]![1]
  }
  const far = Math.hypot(dx, dy)
  if (!far) return undefined
  return { x: clamp(0.5 + (WAY * dx) / far), y: clamp(0.5 + ((WAY * dy) / far) * aspect), dx: dx / far, dy: dy / far }
}

/** What is kept between looks to tell when the planner is to be asked (`askReason`). */
export interface AskState {
  /** When the planner last answered; 0 before its first answer. */
  answeredAt: number
  stuck: number
  idle: number
  sight: string
  sightFor: number
  sightAsked: string
}
export const askState = (): AskState => ({ answeredAt: 0, stuck: 0, idle: 0, sight: "", sightFor: 0, sightAsked: "" })
/** Looks in a row with a lever pushed and the view not moving, after which the planner is asked: the way leads nowhere. */
export const STUCK_LOOKS = 3

/**
 * Why the planner is asked on this look, or undefined when nothing calls for it. Each question is a planner call, so
 * there has to be a reason: no answer yet; no rule had anything to act on for two looks (the model's answers give
 * the pointers nothing to go on); a lever pushes and the view has not moved for STUCK_LOOKS looks; what the model
 * sees (`sight`: the names in sight) has changed and stayed so for two looks, another state of the screen; or the
 * last answer is `everyMs` old. `aims`: what the pointers were given to do for the look before.
 */
export function askReason(state: AskState, look: { still: boolean; sight: string; aims?: readonly LiveAim[] }, everyMs: number, now = Date.now()): string | undefined {
  const pushing = look.aims?.some(a => a.verb === "drag" && a.angle !== undefined) ?? false
  state.stuck = pushing && look.still ? state.stuck + 1 : 0
  state.idle = look.aims?.length === 0 ? state.idle + 1 : 0
  state.sightFor = look.sight === state.sight ? state.sightFor + 1 : 0
  state.sight = look.sight
  const reason = !state.answeredAt ? "no answer yet"
    : state.idle >= 2 ? "nothing to go on"
    : state.stuck >= STUCK_LOOKS ? "the view has not moved"
    : state.sight !== state.sightAsked && state.sightFor >= 2 ? "what is seen changed"
    : now - state.answeredAt >= everyMs ? "the last answer is old"
    : undefined
  if (reason) Object.assign(state, { stuck: 0, idle: 0, sightAsked: state.sight })
  return reason
}

/**
 * Whether a picture is judged for the recipe's `until` (each judging is a planner call): one that has changed since
 * the last one judged, always; one that has not, once more as it stands (the "no" before may have been said of a
 * picture still on its way there, a banner coming in) and then not again until it changes.
 */
export function judgeUntil(state: { settled: boolean }, same: boolean): boolean {
  if (same && state.settled) return false
  state.settled = same
  return true
}

/** What a session remembers between answers. */
export interface LiveMemory {
  /** Where each anchor was first seen: the model would find it under the pointer later. */
  bases: Record<string, Point>
  /** When each tap, pinch or carry rule last began, and whether its pointer has finished it. */
  acts: Record<number, { at: number; done?: boolean }>
  /** The things in sight in the answer before this one. */
  sight: Set<string>
  /** Each pointer's lever: the way it was pushed for the last answer (an angle), for how many answers the picture has stood still under it, the way found blocked, and the side it was last turned to. */
  levers: Record<number, { angle?: number; still: number; avoid?: { angle: number; until: number }; turn: 1 | -1 }>
}

export const liveMemory = (): LiveMemory => ({ bases: {}, acts: {}, sight: new Set(), levers: {} })
const clamp = (n: number) => Math.min(1, Math.max(0, n))

/**
 * What each pointer is to do for one answer: the first of its rules whose things are in sight. `aspect` is the
 * picture's width over its height (a push has the same length whichever way it points).
 */
export function aim(recipe: LiveRecipe, seen: LiveSeen, aspect: number, memory: LiveMemory, now = Date.now()): LiveAim[] {
  const at = (name: string): Point | undefined => {
    const p = seen.points[name]
    return p ? [p.x, p.y] : recipe.at?.[name]
  }
  const aims: LiveAim[] = []
  // With none of the recipe's targets in sight this is not the screen the recipe was written for (another app, a
  // window over it, a call): no rule acts, so nothing is pressed at a place that was only learned (`at`).
  if (!Object.keys(recipe.targets).some(name => seen.points[name])) {
    memory.sight = new Set(Object.keys(seen.points).filter(name => seen.points[name]))
    return aims
  }
  const taken = (id: 1 | 2) => aims.some(a => a.id === id)
  // A thing that comes into sight, or the time since the rule last began: when a tap or a pinch is due.
  const due = (rule: number, thing: string, every: number | undefined) => {
    const last = memory.acts[rule]
    return every !== undefined ? !last || now - last.at >= every : !memory.sight.has(thing)
  }
  recipe.pointers.forEach((pointer, rule) => {
    if (thingsOf(pointer).some(name => !at(name))) return
    if ("pinch" in pointer) {
      const running = memory.acts[rule] !== undefined && !memory.acts[rule]!.done
      if (taken(1) || taken(2) || !(running || due(rule, pointer.pinch, pointer.every))) return
      if (!running) memory.acts[rule] = { at: now }
      const [x, y] = at(pointer.pinch)!
      for (const [id, side] of [[1, -1], [2, 1]] as const) {
        aims.push({ id, verb: "pinch", thing: pointer.pinch, rule, carried: true, once: true, from: [clamp(x + side * PINCH), y], at: [clamp(x + side * PINCH * pointer.scale), y] })
      }
      return
    }
    if (taken(pointer.id)) return
    if ("hold" in pointer) {
      aims.push({ id: pointer.id, verb: "hold", thing: pointer.hold, at: at(pointer.hold)!, rule })
    } else if ("tap" in pointer) {
      if (!due(rule, pointer.tap, pointer.every)) return
      memory.acts[rule] = { at: now }
      aims.push({ id: pointer.id, verb: "tap", thing: pointer.tap, at: at(pointer.tap)!, once: true, rule })
    } else {
      const { anchor, from, to, gain = 1, reach = REACH, stop, clear } = pointer.drag
      const t = at(to)!
      if (from === undefined) {
        // Carried: down on the anchor where it is now, moved to the mark, let go there. Not begun again while the
        // anchor stays at the mark.
        const a = at(anchor)!
        const far = Math.hypot(t[0] - a[0], (t[1] - a[1]) / aspect)
        const act = memory.acts[rule]
        if (act?.done) {
          if (far > 2 * (stop ?? STOP) && now - act.at >= SETTLE_MS) delete memory.acts[rule]
          return
        }
        if (!act && far <= (stop ?? STOP)) return
        if (!act) memory.bases[`${rule}`] = a
        memory.acts[rule] ??= { at: now }
        aims.push({ id: pointer.id, verb: "drag", thing: to, at: t, from: memory.bases[`${rule}`], carried: true, once: true, rule })
        return
      }
      // A lever: down on the anchor where it was first seen, pushed by the direction from one thing to another.
      const base = (memory.bases[anchor] ??= at(anchor)!)
      const a = at(from)!
      // In widths of the picture, so a push is as long up as it is sideways. A direction (not a place) is that
      // direction wherever `from` is.
      const way = seen.points[to]
      const direct = way?.dx !== undefined && way.dy !== undefined
      const dx = (direct ? way.dx! : t[0] - a[0]) * gain
      const dy = (direct ? way.dy! : (t[1] - a[1]) / aspect) * gain
      const far = Math.hypot(dx, dy)
      const lever = (memory.levers[pointer.id] ??= { still: 0, turn: 1 })
      // Pushed for the answer before, and the picture has not moved since: after a few such answers that way is
      // blocked, and left alone for a while (turned along the edge, to the other side each time).
      lever.still = lever.angle !== undefined && seen.still ? lever.still + 1 : 0
      if (lever.still >= BLOCKED_LOOKS) Object.assign(lever, { avoid: { angle: lever.angle!, until: now + AVOID_MS }, still: 0, turn: -lever.turn })
      if (lever.avoid && now >= lever.avoid.until) delete lever.avoid
      if (far < Math.max(1e-4, stop ?? 0)) {
        delete lever.angle
        return void aims.push({ id: pointer.id, verb: "drag", thing: to, at: base, from: base, rule })
      }
      // Near the thing it is going to (a place, not a direction), a lever goes straight at it: what is to be reached
      // is not an edge to keep clear of, though the ground ends at it (a door, a gate, a thing to walk into).
      const arriving = !direct && clear !== undefined && far < 2.5 * clear
      const [ux, uy] = heading([dx / far, dy / far], seen.open?.[from], arriving ? undefined : clear, lever.avoid?.angle, lever.turn)
      lever.angle = Math.atan2(uy, ux)
      aims.push({
        id: pointer.id, verb: "drag", thing: to, rule, from: base,
        at: [clamp(base[0] + reach * ux), clamp(base[1] + reach * uy * aspect)],
        angle: Math.round((Math.atan2(-uy, ux) * 180) / Math.PI) || 0,
      })
    }
  })
  memory.sight = new Set(Object.keys(seen.points).filter(name => seen.points[name]))
  return aims
}

/**
 * A live session: the model asked again and again, the pointers kept where its last answer puts them. It ends when
 * the screen shows the recipe's `until`, after `seconds`, or when aborted; every pointer is lifted first, whatever
 * ends it.
 */
export async function live(
  recipe: LiveRecipe,
  hands: LiveHands,
  options: { seconds?: number; signal?: AbortSignal; ttlMs?: number; watchMs?: number; onTick?: (tick: LiveTick) => void } = {},
): Promise<LiveEnd> {
  const started = Date.now()
  const memory = liveMemory()
  type Down = { at: Point; sent: number; rule: number; liftAt?: number }
  const down: { 1?: Down; 2?: Down } = {}
  const answered: number[] = []
  let aims: LiveAim[] = []
  let seenAt = 0
  const saidTtl = options.ttlMs ?? (recipe.ttl === undefined ? undefined : recipe.ttl * 1000)
  let ttl = saidTtl ?? LIVE_TTL_MS
  const gaps: number[] = []
  let aspect = 1
  let modelMs = 0
  let end: LiveEnd["why"] | undefined
  let failed: unknown
  let count = 0
  let planner: number | undefined

  const over = () => end ?? (options.signal?.aborted ? "aborted" : options.seconds !== undefined && Date.now() - started >= options.seconds * 1000 ? "seconds" : undefined)
  // Given to the calls: aborted when the session is over, so a call on its way does not hold the end up.
  const calls = new AbortController()
  const signal = options.signal ? AbortSignal.any([options.signal, calls.signal]) : calls.signal
  /** Any loop that fails ends the session for all of them. */
  const fail = (error: unknown) => {
    if (over()) return
    failed = error
    end = "aborted"
  }

  const hand = async () => {
    const now = Date.now()
    const fresh = seenAt > 0 && now - seenAt <= ttl
    const updates: LiveTouch[] = []
    // Marked done after both pointers: a pinch's second pointer finishes its own tap in the same tick.
    const finishedRules: number[] = []
    for (const id of [1, 2] as const) {
      const was = down[id]
      // A tap begun is finished, whatever the answers since say.
      if (was?.liftAt !== undefined) {
        if (now >= was.liftAt) updates.push({ id, up: true }), delete down[id]
        continue
      }
      const a = fresh ? aims.find(a => a.id === id && !(a.once && memory.acts[a.rule]?.done)) : undefined
      if (!a) {
        if (was) updates.push({ id, up: true }), delete down[id]
        continue
      }
      // A pointer goes down where its verb starts (a lever's anchor, the thing carried), and moves from there.
      const same = was !== undefined && was.rule === a.rule
      let to: Point = same ? a.at : (a.from ?? a.at)
      let arrived = !a.carried
      if (same && a.carried) {
        if (now === was.sent) continue
        const step = (CARRY * (now - was.sent)) / 1000
        const dx = a.at[0] - was.at[0]
        const dy = (a.at[1] - was.at[1]) / aspect
        const far = Math.hypot(dx, dy)
        if (far > step) to = [was.at[0] + (dx / far) * step, was.at[1] + (dy / far) * step * aspect]
        else arrived = true
      }
      const finished = Boolean(a.once) && arrived && (a.verb === "tap" || same)
      if (same && was.at[0] === to[0] && was.at[1] === to[1] && now - was.sent < KEEP_MS && !finished) continue
      down[id] = { at: to, sent: now, rule: a.rule, liftAt: finished ? now + TAP_MS : undefined }
      if (finished) finishedRules.push(a.rule)
      updates.push({ id, x: to[0], y: to[1] })
    }
    for (const rule of finishedRules) memory.acts[rule] = { at: now, done: true }
    if (updates.length) await hands.touch(updates)
  }

  const look = async () => {
    const every = recipe.rate ? 1000 / recipe.rate : 0
    while (!over()) {
      const asked = Date.now()
      const seen = await hands.see(recipe, signal)
      const now = Date.now()
      if (over()) return
      // The picture turned (landscape to portrait or back): the app was left or turned, and what the recipe says
      // about this screen no longer holds. Every pointer lifts and the session ends.
      if (count > 0 && seen.width > seen.height !== aspect > 1) return void (end ??= "lost")
      aspect = seen.width / seen.height
      modelMs = now - asked
      gaps.push(seenAt ? now - seenAt : modelMs)
      if (gaps.length > 5) gaps.shift()
      seenAt = now
      if (saidTtl === undefined) ttl = seen.ttlMs ?? Math.min(LIVE_TTL_MAX_MS, Math.max(LIVE_TTL_MS, TTL_LOOKS * [...gaps].sort((a, b) => a - b)[gaps.length >> 1]!))
      planner = seen.planner ?? planner
      aims = aim(recipe, seen, aspect, memory, now)
      answered.push(now)
      count++
      while (answered.length && now - answered[0]! > 3000) answered.shift()
      options.onTick?.({ ms: now - started, calls: count, perSecond: answered.length / Math.min(3, Math.max(0.001, (now - started) / 1000)), modelMs, ...(planner === undefined ? {} : { planner }), aims })
      const wait = every - (Date.now() - asked)
      if (wait > 0 && !over()) await Bun.sleep(wait)
    }
  }
  // The pointers' own loop. It is also what ends the session: the moment it is over (time, `until`, the screen
  // lost, a stop, any failure) the calls on their way are given up and every pointer lifts, here and now, not when
  // a look or a planner call returns.
  const move = async () => {
    try {
      while (!over()) {
        await hand()
        await Bun.sleep(LIVE_TICK_MS)
      }
    } catch (error) {
      fail(error)
    }
    calls.abort()
    const lift = ([1, 2] as const).filter(id => down[id]).map(id => ({ id, up: true as const }))
    for (const id of [1, 2] as const) delete down[id]
    // A lift that fails is tried once more; after that the phone's own idle lift (the hands') has it.
    if (lift.length) await hands.touch(lift).catch(() => Bun.sleep(100).then(() => hands.touch(lift))).catch(() => {})
  }
  // Beside the calls: nothing waits for it, and a look that fails says nothing.
  const watch = async () => {
    if (!recipe.until || !hands.done) return
    const every = options.watchMs ?? (recipe.untilEvery === undefined ? LIVE_WATCH_MS : recipe.untilEvery * 1000)
    while (!over()) {
      for (let slept = 0; slept < every && !over(); slept += LIVE_TICK_MS) await Bun.sleep(LIVE_TICK_MS)
      if (over()) return
      if (await hands.done(recipe.until, signal).catch(() => undefined)) end ??= "until"
    }
  }

  // The looks and the watch are not waited for: once the session is over they find it so and return by themselves.
  void look().catch(fail)
  void watch().catch(() => {})
  await move()
  if (failed !== undefined && !options.signal?.aborted) throw failed
  return { why: over() ?? "aborted", ms: Date.now() - started, calls: count, ...(planner === undefined ? {} : { planner }) }
}
