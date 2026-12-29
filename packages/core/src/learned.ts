import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { RunResult } from "@manina/contracts"
import { Controls } from "./flow-controls.ts"
import type { Token } from "./device/view.ts"
import { formatPlan, planLines, readAct, type ActResult, type Point } from "./act.ts"
import { goalApp } from "./apps.ts"
import { configDir, writePrivate } from "./paths.ts"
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

type Service = Pick<Client, "flow" | "anchor">
const normal = (goal: string) => goal.trim().normalize("NFC")

export function matches(item: Learned, goal: string, phone: string, intent?: string, plan?: string): boolean {
  if ((item.plan ?? "") !== (plan?.trim() ? formatPlan(planLines(plan)) : "")) return false
  if (!item.app || item.app !== goalApp(goal) || item.phone !== phone || normal(item.goal) !== normal(goal)) return false
  if (intent) return item.intent === intent
  return !item.intent && item.rate === 1 && item.steps.some(s => s.op === "TAP") &&
    item.steps.every(s => s.op !== "TAP" || (s.kind === "reflex_locate" && s.self_check?.passed === true))
}

// Learn navigation only. A typed entry or an operation we cannot reproduce invalidates the whole path.
export function verified(run: RunResult): boolean {
  const last = run.steps.at(-1)
  return run.status === "done" && last?.op === "DONE" && last.checked === true &&
    !run.messages?.length && !run.late?.length && !run.failure && !!goalApp(run.goal) &&
    run.steps.length > 1 && run.steps.length <= 65 &&
    run.steps.every(s => !s.by && !s.failed && !s.unconfirmed && /^(OPEN|TAP|SWIPE_UP|WAIT|CHECK|DONE)$/.test(s.op))
}

export async function compile(client: Service, run: RunResult, intent?: string): Promise<Learned> {
  if (!verified(run) || !/^[\da-f-]+$/i.test(run.id) || process.env.MANINA_NO_REPLAY === "1")
    throw new Error("Learning needs a navigation task with a checked DONE and its step pictures.")
  // A screen read again before acting keeps an extra picture, and step numbers no longer name their pictures.
  if (stepShotCount(run.id) !== run.steps.length) throw new Error("The step pictures do not match the steps.")
  const app = goalApp(run.goal)
  const steps = []
  for (const s of run.steps) {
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
      steps.push({ ...base, x: width * s.at.x / 1000, y: height * s.at.y / 1000, image: Buffer.from(image).toString("base64") })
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
  return { plan, goal: run.goal, phone: run.phone, app, intent, id: result.id, steps: result.flow.steps, rate: result.stats.self_check_pass_rate }
}

const file = () => join(configDir(), "learned-intents.json")
function saved(): Learned[] {
  try {
    const data = JSON.parse(readFileSync(file(), "utf8"))
    if (Array.isArray(data)) return data
  } catch {}
  return []
}

export function remember(item: Learned) {
  const rest = saved().filter(s => s.intent !== item.intent || s.phone !== item.phone || s.plan !== item.plan || normal(s.goal) !== normal(item.goal))
  writePrivate(file(), JSON.stringify([item, ...rest].slice(0, 100)))
}

export function learned(client: Service, goal: string, phone: string, intent?: string, plan?: string) {
  try {
    const item = saved().find(s => matches(s, goal, phone, intent, plan))
    if (item) return new Replay(item, client)
  } catch {} // An unreadable cache leaves the original plan intact.
}

export interface Reply {
  status: string
  action?: { op: string; point?: Point; app?: string; op_prob?: number; present_prob?: number; step_text?: string }
  advance_step?: boolean
  present_prob?: number
  requires_approval?: boolean
  confirm_reason?: string
}

type Choice = { ask: string } | { answer: ActResult } | undefined
export function inside(p: Point | undefined, shot: Shot): p is Point {
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && p.x > 0 && p.x < shot.width && p.y > 0 && p.y < shot.height
}

/** One cursor per run. A miss already includes the service's single recovery attempt. */
export class Replay {
  private controls = new Controls()
  private at = 0
  private stopped = false
  calls = 0
  approvals = 0
  lookups = 0

  constructor(readonly item: Learned, private client: Service) {}

  private from?: number

  /** The next saved step for this screen: an action to take, a question for the person, or nothing (leave the saved steps). */
  async next(shot: Shot, history: string, changed: boolean, signal?: AbortSignal, read?: () => Promise<Token[] | undefined>): Promise<Choice> {
    const from = this.at
    const choice = await this.pick(shot, history, changed, signal, read)
    // Only a hit can be asked again: a recovery is the one attempt the run gets.
    this.from = choice && "answer" in choice && !this.stopped ? from : undefined
    return choice
  }

  /** The last action was not made (the screen moved first): the same saved step is asked again on the next picture. */
  undo(): boolean {
    if (this.from === undefined) return false
    this.at = this.from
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
    if (step.final || step.requires_approval) {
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
    const result = await this.client.flow("step", {
      goal: this.item.goal, flow_id: this.item.id, step, history, image: shot.base64,
    }, signal) as Reply
    const a = result.action
    if (result.status === "approval_required" || result.requires_approval || a?.op === "ASK_CONFIRM") {
      this.approvals++
      return { ask: result.confirm_reason || label }
    }
    if (result.status === "fast_forward_next" && result.advance_step === true && this.item.steps[this.at + 1]) {
      this.at++
      this.stopped = false
      return this.pick(shot, history, true, signal, read)
    }
    const hit = result.status === "reflex_hit"
    const recovery = result.status === "reflex_miss_recovered"
    if (!a || (!hit && !recovery && result.status !== "dynamic_act_executed")) return
    if (!recovery && result.advance_step !== true) return
    if (!recovery && a.op !== step.op) return
    const present = hit ? result.present_prob : a.present_prob
    if (a.op === "TAP") {
      if (!inside(a.point, shot) || typeof present !== "number" || !(present >= 0.9 && present <= 1)) return
      if (hit && step.kind !== "reflex_locate") return
      if (!hit && (!a.step_text || !(Number(a.op_prob) >= 0.75))) return
    } else if (a.op === "OPEN") {
      if (!hit || this.at || !a.app || a.app !== step.app) return
    } else if (a.op !== "SWIPE_UP" || !hit) return
    const text = a.op === "OPEN" ? "Open " + a.app : a.op === "SWIPE_UP" ? "Swipe up" : hit ? "Tap " + label : a.step_text
    const answer = readAct({ op: a.op, step: this.item.plan ? "step " + (this.at + 1) : "step 1", step_text: text, point: a.point, app: a.app,
      present_prob: present, op_prob: hit ? 1 : a.op_prob })
    this.at++
    this.stopped = recovery
    return { answer }
  }
}
