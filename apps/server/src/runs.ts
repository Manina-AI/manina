import { hostname } from "node:os"
import type { LiveRun, Progress, QuestionAnswered, RunRequest, ServerEvent, Step } from "@manina/contracts"
import { account, answerAbout, Client, OTHER_DEVICE, formatPlan, planLines, readConfig, run, saveRun, Session, type Answerer, type Brain, type Device, type RunRecord, type RunResult } from "@manina/core"

interface Live {
  id: string
  at: string
  goal: string
  phone: string
  /** What the person sent that the run has not taken up yet. */
  messages: string[]
  /** The person's own steps as a plan; "" when a planner writes it. */
  own: string
  /** The last picture of the screen the run read (base64 JPEG): for a question about it. Let go when the run ends. */
  shot?: string
  /**
   * The model that answers questions about this run: its own brain's, with the address and key the run's
   * actor has. The picture goes to it alone: an actor chosen later, or the same name at another address, never
   * gets this run's screen.
   */
  answerer?: Answerer
  /** How many messages the run was sent in all. */
  sent: number
  events: ServerEvent[]
  listeners: Set<(event: ServerEvent) => void>
  stop: AbortController
  /** The question that waits for an answer. */
  pending?: { id: number; answer: (yes: boolean) => void }
  result?: RunResult
  finished: Promise<RunResult>
}

export interface RunDeps {
  pickDevice: (spec?: string) => Promise<Device>
  resolveBrain: () => Brain | Promise<Brain>
}

/** Another run is driving this phone. Two at once fight over it. */
export class BusyError extends Error {
  constructor(owner: "run" | "command") {
    super(owner === "run" ? "another manina run is using this phone; wait for it or stop it" : "another manina command is using this phone; wait for it to finish")
  }
}

/** Messages that may wait for a run's next step, and that one run takes in all. */
const MAX_WAITING = 10
const MAX_MESSAGES = 50

/** A run was sent more than it takes. */
export class TooManyError extends Error {
  constructor() {
    super(`too many messages for one run (${MAX_WAITING} waiting, ${MAX_MESSAGES} in all): stop it and start again with the goal as it now is`)
  }
}

/** The run is over: nothing more can be sent to it. */
export class EndedError extends Error {
  constructor() {
    super("this run has ended")
  }
}

/** The runs this server is doing or just did. One at a time per phone. */
export class Runs {
  private runs = new Map<string, Live>()
  private busy = new Map<string, "run" | "command">()

  constructor(private deps: RunDeps) {}

  /** Hold the phone before verification, which can itself move the pointer. */
  async hold(device: Device, owner: "run" | "command" = "command"): Promise<Disposable> {
    const current = this.busy.get(device.id)
    if (current) throw new BusyError(current)
    this.busy.set(device.id, owner)
    const release = () => { this.busy.delete(device.id) }
    try {
      if (device.verify && !(await device.verify())) throw new Error(OTHER_DEVICE)
      return { [Symbol.dispose]: release }
    } catch (error) {
      release()
      throw error
    }
  }

  /** Start a task; it goes on whether or not anyone follows it. */
  async start(request: RunRequest): Promise<Live> {
    const brain = await this.deps.resolveBrain()
    const device = await this.deps.pickDevice(request.phone)
    const held = await this.hold(device, "run")
    try {
      return this.startOn(request, brain, device, held)
    } catch (error) {
      held[Symbol.dispose]()
      throw error
    }
  }

