// An interface's state and what it does, with nothing of the screen in it: a view draws `view` and hands over
// what was typed. The terminal interface (apps/cli/src/tui) and the page in a browser (apps/web) are views of it.

import { ServerError, type Connection } from "./connection.ts"
import type { Account, AuthState, DeviceList, FeedbackAnswer, Pairing, History, IntentList, LiveRun, LiveRuns, MessageQueued, ModelList, Progress, QuestionAnswered, RunResult, RunStarted, ScheduleState, ServerEvent, SignIn } from "@manina/contracts"
import { completeSchedule, DEFAULT_MODE, MODES, type Mode, type RunStatus, type Step } from "@manina/contracts"
import { confirmCode, describeProgress, historyLine, indent, printable, readAnswer, readFinal, TYPED_BEFORE_MS } from "./answers.ts"
import { endingText, forPerson, plainNote, planHeading, stepText } from "./faceplate.ts"
import { credit } from "./credit.ts"
import { draftLines, feedbackHint, feedbackUrl } from "./feedback.ts"
import { allDone, androidStep, checksText, connecting, connectSteps, currentStep, guideSteps, hintAfterMs, iphoneChecks, iphoneLabel, isReady, phoneSummary, turnedAway, type ConnectStep } from "./connect.ts"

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
  /** A list of what and what it does (the commands, the models), for a view that sets it to its width. */
  table?: [string, string][]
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
  /** Messages sent here that the task has not taken yet: it takes them before its next step. */
  queued: string[]
}

/** What a task would be done with: the parts of `View.status`, for a view that sets them apart. */
export interface Setup {
  phone: string
  /** That phone can be used now: when not, `phone` says what it lacks ("iPhone: not mirroring"). */
  phoneReady: boolean
  actor: string
  planner: string
  mode: Mode
  /** Something can run a task: the Manina account, or the actor set with `manina model` (`canRun`). */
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
  /** Its id, for /feedback. */
  id: string
  /** When it was not done (and not stopped): a new GitHub issue filled in with it, to tell the developers. */
  feedback?: string
}

/** The current instructions for connecting an iPhone, updated as it connects. */
export interface Connecting {
  steps: ConnectStep[]
  /** The most common cause for the step waited on, once it has been waited on for a while. */
  stuck?: string
  /** Said above the steps once: what was done to get here ("let in again: …"). */
  note?: string
}

/** Keep the server's callback parameters intact, including the order of supported session kinds. */
export function emailSignInUrl(url: string): string {
  return new URL(url).searchParams.get("method") === "email" ? url : url + (url.includes("?") ? "&" : "?") + "method=email"
}

/** The step to sign in to Manina, while it is shown: when nothing is connected yet, or after /login. */
export interface SigningIn {
  choosing?: boolean
  /** The sign-in page, once it was asked for: from then on it is waited on. */
  url?: string
  /** The page was opened in the person's browser from here; when not, the address is theirs to open. */
  opened?: boolean
  /** Why the last try did not sign in. */
  error?: string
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
  /** The phones, read again every few seconds while the interface is open. */
  devices?: DeviceList
  /** The steps to connect an iPhone, while they are shown (/connect, or by themselves when no phone is ready). */
  connect?: Connecting
  /** The step to sign in, while it is shown: it comes before the steps to connect a phone. */
  signIn?: SigningIn
  /**
   * The first steps are shown as one list (sign in, connect a phone, give it a goal), from an opening with nobody
   * signed in until the first goal or Esc. `email`: who signed in here; `money`: the free credit or balance then.
   */
  guide?: { email?: string; money?: string }
  /** What /feedback showed waits for Enter to send it; anything else typed drops it. */
  feedback?: true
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
  /** How often the phones are read again, in ms (0: only when something changes here). */
  pollMs?: number
  /** This computer's OS, said in feedback. */
  os?: string
  /** Open an address in the person's browser (/feedback); without it, or when it says false, the address is said. */
  open?: (url: string) => boolean | void
  /**
   * Ask the account's model why the phone does not connect (`manina doctor --ask`): it gives the answer, and
   * tells `note` each check as it runs it on this computer. `phone`: the one being connected (--phone value).
   */
  diagnose?: (problem: string | undefined, note: (text: string) => void, phone?: string) => Promise<string>
  /** How often a sign-in that is waited on is asked about, in ms. */
  signInMs?: number
  preferEmail?: (url: string, signal: AbortSignal) => Promise<boolean>
}

