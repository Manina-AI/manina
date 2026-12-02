// One task on a phone: the planner writes the steps (or the person does), the actor picks each action from the
// screen, the phone does it. The web Playground's Run a task is the same loop
// (site/src/scripts/playground-task.ts); keep them in step.

import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { RunEvent, RunResult, RunStatus, Step } from "@manina/contracts"
import { AUTO_MIN_OP_PROB, decide, formatPlan, historyLine, historyText, planLines, shouldReplan, tapAction, type Action, type ActResult, type Decision } from "./act.ts"
import { appFromStep, textFromStep } from "./apps.ts"
import type { Ask, Brain } from "./brain/types.ts"
import { MODES, type Mode } from "./config.ts"
import { UnsupportedError, type Device } from "./device/types.ts"
import { ApiError } from "./manina/client.ts"
import { makeShot, screenChanged, toDevice, type Shot } from "./shot.ts"

/** Lets the screen settle after an action before the next frame. */
const SETTLE_MS = 700

/**
 * Stops a run that goes nowhere before it spends much: tasks take 3-10 steps in our tests, so 100 is 10x the
 * longest. It ends as "max_steps", never silently; 0 removes it.
 */
export const DEFAULT_MAX_STEPS = 100

export type { RunEvent, RunResult, RunStatus, Step } from "@manina/contracts"

export interface RunOptions {
  /** The run's id; one is made when absent. */
  id?: string
  goal: string
  /** The person's own steps, one per line; empty: the planner writes them. */
  steps?: string
  maxSteps?: number
  /**
   * Asked before an action the actor is unsure of, and when the phone needs the person (false stops the run).
   * Absent: unattended, such a run ends as "needs". `final`: the question is about a step that publishes, sends,
   * pays or deletes, and only a plain yes should answer it.
   */
  ask?: (question: string, final?: boolean) => Promise<boolean>
  /**
   * How much is done without asking (default "ask"). Other than "ask", it never waits for the person at a step
   * only they can do: that replans once from the screen, then ends as "needs".
   */
  mode?: Mode
  /**
   * What the person sent since it was last called, oldest first: asked before each step, once the screen is
   * read. Each one changes the task from that step on.
   */
  messages?: () => string[]
  /** Each picture of the screen the run reads, as it is sent to the model. */
  onShot?: (shot: Shot) => void
  onEvent?: (event: RunEvent) => void
  signal?: AbortSignal
}

/** Steps that cannot be taken back: they are the person's to take unless they said otherwise. */
const FINAL = [
  /\b(?:publish(?:es|ed|ing)?|post(?:s|ed|ing)?)\b|发布|发表/i,
  /\b(?:sen[dt]s?|sending)\b|发送/i,
  /\b(?:pa(?:ys?|id|ying)|purchas(?:es?|ed|ing))\b|付款|支付(?!宝)|下单/i,
  /\bdelet(?:es?|ed|ing)\b|删除/i,
]
/** The button that ends any of them. */
const CONFIRM = /\b(?:submit(?:s|ted|ting)?|confirm(?:s|ed|ing)?)\b|提交|确认/i
const NOT = /\b(?:not|never|without)\b|n't\b|不要|不用|不必|无需|别|勿/i

/** Whether a plan step publishes, sends, pays or deletes. */
export function isFinalStep(text: string): boolean {
  return CONFIRM.test(text) || FINAL.some((kind) => kind.test(text))
}

/** Whether the goal itself asks for what a final step does: the same kind of thing, and nothing it says not to do. */
function goalAsks(goal: string, step: string): boolean {
  if (NOT.test(goal)) return false
  const kinds = FINAL.filter((kind) => kind.test(step))
  return kinds.length > 0 ? kinds.every((kind) => kind.test(goal)) : isFinalStep(goal)
}

/** Steps in a row with nothing done on the phone before a run is taken to be stuck. */
const IDLE_LIMIT = 5

const WHY: Record<string, string> = {
  home: "go to the Home Screen",
  wait: "wait for the phone",
  unsure: "Manina isn't sure about this step",
  offscreen: "what Manina wants to tap isn't on the screen",
  lost: "Manina is lost on this screen",
}

/** Run the task to its end. */
export async function run(brain: Brain, device: Device, options: RunOptions): Promise<RunResult> {
  const loop = new Loop(brain, device, options)
  return loop.run()
}