  private startOn(request: RunRequest, brain: Brain, device: Device, held: Disposable): Live {
    const live: Live = { id: crypto.randomUUID(), at: new Date().toISOString(), goal: request.goal, phone: device.name, own: request.steps?.trim() ? formatPlan(planLines(request.steps)) : "", messages: [], sent: 0, answerer: brain.answerer, events: [], listeners: new Set(), stop: new AbortController(), finished: undefined as never }
    const push = (event: ServerEvent) => {
      live.events.push(event)
      for (const listener of live.listeners) listener(event)
    }
    const ask = (question: string, final?: boolean) =>
      new Promise<boolean>((resolve) => {
        // Nobody is there to answer: stopped, or the last follower has left.
        if (live.stop.signal.aborted || live.listeners.size === 0) return resolve(false)
        const id = live.events.length
        const answer = (yes: boolean) => {
          live.pending = undefined
          // Every client that shows the question learns that it is closed, whoever answered.
          push({ type: "answered", id, yes })
          resolve(yes)
        }
        live.pending = { id, answer }
        push({ type: "ask", id, question, final })
      })
    live.stop.signal.addEventListener("abort", () => live.pending?.answer(false))
    live.finished = run(brain, device, {
      id: live.id,
      goal: request.goal,
      steps: request.steps,
      maxSteps: request.maxSteps,
      ask: request.attended ? ask : undefined,
      mode: request.mode ?? readConfig().mode,
      signal: live.stop.signal,
      messages: () => live.messages.splice(0),
      onShot: (shot) => (live.shot = shot.base64),
      // The end is announced below, once the run is kept: a client that sees it can read the history.
      onEvent: (event) => event.type !== "end" && push(event),
    })
      .then(async (result) => {
        live.result = result
        live.shot = undefined
        // Sent too late: the run ended before its next step. They are kept with it all the same.
        const late = live.messages.splice(0)
        if (late.length > 0) result.late = late
        saveRun(result)
        const problem = await syncRun(result, device.source, request.intentId)
        if (problem) push({ type: "note", text: problem })
        for (const text of late) push({ type: "note", text: "the run ended before it took up your message: " + text })
        push({ type: "end", result })
        return result
      })
      .finally(() => {
        held[Symbol.dispose]()
        setTimeout(() => this.runs.delete(live.id), 10 * 60_000).unref()
      })
    this.runs.set(live.id, live)
    return live
  }

  get(id: string): Live | undefined {
    return this.runs.get(id)
  }

  /** The runs that are going on, oldest first. */
  going(): LiveRun[] {
    return [...this.runs.values()]
      .filter((live) => !live.result)
      .map((live) => {
        const asked = live.pending && live.events[live.pending.id]
        return {
          id: live.id,
          at: live.at,
          goal: live.goal,
          phone: live.phone,
          steps: live.events.filter((event) => event.type === "step").length,
          ...(asked?.type === "ask" ? { asking: { id: asked.id, question: asked.question, final: asked.final } } : {}),
        }
      })
  }

  /** How far a run is, from what it has said so far. */
  progress(live: Live): Progress {
    let plan = live.own
    let planning = false
    const steps: Step[] = []
    const messages: string[] = []
    for (const event of live.events) {
      planning = event.type === "planning"
      if (event.type === "plan") plan = event.plan
      else if (event.type === "step") steps.push(event.step)
      else if (event.type === "message") messages.push(event.text)
    }
    const asked = live.pending && live.events[live.pending.id]
    const result = live.result
    return {
      id: live.id,
      at: live.at,
      goal: live.goal,
      messages,
      phone: live.phone,
      plan: result?.plan || plan,
      steps,
      phase: result ? "ended" : asked ? "asking" : planning ? "planning" : "acting",
      ...(asked?.type === "ask" && !result ? { asking: { id: asked.id, question: asked.question, final: asked.final } } : {}),
      seconds: result?.seconds ?? (Date.now() - Date.parse(live.at)) / 1000,
      ...(result ? { status: result.status, text: result.text } : {}),
    }
  }

  /**
   * Answer a question about a run, beside it: the run gets nothing of it and the phone is not read again. The
   * model is the run's own, with the last picture the run read when it may see it; when the run had none, one
   * that is connected now, without the picture.
   */
  async ask(live: Live, question: string, signal?: AbortSignal): Promise<QuestionAnswered | undefined> {
    const model = live.answerer ?? (await Promise.resolve(this.deps.resolveBrain()).then((brain) => brain.answerer, () => undefined))
    if (!model) return undefined
    const shot = model === live.answerer && model.vision ? live.shot : undefined
    const answer = await answerAbout(model.say, progressText(this.progress(live)), question, shot, signal)
    return { answer, model: model.id, sawScreen: Boolean(shot) }
  }

