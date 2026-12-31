import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { RunResult } from "@manina/contracts"
import { Controls } from "./flow-controls.ts"
import type { Token } from "./device/view.ts"
import { formatPlan, planLines, readAct, type ActResult, type Point } from "./act.ts"
import { goalApp } from "./apps.ts"
import { configDir, writePrivate } from "./paths.ts"
import { listRuns } from "./history.ts"
import { stepShot, stepShotCount } from "./replay.ts"
import type { Client } from "./manina/client.ts"
import type { Shot } from "./shot.ts"

export type Instruction = {
  kind: string
  op: string
  what?: string
  app?: string
  final?: boolean
  requires_approval?: boolean
  self_check?: { passed?: boolean }
  source_step_n?: number
  /** Local only, never sent: where across the screen the learned run tapped (0..1), and the exact text it typed. */
  ox?: number
  literal?: string
}

export interface Learned {
  goal: string
  app: string
  phone: string
  intent?: string
  plan?: string
  rate: number | null
  id: string
  steps: Instruction[]
}

/**
 * Saved steps: on by default for Android phones (measured on our test Redmi), and with MANINA_FLOWS=1 on any other phone;
 * MANINA_FLOWS=0 turns them off everywhere. `source` is the phone's kind ("adb" for Android); none means a person's own
 * explicit command (`intents learn`), on unless turned off.
 */
export function flowsOn(source?: string): boolean {
  const flag = process.env.MANINA_FLOWS
  return flag === "1" || (flag !== "0" && (source === undefined || source === "adb"))
}
/** Exact free-form repeats too: on with flows, unless MANINA_FLOW_EXACT=0. */
export const exactOn = (source?: string) => flowsOn(source) && process.env.MANINA_FLOW_EXACT !== "0"

type Service = Pick<Client, "flow" | "anchor">
const normal = (goal: string) => goal.trim().normalize("NFC")

/** A goal or a step that pays, sends, posts or deletes: never learned, never replayed without a person. */
const RISKY = /\b(?:pay|pays|paid|paying|payment|purchase|buy|checkout|check out|place (?:the |an |my |your )?order|send|sends|sent|sending|post|posts|posting|publish|delete|deletes|erase|transfer|submit)\b|支付(?!宝)|付款|购买|下单|订单|结算|发送|发布|删除|转账|提交/i
export const risky = (text = "") => RISKY.test(text.normalize("NFKC"))
const fixedOp = (op: string) => /^(SWIPE_UP|SWIPE_DOWN|SWIPE_LEFT|SWIPE_RIGHT|BACK)$/.test(op)

/** The app the run opened first, for a goal that names none. */
export function firstOpenApp(run: RunResult): string {
  return run.steps.find(s => s.op === "OPEN")?.value ?? ""
}

/**
 * Only an exact match: the same phone, the same goal (trimmed, NFC) and the same plan, never a similar one. A free-form
 * repeat also needs at least half its taps checked by the compiler (or none to check), at least one learned anchor or
 * typed text, and every tap either a checked anchor or a step left to the model.
 */
export function matches(item: Learned, goal: string, phone: string, intent?: string, plan?: string): boolean {
  if ((item.plan ?? "") !== (plan?.trim() ? formatPlan(planLines(plan)) : "")) return false
  if (item.phone !== phone || normal(item.goal) !== normal(goal) || risky(goal)) return false
  if (goalApp(goal) && item.app !== goalApp(goal)) return false
  if (intent) return item.intent === intent
  return !item.intent && (item.rate === null || item.rate >= 0.5) &&
    item.steps.some(s => s.kind === "reflex_locate" || s.kind === "reflex_type") &&
    item.steps.every(s => s.op !== "TAP" || s.kind === "dynamic_act" || (s.kind === "reflex_locate" && s.self_check?.passed === true))
}

