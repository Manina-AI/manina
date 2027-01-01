import { cutGoal, DEFAULT_MODE, goalTooLong, MAX_GOAL, type LiveRun, type Progress, type QuestionAnswered, type RunNote, type RunScreen, type RunRequest, type RunStopped, type ServerEvent, type Step } from "@manina/contracts"
import {
  account, answerAbout, Client, clean, compile, exactOn, flowsOn, learned, remember, repeated, shortest, coded, firstIphone, languageOf, typedOf, pairedIphones, describeFailure, deviceKindOf, unreachable, UnreachableError, formatPlan, goalWith, InputError, IPhone, logLine, MODES, oneOf, otherDevice, planLines, providerWord, readConfig, run, saveRun, Session, stat,
  type Agent, type Answerer, type Brain, type Device, type FailureCode, type RunOptions, type RunRecord, type RunResult, type RunStats, type Stage, type Way,
} from "@manina/core"
import { keepScreen, runLog } from "./feedback.ts"
import { stepWords } from "./logfile.ts"
import { isAny, NotReadyError, notPaired } from "./phones.ts"

/** Where a run came from, for the usage stats: the way in, and the coding agent the client runs under. */
export interface Origin {
  way: Way
  agent: Agent
}

interface Live {
  id: string
  at: string
  goal: string
  phone: string
  /** Which of this Mac's iPhones (`LiveRun.local`). */
  local?: string
  /** The `Device.id` it holds. */
  device: string
  /** For `--phone iphone:any`: the --phone value of the iPhone it took. */
  chosen?: string
  /** What the person sent that the run has not taken up yet. */
  messages: string[]
  /** The person's own steps as a plan; "" when a planner writes it. */
  own: string
  /** The last picture of the screen the run read (base64 JPEG): for a question about it. Let go when the run ends. */
  shot?: string
  /** That picture's size, in its own pixels. */
  shotSize?: { width: number; height: number }
  /** The phone was let go (the run is over on it); its end may not have been told yet (History is synced first). */
  released?: boolean
  /** Its end was told. */
  told?: boolean
  /**
   * The model that answers questions about this run: its own brain's, with the address and key the run's
   * actor has. The picture goes to it alone: an actor chosen later, or the same name at another address, never
   * gets this run's screen.
   */
  answerer?: Answerer
  /** What the run was sent in all, in order. */
  said: string[]
  events: ServerEvent[]
  listeners: Set<(event: ServerEvent) => void>
  stop: AbortController
  stoppedBy?: "client" | "shutdown"
  waitingAtStop?: boolean
  /** The question that waits for an answer. */
  pending?: { id: number; answer: (yes: boolean) => void }
  /** Set while nobody follows after the last follower left: when it fires, the question that waits is a no. */
  left?: ReturnType<typeof setTimeout>
  result?: RunResult
  finished: Promise<RunResult>
  way: Way
}

export interface RunDeps {
  pickDevice: (spec?: string) => Promise<Device>
  /** For `--phone iphone:any`: the iPhones a run may take, in the order they are tried (Phones.anyIphones). */
  anyIphones?: () => { phone: string; device?: Device; why?: string }[]
  resolveBrain: () => Brain | Promise<Brain>
  /** A run's pauses, for tests; else the run's own. */
  pauses?: RunOptions["pauses"]
}

/** What has a phone: a run, a Skydive session (held like a run, from its start to its end), or one command. */
type Owner = "run" | "skydive" | "command"

/** Another run, session or command is driving this phone. Two at once fight over it. */
export class BusyError extends Error {
  /** `owner`: what has the phone; `stage`: where the one refused was asking for it. */
  constructor(readonly owner: Owner = "run", stage: Stage = "run.start", said?: string) {
    super(said ?? (owner === "run" ? "another manina run is using this phone: wait for it (`manina runs` lists it, `manina ask` says how far it is) or end it with `manina stop`" : owner === "skydive" ? "a Skydive session is using this phone: wait for it, or end it with `manina skydive stop`" : "another manina command is using this phone: wait a few seconds for it to finish, then try again"))
    coded(this, "busy", stage)
  }
}

/**
 * How long a question waits for an answer before it is taken as no: the phone is held meanwhile. Far above a person
 * or an agent that polls (seconds to a few minutes); an agent that went away does not keep the phone for good.
 */
