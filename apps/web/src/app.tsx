// The page, set out like the face of an instrument. Left: what can be picked (phones, saved intents, the last
// tasks). Centre: the task, in the order the terminal interface tells it (goal, plan, one line per action, how it
// ended), and along the bottom the one place to act: goal, message, answer, code, stop. Right: the phone's screen.
// Everything about a task comes from the same Session the terminal interface draws.
//
// Colour is a signal and nothing else: orange while Manina acts, yellow when it is the person's turn, green for
// ready and done, red for stop and for what broke.

import { androidStep, clock, escapeKey, FEEDBACK_ASK, FEEDBACK_ASK_DONE, iphoneChecks, OUTCOME_WORD, planRows, Session, specOf, STOP_TWICE_MS, stepParts, type Checks, type ConnectStep, type Connecting, type Line, type SigningIn } from "@manina/client"
import { completeSchedule, MODES, type DeviceInfo, type History, type Intent, type IntentList, type MacState, type RunStatus } from "@manina/contracts"
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react"
import type { Api } from "./api.ts"

const DOING = { starting: "Starting", planning: "Planning", acting: "Acting", asking: "Your turn" }
/** How a task ended, in the words the terminal says it with. */
const endedWord = (status: RunStatus) => OUTCOME_WORD[status].replace(/^./, (c) => c.toUpperCase())
/** What each mode does without asking: in the few words there is room for under the input, and in full. */
const MODE_SAYS: Record<(typeof MODES)[number], [short: string, full: string]> = {
  ask: ["asks if unsure or about to send, pay, publish or delete", "Asks before a step it is unsure of, and before one that sends, pays, publishes or deletes."],
  auto: ["can send without asking; asks before paying", "Proceeds when unsure. Always asks before a step that spends money. Asks before sending, publishing or deleting unless the original goal says that verb (send, post, delete) and nothing in it says not to or reads, views or looks for something (view, read, check, open, find, search). After the task receives a message, asks before each such step."],
  always: ["never asks", "Never asks: not before a step it is unsure of, and not before one that sends, pays, publishes or deletes."],
}

/** A phone as it is called in the window: an iPhone by that word (the server knows it by a model number like iPhone16,2). */
export function phoneLabel(name?: string, platform?: DeviceInfo["platform"]): string {
  if (platform === "iphone") return "iPhone"
  if (!platform && /^iPhone \(.+\)$/.test(name ?? "")) return "iPhone"
  return name || platform || ""
}

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]

/** Each box keeps the age of its own first character until it is emptied. */
interface Draft {
  text: string
  since?: number
}
const empty: Draft = { text: "" }
export function editDraft(previous: Draft, text: string, now: number): Draft {
  return text ? { text, since: previous.since ?? now } : empty
}

/** When a saved intent runs, in a few letters. */
export function scheduleLabel(intent: Pick<Intent, "schedule" | "enabled">): string {
  const s = intent.schedule
  if (!s) return "—"
  if (!completeSchedule(s)) return "Incomplete schedule"
  if (!intent.enabled) return "off"
  if (s.kind === "interval") return `every ${s.minutes} min`
  if (s.kind === "weekly") return `${(s.days ?? []).map((day) => DAYS[day]).join(" ")} ${s.time ?? ""}`.trim()
  return `daily ${s.time ?? ""}`.trim()
}

/** A model as "provider/model" is named in the little room there is: without its provider. */
const model = (id?: string) => (id ? id.slice(id.indexOf("/") + 1) : "—")

/** When a task was run, as short as it can be told: the time today, else the day of the week, else the date. */
export function whenLabel(at: string, now = new Date()): string {
  const then = new Date(at)
  if (Number.isNaN(then.getTime())) return ""
  const days = (Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) - Date.UTC(then.getFullYear(), then.getMonth(), then.getDate())) / 86_400_000
  if (days <= 0) return `${String(then.getHours()).padStart(2, "0")}:${String(then.getMinutes()).padStart(2, "0")}`
  if (days < 7) return DAYS[then.getDay()]!.replace(/^./, (c) => c.toUpperCase())
  return then.toLocaleDateString("en-GB", { day: "numeric", month: "short" })
}

