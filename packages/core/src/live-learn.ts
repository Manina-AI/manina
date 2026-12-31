import { liveRecipe, type LiveRecipe } from "@manina/contracts"

/**
 * Learning a live recipe (`manina live learn`): a draft names every thing in words (written once by the planner or
 * by the user's agent). The model is asked where each is on a few pictures in a row, with nothing done between
 * them. A thing a pointer stays down on (a button, a lever's anchor) that it puts at the same place in nearly every
 * picture stays put: its place is kept in the recipe and it is not asked for again. A thing that moves, or that a
 * pointer is steered by, is asked for on every call of a session.
 * A thing the model does not find is said, so the draft's words can be changed before anything is touched.
 */

/** How many pictures are learned from, and how far apart they are taken. */
export const LEARN = { frames: 6, apartMs: 300 }
/** A thing stays put when this share of the pictures have it within NEAR (of the width) of its middle place. */
const AGREE = 0.65
const NEAR = 0.06

export interface LearnLook {
  /** Where the model put each thing on this picture, 0..1 of it, and whether it took it to be on the screen. */
  points: Record<string, { x: number; y: number; sure: boolean } | undefined>
  /** Whether the picture differs from the one before it. */
  moved: boolean
  /** Width over height. */
  aspect: number
}

export interface Learned {
  /** Whether the screen plays on with nothing done. */
  live: boolean
  /** Each thing: its middle place, in how many pictures the model was sure of it, how many agree on the place, and what became of it. */
  things: Record<string, { at?: [number, number]; sure: number; agree: number; kept: "place" | "asked" | "not found" }>
  recipe?: LiveRecipe
  /** Why there is no recipe. */
  why?: string
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!
const round = (n: number) => Math.round(n * 1000) / 1000

/** The draft with the places of the things that stay put, from what the model saw on each picture. */
export function learnLive(draft: LiveRecipe, looks: LearnLook[]): Learned {
  const live = looks.slice(1).filter(l => l.moved).length * 2 >= looks.length - 1
  // Only what a pointer goes down on and stays on can have a kept place (a button held, a lever's anchor, a thing
  // tapped). A thing carried is picked up where it is at that moment, and the ends of a direction are where they are
  // now: those are asked for on every call, however still they were here.
  const moving = new Set(draft.pointers.flatMap(p => ("drag" in p ? (p.drag.from === undefined ? [p.drag.anchor, p.drag.to] : [p.drag.from, p.drag.to]) : [])))
  const things: Learned["things"] = {}
  const at: Record<string, [number, number]> = { ...draft.at }
  const targets: Record<string, string> = {}
  for (const [name, words] of Object.entries(draft.targets)) {
    const hits = looks.flatMap(l => (l.points[name] ? [{ ...l.points[name]!, aspect: l.aspect }] : []))
    const sure = hits.filter(h => h.sure).length
    if (!hits.length) {
      things[name] = { sure: 0, agree: 0, kept: "not found" }
      targets[name] = words
      continue
    }
    const [mx, my] = [median(hits.map(h => h.x)), median(hits.map(h => h.y))]
    const agree = hits.filter(h => Math.hypot(h.x - mx, (h.y - my) / h.aspect) < NEAR).length
    const still = !moving.has(name) && agree >= looks.length * AGREE
    const kept = still ? "place" : sure >= looks.length * AGREE ? "asked" : "not found"
    things[name] = { at: [round(mx), round(my)], sure, agree, kept }
    if (still) at[name] = [round(mx), round(my)]
    else targets[name] = words
  }
  // Every thing stayed put: one is still asked for, so the model keeps looking at the screen.
  if (!Object.keys(targets).length) {
    const [name] = Object.keys(draft.targets)
    targets[name!] = draft.targets[name!]!
    delete at[name!]
    things[name!]!.kept = "asked"
  }
  const missing = Object.entries(things).filter(([, t]) => t.kept === "not found").map(([name]) => name)
  const recipe = liveRecipe.parse({ ...draft, targets, ...(Object.keys(at).length ? { at } : {}) })
  // A screen that stood still (a quiet moment) is learned from all the same, and said: a thing held that moves when
  // the screen plays would have been taken for one that stays put.
  const why = [missing.length ? `the model does not find: ${missing.join(", ")}` : "", live ? "" : "the screen stood still while it was learned from"].filter(Boolean).join("; ")
  return { live, things, recipe, ...(why ? { why } : {}) }
}
