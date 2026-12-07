// What the terminal interface looks like: what has happened above, then the task that is going on, the slot to
// type in between two rules, and under it one line of where things stand: the mode, the phone, the models and the
// keys that work now. Everything it knows comes from the Session.
//
// Colour is a signal and nothing else: orange while Manina acts, yellow when it is the person's turn, green for
// done, red for what broke. Every state also has a mark or a word of its own, so it reads without colour. The
// colours are the site's, from theme.ts. Before anything is done the splash (splash.tsx) stands above the slot.

import { Box, renderToString, Static, Text, useApp, useInput, usePaste, useWindowSize } from "ink"
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { clock, OUTCOME_MARK, planRows, type Line, type Session } from "@manina/client"
import type { RunStatus } from "@manina/contracts"
import { VERSION } from "@manina/core"
import { gray, ink, signal } from "../theme.ts"
import { Hello, Splash } from "./splash.tsx"
import { StepCard, StepLine } from "./step.tsx"

const ACT = signal("act")
const TURN = signal("turn")
const BAD = signal("bad")
const OUTCOME_COLOR: Record<RunStatus, string | undefined> = { done: signal("good"), needs: TURN, error: BAD, stopped: undefined, max_steps: ACT }
/** A chip in a signal's colour; reversed, with colour off. */
const chip = (color: string | undefined) => (color ? { backgroundColor: color, color: "black" } : { inverse: true })
const HELLO_MS = 6000
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
const DOING = { starting: "starting", planning: "planning", acting: "acting", asking: "your turn" }

/** Drop the last character, whole: a letter with its accents, an emoji, a Chinese character. */
export function withoutLast(text: string): string {
  const letters = [...new Intl.Segmenter().segment(text)]
  return letters.slice(0, -1).map((letter) => letter.segment).join("")
}

/** Text of several lines, each one set in from the left edge. */
const inset = (text: string, by = "  ") => by + text.replaceAll("\n", "\n" + by)

function Plan({ plan, reason }: { plan: string; reason?: string }) {
  return (
    <Text>
      {"\n  "}
      <Text dimColor>PLAN</Text>
      {reason && reason !== "plan" && <Text color={ACT}>{"  " + reason}</Text>}
      {planRows(plan).map((row) => (
        <Text key={row.n + row.text}>
          {"\n  "}
          <Text dimColor>{row.n}</Text>
          {"  " + row.text}
        </Text>
      ))}
      {"\n"}
    </Text>
  )
}

/** One line of what has happened, set out by its kind. */
function Said({ line, columns, plain }: { line: Line; columns: number; plain?: boolean }) {
  if (line.kind === "goal")
    return (
      <Text>
        {"\n  "}
        <Text dimColor>GOAL  </Text>
        <Text bold>{line.text}</Text>
      </Text>
    )
  if (line.kind === "plan") {
    // "why:\n   1. …": why this plan was written, then its lines.
    const [why = "", ...rest] = line.text.split("\n")
    const reason = why.replace(/:$/, "")
    return <Plan plan={rest.join("\n")} reason={reason} />
  }
  // The version and the first hint: the splash says them, above the slot (plain, the line does).
  if (line.opening && !plain) return null
  if (line.kind === "step" && line.step) return plain ? <StepLine step={line.step} columns={columns} /> : <StepCard step={line.step} columns={columns} />
  if (line.status) {
    // "status · N steps · Ns · what it says": the mark and the word, the count and the time, then the sentence.
    const [, steps = "", time = "", ...rest] = line.text.split(" · ")
    const seconds = Number.parseInt(time) || 0
    return (
      <Text>
        {"\n  "}
        <Text color={OUTCOME_COLOR[line.status]}>{OUTCOME_MARK[line.status]}</Text> <Text bold>{line.status.toUpperCase()}</Text>
        <Text dimColor>{`  ${steps} · ${clock(seconds)}`}</Text>
        {rest.length > 0 && "\n" + inset(rest.join(" · "))}
        {"\n"}
      </Text>
    )
  }
  if (line.kind === "you")
    return (
      <Text>
        {"  "}
        <Text dimColor>›</Text> {line.text}
      </Text>
    )
  if (line.kind === "answer")
    return (
      <Text>
        {"  "}
        <Text dimColor>=</Text> {line.text.replaceAll("\n", "\n    ")}
      </Text>
    )
  if (line.kind === "ask")
    return (
      <Text>
        {"  "}
        {/* What to type is said under it, while it waits: here the question stays as it was asked. */}
        <Text color={TURN}>▌</Text> <Text bold>{(line.question ?? line.text).replaceAll("\n", "\n    ")}</Text>
      </Text>
    )
  if (line.kind === "problem")
    return (
      <Text>
        {"  "}
        <Text color={BAD}>✕</Text> {line.text.replaceAll("\n", "\n    ")}
      </Text>
    )
  return <Text dimColor>{inset(line.text)}</Text>
}

