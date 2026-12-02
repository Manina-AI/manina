// What the terminal interface looks like: what has happened above, then the task that is going on, the input box
// and one line of where things stand. Everything it knows comes from the Session.

import { Box, Static, Text, useApp, useInput } from "ink"
import { useEffect, useState, useSyncExternalStore } from "react"
import type { Line, Session } from "./session.ts"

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
  const [tick, setTick] = useState(0)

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
      else if (input) setInput("")
      else session.quit()
    } else if (key.escape) {
      if (view.run) void session.stop()
      else setInput("")
    } else if (key.return) {
      const line = input
      setInput("")
      if (line.trim()) {
        setPast((lines) => [...lines.filter((old) => old !== line), line].slice(-50))
        setAt(0)
      }
      void session.submit(line)
    } else if (key.backspace || key.delete) setInput(withoutLast)
    else if (key.ctrl && typed === "u") setInput("")
    else if (key.upArrow || key.downArrow) {
      const next = Math.max(0, Math.min(past.length, at + (key.upArrow ? 1 : -1)))
      setAt(next)
      setInput(next === 0 ? "" : past[past.length - next]!)
    } else if (typed && !key.ctrl && !key.meta && !key.tab) setInput((text) => text + typed.replace(/[\r\n]+/g, " "))
  })

  const run = view.run
  const seconds = run ? Math.max(0, Math.round((performance.now() - run.since) / 1000)) : 0
  const hint = run?.asking ? (run.asking.code ? `type ${run.asking.code} to do it, or n` : "y or n") : run ? "a message changes the task · ? asks about it · Esc stops it" : "a goal starts a task · /help"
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