export const QUESTION_WAIT_MS = 30 * 60_000
/** How long a question waits for a follower to come back (a page reloaded) after the last one left. */
export const REJOIN_MS = 10_000

/** Messages that may wait for a run's next step, and that one run takes in all. */
const MAX_WAITING = 10
const MAX_MESSAGES = 50

/** A run was sent more than it takes. */
export class TooManyError extends Error {
  constructor() {
    super(`too many messages for one run (${MAX_WAITING} waiting, ${MAX_MESSAGES} in all): stop it and start again with the goal as it now is`)
  }
}

/** A goal longer than a run takes, or a message that would make it so with what was sent before (see MAX_GOAL). */
export class TooLongError extends Error {}

/** The run is over: nothing more can be sent to it. */
export class EndedError extends Error {
  constructor() {
    super("this run has ended")
  }
}

/** The runs this server is doing or just did. One at a time per phone. */
export class Runs {
  private runs = new Map<string, Live>()
  private busy = new Map<string, Owner>()

  constructor(private deps: RunDeps) {}

  /** Hold the phone before verification, which can itself move the pointer. */
  async hold(device: Pick<Device, "id" | "verify" | "used">, owner: Owner = "command"): Promise<Disposable> {
    const current = this.busy.get(device.id)
    if (current) throw new BusyError(current, owner === "run" ? "run.start" : "server")
    this.busy.set(device.id, owner)
    device.used?.()
    const release = () => { this.busy.delete(device.id) }
    try {
      // the keyboard may be on another device than the phone that mirrors: nothing is done before it is checked
      if (device.verify && !(await device.verify())) throw new NotReadyError("other_device", otherDevice())
      return { [Symbol.dispose]: release }
    } catch (error) {
      release()
      throw error
    }
  }

  /** Start a task; it goes on whether or not anyone follows it. */
  async start(request: RunRequest, origin: Origin = { way: "api", agent: "none" }): Promise<Live> {
    // POST /runs refuses it already; an intent scheduled before that rule comes here as it was saved. Refused before
    // a phone is taken or a model called: every model call would refuse it.
    if (!request.goal.trim()) throw new InputError("the goal is empty: give it one (for a scheduled intent, save it again with a goal)")
    const long = goalTooLong(request.goal)
    if (long) throw new TooLongError(`the goal ${long}: shorten it (for a scheduled intent, save it again with a shorter goal)`)
    const refused = (code: FailureCode) => (error: unknown): never => {
      // Said on the error too: the answer to the client (409, see REFUSALS) has the same code as these stats.
      coded(error, code, "run.start")
      const failure = describeFailure(error, { code, stage: "run.start" }, SERVER_ERRORS)
      stat("run_not_started", { via: origin.way, agent: origin.agent, failure_code: failure.code, failure_stage: failure.stage, error_class: failure.errorClass, ...(failure.adb ? { adb_command: failure.adb } : {}) })
      throw error
    }
    // Taken in a promise: one that throws at once is refused the same way.
    const brain = await Promise.resolve()
      .then(() => this.deps.resolveBrain())
      .catch(refused("no_model"))
    // Its service reached before the run is taken: a computer that cannot reach it is told so now, with the host,
    // instead of a run that ends in an error at its first step. Any other failure is left to the run, as before.
    await Promise.resolve(brain.actor.ready?.(AbortSignal.timeout(15_000))).catch((error) => {
      const net = unreachable(error)
      if (net) refused("model_unreachable")(new UnreachableError(net.host, net.code, { cause: error }))
    })
    let device: Device, held: Disposable, chosen: string | undefined
    if (isAny(request.phone)) ({ device, held, chosen } = await this.holdAny().catch(refused("no_phone")))
    else {
      device = await this.deps.pickDevice(request.phone).catch(refused("no_phone"))
      // Busy is said on the error itself; a phone found not to be the one that mirrors is not ready.
      held = await this.hold(device, "run").catch(refused("no_phone"))
    }
    try {
      return this.startOn(request, origin, brain, device, held, chosen)
    } catch (error) {
      held[Symbol.dispose]()
      throw error
    }
  }