// Learned only from a checked DONE, and never a task that pays, sends, posts or deletes.
export function verified(run: RunResult): boolean {
  const last = run.steps.at(-1)
  return run.status === "done" && last?.op === "DONE" && last.checked === true &&
    !run.messages?.length && !run.late?.length && !run.failure && !risky(run.goal) &&
    run.steps.length > 1 && run.steps.length <= 65 &&
    // Keys pressed together on the keyboard are no steps of their own: what is left of such a run is not the task.
    run.steps.every(s => !s.by && !s.failed && !s.unconfirmed && !s.keyed && !risky(s.text) &&
      /^(OPEN|TAP|TYPE|SWIPE_UP|SWIPE_DOWN|SWIPE_LEFT|SWIPE_RIGHT|BACK|WAIT|CHECK|DONE)$/.test(s.op) &&
      (s.op !== "TYPE" || !!s.value))
}

const OPPOSITE: Record<string, string> = { SWIPE_UP: "SWIPE_DOWN", SWIPE_DOWN: "SWIPE_UP", SWIPE_LEFT: "SWIPE_RIGHT", SWIPE_RIGHT: "SWIPE_LEFT" }
const MOVE = (op: string) => op !== "WAIT" && op !== "CHECK" && op !== "DONE"

/**
 * The steps without their detours: a tap (and what was done on the page it opened) followed by BACK is a way in and out
 * again, so both go; so does a swipe straight undone by the opposite swipe (up then down). A BACK with nothing to leave (right after the app opens, or after typing) stays. Repeated taps of
 * the same label are left alone: a calculator's keys and a tab bar legitimately repeat.
 */
export function prune<T extends { op: string }>(steps: T[]): T[] {
  const kept: T[] = []
  for (const s of steps) {
    if (OPPOSITE[s.op] && kept.at(-1)?.op === OPPOSITE[s.op]) { kept.pop(); continue }
    if (s.op === "BACK") {
      const at = kept.findLastIndex(k => k.op === "TAP")
      if (at >= 0) { kept.length = at; continue }
    }
    kept.push(s)
  }
  return kept
}

/** Actions a run took, without waits, checks and the final DONE. */
export const moves = (run: Pick<RunResult, "steps">) => run.steps.filter(s => MOVE(s.op)).length

/**
 * Whether steps went anywhere after the app opened. A run that only launched the app got there because the app (Settings
 * opens on the page it was left on) already showed the goal: it says nothing of the way, so it is neither learned nor the
 * shortest known run. One such run, as the bar, kept every real run of the goal from being learned.
 */
export const navigates = (steps: readonly { op: string }[]) => steps.some(s => MOVE(s.op) && s.op !== "OPEN")

/**
 * A run still on its way to being learned: no detour so far, no second launch, nothing failed, and no step taken by a person.
 * What only a learnable run needs (its DONE checked by the planner, its keys tapped one by one) is not spent on one that is not.
 */
export const learnable = (steps: Pick<RunResult["steps"][number], "op" | "by" | "failed" | "unconfirmed">[]) =>
  prune(steps).length === steps.length && steps.filter(s => s.op === "OPEN").length <= 1 &&
  steps.every(s => !s.by && !s.failed && !s.unconfirmed)

/**
 * The fewest actions a done run of this goal on this phone took, from the saved flow and the local history (the run
 * `except` excluded), or undefined when there is none yet.
 */
export function shortest(goal: string, phone: string, except?: string): number | undefined {
  const counts: number[] = []
  try {
    for (const r of listRuns(500)) {
      if (r.id !== except && navigates(r.steps) && r.phone === phone && normal(r.goal) === normal(goal) && r.status === "done" && r.steps.length > 1 &&
          r.steps.every(s => !s.failed && !s.unconfirmed && !s.by) && prune(r.steps).length === r.steps.length) counts.push(moves(r))
    }
    for (const s of saved()) if (s.phone === phone && normal(s.goal) === normal(goal) && navigates(s.steps)) counts.push(s.steps.length)
  } catch {}
  return counts.length ? Math.min(...counts) : undefined
}

/**
 * A run worth learning from: verified, and no detour: no way in and out again (a tap then BACK), no second app launch,
 * and not clearly longer than the shortest known run of the same task (`best`, its action count).
 */
export function clean(run: RunResult, best?: number): boolean {
  if (!verified(run) || !navigates(run.steps)) return false
  if (prune(run.steps).length !== run.steps.length || run.steps.filter(s => s.op === "OPEN").length > 1) return false
  return best === undefined || moves(run) < best + Math.max(2, Math.ceil(best / 4))
}