/** What /help says: what to type, and what it does. The rows marked `terminal` do nothing in a browser. */
const HELP: [string, string, "terminal"?][] = [
  ["a goal, then Enter", "starts a task on the phone"],
  ["while it runs", "type a message to change it"],
  ["?", "how far it is"],
  ["? QUESTION", "ask about it (a chat model of your own answers it)"],
  ["y or n", "answers its questions; before a step that sends, pays, publishes or deletes: the code shown"],
  ["Esc twice, /stop", "stops it"],
  ["/phone [android[:SERIAL]|iphone[:NAME]|simulator[:UDID]|auto]", "the phones, or which one the next task uses"],
  ["/connect [NAME]", "connect an iPhone to this computer, step by step (Esc hides the steps)"],
  ["/diagnose [WHAT IS WRONG]", "ask Manina's model why the phone does not connect: it runs the checks and says what to do", "terminal"],
  ["/mode [ask|auto|always]", "how much a task does without asking"],
  ["/model [actor|planner MODEL]", "which model looks at the screen, and which plans"],
  ["/model list [PROVIDER]", "the models"],
  ["/auth", "what is connected, and the Manina account's balance"],
  ["/login [--email]", "sign in to Manina in your browser"],
  ["/login PROVIDER", "connect a model provider of your own", "terminal"],
  ["/intents", "the saved intents"],
  ["/run NAME", "run a saved intent"],
  ["/schedule", "when the scheduled intents run next"],
  ["/runs", "the tasks going on now"],
  ["/follow ID", "follow another one"],
  ["/history", "the last tasks"],
  ["/feedback [ID] [WORDS]", "tell the developers about a task (this one, or the last): shows what goes, then /feedback send sends it"],
  ["/quit", "leave; a task goes on in the server", "terminal"],
]

/** What a session needs of the server: a Connection, or anything that reaches one (the page in a browser watches its own for the server going away). */
export type SessionApi = Pick<Connection, "get" | "post" | "put" | "events"> & Partial<Pick<Connection, "delete">>

export class Session {
  view: View = { lines: [], status: "", answering: 0, quit: false }
  private listeners = new Set<() => void>()
  private n = 0
  /** --phone for the next task; "" lets the server choose. */
  private phone = ""
  /** Stops following the run that is followed (not the run). */
  private unfollow?: AbortController
  /** The tasks followed here: one left (stopped, ended, lost) is not followed again by itself. */
  private followed = new Set<string>()
  private now: () => number
  /** Every code shown for a final step: one typed after its question closed is not a message to the task. */
  private codes = new Set<string>()
  /** What goes to the task, one after another in the order it was typed: a later message overrides an earlier one. */
  private sending: Promise<void> = Promise.resolve()
  /** What the last /feedback showed, for /feedback send. */
  private draft?: { run?: string; words: string }
  /** The command line being answered: said, as typed, before the first line of its answer. */
  private echo?: string
  /** Commands run one after another, so each one's answer comes under it, in the order they were typed. */
  private commanding: Promise<void> = Promise.resolve()
  /** What the task says is being taken: it is not the answer to a command typed meanwhile. */
  private fromTask = false
  /** Hand the terminal to something that prompts by itself (the sign-in), then take it back. Set by the view. */
  suspend?: (work: () => Promise<void>) => Promise<void>
  /** Reads the phones again every few seconds. */
  private poller?: ReturnType<typeof setInterval>
  /** A reading of the phones is on its way. */
  private polling = false
  /** The iPhone the steps follow (--phone value), when one was named. */
  private connectFor?: string
  /** The step waited on, and since when. */
  private waited?: { key: string; since: number }
  /** System Settings panes opened in this session: each once. */
  private opened = new Set<string>()
  /** The sign-in that is waited on: the server's number for it. */
  private signingIn?: number
  private choosing?: AbortController
  /** How often the window to pair was opened again by itself since the steps were shown, and whether it is being now. */
  private reopened = 0
  private reopening = false
  /** The steps were shown because no phone was ready: any phone that becomes ready closes them. */
  private itself = false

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
  private say(kind: Line["kind"], text: string, more: Pick<Line, "step" | "status" | "opening" | "question" | "table"> = {}) {
    // What a task says while a command is answered is not the command's answer.
    const answers = !this.fromTask && (kind === "info" || kind === "problem" || kind === "goal")
    const echo = this.echo && answers ? [{ n: this.n++, kind: "you" as const, text: printable(this.echo) }] : []
    if (answers) this.echo = undefined
    this.set({ lines: [...this.view.lines, ...echo, { n: this.n++, kind, text: printable(text), ...more }] })
  }
  /** A list of what and what it does: as text, and as rows a view sets to its width. */
  private sayTable(rows: [string, string][]) {
    const width = Math.min(28, Math.max(...rows.map(([what]) => what.length)))
    const text = rows.map(([what, does]) => (what.length > width ? `${what}\n${" ".repeat(width + 2)}${does}` : `${what.padEnd(width)}  ${does}`.trimEnd())).join("\n")
    this.say("info", text, { table: rows.map(([what, does]) => [printable(what), printable(does)]) })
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
    return this.attempt(() => this.configure({ mode }))
  }