  /**
   * `--phone iphone:any`: the first iPhone, in the order given, that is ready and that nothing holds. It is held in
   * the same step it is chosen (no wait between seeing it free and holding it), so two runs asking at once never
   * get the same one. Taken by none: refused, with what each one is doing; nothing waits for one to be free.
   */
  private async holdAny(): Promise<{ device: Device; held: Disposable; chosen: string }> {
    const offered = this.deps.anyIphones?.() ?? []
    const why: string[] = []
    let busy = false
    for (const { phone, device, why: not } of offered) {
      const owner = device && this.busy.get(device.id)
      if (!device || owner) {
        busy ||= Boolean(owner)
        const running = owner === "run" && this.runOn(device!.id)
        why.push(`${phone} ${not ? "is " + not : running ? `is running "${running.goal}"` : `is in use by ${owner === "run" ? "a run" : owner === "skydive" ? "a Skydive session" : "another manina command"}`}`)
        continue
      }
      try {
        return { device, held: await this.hold(device, "run"), chosen: phone }
      } catch (error) {
        // Not the phone that mirrors, or taken while it was checked: the next one is tried.
        // A check that did not see its pointer (a sheet over it, say) is one phone's: the next one may be ready.
        if (!(error instanceof NotReadyError || error instanceof BusyError || error instanceof InputError)) throw error
        busy ||= error instanceof BusyError
        why.push(`${phone}: ${(error as Error).message}`)
      }
    }
    if (!offered.length) throw new NotReadyError("not_paired", notPaired())
    throw coded(new Error(`no iPhone is free for iphone:any: ${why.join("; ")}. Wait for one (\`manina runs\`), or name one with --phone`), busy ? "busy" : "no_phone", "run.start")
  }