class Loop {
  private result: RunResult
  private plan = ""
  /** Whether the planner is still asked. */
  private auto: boolean
  private history: string[] = []
  private last?: Shot
  private action?: Action
  private same = 0
  /** The screen this step looks at. */
  private current?: Shot
  /** A hand-back already led to a new plan, with no action since. */
  private retried = false
  /** Steps in a row with nothing done on the phone and the same screen. */
  private idle = 0
  /** How many actions were done on the phone, by Manina or the person. */
  private acted = 0
  /** This step's screen differs from the last one's. */
  private changed = false
  /** The app the last Open opened. */
  private lastOpen = ""
  /** The last action's kind, after this step's history took it. */
  private previous = ""
  /** What the person sent while it ran, in the order it was taken up. */
  private said: string[] = []

  constructor(private brain: Brain, private device: Device, private o: RunOptions) {
    const own = Boolean(o.steps?.trim())
    this.auto = !own && Boolean(brain.planner)
    if (own) this.plan = formatPlan(planLines(o.steps!))
    this.result = {
      id: o.id ?? crypto.randomUUID(),
      at: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
      goal: o.goal,
      phone: device.name,
      planner: own ? "own" : "auto",
      plan: "",
      status: "stopped",
      text: "",
      seconds: 0,
      steps: [],
    }
  }

  private emit(event: RunEvent) {
    this.o.onEvent?.(event)
  }
  private note(text: string) {
    this.emit({ type: "note", text })
  }
  private end(status: RunStatus, text: string) {
    this.result.status = status
    this.result.text = text
  }
  private get mode(): Mode {
    // A mode the config file misspells is the careful one.
    return MODES.find((mode) => mode === this.o.mode) ?? "ask"
  }
  /** The goal as it stands: the one the run started with, and what the person sent since. */
  private get goal(): string {
    if (this.said.length === 0) return this.o.goal
    return `${this.o.goal}\nThe person changed the task while it ran. Each line overrides the goal and the lines before it:\n${this.said.map((text) => "- " + text).join("\n")}`
  }
  private get stopped() {
    return Boolean(this.o.signal?.aborted)
  }

  async run(): Promise<RunResult> {
    const started = Date.now()
    const max = this.o.maxSteps ?? DEFAULT_MAX_STEPS
    for (let n = 1; ; n++) {
      if (max > 0 && n > max) {
        this.end("max_steps", `stopped after ${max} steps without finishing (--max-steps)`)
        break
      }
      let more = false
      try {
        const before = this.acted
        more = await this.step(n)
        // Waiting and planning again on a screen that stays the same are not progress: a run that only does those is stuck.
        this.idle = this.acted === before && !this.changed ? this.idle + 1 : 0
        if (more && this.idle >= IDLE_LIMIT) {
          this.end("needs", `nothing was done on the phone for ${IDLE_LIMIT} steps in a row: stuck on this screen`)
          more = false
        }
      } catch (error) {
        if (!this.stopped) this.end("error", (error as Error).message)
        more = false
        if (!this.stopped) break
      }
      if (this.stopped) {
        this.end("stopped", "stopped")
        break
      }
      if (!more) break
      await Bun.sleep(SETTLE_MS)
      if (this.stopped) {
        this.end("stopped", "stopped")
        break
      }
    }
    this.result.plan = this.plan
    this.result.seconds = (Date.now() - started) / 1000
    this.emit({ type: "end", result: this.result })
    return this.result
  }

  private async planner(shot: Shot, ask: Ask, signal = this.o.signal): Promise<string> {
    if (!this.auto || !this.brain.planner) return ""
    // Said when a plan is being written: the text to type or the app to open for one step is not planning.
    if (ask.kind === "plan" || ask.kind === "replan") this.emit({ type: "planning" })
    try {
      const answer = await this.brain.planner.plan({ goal: this.goal, shot, runId: this.result.id, ask, signal })
      // Said, so that whoever follows the run sees that planning is over though no plan came of it.
      if (!answer && ask.kind === "replan") this.note("the planner wrote no new plan: carrying on with this one")
      return answer
    } catch (error) {
      if (error instanceof ApiError && (error.kind === "limit" || error.kind === "topup")) {
        // Out for today, or no balance for the planner: carry on with what we have, ask no more this run.
        this.auto = false
        this.note((error as Error).message)
      } else this.note("planner unavailable, carrying on: " + (error as Error).message)
      return ""
    }
  }

