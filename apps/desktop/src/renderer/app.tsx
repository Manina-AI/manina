// The window: what has happened, the task that is going on with its question, the box to type in, and beside
// them the phones, the saved intents and the last tasks. Everything about a task comes from the same Session
// the terminal interface draws.

import { Session, type Line } from "@manina/client"
import type { DeviceList, History, IntentList } from "@manina/contracts"
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react"
import type { Api } from "./api.ts"

const MARK: Record<Line["kind"], string> = { info: "", goal: "▶", plan: "", step: "", note: "", you: "›", answer: "?", ask: "!", done: "✓", problem: "✗" }
const DOING = { starting: "starting", planning: "planning", acting: "looking at the screen and acting", asking: "waiting for your answer" }

/** The phones, the intents and the last tasks, read again whenever a task ends. */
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

export function App({ session, api, version }: { session: Session; api: Api; version: string }) {
  const view = useSyncExternalStore(session.subscribe, session.snapshot)
  const [input, setInput] = useState("")
  const [code, setCode] = useState("")
  /** When the first character of what is in a box was typed: an answer must be younger than its question. */
  const since = useRef<number | undefined>(undefined)
  const [, setTick] = useState(0)
  const end = useRef<HTMLDivElement>(null)
  const lists = useLists(api, view.run?.id ?? "")

  useEffect(() => {
    void session.open()
  }, [session])
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" })
  }, [view.lines.length, view.run?.asking?.id])
  const run = view.run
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
  const asking = run?.asking
  const seconds = run ? Math.max(0, Math.round((performance.now() - run.since) / 1000)) : 0

  return (
    <div className="app">
      <aside>
        <h1>
          Manina <small>{version}</small>
        </h1>
        <section>
          <h2>Phones</h2>
          {lists.devices?.devices.map((d) => (
            <button key={d.id} className="row" title={`Use ${d.platform} for the next task`} onClick={() => say(`/phone ${d.platform === "android" ? `android:${d.id}` : d.platform}`)}>
              <b>{d.name ?? d.platform}</b>
              <span>{d.state === "device" ? "ready" : d.state}</span>
            </button>
          ))}
          {lists.devices && lists.devices.devices.length === 0 && <p>No phone. Plug in an Android phone with USB debugging on; for an iPhone, run manina iphone pair on a Mac.</p>}
          {lists.devices?.problems.map((problem) => <p key={problem}>{problem}</p>)}
        </section>
        <section>
          <h2>Intents</h2>
          {lists.intents?.intents.map((intent) => (
            <button key={intent.id} className="row" title={intent.goal} disabled={Boolean(run)} onClick={() => say(`/run ${intent.id}`)}>
              <b>{intent.title}</b>
              <span>run</span>
            </button>
          ))}
          {lists.intents && lists.intents.intents.length === 0 && <p>None saved yet.</p>}
        </section>
        <section>
          <h2>Last tasks</h2>
          {lists.history?.runs.slice(0, 8).map((r) => (
            <button key={r.id} className="row" title="Use this goal again" onClick={() => typing(setInput)(r.goal)}>
              <b>{r.goal}</b>
              <span className={r.status === "done" ? "good" : "bad"}>{r.status}</span>
            </button>
          ))}
          {lists.history && lists.history.runs.length === 0 && <p>None yet.</p>}
        </section>
      </aside>
      <main>
        <div className="lines">
          {view.lines.map((line) => (
            <pre key={line.n} className={line.kind}>
              {MARK[line.kind] && <i>{MARK[line.kind]} </i>}
              {line.text}
            </pre>
          ))}
          <div ref={end} />
        </div>
        {run && (
          <div className={asking ? "run asking" : "run"}>
            <span className="spin" />
            <span>
              {DOING[run.phase]} · {run.steps} steps · {seconds}s{run.phone ? ` · ${run.phone}` : ""} · {run.goal}
            </span>
            <button onClick={() => void session.stop()} disabled={!run.id}>
              Stop
            </button>
          </div>
        )}
        {asking && (
          <div className="question">
            <p>{asking.question}</p>
            {asking.sent ? (
              <p className="dim">answering…</p>
            ) : asking.code ? (
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  const typedSince = since.current
                  since.current = undefined
                  void session.submit(code, typedSince)
                  setCode("")
                }}
              >
                <label>
                  Type <b>{asking.code}</b> to do it:
                  <input value={code} onChange={(event) => typing(setCode)(event.target.value)} inputMode="numeric" maxLength={4} autoFocus />
                </label>
                <button type="submit" disabled={code.length !== 4}>
                  Do it
                </button>
                <button type="button" onClick={() => say("n")}>
                  No
                </button>
              </form>
            ) : (
              <div>
                <button onClick={() => say("y")}>Yes</button>
                <button onClick={() => say("n")}>No</button>
              </div>
            )}
          </div>
        )}
        <form className="box" onSubmit={submit}>
          <input
            value={input}
            onChange={(event) => typing(setInput)(event.target.value)}
            placeholder={asking ? "? a question about the task, or answer above" : run ? "A message changes the task · ? asks about it" : "A goal starts a task · /help"}
            autoFocus={!asking}
          />
          <button type="submit" disabled={!input.trim()}>
            {run ? "Send" : "Start"}
          </button>
        </form>
        <footer>
          {view.answering > 0 ? "a model is answering… · " : ""}
          {view.status}
        </footer>
      </main>
    </div>
  )
}
