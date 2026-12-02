// What the terminal interface looks like: what has happened above, then the task that is going on, the input box
// and one line of where things stand. Everything it knows comes from the Session.

import { Box, Static, Text, useApp, useInput, usePaste } from "ink"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import type { Line, Session } from "@manina/client"

const COLOR: Record<Line["kind"], string | undefined> = {
  info: "gray",
  goal: "cyan",
  plan: undefined,
  step: undefined,
  note: "gray",
  you: "blue",
  answer: "magenta",
  ask: "yellow",
  done: "green",
  problem: "red",
}
const MARK: Record<Line["kind"], string> = { info: " ", goal: "▶", plan: " ", step: " ", note: " ", you: "›", answer: "?", ask: "!", done: "✓", problem: "✗" }
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
const DOING = { starting: "starting", planning: "planning", acting: "looking at the screen and acting", asking: "waiting for your answer" }

/** Drop the last character, whole: a letter with its accents, an emoji, a Chinese character. */
export function withoutLast(text: string): string {
  const letters = [...new Intl.Segmenter().segment(text)]
  return letters.slice(0, -1).map((letter) => letter.segment).join("")
}

export function App({ session }: { session: Session }) {
  const view = useSyncExternalStore(session.subscribe, session.snapshot)
  const { exit } = useApp()
  const [input, setInput] = useState("")
  /** What was entered before, newest last, and where the arrow keys are in it. */
  const [past, setPast] = useState<string[]>([])
  const [at, setAt] = useState(0)
  /** What was being typed when the arrow keys went back to an earlier line. */
  const [draft, setDraft] = useState("")
  const [tick, setTick] = useState(0)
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
  const seconds = run ? Math.max(0, Math.round((performance.now() - run.since) / 1000)) : 0
  const hint = run?.asking ? (run.asking.sent ? "answering…" : run.asking.code ? `type ${run.asking.code} to do it, or n` : "y or n") : run ? "a message changes the task · ? asks about it · Esc stops it" : "a goal starts a task · /help"
  return (
    <>
      <Static items={view.lines}>
        {(line) => (
          <Text key={line.n} color={COLOR[line.kind]} bold={line.kind === "goal"}>
            {MARK[line.kind]} {line.text}
          </Text>
        )}
      </Static>
      <Box flexDirection="column" marginTop={1}>
        {run && (
          <Text color={run.asking ? "yellow" : "cyan"}>
            {SPIN[tick % SPIN.length]} {DOING[run.phase]} · {run.steps} steps · {seconds}s · {run.phone} · {run.goal}
          </Text>
        )}
        {run?.asking && (
          <Text color="yellow" bold>
            ! {run.asking.question}
          </Text>
        )}
        {view.answering > 0 && <Text color="magenta">{SPIN[tick % SPIN.length]} a model is answering…</Text>}
        <Box borderStyle="round" borderColor={run?.asking ? "yellow" : "gray"} paddingX={1}>
          <Text>
            <Text color="gray">{"> "}</Text>
            {input}
            <Text inverse> </Text>
          </Text>
        </Box>
        <Text color="gray">
          {" "}
          {hint}
          {view.status ? ` · ${view.status}` : ""}
        </Text>
      </Box>
    </>
  )
}
