// An intent as a list of steps (`manina intents run NAME --phase P --set key=value`): each step is done here, one
// request to the server at a time. Every target goes through Manina's model: a tap or a look is POST /find (its
// locate), a goal is POST /runs, typed or pasted text is POST /phones/act. Flows are kept on this computer only.

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { flowSchema, PLACEHOLDER, stepTexts, type Acted, type Flow, type FlowStep, type Found, type RunStatus } from "@manina/contracts"
import { configDir, writePrivate } from "@manina/core"
import { UsageError } from "./args.ts"

/** A saved flow: kept in flows.json in the config dir, never sent to the account. */
export interface FlowIntent {
  id: string
  title: string
  flow: Flow
  updatedAt: string
}

const flowsFile = () => join(configDir(), "flows.json")
const notesFile = () => join(configDir(), "flow-approvals.json")
const readJson = <T>(file: string, empty: T): T => {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return empty
  }
}

export const listFlows = (): FlowIntent[] => readJson(flowsFile(), [])

export function findFlow(key: string): FlowIntent | undefined {
  return listFlows().find((f) => f.id === key || f.title.toLowerCase() === key.toLowerCase())
}

/** A flow from a JSON file, checked; the same title replaces the one saved before. */
export function saveFlow(title: string, json: string): FlowIntent {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch (error) {
    throw new UsageError("the flow is not JSON: " + (error as Error).message)
  }
  const parsed = flowSchema.safeParse(raw)
  if (!parsed.success) throw new UsageError("the flow is refused:\n" + parsed.error.issues.map((i) => `  ${i.path.join(".") || "flow"}: ${i.message}`).join("\n"))
  const old = findFlow(title)
  const saved: FlowIntent = { id: old?.id ?? crypto.randomUUID().replaceAll("-", ""), title: old?.title ?? title, flow: parsed.data, updatedAt: new Date().toISOString() }
  writePrivate(flowsFile(), JSON.stringify([...listFlows().filter((f) => f.id !== saved.id), saved], null, 2))
  return saved
}

export function removeFlow(id: string): void {
  writePrivate(flowsFile(), JSON.stringify(listFlows().filter((f) => f.id !== id), null, 2))
}

/** How long a person has to approve after the approval phase was done, and a later phase to follow the yes. */
export const APPROVAL_MS = 15 * 60_000
const noteKey = (intent: string, phone: string) => `${intent} ${phone}`
/** When the approval phase was last done on a phone, and when a person said yes to it. */
type Note = { done: number; yes?: number }
const approvals = () => readJson<Record<string, Note>>(notesFile(), {})
function note(key: string, value: Note | undefined): void {
  const notes = approvals()
  if (value === undefined) delete notes[key]
  else notes[key] = value
  writePrivate(notesFile(), JSON.stringify(notes))
}

/** `manina intents approve NAME`: a person's yes to the approval phase done on this phone in the last 15 minutes. */
export function approveFlow(intent: FlowIntent, phoneKey: string, now = Date.now()): void {
  const phase = intent.flow.approval
  if (!phase) throw new UsageError(`${intent.title} has no approval phase`)
  const key = noteKey(intent.id, phoneKey)
  const done = approvals()[key]?.done
  if (done === undefined || now - done > APPROVAL_MS) throw new Error(`${phase} was not done on this phone in the last 15 minutes: run --phase ${phase} first`)
  note(key, { done, yes: now })
}

/** What a flow does on the phone. */
export interface FlowPhone {
  find(what: string, tap: boolean): Promise<Found>
  type(text: string): Promise<Acted>
  paste(text: string): Promise<Acted>
  /** Whether the screen is that page, as the planner judges a goal done (POST /check); undefined with no such planner. */
  check(text: string): Promise<{ yes: boolean; why: string } | undefined>
  run(task: { goal: string; steps?: string; maxSteps: number }): Promise<{ status: RunStatus; text?: string }>
  sleep(ms: number): Promise<void>
}

/** Look again up to 3 times, 1.5 s apart; a check waits 1.5 s before it looks. */
export const LOOK = { times: 3, apartMs: 1500, checkAfterMs: 1500 }
/**
 * How sure locate must be that a thing is there: for an optional tap, for a final target a tap before the approval
 * must keep off, and for `home` and `check` with no planner that sees the screen. Locate also gives a high number
 * for the nearest look-alike (inside a note, "the notes list" is the back button at 0.98): a page is judged by the
 * planner when there is one, and else not taken as seen when what was found is its back or close button.
 */