/** The intents and the last tasks, read again whenever a task starts or ends. (The phones are the session's, live.) */
function useLists(api: Api, when: unknown) {
  const [lists, setLists] = useState<{ intents?: IntentList; history?: History }>({})
  useEffect(() => {
    let current = true
    const quiet = <T,>(asked: Promise<T>) => asked.catch(() => undefined)
    void Promise.all([quiet(api.get<IntentList>("/intents")), quiet(api.get<History>("/history?limit=8"))]).then(([intents, history]) => current && setLists({ intents, history }))
    return () => {
      current = false
    }
  }, [api, when])
  return lists
}

/**
 * The iPhone's screen: read again and again while a task goes on there, and once when things change (so the
 * last picture stays). Asked for when the server lists an iPhone that is mirroring; the list can be old, and
 * the server then answers that there is no picture, without starting anything.
 */
function useFrame(read: () => Promise<string | undefined>, there: boolean, live: boolean, when: unknown) {
  const [picture, setPicture] = useState<string | undefined>(undefined)
  useEffect(() => {
    if (!there) return setPicture(undefined)
    let current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = async () => {
      const visible = !document.hidden && window.matchMedia("(min-width: 1041px)").matches
      const seen = visible ? await read().catch(() => undefined) : undefined
      if (!current) return
      if (visible) setPicture(seen)
      if (live) timer = setTimeout(look, 700)
    }
    void look()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [read, there, live, when])
  return picture
}

/** One line of what has happened in the task, as a row of the log. */
function Row({ line }: { line: Line }) {
  if (line.kind === "step" && line.step) {
    const s = stepParts(line.step)
    return (
      <div className="s">
        <span className="n">{s.n}</span>
        <span className="v" title={s.text}>{s.text}</span>
        <span className="t">{s.aside}</span>
        <span className="tm">{s.time}</span>
      </div>
    )
  }
  if (line.kind === "plan") {
    // The plan itself is set out above: here only that it was written again, and why.
    const why = line.text.split("\n")[0]!.replace(/:$/, "")
    return why === "plan" ? null : (
      <div className="w">
        <i className="act">PLAN</i>
        <span className="dim">{why}</span>
      </div>
    )
  }
  const mark = { you: "›", answer: "=", ask: "▌", problem: "✕", done: "", info: "", note: "", goal: "", plan: "", step: "" }[line.kind]
  return (
    <div className={"w " + line.kind}>
      <i>{mark}</i>
      {/* What to type is said in the strip below, while it waits: here the question stays as it was asked. */}
      <pre>{line.question ?? line.text}</pre>
    </div>
  )
}

const STEP_MARK: Record<ConnectStep["mark"], string> = { done: "✓", now: "", todo: "·", warn: "!", fail: "✕" }

/** An iPhone's three checks under its row, and the one thing to do next. */
export function IphoneChecks({ checks }: { checks: Checks }) {
  const item = (ok: boolean, name: string) => (
    <span className={ok ? "ok" : "no"}>
      <b>{ok ? "✓" : "✗"}</b> {name}
    </span>
  )
  return (
    <div className="checks">
      <div>
        {item(checks.bluetooth, "Bluetooth")}
        {item(checks.keyboard, "Keyboard & pointer")}
        {item(checks.mirroring, "Mirroring")}
      </div>
      {checks.next && <p>Next: {checks.next}</p>}
    </div>
  )
}

/** The steps to connect an iPhone, the same as the terminal interface shows: each ticks when it is seen done. */
export function ConnectPanel({ connect, onHide }: { connect: Connecting; onHide: () => void }) {
  return (
    <div className="block connect" role="status" aria-live="polite">
      <div className="bh">
        <span className="l ink">Connect your iPhone</span>
        <button className="btn" onClick={onHide}>
          Not now
        </button>
      </div>
      {connect.note && <p className="note">{connect.note}</p>}
      {connect.steps.length === 0 && <div className="none">Looking…</div>}
      {connect.steps.map((step) => (
        <div className={"cs " + step.mark} key={step.key}>
          <span className="m">{step.mark === "now" ? <i className="lamp act" /> : STEP_MARK[step.mark]}</span>
          <span>
            <b>{step.where}:</b> {step.what}
            {step.aside && step.mark !== "done" && <span className="dim"> ({step.aside})</span>}
          </span>
        </div>
      ))}
      {connect.stuck && <p className="stuck">{connect.stuck}</p>}
    </div>
  )
}

/** The first steps while nobody is signed in, as the terminal interface shows them: to sign in, a phone, a goal. */
export function SignInPanel({ signIn, onSignIn, onHide }: { signIn: SigningIn; onSignIn: () => void; onHide: () => void }) {
  const waiting = Boolean(signIn.url)
  return (
    <div className="block connect" role="status" aria-live="polite">
      <div className="bh">
        <span className="l ink">Welcome to Manina</span>
        <button className="btn" onClick={onHide}>
          {waiting ? "Stop waiting" : "Not now"}
        </button>
      </div>
      <div className="cs now">
        <span className="m"><i className="lamp act" /></span>
        <span>
          <b>Sign in:</b>{" "}
          {waiting ? (
            <>
              waiting for you to sign in and allow this computer.{" "}
              <a className={signIn.opened ? undefined : "btn solid"} href={signIn.url} target="_blank" rel="noreferrer">
                {signIn.opened ? "Open the sign-in page again" : "Open the sign-in page"}
              </a>
            </>
          ) : (
            <button className="btn solid" onClick={onSignIn}>
              Sign in to Manina
            </button>
          )}
        </span>
      </div>
      <div className="cs todo">
        <span className="m">·</span>
        <span>
          <b>Connect your phone:</b> step by step, each one ticks by itself
        </span>
      </div>
      <div className="cs todo">
        <span className="m">·</span>
        <span>
          <b>Give it a goal:</b> in a sentence, such as “Open Settings and go to Wi-Fi”
        </span>
      </div>
      {signIn.error && <p className="stuck">{signIn.error}. Try again.</p>}
    </div>
  )
}

/** A text with its web addresses as links, such as the page to top up on when the credit ran out. */
const linked = (text: string) =>
  text.split(/(https?:\/\/\S*[^\s.,;:!?)])/).map((part, n) =>
    n % 2 ? (
      <a key={n} href={part} target="_blank" rel="noreferrer">
        {part}
      </a>
    ) : (
      part
    ),
  )