  /** What is connected and which task is going on, when the interface opens. */
  async open(): Promise<void> {
    this.say("info", `manina ${this.options.version} · type a goal, or /help`, { opening: true })
    await this.attempt(async () => {
      await this.refresh()
      const { runs } = await this.api.get<LiveRuns>("/runs")
      if (runs.length === 1) this.follow(runs[0]!)
      else if (runs.length > 1) this.say("info", `${runs.length} tasks are going on: /runs lists them, /follow ID follows one`)
      await this.lead()
    })
    const every = this.options.pollMs ?? 2000
    if (every > 0 && !this.view.quit) {
      clearInterval(this.poller)
      this.poller = setInterval(() => void this.poll(), every)
      ;(this.poller as { unref?: () => void }).unref?.()
    }
  }

  /**
   * What comes next by itself, when the interface opens and once signed in: the step to sign in while nothing is
   * connected, then the steps to connect an iPhone when no phone is ready (where this computer can drive one).
   */
  private async lead(): Promise<void> {
    if (this.view.run) return
    if (this.view.setup && !this.view.setup.connected) return this.showSignIn({})
    const list = this.view.devices
    if (!list || list.devices.some(isReady)) return
    // An Android phone plugged in but not let in yet: its step, not the iPhone's (the list of first steps says it).
    if (list.devices.some((d) => d.platform === "android")) return void (this.view.guide || this.say("info", `${androidStep(list)}.`))
    if (list.mac) return this.connect(undefined, true)
    // The list of first steps says it, where it is shown.
    if (!list.devices.length && !this.view.guide) this.say("info", `No phone yet. ${androidStep(list)}.`)
  }

  /**
   * Sign in to the Manina account: its page opens in the browser, and this waits for it there. Once signed in,
   * what comes next follows by itself (the steps to connect a phone).
   */
  async signIn(email = false): Promise<void> {
    if (this.choosing) {
      if (email) this.choosing.abort()
      return
    }
    const current = this.view.signIn?.url
    if (current) {
      // Choosing email while the browser is open keeps the same callback and poll.
      if (email) this.openSignIn(emailSignInUrl(current))
      return
    }
    await this.attempt(async () => {
      const choice = new AbortController()
      this.choosing = choice
      this.showSignIn({ choosing: true })
      let started: Extract<SignIn, { state: "waiting" }>
      try {
        started = await this.api.post<Extract<SignIn, { state: "waiting" }>>("/auth/manina/login", {})
        if (choice !== this.choosing) return this.letGo(started.attempt)
        this.signingIn = started.attempt
        const automatic = !email && !choice.signal.aborted && await this.options.preferEmail?.(started.url, choice.signal)
        if (choice !== this.choosing) return
        if (automatic && !choice.signal.aborted) this.say("info", "Switched to email sign-in automatically. You can choose Google on the page.")
        this.openSignIn(email || automatic || choice.signal.aborted ? emailSignInUrl(started.url) : started.url)
      } finally {
        if (choice === this.choosing) {
          this.choosing = undefined
          if (this.view.signIn?.choosing) this.set({ signIn: {} })
        }
      }
      let missed = 0
      for (;;) {
        await new Promise((resolve) => setTimeout(resolve, this.options.signInMs ?? 1000))
        if (this.signingIn !== started.attempt) return
        // Allow time for a server restart, but do not wait forever on a broken connection.
        const poll = new AbortController()
        const timer = setTimeout(() => poll.abort(), 20_000)
        const now = await this.api.get<SignIn>(`/auth/manina/login?attempt=${started.attempt}`, poll.signal).catch(() => undefined).finally(() => clearTimeout(timer))
        if (this.signingIn !== started.attempt) return
        if (!now) {
          if (++missed < 3) continue
          this.stopSignIn()
          return this.set({ signIn: { error: "Lost contact with the Manina server. Check /auth before trying again" } })
        }
        missed = 0
        if (now.state === "error") {
          this.signingIn = undefined
          return this.set({ signIn: { error: now.error } })
        }
        if (now.state !== "done") continue
        this.signingIn = undefined
        this.set({ signIn: undefined, guide: { email: now.email } })
        await this.refresh()
        const account = await this.api.get<Account>("/account").catch(() => undefined)
        const money = credit(account).summary
        this.set({ guide: { email: now.email ?? account?.email, money } })
        return this.lead()
      }
    })
  }

  private openSignIn(url: string): void {
    this.showSignIn({ url, opened: this.opens(url) })
  }

  /** The step to sign in, in the list of first steps. */
  private showSignIn(signIn: SigningIn): void {
    this.set({ signIn, guide: this.view.guide ?? {} })
  }

  /** Open an address in the person's browser: whether it was. */
  private opens(url: string): boolean {
    return this.options.open ? this.options.open(url) !== false : false
  }

