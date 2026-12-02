// The window, set out like the face of an instrument. Left: what can be picked (phones, saved intents, the last
// tasks). Centre: the task, in the order the terminal interface tells it (goal, plan, one line per action, how it
// ended), and along the bottom the one place to act: goal, message, answer, code, stop. Right: the phone's screen.
// Everything about a task comes from the same Session the terminal interface draws.
//
// Colour is a signal and nothing else: orange while Manina acts, yellow when it is the person's turn, green for
// ready and done, red for stop and for what broke.

import { clock, planRows, Session, stepParts, type Line } from "@manina/client"
import { MODES, type DeviceInfo, type DeviceList, type History, type Intent, type IntentList, type RunStatus } from "@manina/contracts"
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react"
import type { Api } from "./api.ts"

const DOING = { starting: "Starting", planning: "Planning", acting: "Acting", asking: "Your turn" }
const ENDED: Record<RunStatus, string> = { done: "Done", needs: "Needs you", error: "Error", stopped: "Stopped", max_steps: "Out of steps" }
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]

/** When a saved intent runs, in a few letters. */
export function scheduleLabel(intent: Pick<Intent, "schedule" | "enabled">): string {
  const s = intent.schedule
  if (!s) return "—"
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
  const days = Math.floor((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(then.getFullYear(), then.getMonth(), then.getDate()).getTime()) / 86_400_000)
  if (days <= 0) return `${String(then.getHours()).padStart(2, "0")}:${String(then.getMinutes()).padStart(2, "0")}`
  if (days < 7) return DAYS[then.getDay()]!.replace(/^./, (c) => c.toUpperCase())
  return then.toLocaleDateString("en-GB", { day: "numeric", month: "short" })
}

/** The phones, the intents and the last tasks, read again whenever a task starts or ends. */
function useLists(api: Api, when: unknown) {
  const [lists, setLists] = useState<{ devices?: DeviceList; intents?: IntentList; history?: History }>({})
  useEffect(() => {
    let current = true
    const quiet = <T,>(asked: Promise<T>) => asked.catch(() => undefined)
    void Promise.all([quiet(api.get<DeviceList>("/devices")), quiet(api.get<IntentList>("/intents")), quiet(api.get<History>("/history"))]).then(([devices, intents, history]) => current && setLists({ devices, intents, history }))
    return () => {
      current = false
    }
  }, [api, when])
  return lists
}

/**
 * The iPhone's screen: read again and again while a task goes on there, and once when things change (so the
 * last picture stays). Asked for only when the server lists an iPhone that is mirroring.
 */
