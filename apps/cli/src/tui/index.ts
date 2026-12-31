// `manina` with no command, in a terminal: the interface to stay in. Loaded only then, so the one-shot commands
// do not carry it.
//
// It takes the whole window, as pi does: the header and what has happened at the top, scrolled with the wheel or
// PageUp and PageDown, and kept at the foot of the window: the task going on (its plan, the spinner, a question),
// the box to type in between two rules, and under it one line of where things stand: the mode, the phone, the
// models and the keys that work now. On leaving, what happened is printed into the terminal. Everything it knows
// comes from the Session.

import { Container, ProcessTerminal, ScrollView, TuiAltScreen, truncateToWidth, visibleWidth, VStack, type Component } from "@earendil-works/pi-tui"
import { androidStep, clock, noPhoneYet, escapeKey, Session, shortPhone, STOP_TWICE_MS, type Connection, type ConnectStep, type Connecting, type View } from "@manina/client"
import { DEFAULT_MODE, VERSION } from "@manina/core"
import { preferEmail } from "../login-route.ts"
import { auth, Cancelled } from "../auth.ts"
import { openBrowser, Output } from "../output.ts"
import { systemWords } from "../feedback.ts"
import { newerRelease } from "../update.ts"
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
function connectRows(connect: Connecting, width: number, tick: number, pad: string): string[] {
  const rows: string[] = []
  if (connect.note) rows.push(...wrap(connect.note, width, pad, pad, (row) => signal("turn")(row)))
  if (!connect.steps.length) rows.push(`${pad}${signal("act")(SPIN[tick % SPIN.length]!)} ${dim("looking…")}`)
  for (const step of connect.steps) {
    const what = `${step.where}: ${step.what}`
    const text = step.mark === "done" ? dim(what) : step.mark === "now" || step.mark === "fail" ? bold(what) : what
    rows.push(...wrap(text + (step.aside && step.mark !== "done" ? dim(`  (${step.aside})`) : ""), width, `${pad}${stepMark(step, tick)} `, `${pad}  `))
  }
  // A phone that was turned away is let in again with Enter.
  if (connect.steps.some((step) => step.key === "pair" && step.mark === "fail")) rows.push(...wrap(`AssistiveTouch on now? Press ${bold(inverse(" enter "))} to let the phone in again.`, width, `${pad}${signal("turn")("▌")} `, `${pad}  `))
  if (connect.stuck) rows.push(...wrap(`${connect.stuck} ${dim("Still stuck:")} ${bold("/diagnose")}${dim(" has Manina's model look into it.")}`, width, `${pad}${signal("turn")("▌")} `, `${pad}  `))
  return rows
}

/** The steps to connect an iPhone under their heading: shown when it opens with no phone ready, and by /connect. */
export function connectBlock(connect: Connecting, width: number, tick: number): string[] {
  return [`  ${bold("Connect your iPhone")}${dim("   esc hides this · /connect brings it back")}`, ...connectRows(connect, width, tick, "    ")]
}

/**
 * The first steps as one list, from an opening with nobody signed in to the first goal: sign in (Enter), connect a
 * phone (its own steps under it, each ticking by itself), give it a goal. One of the three is the one waited on.
 */