  /** Give a run a message for its next step; how many now wait. An error when the run has ended. */
  message(live: Live, text: string): number {
    if (live.result || live.stop.signal.aborted) throw new EndedError()
    // Every message goes to the model with the goal at every step from then on.
    if (live.messages.length >= MAX_WAITING || live.sent >= MAX_MESSAGES) throw new TooManyError()
    live.sent++
    return live.messages.push(text)
  }

  /** Every event so far, then each new one; the returned function stops following. */
  follow(live: Live, listener: (event: ServerEvent) => void): () => void {
    for (const event of live.events) listener(event)
    live.listeners.add(listener)
    return () => {
      live.listeners.delete(listener)
      if (live.listeners.size === 0) live.pending?.answer(false)
    }
  }

  /** Stop every run, and wait for them to end. */
  async stopAll(): Promise<void> {
    const going = [...this.runs.values()].filter((live) => !live.result)
    for (const live of going) live.stop.abort()
    await Promise.allSettled(going.map((live) => live.finished))
  }
}

/** A finished run as the account's History shows it, next to browser runs. */
export function runRecord(result: RunResult, source: string, intentId?: string): RunRecord {
  const status = { done: "done", needs: "needs", error: "error", stopped: "idle", max_steps: "error" }[result.status] ?? "error"
  return {
    id: result.id,
    at: result.at,
    goal: result.goal,
    source,
    planner: result.planner,
    plan: result.plan || null,
    status,
    statusText: result.text ?? "",
    seconds: result.seconds,
    steps: result.steps.map((s) => ({ op: s.op, text: s.text ?? "", confidence: s.confidence ?? null, ms: s.capture_ms + s.act_ms, by: s.by })),
    runner: "cli",
    host: hostname().slice(0, 80),
    intentId: intentId || undefined,
  }
}

/**
 * Upload the record when a Manina account is signed in. It never fails the run: a lost upload only means the
 * run is missing from the account's History, and the history here still has it. Returns what went wrong.
 */
async function syncRun(result: RunResult, source: string, intentId?: string): Promise<string | undefined> {
  if (!account()) return undefined
  try {
    await new Client(Session.load()).saveRun(runRecord(result, source, intentId), AbortSignal.timeout(15_000))
  } catch (error) {
    return "run not synced to your account's History: " + (error as Error).message
  }
}

/** A run's progress in words, the way a model is told it. */
export function progressText(p: Progress): string {
  const doing = { planning: "writing a plan", acting: "looking at the screen and acting", asking: `waiting for the person to answer: ${p.asking?.question ?? ""}`, ended: `over: ${p.status}${p.text && p.text !== p.status ? ` (${p.text})` : ""}` }[p.phase]
  const steps = p.steps.map((s) => `${s.n}. ${s.op}${s.text ? " " + s.text : ""}${s.value ? ` "${s.value}"` : ""}${s.by === "you" ? " (done by the person)" : ""}`)
  return [
    `Goal: ${p.goal}`,
    ...(p.messages.length ? ["The person changed the task while it ran:", ...p.messages.map((text) => "- " + text)] : []),
    `Phone: ${p.phone}`,
    `Plan:\n${p.plan || "(none yet)"}`,
    // A step is listed when it was decided: it may have been replaced by a new plan, or left for the person.
    `Steps decided so far (${p.steps.length}); not every one was carried out:\n${steps.join("\n") || "(none yet)"}`,
    `Now: ${doing}`,
    `${p.phase === "ended" ? "It ran" : "Running"} for ${Math.round(p.seconds)} seconds.`,
  ].join("\n")
}
