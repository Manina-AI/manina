// `manina` with no command, in a terminal: the interface to stay in. Loaded only then, so the one-shot commands
// do not carry it.
//
// It draws into the terminal's own screen: the header and what has happened go up into the scrollback, where the
// terminal scrolls them, and only the bottom is drawn again: the task going on (its plan, the spinner, a question),
// the box to type in between two rules, and under it one line of where things stand: the mode, the phone, the
// models and the keys that work now. Everything it knows comes from the Session.

import { Container, ProcessTerminal, TuiMainScreen, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui"
import { clock, escapeKey, Session, shortPhone, STOP_TWICE_MS, type Connection, type ConnectStep, type Connecting, type SigningIn, type View } from "@manina/client"
import { VERSION } from "@manina/core"
import { auth } from "../auth.ts"
import { openBrowser, Output } from "../output.ts"
import { systemWords } from "../feedback.ts"
import { bold, chip, dim, gray, hue, inverse, rule, signal, tone } from "../theme.ts"
import { commands, Prompt, promptTheme, Slash } from "./editor.ts"
import { gapBefore, planBlock, Said, wrap } from "./lines.ts"
import { BLINK, Header, hello } from "./splash.ts"

const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
const DOING = { starting: "starting", planning: "planning", acting: "acting", asking: "your turn" }
const HELLO_MS = 6000
/** A second Ctrl+C within this leaves. */
const QUIT_TWICE_MS = 1500

/** How a step to connect an iPhone is marked: done, waited on (the spinner), to come, to see to, failed. */
function stepMark(step: ConnectStep, tick: number): string {
  if (step.mark === "done") return signal("good")("✓")
  if (step.mark === "now") return signal("act")(SPIN[tick % SPIN.length]!)
  if (step.mark === "warn") return signal("turn")("!")
  if (step.mark === "fail") return signal("bad")("✕")
  return dim("·")
}

/** The steps to connect an iPhone, one line each, and under them what most often holds up the one waited on. */
export function connectBlock(connect: Connecting, width: number, tick: number): string[] {
  const rows = [`  ${bold("Connect your iPhone")}${dim("   esc hides this · /connect brings it back")}`]
  if (connect.note) rows.push(...wrap(connect.note, width, "  ", "  ", (row) => signal("turn")(row)))
  if (!connect.steps.length) rows.push(`    ${signal("act")(SPIN[tick % SPIN.length]!)} ${dim("looking…")}`)
  for (const step of connect.steps) {
    const what = `${step.where}: ${step.what}`
    const text = step.mark === "done" ? dim(what) : step.mark === "now" || step.mark === "fail" ? bold(what) : what
    rows.push(...wrap(text + (step.aside && step.mark !== "done" ? dim(`  (${step.aside})`) : ""), width, `    ${stepMark(step, tick)} `, "      "))
  }
  if (connect.stuck) rows.push(...wrap(connect.stuck, width, `    ${signal("turn")("▌")} `, "      "))
  return rows
}

/**
 * The first steps, while nobody is signed in: to sign in (Enter), then to connect a phone, then a goal. The first
 * is the one waited on; the page's address is said under it, for a browser that did not open.
 */
export function signInBlock(signIn: SigningIn, width: number, tick: number): string[] {
  const waiting = Boolean(signIn.url)
  const rows = [`  ${bold("Welcome to Manina")}${dim(waiting ? "   esc stops waiting" : "   three steps to your first task · esc hides this")}`, ""]
  // The step's name in a column of its own and what to do beside it; under it, where there is no room for both.
  const beside = width >= 76
  const under = " ".repeat(beside ? 29 : 9)
  const step = (mark: string, n: number, name: string, more: string, style = (text: string) => text) => {
    const head = `    ${mark} ${dim(String(n))}  ${style(beside ? name.padEnd(20) : name)}`
    return beside ? wrap(more, width, head, under) : [head, ...wrap(more, width, under, under)]
  }
  const spin = signal("act")(SPIN[tick % SPIN.length]!)
  if (waiting) rows.push(...step(spin, 1, "Sign in", dim("waiting for you in the browser: sign in and allow this computer"), bold))
  else rows.push(...step(spin, 1, "Sign in", `press ${bold(inverse(" enter "))}${dim("  the sign-in page opens in your browser")}`, bold))
  if (signIn.url) rows.push(...wrap(signIn.opened ? dim(signIn.url) : `${signal("turn")("It did not open by itself. Open:")} ${signIn.url}`, width, "         ", "         "))
  if (signIn.error) rows.push(...wrap(`${signIn.error}: press enter to try again`, width, under, under, (row) => signal("bad")(row)))
  rows.push(...step(dim("·"), 2, "Connect your phone", dim("step by step, each one ticks by itself")))
  rows.push(...step(dim("·"), 3, "Give it a goal", dim("in a sentence: “Open Settings and go to Wi-Fi”")))
  return rows
}

/** What is going on, between what has happened and the box to type in: drawn again as it changes. */
class Live implements Component {
  /** When /hi was typed, and the frame of the blink. */
  hello?: { since: number; frame: number }
  constructor(private view: () => View) {}
  render(width: number): string[] {
    const view = this.view()
    const run = view.run
    const asking = run?.asking
    const rows: string[] = []
    const tick = Math.floor(performance.now() / 120)
    if (this.hello) rows.push(...hello(BLINK[this.hello.frame]!.frame, width), "")
    // The plan is in the scrollback once it was written while this followed the task; else it is shown here.
    if (run?.plan && view.lines.findLast((line) => line.kind === "plan" || line.kind === "goal")?.kind !== "plan") rows.push(...planBlock(run.plan, width), "")
    if (run && !asking) {
      const seconds = (performance.now() - run.since) / 1000
      rows.push(`  ${signal("act")(`${SPIN[tick % SPIN.length]} ${bold(DOING[run.phase])}`)}${dim(`  step ${String(run.steps).padStart(2, "0")} · ${clock(seconds)}`)}`)
    }
    if (asking) {
      const mark = signal("turn")("▌")
      rows.push(`  ${mark} ${bold(chip(tone.turn.hex)(asking.code ? " CONFIRM " : " ASK "))}${dim(asking.code ? "  it cannot be undone" : "  not sure")}`)
      // Said again under what came after it (an answer to `?`): all of it, wrapped.
      if (view.lines.at(-1)?.kind !== "ask") rows.push(...wrap(asking.question, width, "  ", "  ", bold))
      if (asking.sent) rows.push(`  ${mark} ${dim("answering…")}`)
      else if (asking.code) rows.push(`  ${mark} Type  ${bold(inverse(" " + asking.code.split("").join(" ") + " "))}  to do it, or ${bold("n")} to refuse.`)
      else rows.push(`  ${mark} ${bold("y")} yes    ${bold("n")} no`)
    }
    // Sent, and not taken yet: the task takes them before its next step.
    for (const text of run?.queued ?? []) rows.push(...wrap(text + dim("  · waiting for the next step"), width, `  ${dim("›")} `))
    if (view.answering > 0) rows.push(dim(`  ${SPIN[tick % SPIN.length]} a model is answering…`))
    if (view.signIn && !run) rows.push(...signInBlock(view.signIn, width, tick))
    else if (view.connect && !run) rows.push(...connectBlock(view.connect, width, tick))
    // A blank row between what has happened and this, and between this and the box.
    return ["", ...rows.map((row) => truncateToWidth(row, width)), ...(rows.length ? [""] : [])]
  }
  invalidate() {}
}

/** What the box holds and which key waits for a second press, for the line under it. */
export interface BoxState {
  typed: boolean
  menu: boolean
  hint?: string
}

/** A model as "provider/model", where room is short: without its provider. */
const shortModel = (id: string) => id.slice(id.indexOf("/") + 1)

/** The keys that work now, said on the right of the line under the box. */
export function keysNow(view: View, box: BoxState): string {
  const { run, connect, signIn } = view
  const asking = run?.asking
  if (box.hint) return box.hint
  if (box.menu) return "↑↓ move · tab/enter pick · esc close"
  if (asking) return asking.sent ? "answering…" : asking.code ? "4 digits · n no · esc stop" : "y yes · n no · esc stop"
  if (box.typed) return run ? "enter send · esc clear" : "enter run · esc clear"
  if (run) return "type to change it · ? how far · esc stop"
  if (signIn) return signIn.url ? "esc stop waiting · / commands" : "enter sign in · esc hide · / commands"
  return connect ? "esc hide steps · / commands" : "/ commands · ctrl+d quit"
}

/** What typing does now, shown dim in the empty box. */
export function placeholder(view: View): string {
  const asking = view.run?.asking
  if (asking) return asking.sent ? "" : asking.code ? "the code to do it, or n" : "y or n · ? to ask about it"
  if (view.run) return "a message changes the task · ? asks about it"
  if (view.signIn) return view.signIn.url ? "waiting for the sign-in in your browser" : "press enter to sign in"
  return "a goal for the phone · / for commands"
}

/**
 * The one line under the box: the mode, the phone, the models, and on the right the keys that work now. The keys
 * come first: where the line is short of room, the phone is called by a shorter name, then the models are named
 * without their provider, then left out.
 */
export class Footer implements Component {
  constructor(
    private view: () => View,
    private box: () => BoxState,
  ) {}
  render(width: number): string[] {
    const view = this.view()
    const { run, setup, status } = view
    const asking = run?.asking
    const seconds = run ? (performance.now() - run.since) / 1000 : 0
    const head = asking ? bold(chip(tone.turn.hex)(" YOUR TURN ")) : bold(inverse(" " + (setup?.mode ?? "ask").toUpperCase() + " "))
    const phone = run?.phone || setup?.phone || ""
    const keys = keysNow(view, this.box())
    const fits = (left: string) => width - visibleWidth(left) - 1 >= visibleWidth(keys) + 2
    let tries = [" " + head + dim("  " + status)]
    if (setup || run) {
      // Green when the phone is ready, yellow with what it lacks when not, grey when there is none.
      const ready = run ? true : Boolean(setup?.phoneReady)
      const tint = ready ? signal("good") : phone.startsWith("no phone") ? hue(gray.soft) : signal("turn")
      const doing = run ? (asking ? `   held at step ${String(run.steps + 1).padStart(2, "0")} · ${clock(seconds)}` : `   step ${String(run.steps).padStart(2, "0")}`) : ""
      const models = (short: boolean) => (setup ? (setup.connected ? `   ${short ? shortModel(setup.planner) : setup.planner} → ${short ? shortModel(setup.actor) : setup.actor}` : "   not signed in: /login") : "")
      const line = (name: string, more: string) => ` ${head}  ${tint("●")} ${run ? dim(name) : tint(name)}${dim(`${doing}${more}`)}`
      tries = [line(phone, models(false)), line(shortPhone(phone), models(false)), line(shortPhone(phone), models(true)), line(shortPhone(phone), "")]
    }
    const left = tries.find(fits)
    if (left) return [left + " ".repeat(width - visibleWidth(left) - 1 - visibleWidth(keys)) + dim(keys) + " "]
    // Still too long: what stands on the left is cut, and the keys stay.
    const cut = truncateToWidth(tries.at(-1)!, Math.max(0, width - visibleWidth(keys) - 3))
    return [truncateToWidth(cut + " ".repeat(Math.max(1, width - visibleWidth(cut) - 1 - visibleWidth(keys))) + dim(keys), width)]
  }
  invalidate() {}
}

/**
 * Esc and Ctrl+C. Esc clears what is typed; with nothing typed while a task runs, a first Esc only asks and a second
 * soon after stops the task (one followed here may have been started elsewhere). Ctrl+C clears what is typed; on an
 * empty box a first one says how to leave and a second soon after leaves.
 */
export class Keys {
  private escAt?: { at: number; run: string }
  private ctrlCAt?: number
  constructor(
    private box: { getText(): string; setText(text: string): void },
    private session: { view: View; stop(): Promise<void>; quit(): Promise<void>; hideConnect(): void },
    private now = () => performance.now(),
  ) {}
  escape(): void {
    const run = this.session.view.run
    const armed = this.escAt && this.escAt.run === run?.id ? this.escAt.at : undefined
    const what = escapeKey({ typed: Boolean(this.box.getText()), running: Boolean(run?.id), armedAt: armed, now: this.now() })
    this.escAt = undefined
    if (what === "clear") this.box.setText("")
    else if (what === "arm") this.escAt = { at: this.now(), run: run!.id }
    else if (what === "stop") void this.session.stop()
    else this.session.hideConnect()
  }
  ctrlC(): void {
    if (this.box.getText()) return this.box.setText("")
    if (this.ctrlCAt !== undefined && this.now() - this.ctrlCAt < QUIT_TWICE_MS) return void this.session.quit()
    this.ctrlCAt = this.now()
  }
  /** What the line under the box says while a key waits for its second press. */
  hint(): string | undefined {
    const now = this.now()
    if (this.ctrlCAt !== undefined && now - this.ctrlCAt < QUIT_TWICE_MS) return "press ctrl+c again to quit"
    const run = this.session.view.run
    if (this.escAt && run && this.escAt.run === run.id && now - this.escAt.at < STOP_TWICE_MS) return "press esc again to stop the task"
  }
}

/** Run the interface until the person leaves it. Tasks started in it go on in the server. `open`: what opens a page. */
export async function tui(api: Connection, open: (url: string) => boolean | void = openBrowser): Promise<number> {
  const session = new Session(api, {
    version: VERSION,
    os: systemWords(),
    open,
    // A provider's sign-in asks its own questions, in the terminal as the command does.
    login: (args) => auth(api, new Output(false), ["login", ...args]),
  })
  const view = () => session.view
  const ui = new TuiMainScreen(new ProcessTerminal())
  const header = new Header(VERSION)
  const transcript = new Container()
  transcript.addChild(header)
  const live = new Live(view)
  const prompt = new Prompt(ui, promptTheme(), { paddingX: 1, autocompleteMaxVisible: 5 })
  const list = commands(api)
  prompt.setAutocompleteProvider(new Slash(list))
  prompt.opens = new Set(list.filter((command) => command.complete).map((command) => command.name))
  const keys = new Keys(prompt, session)
  ui.addChild(transcript)
  ui.addChild(live)
  ui.addChild(prompt)
  ui.addChild(new Footer(view, () => ({ typed: Boolean(prompt.getText()), menu: prompt.isShowingAutocomplete(), hint: keys.hint() })))
  ui.setFocus(prompt)

  // The lines of what has happened go into the scrollback as they come; the greeting is the header's to say.
  let printed = 0
  const update = () => {
    const { lines, run, setup } = session.view
    for (; printed < lines.length; printed++) {
      const line = lines[printed]!
      if (line.opening) continue
      const before = lines.slice(0, printed).findLast((earlier) => !earlier.opening)
      transcript.addChild(new Said(line, gapBefore(line, before)))
    }
    // The header says what the server said first, and then stays as it is: it is in the scrollback.
    if (setup && !header.setup) header.setup = setup
    // The rules take the colour of what is going on: Manina acting, or the person's turn.
    const asking = run?.asking
    prompt.borderColor = asking ? signal("turn") : run ? signal("act") : rule
    prompt.label = asking && !asking.sent ? signal("turn")(asking.code ? "code" : "y/n") : ""
    prompt.placeholder = placeholder(session.view)
    ui.requestRender()
  }
  session.subscribe(update)

  /** When the first character of what is in the box was typed: an answer must be younger than its question. */
  let since: number | undefined
  /** The same, for what was just entered: the box is emptied before what it held is handed over. */
  let entered: number | undefined
  prompt.onChange = (text) => {
    if (text) since ??= performance.now()
    else [entered, since] = [since, undefined]
  }
  prompt.onSubmit = (text) => {
    // /hi is not a command: the character comes to say hello for a moment, and nothing is sent.
    if (text.trim() === "/hi") {
      live.hello = { since: performance.now(), frame: 0 }
      return ui.requestRender()
    }
    // A line that signs in may carry a key: it is not kept to be called back.
    if (text.trim() && !/^\s*\/login\b/.test(text)) prompt.addToHistory(text)
    void session.submit(text, entered)
  }
  // The line under the box says when a key waits for its second press, and stops saying it when it no longer does.
  const pressed = (key: () => void) => () => {
    key()
    ui.requestRender()
    setTimeout(() => ui.requestRender(), Math.max(QUIT_TWICE_MS, STOP_TWICE_MS) + 50).unref?.()
  }
  prompt.onCtrlC = pressed(() => keys.ctrlC())
  prompt.onEscape = pressed(() => keys.escape())
  prompt.onCtrlD = () => void session.quit()

  // The sign-in prompts by itself: it gets the terminal, and the interface is drawn again after it.
  session.suspend = async (work) => {
    ui.stop()
    try {
      await work()
    } finally {
      ui.start()
      ui.requestRender(true)
    }
  }

  // The spinner and the clock move only while a task goes on, an answer is awaited or the steps to connect a
  // phone are shown; the character blinks.
  let blink = 0
  const timer = setInterval(() => {
    const now = performance.now()
    if (live.hello) {
      if (now - live.hello.since > HELLO_MS) live.hello = undefined
      else if ((blink += 120) >= BLINK[live.hello.frame]!.ms) [blink, live.hello.frame] = [0, (live.hello.frame + 1) % BLINK.length]
      ui.requestRender()
    } else if (session.view.run || session.view.answering > 0 || session.view.connect || session.view.signIn) ui.requestRender()
  }, 120)

  const left = new Promise<void>((resolve) => session.subscribe(() => session.view.quit && resolve()))
  ui.start()
  update()
  void session.open()
  await left
  clearInterval(timer)
  await ui.terminal.drainInput?.(200)
  ui.stop()
  return 0
}