export function guideBlock(view: View, width: number, tick: number): string[] {
  const { signIn, connect, setup, devices } = view
  const ready = Boolean(setup?.phoneReady)
  const at = signIn ? 1 : ready ? 3 : 2
  const spin = signal("act")(SPIN[tick % SPIN.length]!)
  // The step's name in a column of its own and what to do beside it; under it, where there is no room for both.
  const beside = width >= 78
  const under = " ".repeat(beside ? 31 : 9)
  const step = (n: number, name: string, more: string) => {
    const mark = n < at ? signal("good")("✓") : n === at ? spin : dim("·")
    const style = n === at ? bold : n < at ? dim : (text: string) => text
    const head = `    ${mark} ${dim(String(n))}  ${style(beside ? name.padEnd(22) : name)}`
    return !more ? [head.trimEnd()] : beside ? wrap(more, width, head, under) : [head, ...wrap(more, width, under, under)]
  }
  const rows = [`  ${bold("Welcome to Manina")}${dim(`   step ${at} of 3 · ${signIn?.url || signIn?.choosing ? "esc stops waiting" : "esc hides this"}`)}`, ""]

  if (!signIn) rows.push(...step(1, "Sign in", dim([view.guide?.email ?? "signed in", view.guide?.money].filter(Boolean).join(" · "))))
  else if (signIn.choosing) rows.push(...step(1, "Sign in", dim("checking sign-in options…")))
  else if (signIn.url) rows.push(...step(1, "Sign in", dim("waiting for you in the browser: sign in and allow this computer")))
  else rows.push(...step(1, "Sign in", `press ${bold(inverse(" enter "))}${dim("  the sign-in page opens in your browser")}`))
  if (signIn?.url) {
    rows.push(...wrap("Use a browser on the computer running Manina. If the page fails, check your connection and reload. Keep this link private.", width, "         "))
    rows.push(...wrap(dim(signIn.url), width, "         "))
  }
  if (signIn && !signIn.url?.includes("method=email")) rows.push(...wrap(dim("Use email instead: /login --email"), width, "         "))
  if (signIn?.error) rows.push(...wrap(`${signIn.error}: press enter to try again`, width, under, under, (row) => signal("bad")(row)))

  if (at === 2 && connect) rows.push(...step(2, "Connect your iPhone", dim("advances automatically")), ...connectRows(connect, width, tick, "         "))
  else if (at === 2) rows.push(...step(2, "Connect your phone", devices?.mac ? `${bold("/connect")}${dim(` shows the steps for an iPhone. ${androidStep(devices)}`)}` : dim(`${androidStep(devices)}: it is seen by itself`)))
  else rows.push(...step(2, "Connect your phone", dim(at === 3 ? (setup?.phone ?? "ready") : "step by step, each one ticks by itself")))
  if (at === 2) rows.push(...wrap(dim(noPhoneYet(devices)), width, "         ", "         "))

  rows.push(...step(3, "Give it a goal", at === 3 ? `type it below${dim(", in a sentence: “Open Settings and go to Wi-Fi”")}` : dim("in a sentence: “Open Settings and go to Wi-Fi”")))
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
    // The plan is above once it was written while this followed the task; else it is shown here.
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
    if (view.guide && !run) rows.push(...guideBlock(view, width, tick))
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
  const { run, connect, signIn, guide } = view
  const asking = run?.asking
  if (box.hint) return box.hint
  if (box.menu) return "↑↓ move · tab/enter pick · esc close"
  if (asking) return asking.sent ? "answering…" : asking.code ? "4 digits · n no · esc stop" : "y yes · n no · esc stop"
  if (box.typed) return run ? "enter send · esc clear" : "enter run · esc clear"
  if (run) return "type to change it · ? how far · esc stop"
  if (view.feedback) return "enter send it · / commands"
  if (signIn) return signIn.url ? "esc stop waiting · / commands" : "enter sign in · esc hide · / commands"
  if (connect?.steps.some((step) => step.key === "pair" && step.mark === "fail")) return "enter let it in again · esc hide steps"
  return connect || guide ? "esc hide steps · / commands" : "/ commands · ctrl+d quit"
}