export const SURE = 0.9
const BACK = "the back or close button at the top of the screen"
/** Two located points this near, in picture pixels, are taken as one control. */
const NEAR = 60
const near = (a: Found, b: Found) => Math.hypot(a.x - b.x, a.y - b.y) < NEAR
const finalWhats = (s: FlowStep): string[] => (s.do !== "tap" ? [] : [...(s.final ? [s.what] : []), ...(s.then ? finalWhats(s.then) : [])])

export interface FlowResult {
  intent: string
  phase: string
  steps: { n: number; do: string; ok: boolean; why: string }[]
  status: "done" | "needs" | "error"
}

/** Thrown by a step the phone did not let through: the flow stops there and needs a person. */
class Needs extends Error {}

/**
 * Run one phase of a flow. Refused before anything is done: a phase that is not there, an input missing, too long or
 * not declared, a `use` of a flow that is not here or has a final step, and a phase after the approval
 * phase when that one was not done on this phone in the last 15 minutes.
 */
export async function runFlow(o: { intent: FlowIntent; phase?: string; set: Record<string, string>; phoneKey: string; phone: FlowPhone; say?: (line: string) => void; now?: () => number }): Promise<FlowResult> {
  const now = o.now ?? Date.now
  const flow = flowSchema.parse(o.intent.flow)
  const names = Object.keys(flow.phases)
  const phase = o.phase ?? names[0]!
  if (!flow.phases[phase]) throw new UsageError(`${o.intent.title} has no phase "${phase}": ${names.join(", ")}`)

  // The steps this phase reaches, through `then` and `use`, checked before anything runs.
  const reached: FlowStep[] = []
  const declared = new Map(Object.entries(flow.inputs))
  const walk = (steps: FlowStep[], depth: number): void => {
    for (const s of steps) {
      reached.push(s)
      if (s.do === "tap" && s.then) walk([s.then], depth)
      if (s.do !== "use") continue
      if (depth >= 3) throw new UsageError(`"use" goes more than 3 flows deep at ${s.intent}`)
      const used = findFlow(s.intent)
      if (!used) throw new UsageError(`no flow "${s.intent}" on this computer for "use"`)
      const steps = used.flow.phases[s.phase]
      if (!steps) throw new UsageError(`${used.title} has no phase "${s.phase}"`)
      if (steps.some((t) => t.do === "tap" && t.final)) throw new UsageError(`a used phase has no final step: ${used.title} ${s.phase}`)
      for (const [key, input] of Object.entries(used.flow.inputs)) if (!declared.has(key)) declared.set(key, input)
      walk(steps, depth + 1)
    }
  }
  walk(flow.phases[phase]!, 0)
  const values: Record<string, string> = {}
  for (const [key, value] of Object.entries(o.set)) {
    const input = declared.get(key)
    if (!input) throw new UsageError(`${o.intent.title} takes no input "${key}": ${[...declared.keys()].join(", ") || "it takes none"}`)
    if (input.max !== undefined && [...value].length > input.max) throw new UsageError(`${key} is ${[...value].length} characters long: at most ${input.max}`)
    if (input.type === "file" && !existsSync(value)) throw new UsageError(`${key} names no file: ${value}`)
    values[key] = value
  }
  // Only what this phase types or looks for is asked for.
  for (const [, key] of reached.flatMap(stepTexts).flatMap((text) => [...text.matchAll(PLACEHOLDER)])) {
    const input = declared.get(key!)
    if (!input) throw new UsageError(`{{${key}}} is no input of ${o.intent.title}`)
    if (values[key!] === undefined && !input.optional) throw new UsageError(`give ${key}: --set ${key}=…`)
    values[key!] ??= ""
  }
  const fill = (text: string) => text.replace(PLACEHOLDER, (_, key: string) => values[key] ?? o.set[key] ?? "")

  const key = noteKey(o.intent.id, o.phoneKey)
  const approvalAt = flow.approval === undefined ? -1 : names.indexOf(flow.approval)
  const afterApproval = approvalAt >= 0 && names.indexOf(phase) > approvalAt
  if (afterApproval) {
    const yes = approvals()[key]?.yes
    if (yes === undefined || now() - yes > APPROVAL_MS) throw new Error(`${phase} runs only in the 15 minutes after a person approved ${flow.approval} on this phone: run --phase ${flow.approval}, then manina intents approve "${o.intent.title}"`)
  }
  /** Runs left to get back on the way; none after the approval, where the screen is the one the person approved. */
  let recoveries = flow.recover && !afterApproval ? 3 : 0
  // Before the approval, no tap may land on what a later phase publishes, sends or pays with.
  const finalTargets = approvalAt >= 0 && !afterApproval ? names.slice(approvalAt + 1).flatMap((p) => flow.phases[p]!.flatMap(finalWhats)).map(fill) : []

  const { phone } = o
  const result: FlowResult = { intent: o.intent.title, phase, steps: [], status: "done" }
  const record = (what: string, ok: boolean, why: string) => {
    const n = result.steps.length + 1
    result.steps.push({ n, do: what, ok, why })
    o.say?.(`${String(n).padStart(3)} ${what.padEnd(5)} ${ok ? "ok" : "not done"}  ${why}`)
    if (!ok) throw new Needs(why)
  }
  /** Whether `what` is on the screen; a page (`home`, `check`) only when the model is sure and it is not the back button. */
  let planner = true
  /** How many `use`s deep the step being done is. */
  let inside = 0
  const seen = async (what: string, page: boolean) => {
    if (page && planner) {
      const judged = await phone.check(what)
      if (judged) return judged.yes
      planner = false
    }
    const hit = await phone.find(what, false)
    if (!page || !hit.on_screen) return hit.on_screen
    if (hit.present_prob < SURE) return false
    const back = await phone.find(BACK, false)
    return !(back.on_screen && near(hit, back))
  }
  const look = async (what: string, times: number, page = false) => {
    for (let n = 1; n <= times; n++) {
      if (n > 1) await phone.sleep(LOOK.apartMs)
      if (await seen(what, page)) return true
    }
    return false
  }
  /** A tap on `what`, looking for it up to 3 times: whether it was tapped, or why it was not made. */
  const tapOn = async (what: string, optional?: boolean): Promise<boolean | string> => {
    // Nothing to weigh before the tap: one look that taps only when it is on the screen.
    const plain = !optional && (inside > 0 || !finalTargets.length)
    for (let n = 1; n <= LOOK.times; n++) {
      if (n > 1) await phone.sleep(LOOK.apartMs)
      if (plain) {
        if ((await phone.find(what, true)).tapped) return true
        continue
      }
      const hit = await phone.find(what, false)
      // An optional tap is made only when the model is sure: else the nearest look-alike would be tapped.
      if (!hit.on_screen || (optional && hit.present_prob < SURE)) continue
      // Only this flow's own steps: a used flow is another app, where a final target is only a look-alike.
      for (const target of inside ? [] : finalTargets) {
        const final = await phone.find(target, false)
        if (!(final.on_screen && final.present_prob >= SURE && near(hit, final))) continue
        // Locate puts a final target that is not there on its look-alike (a checkmark for a Next hidden by the
        // keyboard, at 0.98): the planner says whether the screen shows it. With no planner, the tap is not made.
        const judged = planner ? await phone.check(target) : undefined
        if (!judged || judged.yes) return `${what} is where ${target} is, which only a phase after the approval taps: nothing was tapped`
      }
      if ((await phone.find(what, true)).tapped) return true
    }
    return false
  }
  const checked = async (check: string | undefined) => {
    if (!check) return true
    await phone.sleep(LOOK.checkAfterMs)
    return look(fill(check), LOOK.times, true)
  }
  /** One step: "" when it was done, else why it was not. */
  const act = async (s: FlowStep): Promise<string> => {
    if (s.do === "run") {
      const ran = await phone.run({ goal: fill(s.goal), steps: s.steps ? fill(s.steps) : undefined, maxSteps: s.maxSteps ?? 12 })
      if (ran.status !== "done") return `the run ended ${ran.status}${ran.text ? ": " + ran.text : ""}`
      return (await checked(s.check)) ? "" : `${s.check} not seen after it`
    }
    if (s.do === "type" || s.do === "paste") {
      const text = fill(s.text)
      if (text) await (s.do === "paste" ? phone.paste(text) : phone.type(text))
      return (await checked(s.check)) ? "" : `${s.check} not seen after ${s.do === "paste" ? "pasting" : "typing"}`
    }
    if (s.do === "use") return ""
    const what = fill(s.what)
    if (s.do === "see") {
      if (!(await look(what, s.tries ?? LOOK.times))) return s.optional ? "" : `${what} not seen`
      return (await checked(s.check)) ? "" : `${s.check} not seen`
    }
    if (s.final) {
      // A publish, send or payment: looked up once more right before the tap, and never done twice.
      if (!(await look(what, 1))) return `${what} not seen: nothing was tapped`
      const hit = await phone.find(what, true)
      if (hit.tapped) note(key, undefined)
      if (!hit.tapped) return `${what} was gone before the tap: nothing was tapped`
      if (s.then) return act(s.then)
      return (await checked(s.check)) ? "" : `tapped once; ${s.check} not seen after it, and it is not tapped again`
    }
    const tries = s.once ? 1 : (s.tries ?? 3)
    for (let taps = 0; ; ) {
      const tapped = await tapOn(what, s.optional)
      if (typeof tapped === "string") return tapped
      if (!tapped) return taps === 0 && s.optional ? "" : taps === 0 ? `${what} not seen` : `${what} not seen again after ${taps} tap${taps > 1 ? "s" : ""}`
      taps++
      const missed = s.then ? await act(s.then) : (await checked(s.check)) ? "" : `${s.check} not seen after the tap`
      if (!missed) return ""
      if (taps >= tries) return s.once ? `${missed}; tapped once and not again` : missed
    }
  }
  let doing = "start"
  const step = async (s: FlowStep): Promise<void> => {
    doing = s.do
    if (s.do !== "use") {
      const why = await act(s)
      return record(s.do, ...done(why && (await recovered(s)) ? "" : why))
    }
    const used = findFlow(s.intent)!
    inside++
    try {
      if (used.flow.start) await start(used.flow.start)
      for (const inner of used.flow.phases[s.phase]!) await step(inner)
    } finally {
      inside--
    }
  }
  /**
   * A tap or a look that was not done: one run, planned from the screen as it is, to what the step leads to (its
   * check) or else to what it looks for, then the step once more. A `once` tap is not made again.
   */
  const recovered = async (s: FlowStep): Promise<boolean> => {
    if ((s.do !== "tap" && s.do !== "see") || (s.do === "tap" && s.then) || inside > 0 || recoveries === 0) return false
    recoveries--
    const target = fill(s.check ?? s.what)
    const keepOff = finalTargets.length ? ` Never tap ${finalTargets.join(" or ")}.` : ""
    const app = flow.start ? `In ${flow.start.app}, ` : ""
    o.say?.(`    off the way: a run to get to ${target}`)
    await phone.run({ goal: `${app}get to the screen that shows ${target}, and stop there.${keepOff}`, maxSteps: 12 })
    if (s.check && (await look(target, LOOK.times, true))) return true
    return !(s.do === "tap" && s.once) && !(await act(s))
  }
  const done = (why: string): [boolean, string] => [!why, why || "done"]
  const start = async (st: NonNullable<Flow["start"]>) => {
    // Any page of the app counts as open: which page it is, `home` says.
    const opened = await phone.run({ goal: `Open the ${st.app} app (any page of ${st.app} counts)`, steps: `Open ${st.app}`, maxSteps: 4 })
    if (!st.home) return record("start", opened.status === "done", opened.status === "done" ? `${st.app} open` : `${st.app} did not open (${opened.status})`)
    if (await look(st.home, LOOK.times, true)) return record("start", true, `${st.app} open`)
    // The app was left elsewhere (or did not open): one try to get there, else nothing more is done.
    await phone.run({ goal: `In ${st.app}, go back to ${st.home}`, maxSteps: 8 })
    if (await look(st.home, LOOK.times, true)) return record("start", true, `${st.app} open, back at ${st.home}`)
    record("start", false, `${st.home} not seen in ${st.app}: nothing else was done`)
  }
  try {
    if (flow.start && !afterApproval) await start(flow.start)
    for (const s of flow.phases[phase]!) await step(s)
    if (phase === flow.approval) note(key, { done: now() })
  } catch (error) {
    if (error instanceof Needs) result.status = "needs"
    else {
      result.status = "error"
      result.steps.push({ n: result.steps.length + 1, do: doing, ok: false, why: (error as Error).message })
    }
  }
  return result
}
