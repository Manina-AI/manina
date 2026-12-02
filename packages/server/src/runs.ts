import { hostname } from "node:os"
import { account, Client, readConfig, run, saveRun, Session, type Brain, type Device, type Mode, type RunEvent, type RunRecord, type RunResult } from "@manina/core"

/** A run's events as clients follow them: the run's own, and a question for the person. */
export type ServerEvent = RunEvent | { type: "ask"; id: number; question: string; final?: boolean }

export interface RunRequest {
  goal: string
  steps?: string
  phone?: string
  maxSteps?: number
  /** How much the run does without asking. Default: manina.json's, else "ask". */
  mode?: Mode
  /** Someone is following the run and can answer questions. */
  attended?: boolean
  /** The saved intent this run is of, for the synced record. */
  intentId?: string
}

interface Live {
  id: string
  phone: string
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
  constructor() {
    super("another manina run is using this phone; wait for it or stop it")
  }
}

/** The runs this server is doing or just did. One at a time per phone. */
export class Runs {
  private runs = new Map<string, Live>()
  private busy = new Set<string>()

  constructor(private deps: RunDeps) {}

  /** Start a task; it goes on whether or not anyone follows it. */
  async start(request: RunRequest): Promise<Live> {
    const brain = await this.deps.resolveBrain()
    const device = await this.deps.pickDevice(request.phone)
    if (this.busy.has(device.id)) throw new BusyError()
    this.busy.add(device.id)
    const live: Live = { id: crypto.randomUUID(), phone: device.name, events: [], listeners: new Set(), stop: new AbortController(), finished: undefined as never }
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
      // The end is announced below, once the run is kept: a client that sees it can read the history.
      onEvent: (event) => event.type !== "end" && push(event),
    })
      .then(async (result) => {
        live.result = result
        saveRun(result)
        const problem = await syncRun(result, device.source, request.intentId)
        if (problem) push({ type: "note", text: problem })
        push({ type: "end", result })
        return result
      })
      .finally(() => {
        this.busy.delete(device.id)
        setTimeout(() => this.runs.delete(live.id), 10 * 60_000).unref()
      })
    this.runs.set(live.id, live)
    return live
  }

  get(id: string): Live | undefined {
    return this.runs.get(id)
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