/** What typing does now, shown dim in the empty box. */
export function placeholder(view: View): string {
  const asking = view.run?.asking
  if (asking) return asking.sent ? "" : asking.code ? "the code to do it, or n" : "y or n · ? to ask about it"
  if (view.run) return "a message changes the task · ? asks about it"
  if (view.signIn) return view.signIn.url ? "waiting for the sign-in in your browser" : "press enter to sign in"
  if (view.feedback) return "press enter to send it to the developers, or type a goal"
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
    const head = asking ? bold(chip(tone.turn.hex)(" YOUR TURN ")) : bold(inverse(" " + (setup?.mode ?? DEFAULT_MODE).toUpperCase() + " "))
    const phone = run?.phone || setup?.phone || ""
    const keys = keysNow(view, this.box())
    const fits = (left: string) => width - visibleWidth(left) - 1 >= visibleWidth(keys) + 2
    let tries = [" " + head + dim("  " + status)]
    if (setup || run) {
      // Green when the phone is ready, yellow with what it lacks when not, grey when there is none.
      const ready = run ? true : Boolean(setup?.phoneReady)
      const tint = ready ? signal("good") : phone.startsWith("no phone") ? hue(gray.soft) : signal("turn")
      const doing = run ? (asking ? `   held at step ${String(run.steps + 1).padStart(2, "0")} · ${clock(seconds)}` : `   step ${String(run.steps).padStart(2, "0")}`) : ""
      // Models are named only when one was chosen: "default → default" says nothing.
      const chosen = setup?.planner !== "default" || setup?.actor !== "default"
      const models = (short: boolean) => (setup ? (setup.connected ? (!chosen ? "" : `   ${short ? shortModel(setup.planner) : setup.planner} → ${short ? shortModel(setup.actor) : setup.actor}`) : "   not signed in: /login") : "")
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

/** The line under the footer while a newer release is out: what it is and how to get it. Nothing otherwise. */
export class UpdateLine implements Component {
  constructor(private line?: string) {}
  render(width: number): string[] {
    return this.line ? [truncateToWidth(" " + signal("turn")(this.line), width)] : []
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
    const run = this.session.view.run
    if (this.ctrlCAt !== undefined && now - this.ctrlCAt < QUIT_TWICE_MS) return run?.id ? "ctrl+c again leaves; the task goes on · esc twice stops it" : "press ctrl+c again to quit"
    if (this.escAt && run && this.escAt.run === run.id && now - this.escAt.at < STOP_TWICE_MS) return "press esc again to stop the task"
  }
}

/**
 * Open a page in the person's browser, when there is one here: over ssh, or on a Linux with no display, nothing
 * would open, and the address is theirs to open (false).
 */
function openHere(url: string): boolean {
  const { SSH_CONNECTION, SSH_TTY, DISPLAY, WAYLAND_DISPLAY } = process.env
  if (SSH_CONNECTION || SSH_TTY || (process.platform === "linux" && !DISPLAY && !WAYLAND_DISPLAY)) return false
  openBrowser(url)
  return true
}

/** Put text picked with the mouse on a Mac's clipboard; Chinese needs the locale said. */
async function pbcopy(text: string): Promise<boolean> {
  const env = { ...process.env, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" }
  return Bun.spawnSync(["/usr/bin/pbcopy"], { stdin: Buffer.from(text), env }).exitCode === 0
}

/** Run the interface until the person leaves it. Tasks started in it go on in the server. `open`: what opens a page. */
export async function tui(api: Connection, open: (url: string) => boolean | void = openHere): Promise<number> {
  const { askDoctor } = await import("../ask-doctor.ts")
  const session = new Session(api, {
    version: VERSION,
    os: systemWords(),
    preferEmail,
    open,
    diagnose: (problem, note, phone) => askDoctor(async () => api, { problem, note, phone }),
    // A provider's sign-in asks its own questions, in the terminal as the command does.
    // A sign-in cancelled with Esc or Ctrl-C comes back here, as one that ended.
    login: (args) => auth(api, new Output(false), ["login", ...args]).catch((error) => {
      if (!(error instanceof Cancelled)) throw error
    }),
  })
  const view = () => session.view
  // Text picked with the mouse is copied: on a Mac with pbcopy (Terminal.app does not take the terminal's own way).
  const ui = new TuiAltScreen(new ProcessTerminal(), undefined, undefined, process.platform === "darwin" ? { copySelection: pbcopy } : {})
  const header = new Header(VERSION)
  const transcript = new Container()
  transcript.addChild(header)
  const live = new Live(view)
  const prompt = new Prompt(ui, promptTheme(), { paddingX: 1, autocompleteMaxVisible: 5 })
  const list = commands(api)
  prompt.setAutocompleteProvider(new Slash(list))
  prompt.opens = new Set(list.filter((command) => command.complete).map((command) => command.name))
  const keys = new Keys(prompt, session)
  const footer = new Footer(view, () => ({ typed: Boolean(prompt.getText()), menu: prompt.isShowingAutocomplete(), hint: keys.hint() }))
  const newer = new UpdateLine(newerRelease()?.line)
  for (const part of [transcript, live, prompt, footer, newer]) ui.addChild(part)
  // What has happened fills the window above and follows its end; the rest stands at the foot, as in pi.
  const bottom = new VStack([
    { component: live, shrink: 1, minSize: 0 },
    { component: prompt, shrink: 1, minSize: 3 },
    { component: footer, shrink: 1, minSize: 0 },
    { component: newer, shrink: 1, minSize: 0 },
  ])
  ui.setLayoutRoot(
    new VStack([
      { component: new ScrollView(transcript, { follow: "end", primary: true, overscroll: "chain", scrollbar: "auto" }), basis: 0, grow: 1, shrink: 1, minSize: 1 },
      { component: bottom, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
    ]),
  )
  ui.setFocus(prompt)

  // The lines of what has happened are added as they come; the greeting is the header's to say.
  let printed = 0
  const update = () => {
    const { lines, run, setup } = session.view
    for (; printed < lines.length; printed++) {
      const line = lines[printed]!
      if (line.opening) continue
      const before = lines.slice(0, printed).findLast((earlier) => !earlier.opening)
      transcript.addChild(new Said(line, gapBefore(line, before)))
    }
    // The header says what the server said first, and then stays as it is, as it would in a scrollback.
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
    ui.stop({ preserveScreen: true })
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
    } else if (session.view.run || session.view.answering > 0 || session.view.connect || session.view.guide) ui.requestRender()
  }, 120)

  const left = new Promise<void>((resolve) => session.subscribe(() => session.view.quit && resolve()))
  ui.start()
  update()
  void session.open()
  await left
  clearInterval(timer)
  await ui.terminal.drainInput?.(200)
  // What has happened is printed into the terminal at its whole length: in the window's layout it has only the rows
  // left over above the box, and none at all once the window is gone.
  ui.setLayoutRoot(transcript)
  ui.stop()
  // Leaving does not stop the task: it goes on on the phone.
  if (session.view.run?.id) process.stdout.write(`${signal("turn")("the task goes on:")} ${bold("manina stop")} stops it\n`)
  return 0
}