/** A tap step's own label: its quoted words (点"我的设备", Tap "General"), else its words without the verb. */
const QUOTED = /["“「『]([^"”」』]{1,48})["”」』]/
const VERB = /^(?:tap|click|press|open|select|choose|go to|点击?|按|打开|进入|选择)\s*/i
export function tapLabel(text: string, goal: string): string | undefined {
  const quoted = QUOTED.exec(text)?.[1]?.trim()
  if (quoted) return quoted
  const bare = text.trim().replace(VERB, "").replace(/[.。]$/, "").trim()
  // The actor's step text is sometimes the whole goal again: no label, the step is left to the model.
  const g = normal(goal).toLowerCase().replace(/[.。]$/, "")
  const b = bare.toLowerCase()
  if (!bare || bare.length > 48 || /[,，;；]|\bthen\b|然后|再/.test(bare) || b === g || (b.length > 24 && g.includes(b))) return undefined
  return bare
}

export async function compile(client: Service, run: RunResult, intent?: string): Promise<Learned> {
  if (!verified(run) || !/^[\da-f-]+$/i.test(run.id) || process.env.MANINA_NO_REPLAY === "1")
    throw new Error("Learning needs a navigation task with a checked DONE and its step pictures.")
  // A screen read again before acting keeps an extra picture, and step numbers no longer name their pictures.
  if (stepShotCount(run.id) !== run.steps.length) throw new Error("The step pictures do not match the steps.")
  const app = goalApp(run.goal) || firstOpenApp(run) || ""
  const steps = []
  const local = new Map<number, Pick<Instruction, "ox" | "literal">>()
  // A custom plan keeps its own steps; any other run is learned without its ways in and out again.
  for (const s of run.planner === "own" ? run.steps : prune(run.steps)) {
    if (s.op === "WAIT" || s.op === "CHECK" || s.op === "DONE") continue
    const base = { n: s.n, op: s.op, plan_step: s.text }
    if (s.op === "OPEN") {
      if (steps.length || !s.value) throw new Error("Only one initial app launch can be learned.")
      steps.push({ ...base, app: s.value })
    } else if (s.op === "TAP") {
      const file = stepShot(run.id, s.n)
      if (!file || !s.at || !s.text) throw new Error("A tap is missing its picture, label or position.")
      const image = await Bun.file(file).bytes()
      const { width, height } = await new Bun.Image(image).metadata()
      const what = tapLabel(s.text, run.goal)
      const at = { x: width * s.at.x / 1000, y: height * s.at.y / 1000, image: Buffer.from(image).toString("base64") }
      steps.push(what ? { ...base, what, ...at } : { n: s.n, op: s.op, ...at })
      local.set(s.n, { ox: s.at.x / 1000 })
    } else if (s.op === "TYPE") {
      steps.push({ ...base, text: s.value })
      local.set(s.n, { literal: s.value })
    } else steps.push(base)
  }
  if (!steps.length) throw new Error("No actions to learn.")
  const result = await client.flow("compile", { goal: run.goal, app, steps }) as {
    id: string; flow: { schema: string; steps: Instruction[] }; stats: { self_check_pass_rate: number | null }
  }
  if (result.flow?.schema !== "CompiledReflexFlow.v1" || !Array.isArray(result.flow.steps) ||
      !result.flow.steps.length || result.flow.steps.length > steps.length || !result.id)
    throw new Error("Unrecognized compiled flow.")
  const plan = run.planner === "own" ? run.plan : undefined
  if (plan && planLines(plan).length !== result.flow.steps.length) throw new Error("The compiler changed the number of custom steps.")
  const learnt = result.flow.steps.map(step => ({ ...step, ...local.get(step.source_step_n ?? -1) }))
  // A typed text is only ever replayed as the learned run typed it.
  if (learnt.some(step => step.op === "TYPE" && !step.literal)) throw new Error("A typed step lost its text.")
  return { plan, goal: run.goal, phone: run.phone, app, intent, id: result.id, steps: learnt, rate: result.stats.self_check_pass_rate }
}

const file = () => join(configDir(), "learned-intents.json")
function saved(): Learned[] {
  try {
    const data = JSON.parse(readFileSync(file(), "utf8"))
    if (Array.isArray(data)) return data
  } catch {}
  return []
}

/** Saves a flow for its goal and phone; a shorter one already saved for them stays, unless `force` (a person's own choice). */
export function remember(item: Learned, force = false) {
  const same = (s: Learned) => s.intent === item.intent && s.phone === item.phone && s.plan === item.plan && normal(s.goal) === normal(item.goal)
  if (!force && !navigates(item.steps)) return
  if (!force && saved().some(s => same(s) && navigates(s.steps) && s.steps.length < item.steps.length)) return
  const rest = saved().filter(s => !same(s))
  writePrivate(file(), JSON.stringify([item, ...rest].slice(0, 100)))
}

/** The same goal ran on this phone before (in the local history): a free-form task is learned from its repeat only. */
export function repeated(goal: string, phone: string): boolean {
  try {
    return listRuns(500).some(r => r.phone === phone && normal(r.goal) === normal(goal))
  } catch {
    return false
  }
}

export function learned(client: Service, goal: string, phone: string, intent?: string, plan?: string) {
  try {
    const item = saved().find(s => matches(s, goal, phone, intent, plan))
    if (item) return new Replay(item, client)
  } catch {} // An unreadable cache leaves the original plan intact.
}

export interface Reply {
  status: string
  action?: { op: string; point?: Point; box?: number[]; app?: string; text?: string; op_prob?: number; present_prob?: number; step_text?: string }
  advance_step?: boolean
  present_prob?: number
  requires_approval?: boolean
  confirm_reason?: string
}

type Choice = { ask: string } | { answer: ActResult } | undefined
export function inside(p: Point | undefined, shot: Shot): p is Point {
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && p.x > 0 && p.x < shot.width && p.y > 0 && p.y < shot.height
}

/**
 * Where in a found row to tap: across it where the learned run tapped (a switch at the right edge stays a switch), else
 * on a wide row's label at the left. The service gives the box's centre, half a screen from the label on an iPhone's
 * list rows, and the pointer then needed a second look (our test iPhone 8 Plus).
 */
export function rowPoint(point: Point, box: number[] | undefined, ox: number | undefined, shot: Shot): Point {
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)) return point
  const [x1, y1, x2, y2] = box as [number, number, number, number]
  const w = x2 - x1
  if (w <= 0 || point.y < y1 || point.y > y2) return point
  const x = typeof ox === "number" ? ox * shot.width : NaN
  let rx: number | undefined
  if (x >= x1 && x <= x2) rx = Math.min(0.88, Math.max(0.14, (x - x1) / w))
  else if (w >= 0.58 * shot.width) rx = 0.22
  return rx === undefined ? point : { x: Math.round(x1 + rx * w), y: point.y }
}