  private startOn(request: RunRequest, origin: Origin, brain: Brain, device: Device, held: Disposable, chosen?: string): Live {
    stat("phone_used", { via: origin.way, agent: origin.agent, device_kind: deviceKindOf(device) })
    const mode = request.mode ?? readConfig().mode ?? DEFAULT_MODE
    let counted: RunStats | undefined
    const live: Live = { id: crypto.randomUUID(), at: new Date().toISOString(), goal: request.goal, phone: device.name, ...localName(device), device: device.id, ...(chosen ? { chosen } : {}), own: request.steps?.trim() ? formatPlan(planLines(request.steps)) : "", messages: [], said: [], answerer: brain.answerer, events: [], listeners: new Set(), stop: new AbortController(), finished: undefined as never, way: origin.way }
    const push = (event: ServerEvent) => {
      live.events.push(event)
      for (const listener of live.listeners) listener(event)
    }
    // A question waits for POST /runs/:id/answer whether or not anyone follows the events: a client that polls
    // GET /runs/:id answers it from there. Unanswered for QUESTION_WAIT_MS, it is a no, and the run ends as "needs".
    const ask = (question: string, final?: boolean, action?: string, onPhone?: boolean) =>
      new Promise<boolean>((resolve) => {
        // Nobody is there to answer: stopped.
        if (live.stop.signal.aborted) return resolve(false)
        const id = live.events.length
        const timer = setTimeout(() => {
          push({ type: "note", text: `nobody answered the question for ${QUESTION_WAIT_MS / 60_000} minutes: taken as no` })
          answer(false)
        }, QUESTION_WAIT_MS)
        timer.unref()
        const answer = (yes: boolean) => {
          clearTimeout(timer)
          live.pending = undefined
          // Every client that shows the question learns that it is closed, whoever answered.
          push({ type: "answered", id, yes })
          resolve(yes)
        }
        live.pending = { id, answer }
        push({ type: "ask", id, question, ...(final !== undefined ? { final } : {}), ...(action ? { action } : {}), ...(onPhone ? { onPhone } : {}) })
      })
    live.stop.signal.addEventListener("abort", () => {
      live.waitingAtStop = Boolean(live.pending)
      live.pending?.answer(false)
    })
    // What it says while it goes, after how many steps, kept with it; the lines the server logs meanwhile start with its short id.
    const notes: RunNote[] = []
    let stepsSoFar = 0
    const enabled = flowsOn(device.source) && origin.way === "run" && (request.intentId || exactOn(device.source)) &&
      brain.actor.id === "manina" && brain.planner?.id === "manina" && process.env.MANINA_NO_REPLAY !== "1"
    const service = enabled && account() ? new Client(Session.load()) : undefined
    const replay = service && learned(service, request.goal, device.name, request.intentId, request.steps)
    // A free-form task is learned only when it is repeated; its DONE is then checked by the planner (see `learn`).
    const learn = !!service && !replay && (!!request.intentId || repeated(request.goal, device.name))
    const short = live.id.slice(0, 8)
    live.finished = runLog.run(short, () => {
      logLine(`run started (${origin.way})`)
      return run(brain, device, {
        id: live.id,
        replay,
        learn,
        goal: request.goal,
        steps: request.steps,
        maxSteps: request.maxSteps,
        ask: request.attended ? ask : undefined,
        mode,
        signal: live.stop.signal,
        onStats: (stats) => (counted = stats),
        messages: () => live.messages.splice(0),
        onShot: (shot) => {
          live.shot = shot.base64
          live.shotSize = { width: shot.width, height: shot.height }
        },
        // The end is announced below, once the run is kept: a client that sees it can read the history.
        onEvent: (event) => {
          if (event.type === "step") {
            stepsSoFar = Math.max(stepsSoFar, event.step.n)
            logLine(stepWords(event.step))
          }
          else if (event.type === "note") notes.push({ step: stepsSoFar, text: event.text })
          else if (event.type === "plan" && event.why) notes.push({ step: stepsSoFar, text: `plan (${event.why}):\n${event.plan}` })
          if (event.type !== "end") push(event)
        },
        onError: (error) => logLine("the run ended in an error:", error),
        pauses: this.deps.pauses,
      })
    })
      .then(async (result) => {
        live.result = result
        // Nothing more is done on the phone: it is free for a command at once, not after History is synced
        // (up to 15 s), so a client that sees the run ended and acts on the phone is not refused as busy.
        live.released = true
        held[Symbol.dispose]()
        // Its last screen, kept for feedback about it until the next run's replaces it.
        if (live.shot) keepScreen(live.id, live.shot)
        live.shot = undefined
        if (notes.length) result.notes = notes
        runLog.run(short, () => logLine(`run ended: ${result.status}`))
        // Sent too late: the run ended before its next step. They are kept with it all the same.
        const late = live.messages.splice(0)
        if (late.length > 0) result.late = late
        if (live.local) result.local = live.local
        const outcome = counted && ended(result, counted, { origin, brain, device, mode, attended: Boolean(request.attended), late: late.length })
        // Kept with the run, for `manina feedback` to say.
        if (outcome && result.status !== "done") result.failure = outcome.failure_code
        saveRun(result)
        if (service && learn && clean(result, shortest(result.goal, result.phone, result.id))) {
          // A failure here can only leave the next run on its ordinary path.
          setImmediate(() => void compile(service, result, request.intentId).then(remember).catch(() => {
            logLine("Could not compile the completed task.")
          }))
        }
        if (outcome) stat("run_ended", {
          ...outcome,
          ...(result.status === "stopped" && {
            stop_source: live.stoppedBy ?? "unknown",
            last_phase: live.waitingAtStop ? "question" : counted?.last_phase ?? "unknown",
          }),
        })
        const problem = await syncRun(result, device.source, request.intentId)
        if (problem) push({ type: "note", text: problem })
        for (const text of late) push({ type: "note", text: "the run ended before it took up your message: " + text })
        const failure = outcome && result.status !== "done" ? { code: outcome.failure_code, stage: outcome.failure_stage, error_class: outcome.error_class ?? "none", ...(outcome.http_status ? { http_status: outcome.http_status } : {}) } : undefined
        push({ type: "end", result, ...(failure ? { failure } : {}) })
        return result
      })
      .finally(() => {
        live.told = true
        if (!live.released) held[Symbol.dispose]()
        setTimeout(() => this.runs.delete(live.id), 10 * 60_000).unref()
      })
    this.runs.set(live.id, live)
    return live
  }

  /**
   * How many tasks are going on: each from when it takes its phone, before the phone is checked, until its end has
   * been told, after History is synced. `going` lists a run only once it has started and until it has a result.
   */
  tasks(): number {
    const ending = [...this.runs.values()].filter((live) => live.released && !live.told).length
    return [...this.busy.values()].filter((owner) => owner !== "command").length + ending
  }

  /** Whether a run or a command has the phone held as `id` now. */
  holding(id: string): boolean {
    return this.busy.has(id)
  }

  get(id: string): Live | undefined {
    return this.runs.get(id)
  }

