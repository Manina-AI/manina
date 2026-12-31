// `manina live`: a live recipe run on the phone. The model is asked where the recipe's targets are again and again;
// between its answers two pointers are kept on them (a video's timeline, a slider, a drag, a game's joystick and its
// fire button). A recipe is learned once (`live learn`) and kept as a step of an intent's flow, like any other.

import { existsSync, readFileSync } from "node:fs"
import type { Connection } from "@manina/client"
import { liveRecipe, type LiveRecipe } from "@manina/contracts"
import { parse, UsageError } from "./args.ts"
import { findFlow, saveFlow } from "./flow.ts"
import type { Output } from "./output.ts"

const USAGE = `manina live learn NAME FILE [--seconds N] [--replace] [--phone P]
                              learn a live recipe from a draft (JSON: targets in words, and what each pointer does
                              with them): the model looks at a few pictures in a row, the things that stay put are
                              kept with their place, and the recipe is saved as the intent NAME. Nothing is touched.
                              A saved step has an end: the draft's "until", or --seconds N. --replace: write it over
                              an intent of that name that already has a flow
manina live run NAME|FILE [--seconds N] [--side left|right] [--phone P]
                              run a live recipe: Manina's model finds its targets on the screen several times a
                              second, and two pointers stay on them in between. Pointers lift when the model stops
                              answering, when the screen shows the recipe's "until", after N seconds, or on Ctrl-C.
                              --side: which side of a landscape picture the top of the phone is on
manina live check FILE        check a recipe's form without touching the phone`

/** What the server sends of a session: a tick for each answer of the model, then how it ended. */
export type LiveTick = { type: "tick"; ms: number; calls: number; perSecond: number; modelMs: number; planner?: number; aims: { id: 1 | 2; verb: string; thing: string; at: [number, number]; angle?: number }[] }
export type LiveEnd = { type: "end"; why: "until" | "seconds" | "aborted" | "lost" | "error"; ms?: number; calls?: number; planner?: number; error?: string }
type Learned = { live: boolean; things: Record<string, { at?: [number, number]; sure: number; agree: number; kept: string }>; recipe?: LiveRecipe; why?: string; calls: number; ms: number }

const clock = (ms: number) => `${String(Math.floor(ms / 60_000)).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`
const place = ([x, y]: [number, number]) => `(${x.toFixed(2)}, ${y.toFixed(2)})`

/** The lines of one tick: the session's line, then one for each pointer. */
export function liveLines(tick: LiveTick): string[] {
  const head = `LIVE ${clock(tick.ms)}  ${tick.perSecond.toFixed(1)} looks/s  model ${tick.modelMs} ms  ${tick.calls} calls${tick.planner === undefined ? "" : ` + ${tick.planner} planner`}`
  const pointers = ([1, 2] as const).map((id) => {
    const aim = tick.aims.find(a => a.id === id)
    if (!aim) return `     pointer ${id}  up`
    const how = aim.angle !== undefined ? `${aim.angle}° toward ${aim.thing} ${place(aim.at)}` : `${aim.thing} ${place(aim.at)}`
    return `     pointer ${id}  ${aim.verb.padEnd(5)} ${how}`
  })
  return [head, ...pointers]
}

const ENDINGS: Record<LiveEnd["why"], string> = { until: "Live ended: the screen shows what it ran until", seconds: "Live ended: time is up", aborted: "Live stopped", lost: "Live ended: the screen is no longer the one this began on", error: "Live failed" }

function parsed(raw: unknown, where: string): LiveRecipe {
  const recipe = liveRecipe.safeParse(raw)
  if (!recipe.success) throw new Error(`${where} is not a live recipe: ` + recipe.error.issues.map(i => `${i.path.join(".") || "recipe"}: ${i.message}`).join("; "))
  return recipe.data
}