  private async step(n: number): Promise<boolean> {
    const captureStart = Date.now()
    let shot: Shot
    try {
      shot = await makeShot(await this.device.frame(this.o.signal))
    } catch (error) {
      throw new Error("couldn't read the screen: " + (error as Error).message)
    }
    this.current = shot
    this.o.onShot?.(shot)
    this.changed = Boolean(this.last) && screenChanged(this.last!, shot)
    if (this.last && this.action) {
      this.same = this.changed ? 0 : this.same + 1
      this.history.push(historyLine(this.action, this.changed))
      this.previous = this.action.action
      this.action = undefined
    }
    // Before anything is decided from this screen: the step that was in flight when a message came is done,
    // and what it did is in the history.
    const fresh = this.o.messages?.() ?? []
    if (fresh.length > 0) await this.take(fresh, shot)
    if (!this.plan) {
      this.plan = await this.planner(shot, { kind: "plan" })
      // No planner: the goal as it was given is the plan. What was sent since goes to the actor with the goal,
      // and stays out of the plan, which the account's History shows.
      const written = Boolean(this.plan)
      if (!written) this.plan = formatPlan([this.o.goal])
      // Said either way: it is what the actor is given, and whoever follows the run sees that planning is over.
      this.emit({ type: "plan", plan: this.plan, ...(written ? {} : { why: "no plan was written: the goal is the plan" }) })
    }
    const captureMs = Date.now() - captureStart
    const actStart = Date.now()
    const debug = process.env.MANINA_DEBUG
    if (debug) {
      this.note("history:\n" + historyText(this.history))
      mkdirSync(debug, { recursive: true })
      writeFileSync(join(debug, `${this.result.id.slice(0, 8)}-${String(n).padStart(2, "0")}.jpg`), Buffer.from(shot.base64, "base64"), { mode: 0o600 })
    }
    const answer = await this.brain.actor.act({
      goal: this.goal,
      shot,
      plan: this.plan,
      history: historyText(this.history),
      runId: this.result.id,
      signal: this.o.signal,
    })
    const step: Step = { n, op: answer.op, capture_ms: captureMs, act_ms: Date.now() - actStart }
    if (answer.stepText) step.text = answer.stepText
    if (answer.confidence != null) step.confidence = answer.confidence
    const decision = decide(answer)
    // The step as the plan the actor was shown words it: the actor may leave its text out, or word it otherwise.
    // A number past the plan's end is its last step.
    const lines = planLines(this.plan)
    const line = lines[Math.min(Number(/^step (\d+)$/i.exec(answer.step)?.[1]), lines.length) - 1] ?? ""
    let more = false
    try {
      if (this.auto && shouldReplan(decision, this.same)) {
        const next = await this.planner(shot, { kind: "replan", plan: this.plan, history: historyText(this.history) })
        if (next) {
          this.plan = next
          this.same = 0
          this.emit({ type: "plan", plan: next, why: "replanned" })
          more = decision.kind === "handback"
        }
      }
      more ||= await this.act(decision, answer, shot, step, line)
    } finally {
      this.result.steps.push(step)
      this.emit({ type: "step", step })
    }
    if (more) this.last = shot
    return more
  }

  /**
   * Take up what the person sent. The actor and the planner get it with the goal from here on, and a plan
   * that a planner wrote is written again; when it is not, that is said before the next action.
   */
  private async take(messages: string[], shot: Shot): Promise<void> {
    for (const text of messages) {
      this.said.push(text)
      this.emit({ type: "message", text })
    }
    this.result.messages = [...this.said]
    // What follows is a changed task: it is not stuck because the one before it was.
    this.idle = 0
    this.same = 0
    this.retried = false
    // Nothing is planned yet: the first plan is written from the goal as it now stands.
    if (!this.plan) return
    const stays = ": it stays, and the message goes to each step with the goal"
    if (this.result.planner === "own") return this.note("your own steps are kept as you wrote them" + stays.replace("it stays", "they stay"))
    if (!this.brain.planner) return this.note("there is no planner to write the plan again" + stays)
    const next = await this.planner(shot, { kind: "replan", plan: this.plan, history: historyText(this.history) })
    if (!next) return this.note("the plan could not be written again for the message" + stays)
    this.plan = next
    this.emit({ type: "plan", plan: next, why: "replanned for your message" })
  }

  /** Ask the person to do the step on the phone; unattended, the run ends as "needs". */
  private async handBack(reason: string, step: Step): Promise<boolean> {
    const message = WHY[reason] ?? reason
    const ask = this.mode === "ask" ? this.o.ask : undefined
    // Unattended: before giving up, plan again once from this screen (e.g. the app opened on a sub-page).
    if (!ask && this.auto && !this.retried && this.current) {
      this.retried = true
      const next = await this.planner(this.current, { kind: "replan", plan: this.plan, history: historyText(this.history) }, undefined)
      if (next) {
        this.plan = next
        this.same = 0
        this.emit({ type: "plan", plan: next, why: `replanned (${message})` })
        return true
      }
    }
    if (!(await ask?.(`Needs you: ${message}. Do it on the phone, then continue?`))) {
      this.end("needs", message)
      return false
    }
    step.by = "you"
    this.acted++
    return true
  }

