// An interface's state and what it does, with nothing of the screen in it: a view draws `view` and hands over
// what was typed. The terminal interface (apps/cli/src/tui) and the page in a browser (apps/web) are views of it.

import { ServerError, type Connection } from "./connection.ts"
import type { AuthState, DeviceList, History, IntentList, LiveRun, LiveRuns, MessageQueued, ModelList, Progress, QuestionAnswered, RunResult, RunStarted, ScheduleState, ServerEvent } from "@manina/contracts"
import { completeSchedule, MODES, type Mode, type RunStatus, type Step } from "@manina/contracts"
import { confirmCode, describeProgress, indent, printable, readAnswer, readFinal, TYPED_BEFORE_MS } from "./answers.ts"

/** When a row of GET /schedule runs next, for `manina schedule list` and /schedule. */
export function whenNext(row: ScheduleState["schedules"][number]): string {
  if (!row.enabled) return "off"
  if (!completeSchedule(row.schedule)) return "never runs: set the schedule again"
  if (!row.next) return "starts counting when schedules run"
  return "next " + new Date(row.next).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" }).replace(",", "")
}

/** One line of what has happened, kept above the input box. */
export interface Line {
  n: number
  kind: "info" | "goal" | "plan" | "step" | "note" | "you" | "answer" | "ask" | "done" | "problem"
  text: string
  /** The session's greeting, for a view that already shows the version and help. */
  opening?: true
  /** A question without the session's answer instructions. */
  question?: string
  /** The action a "step" line tells, for a view that sets it in columns. */
  step?: Step
  /** How the task ended, on the line that says so. */
  status?: RunStatus
}

/** The run that is followed. */
export interface Following {
  id: string
  goal: string
  phone: string
  phase: "starting" | "planning" | "acting" | "asking"
  steps: number
  since: number
  /** The plan it is on now; "" before the first one is written. */
  plan: string
  /**
   * The question it waits on, and when it was shown. `code`: it is before a step that publishes, sends, pays or
   * deletes, and only that code typed back is a yes. `sent`: an answer is on its way.
   */
  asking?: { id: number; question: string; code?: string; shown: number; sent?: boolean }
}

/** What a task would be done with: the parts of `View.status`, for a view that sets them apart. */
export interface Setup {
  phone: string
  actor: string
  planner: string
  mode: Mode
  /** A provider is connected. */
  connected: boolean
}

/** How the task last followed here ended. */
export interface Ended {
  goal: string
  phone: string
  plan: string
  status: RunStatus
  text?: string
  steps: number
  seconds: number
}

export interface View {
  lines: Line[]
  run?: Following
  /** The task last followed here, once it has ended and until the next one starts. */
  ended?: Ended
  /** Under the input box: the phone, who acts and plans, the mode. */
  status: string
  /** The same, in parts; nothing until the server has said. */
  setup?: Setup
  /** Questions about the run that a model is answering. */
  answering: number
  /** The program should end. */
  quit: boolean
}

export interface SessionOptions {
  version: string
  /** `manina login ...`, with the terminal to itself. */
  login?: (args: string[]) => Promise<void>
  now?: () => number
  /** The code to type for a final step. */
  code?: () => string
}

export const HELP = `Type a goal and press Enter to start a task on the phone.
While it runs:  type a message to change it · ? QUESTION to ask about it · ? alone for how far it is
                y or n answers its questions (a step that sends, pays, publishes or deletes: the code shown)
                Esc or /stop stops it
/phone [android[:SERIAL]|iphone[:NAME]|auto]   the phones, or which one the next task uses
/mode [ask|auto|always]                 how much a task does without asking
/model [actor|planner MODEL]  /model list [PROVIDER]   which model looks at the screen or plans; the models
/auth  /login [PROVIDER]                what is connected; sign in to Manina, or connect a provider
/intents  /run NAME  /schedule          saved intents; run one; when the scheduled ones run next
/runs  /follow ID                       the tasks going on now; follow another one
/history                                the last tasks
/help  /quit`

