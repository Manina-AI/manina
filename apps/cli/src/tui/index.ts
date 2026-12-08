// `manina` with no command, in a terminal: the interface to stay in. Loaded only then, so the one-shot commands
// do not carry it.
//
// It draws into the terminal's own screen: the header and what has happened go up into the scrollback, where the
// terminal scrolls them, and only the bottom is drawn again: the task going on (its plan, the spinner, a question),
// the box to type in between two rules, and under it one line of where things stand: the mode, the phone, the
// models and the keys that work now. Everything it knows comes from the Session.

import { Container, ProcessTerminal, TuiMainScreen, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui"
import { clock, Session, type Connection, type ConnectStep, type Connecting, type View } from "@manina/client"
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
const TWICE_MS = 500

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
      if (view.lines.at(-1)?.kind !== "ask") rows.push(`  ${bold(asking.question)}`)
      if (asking.sent) rows.push(`  ${mark} ${dim("answering…")}`)
      else if (asking.code) rows.push(`  ${mark} Type  ${bold(inverse(" " + asking.code.split("").join(" ") + " "))}  to do it.`)
      else rows.push(`  ${mark} ${bold("y")} yes    ${bold("n")} no`)
    }
    if (view.answering > 0) rows.push(dim(`  ${SPIN[tick % SPIN.length]} a model is answering…`))
    if (view.connect && !run) rows.push(...connectBlock(view.connect, width, tick))
    // A blank row between what has happened and this, and between this and the box.
    return ["", ...rows.map((row) => truncateToWidth(row, width)), ...(rows.length ? [""] : [])]
  }
  invalidate() {}
}

/** The one line under the box: the mode, the phone, the models, and on the right the keys that work now. */
class Footer implements Component {
  constructor(private view: () => View) {}
  render(width: number): string[] {
    const { run, setup, status, connect } = this.view()
    const asking = run?.asking
    const seconds = run ? (performance.now() - run.since) / 1000 : 0
    const head = asking ? bold(chip(tone.turn.hex)(" YOUR TURN ")) : bold(inverse(" " + (setup?.mode ?? "ask").toUpperCase() + " "))
    const phone = run?.phone || setup?.phone || ""
    let where = dim("  " + status)
    if (setup || run) {
      // Green when the phone is ready, yellow with what it lacks when not, grey when there is none.
      const ready = run ? true : Boolean(setup?.phoneReady)
      const tint = ready ? signal("good") : phone.startsWith("no phone") ? hue(gray.soft) : signal("turn")
      const doing = run ? (asking ? `   held at step ${String(run.steps + 1).padStart(2, "0")} · ${clock(seconds)}` : `   step ${String(run.steps).padStart(2, "0")}`) : ""
      const models = setup ? (setup.connected ? `   ${setup.planner} → ${setup.actor}` : "   nothing is connected: /login") : ""
      where = `  ${tint("●")} ${run ? dim(phone) : tint(phone)}${dim(`${doing}${models}`)}`
    }
    const keys = asking ? (asking.sent ? "answering…" : asking.code ? "4 digits · n no · esc stop" : "y yes · n no · esc stop") : run ? "type to change it · ? how far · esc stop" : connect ? "esc hide steps · / commands" : "/ commands · ctrl+d quit"
    const left = " " + head + where
    // The keys go on the right when there is room for them beside the rest, and are left out when there is not.
    const room = width - visibleWidth(left) - 1
    if (room >= keys.length + 2) return [left + " ".repeat(room - keys.length) + dim(keys) + " "]
    return [truncateToWidth(left, width)]
  }
  invalidate() {}
}

/** Run the interface until the person leaves it. Tasks started in it go on in the server. */
export async function tui(api: Connection): Promise<number> {
  const session = new Session(api, {
    version: VERSION,
    os: systemWords(),
    open: openBrowser,
    // The sign-in asks its own questions, in the terminal as the command does.
    login: (args) => auth(api, new Output(false), ["login", ...args]),
  })
  const view = () => session.view
  const ui = new TuiMainScreen(new ProcessTerminal())
  const header = new Header(VERSION)
  const transcript = new Container()
  transcript.addChild(header)
  const live = new Live(view)
  const prompt = new Prompt(ui, promptTheme(), { paddingX: 1, autocompleteMaxVisible: 5 })
  prompt.setAutocompleteProvider(new Slash(commands(api)))
  ui.addChild(transcript)
  ui.addChild(live)
  ui.addChild(prompt)
  ui.addChild(new Footer(view))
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
  let ctrlC = 0
  prompt.onCtrlC = () => {
    const now = Date.now()
    if (now - ctrlC < TWICE_MS) return void session.quit()
    ctrlC = now
    prompt.setText("")
    ui.requestRender()
  }
  prompt.onCtrlD = () => void session.quit()
  prompt.onEscape = () => {
    if (session.view.run) void session.stop()
    else session.hideConnect()
  }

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
    } else if (session.view.run || session.view.answering > 0 || session.view.connect) ui.requestRender()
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
