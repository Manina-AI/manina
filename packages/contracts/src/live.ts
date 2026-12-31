import { z } from "zod"

/**
 * A live recipe (`manina live run NAME`): what a screen that needs fingers kept down and moving is watched for, and
 * what each of the two pointers does about it. It has no code and knows no app: a pointer holds, drags, taps or
 * pinches things that are named in words, and the same four do a video's timeline, a map, a slider, a drag onto a
 * folder and a game's joystick. Where a thing is comes from the model on every call (`targets`); a thing that stays
 * put may have been found once when the recipe was learned and kept (`at`). A recipe always has at least one
 * target: it does nothing without the model.
 */
const thing = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/, "a thing's name is letters, digits, - or _")
const words = z.string().trim().min(1).max(200)
const id = z.union([z.literal(1), z.literal(2)])

/**
 * Stay down on a thing, and with it as it moves: a button held, a key, a thing followed. `when`: only while that
 * other thing is in sight too (a button held while there is something to use it on).
 */
const hold = z.object({ id, hold: thing, when: thing.optional() }).strict()
/**
 * Down on `anchor`, then moved by where `to` is.
 * With no `from`: the anchor is carried to `to` (a slider's thumb to a mark, an icon onto a folder, a map's place to
 * the middle), and let go within `stop` of it.
 * With `from`: the pointer is pushed `reach` away from the anchor in the direction from `from` to `to` (a joystick, a
 * steering wheel: `gain` -1 pushes the other way), and rests on the anchor while they are within `stop`.
 * `clear`: the push keeps this far from where the ground `from` stands on ends (judged from the picture: where it
 * stops looking like the ground around `from`), and bends toward the most open ground near the wanted direction, so
 * it goes through the middle of an opening and along an edge at a distance, not into it.
 * Lengths are of the picture's width.
 */
const drag = z.object({
  id,
  drag: z.object({
    anchor: thing, from: thing.optional(), to: thing,
    gain: z.union([z.literal(1), z.literal(-1)]).optional(),
    reach: z.number().min(0.01).max(0.3).optional(),
    stop: z.number().min(0).max(1).optional(),
    clear: z.number().min(0.02).max(0.3).optional(),
  }).strict(),
}).strict()
/** A tap on a thing: each time it comes into sight, or every `every` ms while it is there. */
const tap = z.object({ id, tap: thing, every: z.number().int().min(100).max(60_000).optional(), when: thing.optional() }).strict()
/** Both pointers on a thing, moved apart (`scale` over 1) or together: once each time it comes into sight, or every `every` ms. */
const pinch = z.object({ pinch: thing, scale: z.number().min(0.2).max(5), every: z.number().int().min(500).max(60_000).optional() }).strict()

export const livePointer = z.union([hold, drag, tap, pinch])
export type LivePointer = z.infer<typeof livePointer>

export const liveRecipe = z
  .object({
    version: z.literal(1),
    app: z.string().trim().min(1).max(100).optional(),
    goal: z.string().trim().min(1).max(1000).optional(),
    /** The things the model is asked to find on every call, by name. */
    targets: z.record(thing, words).refine(s => Object.keys(s).length >= 1 && Object.keys(s).length <= 8, "a recipe has 1 to 8 targets"),
    /** Where the things that do not move were found when the recipe was learned, 0..1 of the picture. */
    at: z.record(thing, z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)])).optional(),
    /**
     * Where to go when the model's answers do not say (a way out it does not see, a thing off the screen): each is
     * a question put to the planner beside the calls, with the picture, when there is a reason to ask (`askEvery`).
     * It answers a direction (up, down-left, ...), a point, the name of one of the targets (followed from then on
     * where the model sees it), or none, and a rule that names the thing applies while that answer stands. The
     * planner says where to go, slowly; the model and the pointers do the moving.
     */
    ask: z.record(thing, z.string().trim().min(1).max(4000)).refine(s => Object.keys(s).length <= 4, "a recipe asks the planner for at most 4 things").optional(),
    /** For each pointer, the first of its rules whose things are in sight is done. */
    pointers: z.array(livePointer).min(1).max(16),
    /** What ends the session, in words: looked for beside the calls, every `untilEvery` seconds. */
    until: words.optional(),
    /** Seconds between two looks for `until` (5 when not said). A look for it is a planner call. */
    untilEvery: z.number().min(1).max(600).optional(),
    /**
     * Seconds after which the planner is asked an `ask` question again although nothing called for it (10 when not
     * said). Before that it is asked only when there is a reason: no answer yet, no rule with anything to act
     * on, a lever that pushes while the view does not move, or a change in what the model sees.
     */
    askEvery: z.number().min(1).max(600).optional(),
    /**
     * Seconds the pointers stay down after the model's last answer when no newer one comes. When not said: 1 s, or
     * three times as long as its answers have been taking when that is longer, 3 s at most.
     */
    ttl: z.number().min(0.3).max(30).optional(),
    /** Model calls a second asked for; the gateway may slow a session down. */
    rate: z.number().min(0.5).max(15).optional(),
    /** Which side the top of the phone is on in a landscape picture, when the recipe's app is known to fix it. */
    side: z.enum(["left", "right"]).optional(),
  })
  .strict()
  .superRefine((recipe, ctx) => {
    const known = new Set([...Object.keys(recipe.targets), ...Object.keys(recipe.at ?? {}), ...Object.keys(recipe.ask ?? {})])
    for (const name of Object.keys(recipe.at ?? {})) if (name in recipe.targets) ctx.addIssue({ code: "custom", path: ["at", name], message: `"${name}" is under targets and under at: one of them` })
    for (const name of Object.keys(recipe.ask ?? {})) if (name in recipe.targets || name in (recipe.at ?? {})) ctx.addIssue({ code: "custom", path: ["ask", name], message: `"${name}" is under ask and under targets or at: one of them` })
    recipe.pointers.forEach((pointer, n) => {
      for (const name of thingsOf(pointer)) if (!known.has(name)) ctx.addIssue({ code: "custom", path: ["pointers", n], message: `"${name}" is not under targets, at or ask` })
    })
  })
export type LiveRecipe = z.infer<typeof liveRecipe>

/** The things a rule needs in sight. */
export const thingsOf = (pointer: LivePointer): string[] =>
  "hold" in pointer ? [pointer.hold, ...(pointer.when ? [pointer.when] : [])]
    : "drag" in pointer ? [pointer.drag.anchor, ...(pointer.drag.from ? [pointer.drag.from] : []), pointer.drag.to]
    : "tap" in pointer ? [pointer.tap, ...(pointer.when ? [pointer.when] : [])]
    : [pointer.pinch]

/** One answer of the model to a live call: where each target is (0..1 of the picture); a target not in sight is left out. */
export interface LiveSeen {
  /** `dx`, `dy`: the thing is a direction (the planner's "up"), not a place: a lever is pushed that way wherever its `from` is. */
  points: Record<string, { x: number; y: number; confidence: number; dx?: number; dy?: number } | undefined>
  /** The picture has hardly changed since the look before: a pointer pushed meanwhile moved nothing. */
  still?: boolean
  /** For a lever with `clear`: how far the ground reaches from its `from` thing, in widths, in 16 directions clockwise from right. */
  open?: Record<string, number[]>
  /** Pointers stay down this long after the answer, in ms, with no newer one. */
  ttlMs?: number
  /** How many times the planner has been asked in this session so far (the recipe's `ask`). */
  planner?: number
}