/** The checks of an iPhone listed, for the rail. */
const checksOf = (device: DeviceInfo, mac?: MacState) => (device.iphone ? iphoneChecks(device.iphone, mac) : undefined)

/**
 * What the page says when it has no server to talk to: opened without its address, or the server it had is gone.
 * While it is finding the server (`connecting`), it says only that: nothing is there to act on yet.
 */
export function Closed({ connecting = false }: { connecting?: boolean }) {
  return (
    <div className="app">
      <header className="tb">
        <span className="wm">manina</span>
        <span className="tb-r" role="status">
          <i className="lamp off" />
          <span className="l ink">{connecting ? "Connecting" : "Not connected"}</span>
        </span>
      </header>
      {!connecting && (
        <div className="closed">
          <p>
            <b>This page is not connected to Manina on this computer.</b>
            Run <code className="mono">manina web</code> in a terminal: it starts Manina when it is not running and opens this page with its key. The key is new
            each time Manina starts.
          </p>
        </div>
      )}
    </div>
  )
}

export function App({ session, api, version, frame }: { session: Session; api: Api; version: string; frame: (path?: string) => Promise<string | undefined> }) {
  const view = useSyncExternalStore(session.subscribe, session.snapshot)
  const [input, setInput] = useState(empty)
  const [code, setCode] = useState(empty)
  /** The phone picked here for the next task; "" lets the server choose. */
  const [picked, setPicked] = useState("")
  const [, setTick] = useState(0)
  /** When Esc was pressed with nothing typed while the task ran: a second soon after stops it. */
  const [escAt, setEscAt] = useState<number | undefined>(undefined)
  const logBox = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLInputElement>(null)
  const run = view.run
  const ended = run ? undefined : view.ended
  const lists = useLists(api, (run?.id ?? "") + (ended?.status ?? ""))

  useEffect(() => {
    void session.open()
  }, [session])
  useEffect(() => {
    if (logBox.current) logBox.current.scrollTop = logBox.current.scrollHeight
  }, [view.lines.length, run?.asking?.id])
  useEffect(() => {
    if (!run) return
    const timer = setInterval(() => setTick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [Boolean(run)])
  useEffect(() => {
    setCode(empty)
    if (!run?.asking?.code && document.activeElement === document.body) box.current?.focus()
  }, [run?.id, run?.asking?.id, run?.asking?.code])

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setInput(empty)
    void session.submit(input.text, input.since)
  }
  // A button is pressed now: the answer is as old as the press, and one pressed just as the question appeared
  // under the pointer is refused like a line typed before it.
  const say = (line: string) => void session.submit(line)
  const pick = (device: DeviceInfo) => {
    const spec = specOf(device)
    setPicked(spec)
    say(`/phone ${spec}`)
  }
  const reuse = (goal: string) => {
    setInput(editDraft(empty, goal, performance.now()))
    box.current?.focus()
  }

  const asking = run?.asking
  const seconds = run ? (performance.now() - run.since) / 1000 : (ended?.seconds ?? 0)
  const setup = view.setup
  const devices = view.devices?.devices ?? []
  const ready = devices.filter((d) => d.state === "device")
  // The phone a task would use: the one picked here, else the server's own choice (an Android phone, else the iPhone).
  const chosen = devices.find((d) => picked === specOf(d)) ?? ready.find((d) => d.platform === "android") ?? ready.find((d) => d.platform === "iphone")
  const taskPhone = run?.phone || ended?.phone
  const phone = taskPhone ? phoneLabel(taskPhone) : phoneLabel(chosen?.name, chosen?.platform)
  // The iPhone whose picture is shown: the one picked, when it is ready, else the first ready one.
  const iphone = chosen?.platform === "iphone" && chosen.state === "device" ? chosen : ready.find((d) => d.platform === "iphone")
  const iphoneSpec = iphone ? specOf(iphone) : "iphone"
  const look = useCallback(() => frame("/iphone/screen?phone=" + encodeURIComponent(iphoneSpec)), [frame, iphoneSpec])
  // The picture is the iPhone's: shown for a task that runs there, and at rest when the iPhone is the phone in use.
  const pictured = Boolean(iphone) && (run ? run.phone.startsWith("iPhone") : ended ? ended.phone.startsWith("iPhone") : chosen === iphone)
  const picture = useFrame(look, pictured, Boolean(run), (run?.id ?? "") + (ended?.status ?? ""))
  const state = run ? (asking ? "wait" : "act") : ended ? { done: "ok", needs: "wait", error: "stop", stopped: "off", max_steps: "act" }[ended.status] : "off"
  const word = run ? DOING[run.phase] : ended ? endedWord(ended.status) : "At rest"
  const plan = planRows(run?.plan || ended?.plan || "")
  // The log is the task's: what was said since its goal. Its ending is told above, under the goal.
  const from = view.lines.findLastIndex((line) => line.kind === "goal")
  // The line the session opens with says the version and how to start: the window says both elsewhere.
  const log = view.lines.slice(from + 1).filter((line) => !line.status && !line.opening)
  const goal = run?.goal ?? ended?.goal ?? view.lines[from]?.text

  return (
    <div className="app" tabIndex={-1} onKeyDown={(event) => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing) return
      // As in the terminal: Esc clears what is typed; with nothing typed, a first Esc asks and a second stops the task.
      const inCode = event.target !== box.current && Boolean(code.text) && event.target instanceof HTMLInputElement
      const typed = event.target === box.current ? Boolean(input.text) : inCode
      const now = performance.now()
      const what = escapeKey({ typed, running: Boolean(run?.id), armedAt: escAt, now })
      setEscAt(what === "arm" ? now : undefined)
      if (what === "clear") (inCode ? setCode : setInput)(empty)
      else if (what === "stop") void session.stop()
      else if (what === "arm") setTimeout(() => setEscAt((at) => (at === now ? undefined : at)), STOP_TWICE_MS)
    }}>
      <header className="tb">
        <span className="wm">manina</span>
        <span className="tb-r" role="status">
          {run?.id && <span className="mono">{run.id.slice(0, 8)}</span>}
          <i className={"lamp " + state} />
          <span className="l ink">{word}</span>
        </span>
      </header>
      <div className="body">
        <aside className="rail">
          <section>
            <h2>
              <span className="l">Phones</span>
              <span className="mono">{devices.length ? `${ready.length} of ${devices.length}` : ""}</span>
            </h2>
            {devices.map((d) => {
              const checks = checksOf(d, view.devices?.mac)
              return (
                <div key={d.id}>
                  <button className={"r" + (d === chosen ? " sel" : "") + (d.state === "device" ? "" : " offl")} title={`Use ${d.name ?? d.platform} for the next task`} aria-label={`Use ${phoneLabel(d.name, d.platform)} for the next task`} onClick={() => pick(d)}>
                    <i className={"lamp " + (d.state !== "device" ? (d.platform === "iphone" ? "wait" : "off") : run && d === chosen ? "act" : "ok")} />
                    <span className="t">{phoneLabel(d.name, d.platform)}</span>
                    <span className="mono">{d.state === "device" ? (d.platform === "iphone" ? "mirror" : d.platform === "simulator" ? "simctl" : "adb") : d.state}</span>
                  </button>
                  {checks && <IphoneChecks checks={checks} />}
                </div>
              )
            })}
            {view.devices && devices.length === 0 && <p>{view.devices.mac ? `No phone. Connect an iPhone step by step. ${androidStep(view.devices)}.` : `No phone. ${androidStep(view.devices)}.`}</p>}
            {view.devices?.mac && !ready.length && !view.connect && !run && (
              <p>
                <button className="btn" onClick={() => say("/connect")}>
                  Connect an iPhone
                </button>
              </p>
            )}
            {view.devices?.problems.map((problem) => <p key={problem}>{problem}</p>)}
          </section>
          <section>
            <h2>
              <span className="l">Intents</span>
              <span className="mono">click to run</span>
            </h2>
            {lists.intents?.intents.map((intent) => (
              <button key={intent.id ?? intent.title} className="in" title={intent.goal} disabled={Boolean(run)} onClick={() => say(`/run ${intent.id ?? intent.title}`)}>
                <span>
                  <b className="mono">{intent.title}</b>
                  <span className="mono">{scheduleLabel(intent)}</span>
                </span>
                <small>{intent.goal}</small>
              </button>
            ))}
            {lists.intents && lists.intents.intents.length === 0 && <p>None saved yet.</p>}
          </section>
          <section className="grow">
            <h2>
              <span className="l">Recent</span>
              <span className="mono">click to reuse</span>
            </h2>
            {lists.history?.runs.slice(0, 8).map((r) => (
              <button key={r.id} className="r" aria-label={`Reuse goal: ${r.goal} (${r.status})`} title={`${r.goal} — ${r.status}`} onClick={() => reuse(r.goal)}>
                <i className={"om " + r.status} />
                <span className="t">{r.goal}</span>
                <span className="mono">{whenLabel(r.at)}</span>
              </button>
            ))}
            {lists.history && lists.history.runs.length === 0 && <p>None yet.</p>}
          </section>
          <footer>
            <span className="l">manina</span>
            <span className="mono">{version}</span>
            {view.guide?.email && <span className="mono who">{[view.guide.email, view.guide.money].filter(Boolean).join(" · ")}</span>}
          </footer>
        </aside>

        <main className="run">
          <div className="task-content">
            {view.signIn && !run ? (
              <SignInPanel signIn={view.signIn} onSignIn={() => void session.signIn()} onHide={() => session.hideConnect()} />
            ) : (
              view.connect && !run && <ConnectPanel connect={view.connect} onHide={() => session.hideConnect()} />
            )}
            <div className="head">
              <span className="l">Goal</span>
              <h1 className={goal ? "goal" : "goal empty"}>{goal ?? "Say what you want done."}</h1>
              <div className="reads">
                <div>
                  <span className="l">Step</span>
                  <div className="v">{run ? String(run.steps).padStart(2, "0") : ended ? String(ended.steps).padStart(2, "0") : <i>——</i>}</div>
                </div>
                <div>
                  <span className="l">Elapsed</span>
                  <div className="v">{run || ended ? clock(seconds) : <i>——:——</i>}</div>
                </div>
                <div>
                  <span className="l">State</span>
                  <div className={"v s" + (run || ended ? "" : " rest")}>
                    <i className={"lamp " + state} />
                    {word}
                  </div>
                </div>
                <div>
                  <span className="l">Phone</span>
                  <div className="v s">{phone || <i>none</i>}</div>
                </div>
              </div>
              {ended && (
                <div className="outcome">
                  <div>
                    <span className={"l " + state}>
                      <i className={"om " + ended.status} />
                      {endedWord(ended.status)} · {ended.steps} steps · {clock(ended.seconds)}
                    </span>
                    {ended.text && <p>{linked(ended.text)}</p>}
                    {ended.feedback && <Feedback key={ended.id} ask={ended.status === "done" ? FEEDBACK_ASK_DONE : FEEDBACK_ASK} send={(words) => session.sendFeedback(ended.id, words)} />}
                  </div>
                  <button className="btn" onClick={() => reuse(ended.goal)}>
                    Reuse goal
                  </button>
                </div>
              )}
            </div>
            <div className="block plan">
              <div className="bh">
                <span className="l">Plan</span>
                <span className="mono">{plan.length ? `${plan.length} steps` : "—"}</span>
              </div>
              {plan.length === 0 && <div className="none">{run ? "Waiting for the plan." : goal ? "No plan received." : "The plan appears when a task starts."}</div>}
              {plan.map((row) => (
                <div className="p" key={row.n + row.text}>
                  <span className="mono">{row.n}</span>
                  <span>{row.text}</span>
                </div>
              ))}
            </div>
            <div className="block steps">
              <div className="bh">
                <span className="l">Steps</span>
                <span className="mono">action · target · time</span>
              </div>
              <div className="log" ref={logBox}>
                {log.length === 0 && !run && <div className="none">One line per action taken on the phone.</div>}
                {log.map((line) => (
                  <Row key={line.n} line={line} />
                ))}
                {/* Sent, and not taken yet: the task takes them before its next step. */}
                {run?.queued.map((text, n) => (
                  <div className="w you" key={"queued" + n}>
                    <i>›</i>
                    <pre>
                      {text} <span className="dim">· waiting for the next step</span>
                    </pre>
                  </div>
                ))}
                {run && !asking && (
                  <div className="s c">
                    <span className="n">{String(run.steps + 1).padStart(2, "0")}</span>
                    <span className="v">{run.phase === "acting" ? "looking" : run.phase}</span>
                    <span className="t" />
                    <span className="tm">
                      <i className="lamp act" />
                    </span>
                  </div>
                )}
                {view.answering > 0 && <div className="none">A model is answering…</div>}
              </div>
            </div>
          </div>

          <div className={asking ? "strip q" : "strip"}>
            {asking && (
              <div className="qb">
                <div className="qh">
                  <span className="l">
                    <i className="lamp wait" />
                    {asking.code ? "Confirm · it cannot be undone" : "Ask · not sure"}
                  </span>
                  <span className="l">Held at step {String(run.steps + 1).padStart(2, "0")}</span>
                </div>
                <h2 role="alert">{asking.question}</h2>
                {asking.sent ? (
                  <p className="sub">Answering…</p>
                ) : asking.code ? (
                  <form
                    className="code"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void session.submit(code.text, code.since)
                      setCode(empty)
                    }}
                  >
                    <label>
                      <span className="l">Code</span>
                      <b className="show">{asking.code}</b>
                    </label>
                    <span className="arrow">→</span>
                    <label>
                      <span className="l">Type it</span>
                      <input className="cells" value={code.text} onChange={(event) => setCode(editDraft(code, event.target.value.replace(/\D/g, ""), performance.now()))} inputMode="numeric" maxLength={4} autoFocus aria-label="The code" />
                    </label>
                    <span className="endb">
                      <button className="btn solid" type="submit" disabled={code.text.length !== 4}>
                        Do it
                      </button>
                      <button className="btn" type="button" onClick={() => say("n")}>
                        Don’t
                      </button>
                    </span>
                  </form>
                ) : (
                  <div className="yn">
                    <button className="btn solid" onClick={() => say("y")}>
                      Yes
                    </button>
                    <button className="btn" onClick={() => say("n")}>
                      No
                    </button>
                  </div>
                )}
              </div>
            )}
            <form className="inp" onSubmit={submit}>
              <span className="pr">›</span>
              <div className="entry">
                <input
                  ref={box}
                  value={input.text}
                  onChange={(event) => setInput(editDraft(input, event.target.value, performance.now()))}
                  placeholder={asking ? "Ask about the task" : run ? "Change the task" : ended ? "Next goal" : "What should the phone do?"}
                  autoFocus={!asking}
                  aria-label="A goal, a message to the task, or a question about it"
                  aria-describedby="entry-hint"
                />
                <span id="entry-hint">{escAt !== undefined && run ? "Press Esc again to stop the task" : !run ? "/help lists the commands" : asking && !asking.code ? "y or n to answer · ? to ask · Enter to send" : "Start with ? to ask · Enter to send"}</span>
              </div>
              {run ? (
                <button className="go stop" type="button" onClick={() => void session.stop()} disabled={!run.id}>
                  <i />
                  Stop <kbd>esc</kbd>
                </button>
              ) : (
                <button className="go" type="submit" disabled={!input.text.trim()}>
                  Run <kbd>↵</kbd>
                </button>
              )}
            </form>
            <div className="ft">
              <div className="sw" role="group" aria-label="How much the next task does without asking" title="Mode for the next task">
                {MODES.map((mode) => (
                  <button key={mode} aria-pressed={mode === setup?.mode} aria-description={MODE_SAYS[mode][1]} title={MODE_SAYS[mode][1]} className={mode === setup?.mode ? "on" : ""} onClick={() => void session.setMode(mode)}>
                    {mode}
                  </button>
                ))}
              </div>
              <span className={"mode-note" + (setup?.mode === "always" ? " loud" : "")} title={setup && MODE_SAYS[setup.mode][1]}>
                {setup ? `Next task ${MODE_SAYS[setup.mode][0]}` : "Mode unknown"}
              </span>
              {setup && !setup.connected ? (
                <span className="kv login">
                  <span className="l">Models</span>
                  <button className="btn" title="No model is connected: sign in to the Manina account" onClick={() => say("/login")}>
                    Sign in
                  </button>
                </span>
              ) : (
                <>
                  <span className="kv">
                    <span className="l">Planner</span>
                    <span className="mono" title={setup?.planner}>{model(setup?.planner)}</span>
                  </span>
                  <span className="kv">
                    <span className="l">Actor</span>
                    <span className="mono" title={setup?.actor}>{model(setup?.actor)}</span>
                  </span>
                </>
              )}
            </div>
          </div>
        </main>

        <section className="scr">
          <div className="sh">
            <span className="l">
              <i className={"lamp " + (picture && run ? "act" : "off")} />
              Screen
            </span>
          </div>
          <div className="plate">
            {picture ? (
              <div className="frame">
                <img src={picture} alt="The phone's screen" />
              </div>
            ) : (
              <div className="frame empty">
                <p>
                  <b>No picture.</b>
                  {iphone || devices.length === 0 ? "The phone’s screen is shown here while a task runs." : "Only an iPhone’s screen is shown here for now."}
                </p>
              </div>
            )}
            <div className="cap">
              <span>{picture ? iphone?.name ?? "iPhone" : " "}</span>
              <b>{!picture ? "" : asking ? "held for you" : run ? "live" : "last picture"}</b>
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}