/**
 * `plain`: the interface as it was before the splash, the cards and the slot kept at the foot of the window
 * (manina --plain, or MANINA_PLAIN=1).
 */
export function App({ session, plain = false }: { session: Session; plain?: boolean }) {
  const view = useSyncExternalStore(session.subscribe, session.snapshot)
  const { exit } = useApp()
  const { columns, rows } = useWindowSize()
  /** How many rows each line of what has happened takes, at a width: worked out once. */
  const heights = useRef(new Map<string, number>())
  /**
   * The lines of what has happened that are drawn, and the rows the newest of them take on the window (up to all
   * of it). The slot stays at the foot of the window, as in a full-screen program, while they do not yet fill it:
   * the part below them grows to the rows they leave. The window was cleared when the interface opened
   * (index.tsx), so they are all that is above it. A new line is measured before it is drawn, and drawn in the
   * same frame as the part below shrinks for it: drawn first, it would push the lines above off the window. It
   * cannot be measured while the interface itself is being drawn, hence the moment's wait.
   * Two rows are left out: the empty one over the frame (its margin), and the last, the cursor's, as Ink ends a
   * frame shorter than the window with a line end.
   */
  const [drawn, setDrawn] = useState<{ lines: Line[]; seen: number }>({ lines: [], seen: 0 })
  useEffect(() => {
    if (plain) return
    const timer = setTimeout(() => {
      let seen = 0
      for (let at = view.lines.length - 1; at >= 0 && seen < rows; at--) {
        const line = view.lines[at]!
        const key = `${line.n}:${columns}`
        let height = heights.current.get(key)
        if (height === undefined) {
          const text = renderToString(<Said line={line} columns={columns} />, { columns })
          heights.current.set(key, (height = text ? text.split("\n").length : 0))
        }
        seen += height
      }
      setDrawn({ lines: view.lines, seen: Math.min(rows, seen) })
    })
    return () => clearTimeout(timer)
  }, [plain, view.lines, columns, rows])
  const lines = plain ? view.lines : drawn.lines
  const [input, setInput] = useState("")
  /** What was entered before, newest last, and where the arrow keys are in it. */
  const [past, setPast] = useState<string[]>([])
  const [at, setAt] = useState(0)
  /** What was being typed when the arrow keys went back to an earlier line. */
  const [draft, setDraft] = useState("")
  const [tick, setTick] = useState(0)
  /** When /hi was typed: the character stays HELLO_MS. */
  const [hello, setHello] = useState(0)
  useEffect(() => {
    if (!hello) return
    const timer = setTimeout(() => setHello(0), HELLO_MS)
    return () => clearTimeout(timer)
  }, [hello])
  /** When the first character of what is in the box was typed: an answer must be younger than its question. */
  const since = useRef<number | undefined>(undefined)
  /**
   * What is in the box, known at once: several keys can come in one piece (fast typing, a paste, keys pressed
   * while the interface was busy), and each is judged against what the ones before it left.
   */
  const text = useRef("")
  const put = (value: string) => {
    if (!value) since.current = undefined
    else since.current ??= performance.now()
    text.current = value
    setInput(value)
  }
  const clear = () => put("")
  /** Enter: what is in the box is handed over. */
  const enter = () => {
    const line = text.current
    const typedSince = since.current
    clear()
    // /hi is not a command: the character comes to say hello for a moment, and nothing is sent.
    if (line.trim() === "/hi") return setHello(Date.now())
    // A line that signs in may carry a key: it is not kept to be called back.
    if (line.trim() && !/^\s*\/login\b/.test(line)) setPast((lines) => [...lines.filter((old) => old !== line), line].slice(-50))
    setAt(0)
    setDraft("")
    void session.submit(line, typedSince)
  }

  useEffect(() => {
    void session.open()
  }, [session])
  useEffect(() => {
    if (view.quit) exit()
  }, [view.quit, exit])
  // The clock and the spinner move only while a task goes on or an answer is awaited.
  const busy = Boolean(view.run) || view.answering > 0
  useEffect(() => {
    if (!busy) return
    const timer = setInterval(() => setTick((n) => n + 1), 120)
    return () => clearInterval(timer)
  }, [busy])

  useInput((typed, key) => {
    if (key.ctrl && typed === "c") {
      // First what is under way, then what is typed, then the program.
      if (view.run) void session.stop()
      else if (text.current) clear()
      else void session.quit()
    } else if (key.escape) {
      if (view.run) void session.stop()
      else clear()
    } else if (key.return) enter()
    else if (key.backspace || key.delete) put(withoutLast(text.current))
    else if (key.ctrl && typed === "u") clear()
    else if (key.upArrow || key.downArrow) {
      const next = Math.max(0, Math.min(past.length, at + (key.upArrow ? 1 : -1)))
      if (next === at) return
      if (at === 0) setDraft(text.current)
      setAt(next)
      // An earlier line called back is, for an answer, typed now.
      since.current = undefined
      put(next === 0 ? draft : past[past.length - next]!)
    } else if (typed && !key.ctrl && !key.meta && !key.tab) {
      // One piece can hold more than a key (fast typing, keys pressed while the interface was busy): every line
      // end in it is an Enter, in its place. Pasted text does not come this way (see usePaste below).
      const lines = typed.split(/\r\n|\r|\n/)
      lines.forEach((piece, n) => {
        if (piece) put(text.current + piece)
        if (n < lines.length - 1) enter()
      })
    }
  })
  // What is pasted comes whole and is put in the box as one line: a paste of several lines enters nothing by itself.
  usePaste((pasted) => put(text.current + pasted.replace(/[\r\n]+/g, " ").replace(/[\u0000-\u001f\u007f]/g, "")))

  const run = view.run
  const asking = run?.asking
  const planInScrollback = useMemo(() => lines.findLast((line) => line.kind === "plan" || line.kind === "goal")?.kind === "plan", [lines])
  const seconds = run ? (performance.now() - run.since) / 1000 : 0
  const setup = view.setup
  const rule = "─".repeat(Math.max(1, columns))
  // The rule over the slot takes the colour of what is going on: Manina acting, or the person's turn.
  const ruleColor = asking ? TURN : run ? ACT : undefined
  // Nothing has been done yet: no task followed, nothing said but the opening line.
  const fresh = !plain && !run && !view.ended && lines.every((line) => line.opening)
  const steps = run ? `step ${String(run.steps).padStart(2, "0")}` : ""
  // What the slot expects, said before the prompt when it is not a goal or a message.
  const expects = asking && !asking.sent ? (asking.code ? "code" : "y/n") : ""
  const keys = asking ? (asking.sent ? "answering…" : asking.code ? "4 digits · n no · esc stop" : "y yes · n no · esc stop") : run ? "type to change it · ? ask · esc stop" : "/help for commands"
  return (
    <>
      <Static items={lines}>{(line) => <Said key={line.n} line={line} columns={columns} plain={plain} />}</Static>
      <Box flexDirection="column" marginTop={1} minHeight={plain ? undefined : Math.max(0, rows - 2 - drawn.seen)}>
        {hello > 0 && <Hello key={hello} />}
        {fresh && !hello && <Splash version={VERSION} columns={columns} phone={setup?.phone} unconnected={setup ? !setup.connected : false} />}
        {run?.plan && !planInScrollback ? <Plan plan={run.plan} /> : null}
        {run && !asking && (
          <Text>
            {"  "}
            <Text color={ACT}>
              {SPIN[tick % SPIN.length]} <Text bold>{DOING[run.phase]}</Text>
            </Text>
            <Text dimColor>{`  ${steps} · ${clock(seconds)}`}</Text>
          </Text>
        )}
        {asking && (
          <Box flexDirection="column">
            <Text>
              {"  "}
              <Text color={TURN}>▌</Text>{" "}
              <Text {...chip(TURN)} bold>
                {asking.code ? " CONFIRM " : " ASK "}
              </Text>
              <Text dimColor>{asking.code ? "  it cannot be undone" : "  not sure"}</Text>
            </Text>
            {lines.at(-1)?.kind !== "ask" && <Text bold>{inset(asking.question)}</Text>}
            <Text>
              {"  "}
              <Text color={TURN}>▌</Text>{" "}
              {asking.sent ? (
                <Text dimColor>answering…</Text>
              ) : asking.code ? (
                <>
                  Type{"  "}
                  <Text inverse bold>
                    {" " + asking.code.split("").join(" ") + " "}
                  </Text>
                  {"  "}to do it.
                </>
              ) : (
                <>
                  <Text bold>y</Text> yes{"    "}
                  <Text bold>n</Text> no
                </>
              )}
            </Text>
          </Box>
        )}
        {view.answering > 0 && (
          <Text dimColor>
            {"  "}
            {SPIN[tick % SPIN.length]} a model is answering…
          </Text>
        )}
        <Box flexGrow={1} />
        <Text color={ruleColor ?? ink(gray.border)} dimColor={!ruleColor}>
          {rule}
        </Text>
        <Text>
          {" "}
          {expects && <Text color={TURN}>{expects + " "}</Text>}
          <Text dimColor>› </Text>
          {input}
          <Text inverse> </Text>
        </Text>
        <Text color={ink(gray.border)} dimColor>
          {rule}
        </Text>
        {/* Narrow, the keys go under the line rather than squeeze the phone and the models out of it. */}
        <Box width={columns} justifyContent="space-between" flexDirection={columns < 80 ? "column" : "row"}>
          <Box flexShrink={1}>
            <Text wrap="truncate-end">
              {" "}
              {asking ? (
                <Text {...chip(TURN)} bold>
                  {" YOUR TURN "}
                </Text>
              ) : (
                <Text inverse bold>
                  {" " + (setup?.mode ?? "ask").toUpperCase() + " "}
                </Text>
              )}
              {setup || run ? (
                <>
                  {"  "}
                  <Text color={(run?.phone || setup?.phone) && setup?.phone !== "no phone" ? signal("good") : ink(gray.soft)}>●</Text>
                  <Text dimColor>
                    {` ${run?.phone || setup?.phone || ""}`}
                    {run && (asking ? `   held at step ${String(run.steps + 1).padStart(2, "0")} · ${clock(seconds)}` : `   ${steps}`)}
                    {setup && (setup.connected ? `   ${setup.planner} → ${setup.actor}` : "   nothing is connected: /login")}
                  </Text>
                </>
              ) : (
                <Text dimColor>{"  " + view.status}</Text>
              )}
            </Text>
          </Box>
          <Box flexShrink={0} maxWidth={columns} marginLeft={columns < 80 ? 1 : 2}>
            <Text dimColor wrap="truncate-end">
              {keys}
            </Text>
          </Box>
        </Box>
      </Box>
    </>
  )
}