  /** What holds the phone held as `id`, said for a refusal: the run by its goal and id, or a command. */
  holder(id: string): string | undefined {
    const owner = this.busy.get(id)
    if (!owner) return undefined
    const live = owner === "run" ? this.runOn(id) : undefined
    return live ? `the run "${live.goal}" (${live.id.slice(0, 8)}) is using it: wait for it, or stop it with \`manina stop --run ${live.id.slice(0, 8)}\`` : owner === "run" ? "a run is using it: wait for it, or stop it" : owner === "skydive" ? "a Skydive session is using it: wait for it, or stop it with `manina skydive stop`" : "another manina command is using it: wait a few seconds, then try again"
  }

  /** The run, not over yet, that holds the phone `id`. */
  private runOn(id: string): Live | undefined {
    return [...this.runs.values()].find((live) => !live.result && live.device === id)
  }

  /** The runs that are going on, oldest first. */
  going(): LiveRun[] {
    return [...this.runs.values()]
      .filter((live) => !live.result)
      .map((live) => {
        const asked = asking(live)
        return {
          id: live.id,
          at: live.at,
          goal: live.goal,
          phone: live.phone,
          ...(live.local ? { local: live.local } : {}),
          phones: phoneSpecsOf(live.device),
          steps: live.events.filter((event) => event.type === "step").length,
          ...(asked ? { asking: { id: asked.id, question: asked.question, final: asked.final } } : {}),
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
    const result = live.result
    const asked = result ? undefined : asking(live)
    return {
      id: live.id,
      at: live.at,
      goal: live.goal,
      messages,
      phone: live.phone,
      plan: result?.plan || plan,
      steps: steps.map((step) => ({ ...step, did: didWords(step) })),
      phase: result ? "ended" : asked ? "asking" : planning ? "planning" : "acting",
      ...(asked ? {
        asking: { id: asked.id, question: asked.question, final: asked.final },
        question: { id: asked.id, prompt: asked.question, ...(asked.action ? { action: asked.action } : {}), ...(asked.final ? { final: true } : {}), ...(asked.onPhone ? { onPhone: true } : {}) },
      } : {}),
      answerable: Boolean(asked),
      seconds: result?.seconds ?? (Date.now() - Date.parse(live.at)) / 1000,
      status: result?.status ?? "running",
      ...(result ? { text: result.text } : {}),
      ...(result?.retryable ? { retryable: true } : {}),
    }
  }

  /** The last picture of the screen the run read, while it runs: what GET /runs/:id?include_screen=1 adds. */
  screen(live: Live): RunScreen | undefined {
    return live.shot && live.shotSize ? { picture: live.shot, ...live.shotSize } : undefined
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
    if (live.messages.length >= MAX_WAITING || live.said.length >= MAX_MESSAGES) throw new TooManyError()
    // The models are given it with the goal: refused here, it is not a run that every model call refuses.
    const length = goalWith(live.goal, [...live.said, text]).trim().length
    if (length > MAX_GOAL) throw new TooLongError(`with this message the goal would be ${length} characters, more than the ${MAX_GOAL} a run takes: send something shorter, or stop it and start again with a shorter goal`)
    live.said.push(text)
    corrected(live, "message")
    return live.messages.push(text)
  }

  /** Stop a run; its end still comes through. A run that has already ended, or is already stopping, is left so. */
  stop(live: Live): RunStopped {
    if (live.result) return { stopped: false, status: live.result.status }
    if (live.stop.signal.aborted) return { stopped: false, status: "stopping" }
    live.stoppedBy = "client"
    corrected(live, "stop")
    live.stop.abort()
    return { stopped: true }
  }

  /** Answer the question the run waits on; false when it is not waiting on that one. */
  answer(live: Live, id: number, yes: boolean): boolean {
    const pending = live.pending
    if (id !== pending?.id) return false
    if (!yes) corrected(live, asking(live)?.final ? "declined_final" : "declined")
    pending.answer(yes)
    return true
  }

  /** Every event so far, then each new one; the returned function stops following. */
  follow(live: Live, listener: (event: ServerEvent) => void): () => void {
    clearTimeout(live.left)
    for (const event of live.events) listener(event)
    live.listeners.add(listener)
    return () => {
      live.listeners.delete(listener)
      if (live.listeners.size > 0 || !live.pending) return
      // The last follower left: a no, unless one comes back soon (a page reloaded, a terminal that lost its line).
      clearTimeout(live.left)
      live.left = setTimeout(() => live.listeners.size === 0 && live.pending?.answer(false), REJOIN_MS)
      live.left.unref?.()
    }
  }

  /** Stop every run, and wait for them to end. */
  async stopAll(): Promise<void> {
    const going = [...this.runs.values()].filter((live) => !live.result)
    for (const live of going) {
      live.stoppedBy ??= "shutdown"
      live.stop.abort()
    }
    await Promise.allSettled(going.map((live) => live.finished))
  }
}

/**
 * Why a request is refused that is the person's to see to, not a fault: another task has the phone, no model or
 * phone is ready, the Manina account is signed out. Answered with 409 and the code, so a client counts the same
 * failure as the server does. (Not 401: that is every client's sign that the server refused its token.)
 */
export const REFUSALS: readonly FailureCode[] = [
  "busy", "signed_out", "no_model", "model_not_connected", "model_misconfigured", "no_phone", "helper_missing",
  "not_paired", "bluetooth_not_connected", "not_mirroring", "other_device", "bluetooth_off", "bluetooth_permission",
  // a direct phone command when a link is down (outside a task, nothing else went wrong), or more than one
  // phone could be meant
  "mirroring_lost", "bluetooth_lost", "several_phones",
  // Android: adb is missing, its server did not start or another adb stops it, the phone has not allowed this
  // computer, or it is offline
  "adb_not_found", "adb_server_failed", "adb_version_mismatch", "unauthorized", "offline",
]

/** The server's own error classes, as the usage stats name them. */
export const SERVER_ERRORS: Parameters<typeof describeFailure>[2] = [
  [NotReadyError, "NotReadyError"],
  [BusyError, "BusyError"],
]

/** The question a run waits on an answer to. */
function asking(live: Live) {
  const asked = live.pending && live.events[live.pending.id]
  return asked?.type === "ask" ? asked : undefined
}

/** The person stepped in: which way, and at the step the run was at. */
function corrected(live: Live, kind: "stop" | "message" | "declined_final" | "declined") {
  stat("run_corrected", { via: live.way, kind, step: live.events.filter((event) => event.type === "step").length + 1 })
}

/** How a run ended, for the usage stats: kinds, counts and times, nothing it said or saw. */
function ended(result: RunResult, c: RunStats, o: { origin: Origin; brain: Brain; device: Device; mode?: string; attended: boolean; late: number }) {
  let code: FailureCode = c.failure_code
  // What failed on an iPhone with nothing to say more is told by which of its links is down.
  if ((code === "phone_error" || code === "screenshot_failed") && o.device instanceof IPhone) {
    const s = o.device.status()
    code = !s.mirroring ? "mirroring_lost" : !s.keyboard ? "bluetooth_lost" : code
  }
  const own = readConfig().provider ?? {}
  const actor = providerWord(o.brain.actor.id, own)
  return {
    via: o.origin.way,
    agent: o.origin.agent,
    phone: o.device.source === "iphone" ? "iphone" : o.device.source === "adb" ? "android" : "other",
    device_kind: deviceKindOf(o.device),
    status: result.status,
    failure_code: code,
    failure_stage: c.failure_stage,
    // The step that ended a task that is not done.
    ...(result.status === "done"
      ? {}
      : {
          error_class: c.error_class,
          http_status: c.http_status,
          ...(c.adb_command ? { adb_command: c.adb_command } : {}),
          failed_step: c.failed_step,
          failed_action: c.failed_action,
          call_retries: c.call_retries,
          step_attempts: c.step_attempts,
          ...(c.failed_confidence !== undefined ? { failed_confidence: c.failed_confidence } : {}),
          last_step_ms: c.last_step_ms,
        }),
    steps_done: c.steps_done,
    plan_failures: c.plan_failures,
    plan_failure_code: c.plan_failure_code,
    planner: result.planner,
    model: actor === "manina" ? "manina" : "own",
    actor,
    plan_model: providerWord(o.brain.planner?.id, own),
    mode: oneOf(MODES, o.mode, DEFAULT_MODE),
    attended: o.attended,
    seconds: Math.round(result.seconds),
    steps: c.steps,
    actions: c.actions,
    taps: c.taps,
    swipes: c.swipes,
    types: c.types,
    opens: c.opens,
    backs: c.backs,
    homes: c.homes,
    waits: c.waits,
    by_person: c.by_person,
    done_by_person: c.done_by_person,
    unsure: c.unsure,
    unchanged: c.unchanged,
    taps_unchanged: c.taps_unchanged,
    taps_corrected: c.taps_corrected,
    pointer_corrections: c.pointer_corrections,
    pointer_not_found: c.pointer_not_found,
    pointer_gave_up: c.pointer_gave_up,
    pointer_nowhere: c.pointer_nowhere,
    ...(o.device instanceof IPhone ? calibrated(o.device) : {}),
    goal_language: languageOf(result.goal),
    typed: typedOf(result.steps.filter((step) => step.op === "type" && step.value && !step.by).map((step) => step.value!)),
    types_failed: result.steps.filter((step) => step.op === "type" && step.failed).length,
    replans: c.replans,
    done_checks: c.done_checks,
    not_done: c.not_done,
    stalls: c.stalls,
    messages: c.messages,
    late_messages: o.late,
    screen_ms: c.screen_ms,
    plan_ms: c.plan_ms,
    model_ms: c.model_ms,
    phone_ms: c.phone_ms,
    act_calls: c.act_calls,
    step_ms_p50: c.step_ms_p50,
    calibrate_ms: c.calibrate_ms,
    link_wait_ms: c.link_wait_ms,
  } as const
}

/** Whether the iPhone uses its own pointer travel for a run or a direct command. */
export function calibrated(phone: Pick<Device, "calibration">) {
  const calibration = phone.calibration?.()
  if (!calibration) return { calibrated: false } as const
  return { calibrated: calibration === "auto" || calibration === "manual", calibration } as const
}

/**
 * Which of this Mac's iPhones a run is on, by the name the person gave it, for what this computer shows (`manina
 * runs`, its own history), when it has several. Never in what is synced, counted, or told a model.
 */
export function localName(device: Pick<Device, "id" | "source">, several = pairedIphones().length > 1): { local?: string } {
  if (device.source !== "iphone" || !several) return {}
  return { local: device.id === "iphone" ? `iphone:${firstIphone()}` : device.id }
}

/** The --phone values that name the phone `device` holds ("iphone" is the first iPhone, "android-SERIAL" android:SERIAL). */
export const phoneSpecsOf = (device: string): string[] => device === "iphone" ? ["iphone", `iphone:${firstIphone()}`] : [device.replace(/^(android|simulator)-/, "$1:")]

/** A finished run as the account's History shows it, next to browser runs. */
export function runRecord(result: RunResult, source: string, intentId?: string): RunRecord {
  const status = { done: "done", needs: "needs", error: "error", stopped: "idle", max_steps: "error" }[result.status] ?? "error"
  return {
    id: result.id,
    at: result.at,
    // The account keeps no longer goal (a run's own goal is no longer; one from before that rule is cut).
    goal: cutGoal(result.goal),
    source,
    planner: result.planner,
    plan: result.plan || null,
    status,
    statusText: result.text ?? "",
    seconds: result.seconds,
    steps: result.steps.map((s) => ({ op: s.op, text: s.text ?? "", confidence: s.confidence ?? null, ms: s.capture_ms + (s.plan_ms ?? 0) + s.act_ms, by: s.by })),
    runner: "cli",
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

/** A step's action in words of its own, apart from the plan's step it was for (`text`). */
export function didWords(step: Step): string {
  const op = step.op.toUpperCase()
  const by = step.by === "you" ? " (by the person)" : ""
  const failed = step.failed ? " (failed)" : ""
  if (op === "TAP") return (step.at ? `tap at ${step.at.x},${step.at.y}` : "tap") + by + failed
  if (op.startsWith("SWIPE_")) return `swipe ${op.slice(6).toLowerCase()}` + by + failed
  if (op === "TYPE") return (step.value !== undefined ? `type ${JSON.stringify(step.value)}` : "type") + by + failed
  if (op === "OPEN") return (step.value ? `open ${step.value}` : "open an app") + by + failed
  if (op === "CHECK") return "check the screen against the goal (nothing done on the phone)"
  if (op === "DONE") return step.checked ? "said the goal is done, and the screen was checked against it" : "said the goal is done"
  return op.toLowerCase() + by + failed
}