/** One cursor per run. A miss already includes the service's single recovery attempt. */
export class Replay {
  private controls = new Controls()
  private at = 0
  private stopped = false
  /** Recovered misses in a row: the saved steps are left at the second. */
  private recoveries = 0
  calls = 0
  approvals = 0
  lookups = 0

  constructor(readonly item: Learned, private client: Service) {}

  private from?: { at: number; recoveries: number }

  /** The next saved step for this screen: an action to take, a question for the person, or nothing (leave the saved steps). */
  async next(shot: Shot, history: string, changed: boolean, signal?: AbortSignal, read?: () => Promise<Token[] | undefined>): Promise<Choice> {
    const from = { at: this.at, recoveries: this.recoveries }
    const choice = await this.pick(shot, history, changed, signal, read)
    this.from = choice && "answer" in choice && !this.stopped ? from : undefined
    return choice
  }

  /** The last action was not made (the screen moved first): the same saved step is asked again on the next picture. */
  undo(): boolean {
    if (this.from === undefined) return false
    this.at = this.from.at
    this.recoveries = this.from.recoveries
    this.from = undefined
    this.stopped = false
    return true
  }

  private async pick(shot: Shot, history: string, changed: boolean, signal?: AbortSignal, read?: () => Promise<Token[] | undefined>): Promise<Choice> {
    if (this.stopped) return
    this.stopped = true
    if (this.at && !changed) return
    const step = this.item.steps[this.at]
    if (!step) return { answer: readAct({ op: "DONE", step: "done", op_prob: 1 }) }
    const label = step.what || step.app || step.op
    // A sensitive step stops for the person before anything is asked, so an unanswered request cannot skip the pause.
    if (step.final || step.requires_approval || risky(step.what) || risky((step as { subgoal?: string }).subgoal)) {
      this.approvals++
      return { ask: label }
    }
    if (read) {
      const local = await this.controls.next(this.item.app, this.item.steps, this.at, shot, read, text => {
        this.lookups++
        return this.client.anchor(shot.base64, text, signal)
      }).catch(() => undefined)
      if (local?.skip !== undefined) {
        this.at = local.skip
        this.stopped = false
        return this.pick(shot, history, true, signal, read)
      }
      if (local?.op && (local.op === "SWIPE_UP" || inside(local.point, shot))) {
        this.at++
        this.stopped = false
        return { answer: readAct({ ...local, step: this.item.plan ? "step " + this.at : "step 1",
          step_text: local.op === "TAP" ? "Tap " + label : "Swipe up", op_prob: 1, present_prob: 1 }) }
      }
    }
    this.calls++
    const { ox, literal, ...sent } = step
    const result = await this.client.flow("step", {
      goal: this.item.goal, flow_id: this.item.id, step: sent, history, image: shot.base64,
    }, signal) as Reply | undefined
    if (!result) return
    const a = result.action
    if (result.status === "approval_required" || result.requires_approval || a?.op === "ASK_CONFIRM") {
      this.approvals++
      return { ask: result.confirm_reason || label }
    }
    if (result.status === "fast_forward_next" && result.advance_step === true && this.item.steps[this.at + 1]) {
      this.at++
      this.recoveries = 0
      this.stopped = false
      return this.pick(shot, history, true, signal, read)
    }
    const hit = result.status === "reflex_hit"
    const recovery = result.status === "reflex_miss_recovered"
    // A step left to the model takes the model's own answer, whatever its op.
    const dynamic = result.status === "dynamic_act_executed" && step.kind === "dynamic_act"
    if (!a || (!hit && !recovery && !dynamic)) return
    if (!recovery && result.advance_step !== true) return
    if (hit && a.op !== step.op) return
    if (dynamic && !(Number(a.op_prob) >= 0.75)) return
    if (risky(a.step_text)) {
      this.approvals++
      return { ask: a.step_text! }
    }
    // The service's gate for a hit is 0.75; the model's own answers keep the stricter one.
    const present = hit ? result.present_prob : a.present_prob
    let point = a.point
    if (a.op === "TAP") {
      if (!inside(a.point, shot) || typeof present !== "number" || !(present >= (hit ? 0.75 : 0.9) && present <= 1)) return
      if (hit && step.kind !== "reflex_locate") return
      if (!hit && (!a.step_text || !(Number(a.op_prob) >= 0.75))) return
      if (hit) point = rowPoint(a.point, a.box, ox, shot)
    } else if (a.op === "OPEN") {
      if (!hit || this.at || !a.app || a.app !== step.app) return
    } else if (a.op === "TYPE") {
      // Only the literal the learned run typed, for this same goal.
      if (!hit || !literal || a.text !== literal) return
    } else if (!fixedOp(a.op) || recovery) return
    const text = a.op === "OPEN" ? "Open " + a.app : a.op === "TYPE" ? "Type " + a.text : a.op === "BACK" ? "Go back" :
      a.op.startsWith("SWIPE_") ? "Swipe " + a.op.slice(6).toLowerCase() : hit ? "Tap " + label : a.step_text
    const answer = readAct({ op: a.op, step: this.item.plan ? "step " + (this.at + 1) : "step 1", step_text: text, point, app: a.app,
      ...(a.op === "TYPE" && { text: a.text }), present_prob: present, op_prob: hit ? 1 : a.op_prob })
    if (recovery) {
      // One recovered miss goes on with the saved steps; a second in a row leaves them. The step is made only by the
      // model's tap on its own label (the service says advance_step only for a DONE): clearing the way leaves it due.
      this.recoveries++
      if (result.advance_step === true || (step.what && a.step_text?.toLowerCase().includes(step.what.toLowerCase()))) this.at++
    } else {
      this.recoveries = 0
      this.at++
    }
    this.stopped = this.recoveries >= 2
    return { answer }
  }
}