/** What a session needs of the server: a Connection, or anything that reaches one (the page in a browser watches its own for the server going away). */
export type SessionApi = Pick<Connection, "get" | "post" | "put" | "events">

export class Session {
  view: View = { lines: [], status: "", answering: 0, quit: false }
  private listeners = new Set<() => void>()
  private n = 0
  /** --phone for the next task; "" lets the server choose. */
  private phone = ""
  /** Stops following the run that is followed (not the run). */
  private unfollow?: AbortController
  private now: () => number
  /** Every code shown for a final step: one typed after its question closed is not a message to the task. */
  private codes = new Set<string>()
  /** What goes to the task, one after another in the order it was typed: a later message overrides an earlier one. */
  private sending: Promise<void> = Promise.resolve()
  /** The command line being answered: said, as typed, before the first line of its answer. */
  private echo?: string
  /** Hand the terminal to something that prompts by itself (the sign-in), then take it back. Set by the view. */
  suspend?: (work: () => Promise<void>) => Promise<void>

  constructor(private api: SessionApi, private options: SessionOptions) {
    this.now = options.now ?? (() => performance.now())
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  snapshot = () => this.view

  private set(change: Partial<View>) {
    this.view = { ...this.view, ...change }
    for (const listener of this.listeners) listener()
  }
  private say(kind: Line["kind"], text: string, more: Pick<Line, "step" | "status" | "opening" | "question"> = {}) {
    // What a task says while a command is answered is not the command's answer.
    const answers = kind === "info" || kind === "problem" || kind === "goal"
    const echo = this.echo && answers ? [{ n: this.n++, kind: "you" as const, text: printable(this.echo) }] : []
    if (answers) this.echo = undefined
    this.set({ lines: [...this.view.lines, ...echo, { n: this.n++, kind, text: printable(text), ...more }] })
  }
  private run(change: Partial<Following>) {
    if (this.view.run) this.set({ run: { ...this.view.run, ...change } })
  }
  /** Send something to the task in its turn, and say so when it is refused. */
  private send(work: () => Promise<void>): Promise<void> {
    const mine = this.sending.then(() => this.attempt(work))
    this.sending = mine
    return mine
  }
  /** Do something that may be refused, and say so when it is. */
  private async attempt(work: () => Promise<void>) {
    try {
      await work()
    } catch (error) {
      this.say("problem", (error as Error).message)
    }
  }

  /** Change the mode from a button: the button shows it, so nothing is said in the lines. */
  setMode(mode: Mode): Promise<void> {
    return this.attempt(async () => {
      await this.api.put("/config", { mode })
      await this.refresh()
    })
  }

  /** What is connected and which task is going on, when the interface opens. */
  async open(): Promise<void> {
    this.say("info", `manina ${this.options.version} · type a goal, or /help`, { opening: true })
    await this.attempt(async () => {
      await this.refresh()
      const { runs } = await this.api.get<LiveRuns>("/runs")
      if (runs.length === 1) this.follow(runs[0]!)
      else if (runs.length > 1) this.say("info", `${runs.length} tasks are going on: /runs lists them, /follow ID follows one`)
    })
  }

  /** The line under the input box. */
  private async refresh(): Promise<void> {
    const [auth, devices] = await Promise.all([this.api.get<AuthState>("/auth"), this.api.get<DeviceList>("/devices").catch(() => ({ devices: [], problems: [] }) as DeviceList)])
    const ready = devices.devices.filter((d) => d.state === "device")
    const phone = this.phone || (ready.length ? ready.map((d) => d.name ?? d.platform).join(", ") : devices.devices.length ? `${devices.devices[0]!.platform}: ${devices.devices[0]!.state}` : "no phone")
    const connected = auth.providers.some((p) => p.connected)
    const actor = auth.config.actor ?? "default"
    const planner = auth.config.planner ?? "default"
    const mode = auth.config.mode ?? "ask"
    this.set({ setup: { phone, actor, planner, mode, connected }, status: connected ? `${phone} · actor ${actor} · planner ${planner} · mode ${mode}` : `${phone} · nothing is connected: /login` })
  }

  /**
   * What was typed in the input box, on Enter. `since`: when its first character was typed (now, for Enter
   * alone). An answer counts only when all of it was typed after the question was there to read.
   */
  async submit(text: string, since = this.now()): Promise<void> {
    const line = text.trim()
    if (!line) return
    if (line.startsWith("/")) {
      // A command that answers is said first; one that only sets something says nothing, and the view shows the setting.
      this.echo = line
      return this.attempt(() => this.command(line)).finally(() => (this.echo = undefined))
    }
    const run = this.view.run
    // A question about the task, at any time it runs: also before answering one of its own.
    if (/^[?？]/.test(line)) return this.ask(line.slice(1).trim())
    if (run?.asking && !run.asking.sent) {
      const asking = run.asking
      const yes = asking.code ? readFinal(line, asking.code) : readAnswer(line)
      if (since - asking.shown < TYPED_BEFORE_MS) return this.say("problem", "That was typed before the question: answer it now.")
      if (yes === undefined) return this.say("problem", asking.code ? `Answer the question first: type ${asking.code} to do it, or n.` : "Answer the question first: y or n.")
      return this.answer(yes)
    }
    // An answer with no question open (somebody else answered while it was typed, or the answer is on its way):
    // neither a message nor a goal.
    if (readAnswer(line) !== undefined || this.codes.has(line)) return this.say("problem", `no question is waiting: "${line}" was not sent`)
    if (run && !run.id) return this.say("problem", "the task is starting: say it again when its first line is here")
    if (run) return this.send(() => this.api.post<MessageQueued>(`/runs/${run.id}/message`, { text: line }).then(() => {}))
    return this.start({ goal: line })
  }

  /**
   * Yes or no to the question that waits. It goes in its turn, after the messages typed before it, and once:
   * until it has arrived or failed, the question takes no other answer.
   */
  private answer(yes: boolean): Promise<void> {
    const run = this.view.run
    const asking = run?.asking
    if (!run || !asking) return Promise.resolve()
    this.run({ asking: { ...asking, sent: true } })
    return this.send(async () => {
      try {
        // What was answered comes back as an event, to this client as to any other that follows the task.
        await this.api.post(`/runs/${run.id}/answer`, { id: asking.id, yes })
      } catch (error) {
        // Somebody else answered it, or the task moved on: nothing waits.
        if (error instanceof ServerError && error.status === 409) return
        // It still waits: it can be answered again.
        if (this.view.run?.asking?.id === asking.id) this.run({ asking: { ...this.view.run.asking, sent: false } })
        throw new Error(`not answered: ${(error as Error).message}`)
      }
    })
  }

  /** Stop the task that is followed. */
  async stop(): Promise<void> {
    const run = this.view.run
    if (!run) return
    await this.attempt(async () => void (await this.api.post(`/runs/${run.id}/stop`)))
  }

  /**
   * Leave: the task goes on in the server, and can be followed again. What was typed and taken is sent first
   * (for a few seconds at most): a message that was accepted is not dropped by leaving.
   */
  async quit(): Promise<void> {
    await Promise.race([this.sending, new Promise((resolve) => setTimeout(resolve, 5000))])
    this.unfollow?.abort()
    this.set({ quit: true })
  }

  private async start(task: { goal: string; steps?: string; phone?: string; intentId?: string }): Promise<void> {
    if (this.view.run) return this.say("problem", "a task is going on here: /stop it, or type a message to change it")
    this.say("goal", task.goal)
    // It is on its way from here on, though the server has not named it yet: nothing typed now starts another.
    this.set({ ended: undefined, run: { id: "", goal: printable(task.goal), phone: "", phase: "starting", steps: 0, since: this.now(), plan: "" } })
    try {
      const started = await this.api.post<RunStarted>("/runs", { ...task, phone: task.phone ?? (this.phone || undefined), attended: true })
      this.follow({ id: started.id, goal: task.goal, phone: started.phone, at: "", steps: 0 }, true, Boolean(task.steps?.trim()))
    } catch (error) {
      this.set({ run: undefined })
      this.say("problem", (error as Error).message)
    }
  }

  /** Follow a task to its end: its events become lines, and its questions wait in `view.run.asking`. */
  private follow(run: LiveRun, started = false, suppliedSteps = false): void {
    // Leaving a task that waits on a question, as its last follower, answers it no: the one that is followed is
    // not left to be followed again.
    if (this.view.run?.id === run.id) return this.say("info", "that task is the one followed here")
    this.unfollow?.abort()
    const unfollow = (this.unfollow = new AbortController())
    // Codes are for one task's questions.
    this.codes.clear()
    if (!started) this.say("goal", `${run.goal}  (going on since before, on ${run.phone})`)
    const start = Date.parse(run.at)
    const since = started ? this.view.run?.since : undefined
    const elapsed = Number.isFinite(start) ? Math.max(0, Date.now() - start) : 0
    this.set({ ended: undefined, run: { id: run.id, goal: printable(run.goal), phone: printable(run.phone), phase: "starting", steps: 0, since: since ?? this.now() - elapsed, plan: "" } })
    // A supplied plan never produces a plan event. Read the snapshot beside the replay, without delaying
    // subscription to a waiting question or overwriting a newer plan, another run, or its ending.
    if (!started || suppliedSteps) {
      void this.api.get<Progress>(`/runs/${run.id}`, unfollow.signal).then((progress) => {
        if (!unfollow.signal.aborted && this.view.run?.id === run.id && !this.view.run.plan && progress.plan) {
          this.run({ plan: printable(progress.plan) })
        }
      }).catch(() => {})
    }
    void (async () => {
      let ended = false
      try {
        for await (const event of this.api.events(run.id, unfollow.signal)) {
          if (unfollow.signal.aborted) return
          this.take(event)
          ended ||= event.type === "end"
        }
      } catch (error) {
        if (!unfollow.signal.aborted) this.say("problem", "lost the task: " + (error as Error).message)
        ended = true
      }
      if (unfollow.signal.aborted) return
      // The stream closed with no end: the server went away, and the task with it or not.
      if (!ended) this.say("problem", "lost the task: the server stopped answering (`manina runs` in a terminal says whether it still goes on)")
      if (this.view.run?.id === run.id) this.set({ run: undefined })
    })()
  }

  private take(event: ServerEvent): void {
    // Anything the task says after a question means the question was answered, here or by another client.
    if (event.type !== "ask") this.run({ asking: undefined })
    if (event.type === "planning") this.run({ phase: "planning" })
    else if (event.type === "plan") {
      this.say("plan", `${event.why ?? "plan"}:\n${indent(event.plan)}`)
      this.run({ phase: "acting", plan: printable(event.plan) })
    } else if (event.type === "note") this.say("note", indent(event.text))
    else if (event.type === "message") this.say("you", event.text)
    else if (event.type === "step") {
      const s = event.step
      this.say("step", `${String(s.n).padStart(2)} ${s.op.padEnd(11)} ${s.text ?? ""}${s.value ? ` "${s.value}"` : ""}${s.by === "you" ? "  (you)" : ""}`, { step: s })
      this.run({ phase: "acting", steps: s.n })
    } else if (event.type === "ask") {
      const code = event.final ? (this.options.code ?? confirmCode)() : undefined
      if (code) this.codes.add(code)
      const question = printable(event.question)
      this.say("ask", question + (code ? `  Type ${code} to do it, or n.` : "  y or n"), { question })
      this.run({ phase: "asking", asking: { id: event.id, question, code, shown: this.now() } })
    } else if (event.type === "answered") {
      this.say("you", event.yes ? "yes" : "no")
      this.run({ phase: "acting" })
    } else if (event.type === "end") this.ended(event.result)
  }

  private ended(result: RunResult): void {
    let text = `${result.status} · ${result.steps.length} steps · ${result.seconds.toFixed(0)}s`
    if (result.text && result.text !== result.status) text += " · " + result.text
    this.say(result.status === "done" ? "done" : "problem", text, { status: result.status })
    const run = this.view.run
    this.set({
      run: undefined,
      ended: { goal: run?.goal ?? printable(result.goal), phone: run?.phone ?? printable(result.phone), plan: run?.plan || printable(result.plan), status: result.status, text: result.text && result.text !== result.status ? printable(result.text) : undefined, steps: result.steps.length, seconds: result.seconds },
    })
  }

  /** A question about the task, answered beside it; with no question, how far it is. */
  private async ask(question: string): Promise<void> {
    const run = this.view.run
    if (!run?.id) return this.say("problem", run ? "the task is starting: ask when its first line is here" : "no task is going on to ask about")
    this.set({ answering: this.view.answering + 1 })
    try {
      if (!question) this.say("answer", describeProgress(await this.api.get<Progress>(`/runs/${run.id}`)))
      else {
        const told = await this.api.post<QuestionAnswered>(`/runs/${run.id}/ask`, { question })
        // Said with its question: the reply may come when another task is followed.
        this.say("answer", `${question}\n${told.answer}` + (told.sawScreen ? "" : `\n(${told.model} answered from the steps alone)`))
      }
    } catch (error) {
      this.say("problem", "no answer: " + (error as Error).message)
    } finally {
      this.set({ answering: this.view.answering - 1 })
    }
  }

  private async command(line: string): Promise<void> {
    const [name = "", ...args] = line.slice(1).split(/\s+/)
    const rest = args.join(" ")
    switch (name) {
      case "help":
        return this.say("info", HELP)
      case "quit":
      case "exit":
        return this.quit()
      case "stop":
        if (!this.view.run) return this.say("problem", "no task is going on")
        if (!this.view.run.id) return this.say("problem", "the task is starting: stop it when its first line is here")
        return this.stop()
      case "phone": {
        if (rest) {
          if (!/^(auto|iphone(:\S+)?|android(:\S+)?)$/.test(rest)) return this.say("problem", "/phone android[:SERIAL] | iphone[:NAME] | auto")
          this.phone = rest === "auto" ? "" : rest
          return this.refresh()
        }
        const found = await this.api.get<DeviceList>("/devices")
        const lines = found.devices.map((d) => `${d.platform.padEnd(8)} ${d.id.padEnd(20)} ${(d.state ?? "").padEnd(14)} ${d.name ?? ""}`)
        lines.push(...found.problems.map((p) => `(${p})`))
        return this.say("info", lines.join("\n") || "No phones. Plug in an Android phone with USB debugging on; for an iPhone, `manina iphone pair` on a Mac.")
      }
      case "mode": {
        if (rest && !MODES.includes(rest as Mode)) return this.say("problem", "/mode ask | auto | always")
        if (rest) {
          await this.api.put("/config", { mode: rest })
          return this.refresh()
        }
        this.say("info", `mode: ${(await this.api.get<AuthState>("/auth")).config.mode ?? "ask"}`)
        return this.refresh()
      }
      case "model": {
        const [sub, name] = args
        if (sub === "list") {
          const { models } = await this.api.get<ModelList>("/models" + (name ? `?provider=${encodeURIComponent(name)}` : ""))
          const lines = models.slice(0, 40).map((m) => `${m.id.padEnd(48)} ${m.vision ? "sees" : "    "}  ${m.name}`)
          if (models.length > 40) lines.push(`… and ${models.length - 40} more: /model list PROVIDER`)
          return this.say("info", lines.join("\n") || "No models: /login connects a provider")
        }
        if (sub !== undefined && ((sub !== "actor" && sub !== "planner") || !name)) return this.say("problem", "/model actor PROVIDER/MODEL | /model planner PROVIDER/MODEL|none | /model list [PROVIDER]")
        // Only what is chosen here is sent: the rest of the settings is whatever it is now, changed elsewhere or not.
        if (sub) {
          await this.api.put("/config", { [sub]: name })
          return this.refresh()
        }
        const { config } = await this.api.get<AuthState>("/auth")
        this.say("info", `actor: ${config.actor ?? "default"} · planner: ${config.planner ?? "default"}`)
        return this.refresh()
      }
      case "auth": {
        const { providers } = await this.api.get<AuthState>("/auth")
        const lines = providers.filter((p) => p.connected).map((p) => `● ${p.name.padEnd(20)} ${p.id}`)
        return this.say("info", lines.join("\n") || "Nothing is connected: /login")
      }
      case "login": {
        const login = this.options.login
        if (!login || !this.suspend) return this.say("problem", "run `manina login` in a terminal")
        if (this.view.run?.asking) return this.say("problem", "answer the task's question first")
        // The sign-in asks its own questions: it gets the terminal to itself, and gives it back.
        await this.suspend(() => login(args))
        return this.refresh()
      }
      case "intents": {
        const { intents } = await this.api.get<IntentList>("/intents")
        return this.say("info", intents.map((i) => `${i.title.padEnd(20)} ${i.goal}`).join("\n") || "No intents yet: manina intents add NAME \"GOAL\"")
      }
      case "run": {
        if (!rest) return this.say("problem", "/run NAME   (an intent: /intents lists them)")
        const { intents } = await this.api.get<IntentList>("/intents")
        const hits = intents.filter((i) => i.id === rest || i.title.toLowerCase() === rest.toLowerCase())
        if (hits.length !== 1) return this.say("problem", hits.length ? `several intents are called "${rest}": use the id` : `no intent "${rest}"`)
        const intent = hits[0]!
        return this.start({ goal: intent.goal, steps: intent.steps ?? "", phone: this.phone || (intent.platform === "any" ? undefined : intent.platform), intentId: intent.id })
      }
      case "schedule": {
        const state = await this.api.get<ScheduleState>("/schedule")
        const lines = state.schedules.map((row) => `${row.title.padEnd(20)} ${row.describes.padEnd(18)} ${whenNext(row)}`)
        if (lines.length === 0) return this.say("info", 'No schedules: manina intents add NAME "GOAL" --daily 08:30')
        if (!state.running) lines.push("Schedules are not running: `manina schedule install` runs them in the background.")
        return this.say("info", lines.join("\n"))
      }
      case "runs": {
        const { runs } = await this.api.get<LiveRuns>("/runs")
        return this.say("info", runs.map((r) => `${r.id.slice(0, 8)}  ${r.phone.padEnd(16)} ${String(r.steps).padStart(2)} steps  ${r.goal}`).join("\n") || "No task is going on.")
      }
      case "follow": {
        const { runs } = await this.api.get<LiveRuns>("/runs")
        const hits = rest.length >= 4 ? runs.filter((r) => r.id.startsWith(rest)) : []
        if (hits.length !== 1) return this.say("problem", `no one task going on has an id that starts with "${rest}" (/runs)`)
        return this.follow(hits[0]!)
      }
      case "history": {
        const { runs } = await this.api.get<History>("/history")
        return this.say("info", runs.slice(0, 10).map((r) => `${r.at.slice(0, 16)}  ${r.status.padEnd(9)} ${String(r.steps.length).padStart(2)} steps  ${r.goal}`).join("\n") || "No tasks yet.")
      }
    }
    this.say("problem", `no command /${name}: /help`)
  }
}