function useFrame(read: () => Promise<string | undefined>, there: boolean, live: boolean, when: unknown) {
  const [picture, setPicture] = useState<string | undefined>(undefined)
  useEffect(() => {
    if (!there) return setPicture(undefined)
    let current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = async () => {
      const seen = document.hidden ? undefined : await read().catch(() => undefined)
      if (!current) return
      if (seen) setPicture(seen)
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
        <span className="v">{s.verb}</span>
        <span className="t">{s.target}</span>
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
      <pre>{line.text}</pre>
    </div>
  )
}

export function App({ session, api, version, frame }: { session: Session; api: Api; version: string; frame: () => Promise<string | undefined> }) {
  const view = useSyncExternalStore(session.subscribe, session.snapshot)
  const [input, setInput] = useState("")
  const [code, setCode] = useState("")
  /** The phone picked here for the next task; "" lets the server choose. */
  const [picked, setPicked] = useState("")
  /** When the first character of what is in a box was typed: an answer must be younger than its question. */
  const since = useRef<number | undefined>(undefined)
  const [, setTick] = useState(0)
  const end = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLInputElement>(null)
  const run = view.run
  const ended = run ? undefined : view.ended
  const lists = useLists(api, (run?.id ?? "") + (ended?.status ?? ""))

  useEffect(() => {
    void session.open()
  }, [session])
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" })
  }, [view.lines.length, run?.asking?.id])
  useEffect(() => {
    if (!run) return
    const timer = setInterval(() => setTick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [Boolean(run)])
  useEffect(() => {
    setCode("")
  }, [run?.asking?.id])

  const typing = (set: (text: string) => void) => (text: string) => {
    if (!text) since.current = undefined
    else since.current ??= performance.now()
    set(text)
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const typedSince = since.current
    since.current = undefined
    const line = input
    setInput("")
    void session.submit(line, typedSince)
  }
  // A button is pressed now: the answer is as old as the press, and one pressed just as the question appeared
  // under the pointer is refused like a line typed before it.
  const say = (line: string) => void session.submit(line)
  const pick = (device: DeviceInfo) => {
    const spec = device.platform === "android" ? `android:${device.id}` : device.platform
    setPicked(spec)
    say(`/phone ${spec}`)
  }
  const reuse = (goal: string) => {
    typing(setInput)(goal)
    box.current?.focus()
  }

  const asking = run?.asking
  const seconds = run ? (performance.now() - run.since) / 1000 : (ended?.seconds ?? 0)
  const setup = view.setup
  const devices = lists.devices?.devices ?? []
  const ready = devices.filter((d) => d.state === "device")
  // The phone a task would use: the one picked here, else the server's own choice (an Android phone, else the iPhone).
  const chosen = devices.find((d) => picked === (d.platform === "android" ? `android:${d.id}` : d.platform)) ?? ready.find((d) => d.platform === "android") ?? ready.find((d) => d.platform === "iphone")
  const iphone = ready.find((d) => d.platform === "iphone")
  // The picture is the iPhone's: shown for a task that runs there, and at rest when the iPhone is the phone in use.
  const pictured = Boolean(iphone) && (run ? run.phone.startsWith("iPhone") : ended ? ended.phone.startsWith("iPhone") : chosen === iphone)
  const picture = useFrame(frame, pictured, Boolean(run), (run?.id ?? "") + (ended?.status ?? "") + view.lines.length)
  const state = run ? (asking ? "wait" : "act") : ended ? { done: "ok", needs: "wait", error: "stop", stopped: "off", max_steps: "act" }[ended.status] : "off"
  const word = run ? DOING[run.phase] : ended ? ENDED[ended.status] : "At rest"
  const plan = planRows(run?.plan || ended?.plan || "")
  // The log is the task's: what was said since its goal. Its ending is told above, under the goal.
  const from = view.lines.findLastIndex((line) => line.kind === "goal")
  const log = view.lines.slice(from + 1).filter((line) => !line.status)
  const goal = run?.goal ?? ended?.goal

  return (
    <div className="app">
      <header className="tb">
        <span className="wm">manina</span>
        <span className="tb-r">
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
            {devices.map((d) => (
              <button key={d.id} className={"r" + (d === chosen ? " sel" : "") + (d.state === "device" ? "" : " offl")} title={`Use ${d.name ?? d.platform} for the next task`} onClick={() => pick(d)}>
                <i className={"lamp " + (d.state !== "device" ? "off" : run && d === chosen ? "act" : "ok")} />
                <span className="t">{d.name ?? d.platform}</span>
                <span className="mono">{d.state === "device" ? (d.platform === "iphone" ? "mirror" : "adb") : d.state}</span>
              </button>
            ))}
            {lists.devices && devices.length === 0 && <p>No phone. Plug in an Android phone with USB debugging on; for an iPhone, run manina iphone pair on a Mac.</p>}
            {lists.devices?.problems.map((problem) => <p key={problem}>{problem}</p>)}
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
              <button key={r.id} className="r" title={`${r.goal} — ${r.status}`} onClick={() => reuse(r.goal)}>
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
          </footer>
        </aside>

        <main className="run">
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
                <div className="v s">{run?.phone || ended?.phone || chosen?.name || chosen?.platform || <i>none</i>}</div>
              </div>
            </div>
            {ended && (
              <div className="outcome">
                <div>
                  <span className={"l " + state}>
                    <i className={"om " + ended.status} />
                    {ENDED[ended.status]} · {ended.steps} steps · {clock(ended.seconds)}
                  </span>
                  {ended.text && <p>{ended.text}</p>}
                </div>
                <button className="btn" onClick={() => reuse(ended.goal)}>
                  Run again
                </button>
              </div>
            )}
          </div>
          <div className="block plan">
            <div className="bh">
              <span className="l">Plan</span>
              <span className="mono">{plan.length ? `${plan.length} steps` : "—"}</span>
            </div>
            {plan.length === 0 && <div className="none">{run ? "Being written." : "Written by the planner when a task starts."}</div>}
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
            <div className="log">
              {log.length === 0 && <div className="none">One line per action taken on the phone.</div>}
              {log.map((line) => (
                <Row key={line.n} line={line} />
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
              <div ref={end} />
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
                <h2>{asking.question}</h2>
                {asking.sent ? (
                  <p className="sub">Answering…</p>
                ) : asking.code ? (
                  <form
                    className="code"
                    onSubmit={(event) => {
                      event.preventDefault()
                      const typedSince = since.current
                      since.current = undefined
                      void session.submit(code, typedSince)
                      setCode("")
                    }}
                  >
                    <label>
                      <span className="l">Code</span>
                      <b className="show">{asking.code}</b>
                    </label>
                    <span className="arrow">→</span>
                    <label>
                      <span className="l">Type it</span>
                      <input className="cells" value={code} onChange={(event) => typing(setCode)(event.target.value.replace(/\D/g, ""))} inputMode="numeric" maxLength={4} autoFocus aria-label="The code" />
                    </label>
                    <span className="endb">
                      <button className="btn solid" type="submit" disabled={code.length !== 4}>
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
              <input
                ref={box}
                value={input}
                onChange={(event) => typing(setInput)(event.target.value)}
                onKeyDown={(event) => event.key === "Escape" && (run ? void session.stop() : typing(setInput)(""))}
                placeholder={asking ? "Start with ? to ask about the task" : run ? "Change the task, or start with ? to ask about it" : ended ? "Next goal" : "What should the phone do?"}
                autoFocus={!asking}
                aria-label="A goal, a message to the task, or a question about it"
              />
              {run ? (
                <button className="go stop" type="button" onClick={() => void session.stop()} disabled={!run.id}>
                  <i />
                  Stop <kbd>esc</kbd>
                </button>
              ) : (
                <button className="go" type="submit" disabled={!input.trim()}>
                  Run <kbd>↵</kbd>
                </button>
              )}
            </form>
            <div className="ft">
              <div className="sw" role="group" aria-label="How much a task does without asking">
                {MODES.map((mode) => (
                  <button key={mode} className={mode === (setup?.mode ?? "ask") ? "on" : ""} onClick={() => say(`/mode ${mode}`)}>
                    {mode}
                  </button>
                ))}
              </div>
              {setup && !setup.connected ? (
                <span className="kv">
                  <span className="l">Models</span>
                  <span className="mono">nothing is connected: run manina auth login in a terminal</span>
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
              <span className="keys">
                {(asking ? [["?", "ask"], ["esc", "stop"]] : run ? [["↵", "send"], ["?", "ask"], ["esc", "stop"]] : [["↵", "run"], ["/help", "commands"]]).map(([key, does]) => (
                  <span key={key}>
                    <kbd>{key}</kbd>
                    {does}
                  </span>
                ))}
              </span>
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
              <span>{picture ? `${iphone?.name ?? "iPhone"} · mirrored` : " "}</span>
              <b>{!picture ? "" : asking ? "held for you" : run ? "live" : "last picture"}</b>
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}