  /** Wait for the sign-in no longer: the server lets go of what it held for it. */
  private stopSignIn(): void {
    this.choosing?.abort()
    this.choosing = undefined
    const attempt = this.signingIn
    this.signingIn = undefined
    if (attempt !== undefined) this.letGo(attempt)
  }

  /** The server lets go of what it held for a sign-in. */
  private letGo(attempt: number): void {
    void this.api.delete?.(`/auth/manina/login?attempt=${attempt}`).catch(() => {})
  }

  /** The phones again: the line under the box, and the steps while they are shown, follow them without a word typed. */
  private async poll(): Promise<void> {
    if (this.polling) return
    this.polling = true
    try {
      this.phones(await this.api.get<DeviceList>("/devices"))
      // Signed in elsewhere meanwhile (`manina login`, the page): the step goes, and what comes next follows.
      // A sign-in waited on here says so itself.
      const idle = () => this.view.signIn && !this.choosing && !this.view.signIn.url
      if (idle() && canRun(await this.api.get<AuthState>("/auth")) && idle()) {
        this.set({ signIn: undefined })
        await this.refresh()
        this.say("info", "Signed in")
        await this.lead()
      }
      // A task started elsewhere (`manina run`, an agent, a schedule, another page) is followed, as on opening; not
      // beside another phone, where the next goal typed here is for that one and not a message to someone's task.
      if (!this.view.run && (this.view.devices?.devices.filter(isReady).length ?? 0) <= 1) {
        const { runs } = await this.api.get<LiveRuns>("/runs")
        const [only] = runs
        if (runs.length === 1 && !this.followed.has(only!.id) && !this.view.run && !this.view.quit) this.follow(only!)
      }
    } catch {
      // The server is away for a moment: what was read last stays until it answers.
    } finally {
      this.polling = false
    }
  }

  /** The phones as read: the line under the box (with `setup`, once the server has said it) and the steps follow them. */
  private phones(devices: DeviceList, setup = this.view.setup): void {
    const summary = phoneSummary(devices, this.phone)
    const now = setup && { ...setup, phone: summary.text, phoneReady: summary.ready }
    const status = now && (now.connected ? `${now.phone} · actor ${now.actor} · planner ${now.planner} · mode ${now.mode}` : `${now.phone} · not signed in: /login`)
    this.set({ devices, ...(now ? { setup: now, status } : {}) })
    if (this.view.connect) this.followSteps()
  }

  /** The line under the input box. */
  private async refresh(): Promise<void> {
    const [auth, devices] = await Promise.all([this.api.get<AuthState>("/auth"), this.api.get<DeviceList>("/devices").catch(() => ({ devices: [], problems: [] }) as DeviceList)])
    const { actor, planner, mode } = auth.config
    this.phones(devices, { phone: "", phoneReady: false, actor: actor ?? "default", planner: planner ?? "default", mode: mode ?? DEFAULT_MODE, connected: canRun(auth) })
  }

  /** Change the settings: only what is named is sent, the rest stays whatever it is now. */
  private async configure(change: object): Promise<void> {
    await this.api.put("/config", change)
    await this.refresh()
  }

  /**
   * Show the steps to connect an iPhone, and do what can be done for them from here: open the window to pair when
   * no iPhone has paired, and let one that was turned away in again (forgotten, the Bluetooth helper started again,
   * the window opened). `name`: an iPhone to pair beside the others. `itself`: shown because no phone is ready.
   */
  async connect(name?: string, itself = false): Promise<void> {
    const list = await this.api.get<DeviceList>("/devices")
    this.phones(list)
    if (!list.mac) return this.say("problem", `an iPhone is connected from a Mac or a Windows PC. ${androidStep(list)}`)
    const spec = name ? `iphone:${name}` : undefined
    const device = name ? list.devices.find((d) => d.platform === "iphone" && d.iphone?.name === name) : connecting(list)
    const status = device?.iphone
    let note: string | undefined
    if (!name && device && isReady(device) && !itself) return this.say("info", `${iphoneLabel(device)} is ready. To add another: /connect NAME`)
    // The window opens for a phone that has not paired; one turned away is let in again by it (the server sees to that).
    if (!status || (!status.paired && !status.pairingSeconds)) {
      const pairing = await this.api.post<Pairing>("/iphone/pair", { phone: spec ?? device?.id })
      const again = pairing.again ? `Letting ${device ? iphoneLabel(device) : "the iPhone"} in again (its pointer did not show). Once it has paired, choose Screen Mirroring → ${pairing.receiver} on it again.` : undefined
      note = [pairing.advice, again].filter(Boolean).join(" ") || undefined
    }
    this.connectFor = spec ?? device?.id
    this.itself = itself
    this.waited = undefined
    this.reopened = 0
    this.set({ connect: { steps: [], note } })
    await this.poll()
    this.followSteps()
  }