/** A recipe from a JSON file, or the first live step of a saved intent's flow. */
function read(key: string): LiveRecipe {
  if (!existsSync(key)) {
    const step = Object.values(findFlow(key)?.flow.phases ?? {}).flat().find(s => s.do === "live")
    if (step?.do === "live") return step.recipe
    throw new Error(`${key}: no such file, and no intent of that name with a live step`)
  }
  try {
    return parsed(JSON.parse(readFileSync(key, "utf8")), key)
  } catch (error) {
    throw new Error(`${key}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** One live session, its ticks written as they come: how it ended. */
/** A server from before live steps has none of their routes: said as for the other commands newer than the server. */
export function older(error: unknown): never {
  if (error instanceof Error && error.message.startsWith("no such thing: ")) throw new Error("the server is older than this command: run `manina serve --restart`")
  throw error
}

export async function runLive(api: Connection, out: Output, recipe: LiveRecipe, o: { seconds?: number; side?: string; phone?: string } = {}): Promise<LiveEnd> {
  const stop = new AbortController()
  const onInt = () => stop.abort()
  process.once("SIGINT", onInt)
  const redraw = !out.json && Boolean(process.stderr.isTTY)
  let drawn = 0
  let last: LiveTick | undefined
  let end: LiveEnd | undefined
  out.say(`●  Live mode${recipe.app ? `: ${recipe.app}` : ""}. Pointers stay down while the model keeps answering.`)
  try {
    for await (const event of api.stream<LiveTick | LiveEnd>("/live", { recipe, seconds: o.seconds, side: o.side, phone: o.phone }, stop.signal)) {
      if (event.type === "end") {
        end = event
        break
      }
      if (out.json) console.log(JSON.stringify(event))
      else if (redraw) {
        // The session's lines are drawn again in place.
        if (drawn) process.stderr.write(`\x1b[${drawn}A`)
        const lines = liveLines(event)
        for (const line of lines) process.stderr.write(`\x1b[2K${line}\n`)
        drawn = lines.length
      } else if (event.calls === 1 || Math.floor(event.ms / 5000) !== Math.floor((last?.ms ?? 0) / 5000)) out.say(liveLines(event).join("\n"))
      last = event
    }
  } catch (error) {
    if (!stop.signal.aborted) older(error)
  } finally {
    process.off("SIGINT", onInt)
  }
  return end ?? { type: "end", why: "aborted", ms: last?.ms, calls: last?.calls }
}

export const liveEnding = (end: LiveEnd) => `${ENDINGS[end.why]}${end.error ? `: ${end.error}` : ""}. ${((end.ms ?? 0) / 1000).toFixed(1)} s, ${end.calls ?? 0} model calls${end.planner === undefined ? "" : `, ${end.planner} planner calls`}.`

export async function liveCommand(api: Connection, out: Output, args: string[]): Promise<number> {
  const [sub, ...words] = args
  if (sub === "check") {
    if (words.length !== 1) throw new UsageError(USAGE)
    const recipe = read(words[0]!)
    out.print({ ok: true, targets: Object.keys(recipe.targets), at: Object.keys(recipe.at ?? {}), pointers: recipe.pointers.length }, `ok: asks for ${Object.keys(recipe.targets).join(", ")}; ${recipe.pointers.length} pointer rule${recipe.pointers.length === 1 ? "" : "s"}`)
    return 0
  }
  if (sub === "learn") {
    const { rest, value, flag } = parse(words, { phone: "value", seconds: "value", replace: true }, USAGE)
    const seconds = value("seconds") === undefined ? undefined : Number(value("seconds"))
    if (rest.length !== 2 || (seconds !== undefined && !(seconds > 0))) throw new UsageError(USAGE)
    const [name, file] = rest as [string, string]
    const draft = read(file)
    // Said before the phone is looked at: what is learned is saved as a flow's step, which runs with no one watching.
    if (seconds === undefined && !draft.until) throw new Error(`${file}: a saved live step needs an end: give the recipe an "until", or say --seconds N`)
    const old = findFlow(name)
    if (old && !flag("replace")) throw new Error(`the intent "${old.title}" already has a flow, which this would replace: say --replace, or another name`)
    const learned = await api.post<Learned>("/live/learn", { recipe: draft, phone: value("phone") }).catch(older)
    const lines = Object.entries(learned.things).map(([thing, t]) => `  ${thing.padEnd(12)} ${t.kept.padEnd(9)} ${t.at ? place(t.at) : ""}  sure in ${t.sure}, same place in ${t.agree} of ${learned.calls} pictures`)
    if (!learned.recipe) return out.printFailed(learned, `Not learned: ${learned.why}\n${lines.join("\n")}`)
    const saved = saveFlow(name, JSON.stringify({ version: 1, phases: { live: [{ do: "live", recipe: learned.recipe, ...(seconds === undefined ? {} : { seconds }) }] } }))
    out.print({ ...learned, intent: saved.title }, `Learned "${saved.title}" from ${learned.calls} pictures (${learned.calls} model calls, ${(learned.ms / 1000).toFixed(1)} s):\n${lines.join("\n")}${learned.why ? `\n  Note: ${learned.why}.` : ""}\nRun it: manina live run ${saved.title}`)
    return 0
  }
  if (sub !== "run") throw new UsageError(USAGE)
  const { rest, value } = parse(words, { seconds: "value", side: "value", phone: "value" }, USAGE)
  const side = value("side")
  const seconds = value("seconds") === undefined ? undefined : Number(value("seconds"))
  if (rest.length !== 1 || (side !== undefined && side !== "left" && side !== "right") || (seconds !== undefined && !(seconds > 0))) throw new UsageError(USAGE)
  const end = await runLive(api, out, read(rest[0]!), { seconds, side, phone: value("phone") })
  const text = `■  ${liveEnding(end)}`
  if (end.why === "error") return out.printFailed(end, text)
  out.print(end, text)
  return 0
}