/**
 * Tell the developers about the task that ended: one line to write, if any, and Send. It goes with the task's steps,
 * its log and its last screen, with no account; the page says so before it is sent.
 */
function Feedback({ ask, send }: { ask: string; send: (words: string) => Promise<{ said: string; url?: string }> }) {
  const [open, setOpen] = useState(false)
  const [words, setWords] = useState("")
  const [state, setState] = useState<{ sending?: boolean; said?: string; url?: string; error?: string }>({})
  if (state.said)
    return (
      <p className="fb-said">
        {state.said}
        {state.url && (
          <>
            {" "}
            <a href={state.url} target="_blank" rel="noopener noreferrer">
              Open the issue
            </a>
          </>
        )}
      </p>
    )
  if (!open)
    return (
      <p>
        <button type="button" className="link" onClick={() => setOpen(true)}>
          {ask}
        </button>
      </p>
    )
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setState({ sending: true })
    send(words.trim()).then(
      (sent) => setState(sent),
      // The words stay, to send again.
      (error: Error) => setState({ error: `Not sent: ${error.message.replace(/(: try again later)?,? or (send it )?with --github.*$/, "")}. Try again in a moment.` }),
    )
  }
  return (
    <form className="fb" onSubmit={submit}>
      <input autoFocus value={words} onChange={(e) => setWords(e.target.value)} placeholder="What went wrong? (optional)" maxLength={4000} aria-label="What went wrong" />
      <button className="btn solid" type="submit" disabled={state.sending}>
        {state.sending ? "Sending…" : "Send"}
      </button>
      {state.error && <span className="fb-note fb-error">{state.error}</span>}
      <span className="fb-note">Sends your words, this task's steps, its log, its last screen and the phones' state (no names). No account needed.</span>
    </form>
  )
}