  /** Hide the steps (Esc): they come back with /connect, and the step to sign in with /login. */
  hideConnect(): void {
    if (this.view.signIn) {
      this.stopSignIn()
      // Waiting for the browser: Esc stops that, as the line says, and the steps stay; a second Esc hides them.
      if (this.view.signIn.url || this.view.signIn.choosing) return this.set({ signIn: {} })
      return this.set({ signIn: undefined, guide: undefined })
    }
    if (!this.view.connect) return this.view.guide ? this.set({ guide: undefined }) : undefined
    this.set({ connect: undefined, guide: undefined })
  }

  /** The steps as the phones are now: ticked when done, the most common cause said when one is waited on long. */
  private followSteps(): void {
    const list = this.view.devices
    const device = connecting(list, this.connectFor)
    const steps = connectSteps(device?.iphone, list?.mac)
    // Another phone that became ready (an Android one) closes steps that opened by themselves.
    const ready = device && allDone(steps) ? device : this.itself ? list?.devices.find(isReady) : undefined
    if (ready) {
      this.set({ connect: undefined })
      this.connectFor = undefined
      // The list of first steps says it, where it is shown.
      return this.view.guide ? undefined : this.say("info", `${ready.platform === "iphone" ? iphoneLabel(ready) : (ready.name ?? "The phone")} is ready: type a goal to start.`)
    }
    const now = currentStep(steps)
    const at = this.now()
    if (now?.key !== this.waited?.key) this.waited = now ? { key: now.key, since: at } : undefined
    const stuck = now && this.waited && at - this.waited.since >= hintAfterMs(now) ? now.stuck : undefined
    this.set({ connect: { ...this.view.connect, steps: guideSteps(steps, list?.mac), stuck } })
    // The window to pair ran out while the steps are still read: it is opened again, a few times, without /connect.
    const status = device?.iphone
    if ((now?.key === "pair" || now?.key === "mirroring") && status && !status.paired && !status.pairingSeconds && !turnedAway(status) && this.reopened < 3 && !this.reopening) {
      this.reopened++
      this.reopening = true
      void this.api.post("/iphone/pair", { phone: this.connectFor ?? device.id }).catch(() => {}).finally(() => (this.reopening = false))
    }
    // Where something is to be turned on or allowed on this Mac, its pane opens: once in a session.
    // Clicking Connect by hand needs no Accessibility permission.
    const pane = now?.pane
    if (pane && !this.opened.has(pane)) {
      this.opened.add(pane)
      void this.api.post("/mac/settings", { pane }).catch(() => {})
    }
  }