  private record(action: Action) {
    this.action = action
    this.retried = false
    if (action.action !== "wait") this.acted++
  }

  /** Do what the actor chose. `line` is the step in the plan's own words. False when the run ends here. */
  private async act(d: Decision, answer: ActResult, shot: Shot, step: Step, line: string): Promise<boolean> {
    if (d.kind === "done") {
      this.end("done", "done")
      return false
    }
    const text = answer.stepText ?? ""
    const signal = this.o.signal
    // A step "打开X" naming an app we know always goes through Open (Spotlight on iPhone, the launcher on
    // Android), whatever op the actor picked: tapping for it on the Home Screen loops. Not twice in a row for
    // the same app.
    const app = appFromStep(text)
    if (app && d.kind !== "type" && !(this.previous === "open" && this.lastOpen === app)) d = { kind: "open" }
    // Before anything is done for a step that publishes, sends, pays or deletes, the person is asked, unless the
    // mode says not to: "always", or "auto" with a goal that itself asks for that step and no message since
    // (a message may have taken that back, and words alone do not tell). With nobody to ask,
    // the run ends with the step left for them.
    if (this.mode !== "always" && (d.kind !== "handback" || d.reason === "unsure")) {
      const finals = [...new Set([line, text].filter(isFinalStep))]
      const final = finals.join(" / ")
      if (final && !(this.mode === "auto" && this.said.length === 0 && finals.every((step) => goalAsks(this.o.goal, step))) && !(await this.o.ask?.(`This step publishes, sends, pays or deletes: ${final}. Do it?`, true))) {
        this.end("needs", `left for you, because it publishes, sends, pays or deletes: ${final}`)
        return false
      }
    }
    if (d.kind === "handback" && d.reason === "unsure") {
      // "打开X": open it, as the planner meant. 输入"X": type it (with no field focused it changes nothing,
      // and the next frame shows that).
      const quoted = textFromStep(text)
      if (app) d = { kind: "open" }
      else if (quoted) {
        try {
          await this.device.type(quoted, signal)
          step.value = quoted
          this.record({ action: "type", text: quoted })
          return true
        } catch {}
      }
    }
    if (d.kind === "handback" && d.reason === "wait") {
      await Bun.sleep(1000)
      this.record({ action: "wait" })
      return true
    }
    if (d.kind === "handback" && d.reason === "home") {
      try {
        await this.device.home(signal)
        this.record({ action: "home" })
        return true
      } catch {}
    }
    if (d.kind === "handback" && d.reason === "unsure") {
      const guess = decide(answer, 0)
      if (guess.kind === "tap" || guess.kind === "swipe" || guess.kind === "back") {
        if (this.mode === "ask") {
          // Unattended: replans once, else ends as "needs".
          if (!this.o.ask) return this.handBack("unsure", step)
          if (!(await this.o.ask(`Manina isn't sure: ${answer.op} ${text}. Do it?`))) {
            this.end("needs", `${WHY.unsure}: ${answer.op} ${text}`)
            return false
          }
        }
        d = guess
      }
    }
    if (d.kind === "handback") return this.handBack(d.reason, step)

    if (d.kind === "type" || d.kind === "open") {
      const kind = d.kind
      let value = kind === "open" ? app : ""
      if (!value) value = await this.planner(shot, { kind, plan: this.plan, history: historyText(this.history), step: text })
      if (!value) return this.handBack(`${kind === "type" ? "type the text" : "open the app"} (${text})`, step)
      step.value = value
      try {
        await (kind === "type" ? this.device.type(value, signal) : this.device.open(value, signal))
      } catch (error) {
        if (this.stopped) throw error
        this.note("the phone couldn't: " + (error as Error).message)
        const more = await this.handBack(`${kind} "${value}"`, step)
        // Done by the person, it is as much a part of the run's history as when the phone did it.
        if (step.by !== "you") return more
      }
      this.record(kind === "type" ? { action: "type", text: value } : { action: "open", app: value })
      if (kind === "open") this.lastOpen = value
      return true
    }

    try {
      if (d.kind === "tap") {
        await this.device.tap(...toDevice(shot, d.x, d.y), signal)
        this.record(tapAction(d.x, d.y, shot.width, shot.height))
      } else if (d.kind === "swipe") {
        await this.device.swipe(d.direction, shot.frameWidth, shot.frameHeight, signal)
        this.record({ action: "swipe", direction: d.direction })
      } else {
        await this.device.back(signal)
        this.record({ action: "back" })
      }
    } catch (error) {
      if (error instanceof UnsupportedError) return this.handBack(`${answer.op} ${text}`, step)
      throw error
    }
    return true
  }
}