  /**
   * What was typed in the input box, on Enter. `since`: when its first character was typed (now, for Enter
   * alone). An answer counts only when all of it was typed after the question was there to read.
   */
  async submit(text: string, since = this.now()): Promise<void> {
    const line = text.trim()
    // What /feedback showed is sent by Enter alone; anything else typed lets it go.
    if (this.draft && !line && !this.view.run) return this.attempt(() => this.command("/feedback send"))
    if (this.draft && line && !/^\/feedback\b/.test(line)) this.dropDraft()
    // Enter alone, while the step to sign in is shown, signs in.
    if (!line) {
      if (this.view.signIn) return this.view.signIn.url ? undefined : this.signIn()
      // Enter alone, on a phone that was turned away: it is let in again, as /connect does.
      if (!this.view.run && this.view.connect?.steps.some((step) => step.key === "pair" && step.mark === "fail")) {
        const named = this.connectFor?.startsWith("iphone:") ? this.connectFor.slice("iphone:".length) : undefined
        return this.attempt(() => this.connect(named, true))
      }
      return
    }
    if (line.startsWith("/")) {
      // A command that answers is said first; one that only sets something says nothing, and the view shows the setting.
      const mine = this.commanding.then(() => {
        this.echo = /^\/login\b/.test(line) ? undefined : line
        return this.attempt(() => this.command(line)).finally(() => (this.echo = undefined))
      })
      this.commanding = mine
      return mine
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
    if (run) {
      // Shown at once as waiting: the task takes it before its next step, which can be half a minute away.
      this.run({ queued: [...run.queued, line] })
      return this.send(() =>
        this.api.post<MessageQueued>(`/runs/${run.id}/message`, { text: line }).then(
          () => {},
          (error) => {
            this.unqueue(line)
            throw error
          },
        ),
      )
    }
    // Nothing can run a task yet: the person is led to sign in, and not left with the server's refusal.
    if (this.view.setup && !this.view.setup.connected) {
      await this.attempt(() => this.refresh())
      if (!this.view.setup.connected) {
        this.say("problem", "Sign in to Manina first, then say the goal again.")
        return this.signIn()
      }
    }
    return this.start({ goal: line })
  }

  /** A message sent here no longer waits: the task took it, or it was refused. */
  private unqueue(text: string) {
    const queued = this.view.run?.queued ?? []
    const at = queued.indexOf(text)
    if (at >= 0) this.run({ queued: queued.filter((_, n) => n !== at) })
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
    clearInterval(this.poller)
    this.stopSignIn()
    this.set({ quit: true })
  }

  private async start(task: { goal: string; steps?: string; phone?: string; intentId?: string }): Promise<void> {
    if (this.view.run) return this.say("problem", "a task is going on here: /stop it, or type a message to change it")
    this.say("goal", task.goal)
    if (this.view.guide) this.set({ guide: undefined })
    // It is on its way from here on, though the server has not named it yet: nothing typed now starts another.
    this.following("", task.goal, "", this.now())
    try {
      const send = (phone?: string) => this.api.post<RunStarted>("/runs", { ...task, phone, attended: true })
      const phone = task.phone ?? (this.phone || "auto")
      // A server from before "auto" (0.2.39, kept while its task goes on) refuses it: there, no phone means the same.
      const started = await send(phone).catch((error: Error) => (phone === "auto" && error.message.startsWith('unknown phone "auto"') ? send() : Promise.reject(error)))
      this.follow({ id: started.id, goal: task.goal, phone: started.phone, at: "", steps: 0 }, true, Boolean(task.steps?.trim()))
    } catch (error) {
      this.set({ run: undefined })
      this.say("problem", (error as Error).message)
    }
  }

  /** Follow a task to its end: its events become lines, and its questions wait in `view.run.asking`. */
  private follow(run: LiveRun, started = false, suppliedSteps = false): void {
    // Leaving a task that waits on a question, as its last follower, can answer it no (when nobody follows it again
    // within seconds): the one that is followed is not left to be followed again.
    if (this.view.run?.id === run.id) return this.say("info", "that task is the one followed here")
    this.followed.add(run.id)
    this.unfollow?.abort()
    const unfollow = (this.unfollow = new AbortController())
    // Codes are for one task's questions.
    this.codes.clear()
    if (!started) this.say("goal", `${run.goal}  (going on since before, on ${run.phone})`)
    const start = Date.parse(run.at)
    const since = started ? this.view.run?.since : undefined
    const elapsed = Number.isFinite(start) ? Math.max(0, Date.now() - start) : 0
    this.following(run.id, run.goal, run.phone, since ?? this.now() - elapsed)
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

  /** A task followed from its start: nothing of it known yet but its goal, and its id and phone once named. */
  private following(id: string, goal: string, phone: string, since: number): void {
    this.set({ ended: undefined, run: { id, goal: printable(goal), phone: printable(phone), phase: "starting", steps: 0, since, plan: "", queued: [] } })
  }

  private take(event: ServerEvent): void {
    this.fromTask = true
    try {
      this.told(event)
    } finally {
      this.fromTask = false
    }
  }

  private told(event: ServerEvent): void {
    // Anything the task says after a question means the question was answered, here or by another client.
    if (event.type !== "ask") this.run({ asking: undefined })
    if (event.type === "planning") this.run({ phase: "planning" })
    else if (event.type === "plan") {
      this.say("plan", `${planHeading(event.why)}:\n${indent(event.plan)}`)
      this.run({ phase: "acting", plan: printable(event.plan) })
    } else if (event.type === "note") this.say("note", plainNote(event.text))
    else if (event.type === "message") {
      this.unqueue(event.text)
      this.say("you", event.text)
    } else if (event.type === "step") {
      const s = event.step
      this.say("step", stepText(s), { step: s })
      this.run({ phase: "acting", steps: s.n })
    } else if (event.type === "ask") {
      const code = event.final ? (this.options.code ?? confirmCode)() : undefined
      if (code) this.codes.add(code)
      const question = printable(forPerson(event.question))
      this.say("ask", question + (code ? `  Type ${code} to do it, or n.` : "  y or n"), { question })
      this.run({ phase: "asking", asking: { id: event.id, question, code, shown: this.now() } })
    } else if (event.type === "answered") {
      this.say("you", event.yes ? "yes" : "no")
      this.run({ phase: "acting" })
    } else if (event.type === "end") this.ended(event.result)
  }

  private ended(result: RunResult): void {
    const ending = endingText(result, false)
    this.say(result.status === "done" ? "done" : "problem", ending, { status: result.status })
    // Sent while it went, and not taken before it ended: nothing was done with them.
    if (result.late?.length) this.say("problem", `too late, the task had ended: not done ${result.late.map((text) => `"${text}"`).join(", ")}`)
    const run = this.view.run
    // What happened and what to do next, as the line in the terminal says it under its head; a view shows the
    // way to tell the developers by itself (`feedback`).
    const hint = feedbackHint(result, "/feedback")
    const text = ending.split("\n").slice(1).filter((line) => line !== hint).join("\n") || undefined
    const feedback = result.status !== "stopped" && this.feedbackUrl(result)
    this.set({
      run: undefined,
      ended: { goal: run?.goal ?? printable(result.goal), phone: run?.phone ?? printable(result.phone), plan: run?.plan || printable(result.plan), status: result.status, text, steps: result.steps.length, seconds: result.seconds, id: result.id, ...(feedback ? { feedback } : {}) },
    })
  }

  /**
   * Feedback about a task, sent straight to the developers (the page's form), with no account. What to say once it
   * went; `url`: a GitHub issue to open instead, when Manina's service did not take it.
   */
  async sendFeedback(run: string | undefined, words: string): Promise<{ said: string; url?: string }> {
    const { sent } = await this.api.post<FeedbackAnswer>("/feedback", { ...(run ? { run } : {}), words, send: true })
    if (sent && sent.via !== "github") return { said: "Sent to the developers. Thank you." }
    return { said: `${sent?.why ?? "Not sent"}: open the GitHub issue, filled in, and submit it there.`, url: this.feedbackUrl(await this.pastRun(run), words) }
  }

  /** A past run, from the history: the one with this id. */
  private async pastRun(id: string | undefined): Promise<RunResult | undefined> {
    const { runs } = await this.api.get<History>("/history")
    return runs.find((r) => r.id === id)
  }

  private dropDraft(): void {
    this.draft = undefined
    this.set({ feedback: undefined })
  }

  private feedbackUrl(run: RunResult | undefined, words?: string): string {
    return feedbackUrl(run, { version: this.options.version, os: this.options.os ?? "unknown OS", actor: this.view.setup?.actor, planner: this.view.setup?.planner, words })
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
        // The page in a browser signs in nowhere and is left by closing it: it has no `login`.
        return this.sayTable(HELP.filter(([, , where]) => !where || this.options.login).map(([what, does]) => [what, does]))
      case "quit":
      case "exit":
        return this.quit()
      case "stop":
        if (!this.view.run) return this.say("problem", "no task is going on")
        if (!this.view.run.id) return this.say("problem", "the task is starting: stop it when its first line is here")
        return this.stop()
      case "phone": {
        if (rest) {
          if (!/^(auto|iphone(:\S+)?|android(:\S+)?|simulator(:\S+)?)$/.test(rest)) return this.say("problem", "/phone android[:SERIAL] | iphone[:NAME] | simulator[:UDID] | auto")
          this.phone = rest === "auto" ? "" : rest
          return this.refresh()
        }
        const found = await this.api.get<DeviceList>("/devices")
        this.phones(found)
        const lines = found.devices.flatMap((d) =>
          d.iphone ? checksText(iphoneLabel(d), iphoneChecks(d.iphone, found.mac)) : [`${d.platform.padEnd(8)} ${d.id.padEnd(20)} ${(d.state ?? "").padEnd(14)} ${d.name ?? ""}`],
        )
        lines.push(...found.problems.map((p) => `(${p})`))
        return this.say("info", lines.join("\n") || (found.mac ? `No phones. /connect connects an iPhone, step by step. ${androidStep(found)}.` : `No phones. ${androidStep(found)}.`))
      }
      case "diagnose": {
        const diagnose = this.options.diagnose
        if (!diagnose) return this.say("problem", "run `manina doctor --ask` in a terminal")
        // It is waited on beside the commands, not in their line: it takes a model's time, several times over.
        this.set({ answering: this.view.answering + 1 })
        const told = (kind: Line["kind"]) => (text: string) => this.say(kind, text)
        // The phone the steps are shown for, when it is one of several: its window to pair is the one opened.
        return void diagnose(rest || undefined, told("note"), this.connectFor)
          .then(told("answer"), (error: Error) => this.say("problem", error.message))
          .finally(() => this.set({ answering: this.view.answering - 1 }))
      }
      case "connect":
        if (args.length > 1) return this.say("problem", "/connect [NAME]   (NAME: an iPhone to add beside the others)")
        if (this.view.run) return this.say("problem", "a task is going on: connect a phone when it has ended")
        return this.connect(rest || undefined)
      case "mode": {
        if (rest && !MODES.includes(rest as Mode)) return this.say("problem", "/mode ask | auto | always")
        if (rest) return this.configure({ mode: rest })
        this.say("info", `mode: ${(await this.api.get<AuthState>("/auth")).config.mode ?? DEFAULT_MODE}`)
        return this.refresh()
      }
      case "model": {
        const [sub, name] = args
        if (sub === "list") {
          // The Manina account is one choice, not a list of models: it comes first when it is signed in.
          const manina = !name && (await this.api.get<AuthState>("/auth")).providers.some((p) => p.id === "manina" && p.connected)
          const { models } = await this.api.get<ModelList>("/models" + (name ? `?provider=${encodeURIComponent(name)}` : ""))
          const rows: [string, string][] = [...(manina ? [["manina", "sees · Manina (your account: it acts and plans)"] as [string, string]] : []), ...models.slice(0, 40).map((m): [string, string] => [m.id, (m.vision ? "sees · " : "") + m.name])]
          if (models.length > 40) rows.push([`… and ${models.length - 40} more`, "/model list PROVIDER"])
          return rows.length ? this.sayTable(rows) : this.say("info", "No models: /login connects a provider")
        }
        if (sub !== undefined && ((sub !== "actor" && sub !== "planner") || !name)) return this.say("problem", "/model actor PROVIDER/MODEL | /model planner PROVIDER/MODEL|none | /model list [PROVIDER]")
        if (sub) return this.configure({ [sub]: name })
        const { config } = await this.api.get<AuthState>("/auth")
        this.say("info", `actor: ${config.actor ?? "default"} · planner: ${config.planner ?? "default"}`)
        return this.refresh()
      }
      case "auth": {
        const connected = (await this.api.get<AuthState>("/auth")).providers.filter((p) => p.connected)
        if (!connected.length) return this.say("info", "Nothing is connected: /login")
        // The Manina account's balance, as `manina auth` says it, when it is signed in and reachable.
        const account = connected.some((p) => p.id === "manina") ? await this.api.get<Account>("/account").catch(() => undefined) : undefined
        return this.sayTable(connected.map((p) => [`● ${p.name}`, p.id === "manina" ? `${account?.email ?? p.detail ?? p.id} · ${credit(account).summary}` : p.id]))
      }
      case "login": {
        // The Manina account asks nothing: it is signed in to from here, in a terminal and in a browser alike.
        // It is waited on beside the commands, not in their line: what is typed meanwhile is still answered.
        if (!args.length || args.join(" ") === "manina") return void this.signIn()
        if (args.join(" ") === "--email") return void this.signIn(true)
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
        const { runs } = await this.api.get<History>("/history?limit=10")
        return this.say("info", runs.map(historyLine).join("\n") || "No tasks yet.")
      }
      case "feedback": {
        // `/feedback send` sends what the last /feedback showed; else an id first, when one run's id starts with it,
        // then what the person says went wrong. Something shaped like an id that names no task is a mistyped id.
        const pending = this.draft
        if (rest === "send" && !pending) return this.say("problem", "nothing to send: /feedback [ID] [WORDS] first")
        const ask = pending && rest === "send" ? pending : undefined
        if (!ask) {
          const { runs } = await this.api.get<History>("/history")
          const [first = "", ...more] = args
          const idLike = /^[0-9a-f-]{4,}$/i.test(first)
          const named = idLike ? runs.filter((r) => r.id.startsWith(first.toLowerCase())) : []
          if (idLike && named.length === 0) return this.say("problem", `no task has an id that starts with "${first}" (/history)`)
          if (named.length > 1) return this.say("problem", `several tasks have an id that starts with "${first}": give more of it`)
          const run = named[0] ?? runs.find((r) => r.id === this.view.ended?.id) ?? runs[0]
          this.draft = { run: run?.id, words: (named[0] ? more : args).join(" ") }
          if (!run && !this.draft.words.trim()) return this.say("problem", "no task yet: say what went wrong, /feedback WORDS")
          const { draft } = await this.api.post<FeedbackAnswer>("/feedback", this.draft)
          this.set({ feedback: true })
          return this.say("info", `This goes to the developers:\n${draftLines(draft)}\nEnter sends it.`)
        }
        this.dropDraft()
        const { sent } = await this.api.post<FeedbackAnswer>("/feedback", { ...ask, send: true })
        if (sent?.via !== "github") return this.say("info", `Sent to the developers: ${sent?.id}. Thank you.` + (sent?.via === "feedback" ? `\n\`manina feedback --delete ${sent.id}\` deletes it.` : ""))
        const run = await this.pastRun(ask.run)
        const url = this.feedbackUrl(run, ask.words)
        const about = run ? `task ${run.id.slice(0, 8)}` : "Manina"
        if (!this.opens(url)) return this.say("info", `${sent.why}: a new GitHub issue about ${about}, filled in: open it, delete anything private, and submit it there.\n${url}`)
        return this.say("info", `${sent.why}: opened in your browser a new GitHub issue about ${about}, filled in. Read it, delete anything private, and submit it there.`)
      }
    }
    this.say("problem", `no command /${name}: /help`)
  }
}

/**
 * Whether a task can run as things are: what the server takes as the actor when none is set is the Manina account
 * (or a Typesafe key), so a key of another provider in the environment (a GEMINI_API_KEY, say) is no reason to skip
 * the sign-in. An actor set by hand is the person's own choice.
 */
function canRun(auth: AuthState): boolean {
  if (auth.config.actor) return true
  return auth.providers.some((p) => (p.id === "manina" || p.id === "typesafe") && p.connected)
}
