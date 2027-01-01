import { expect, spyOn, test } from "bun:test"
import { ServerError, type Connection } from "@manina/client"
import type { RunResult, ServerEvent } from "@manina/contracts"
import { Output } from "../src/output.ts"
import { follow, GO_ON, PERSON_ONLY, report } from "../src/tasks.ts"

const result: RunResult = { id: "run", at: "", goal: "g", phone: "p", planner: "own", plan: "", status: "done", seconds: 1, steps: [] }

/** A server and a terminal, both scripted: what the run says and when, and what is typed and when. */
function scene(script: (say: (event: ServerEvent) => void, type: (line: string | undefined) => void, posted: [string, any][], later: (ms: number) => Promise<void>) => Promise<void>, refuse?: (path: string, body: any) => ServerError | undefined, slow?: (path: string, body: any) => number) {
  const posted: [string, any][] = []
  const events: ServerEvent[] = []
  let wakeEvents = () => {}
  const lines: (string | undefined)[] = []
  let wakeLines = () => {}
  const prompts: string[] = []
  /** The clock lines are judged on, this scene's own: it moves only when the script says time went by. */
  let clock = 0
  /** Once what was said and typed is taken in, `ms` go by. */
  const later = (ms: number) => settle().then(() => void (clock += ms))
  const api = {
    async post(path: string, body: unknown) {
      if (path === "/runs") return { id: "run", phone: "p" }
      const error = refuse?.(path, body)
      await Bun.sleep(slow?.(path, body) ?? 0)
      posted.push([path, body])
      if (error) throw error
      if (path.endsWith("/ask")) {
        await Bun.sleep(60)
        return { answer: "\u001b[2Kit says 12\r", model: "m", sawScreen: true }
      }
      return { waiting: 1 }
    },
    async *events() {
      for (;;) {
        while (events.length === 0) await new Promise<void>((resolve) => (wakeEvents = resolve))
        const event = events.shift()!
        yield event
        if (event.type === "end") return
      }
    },
  } as unknown as Connection
  const typing = {
    attended: true,
    code: () => "4821",
    now: () => clock,
    // an answer that did not arrive is sent again at once, not after the half second a person gets
    retryMs: 10,
    prompt: (text: string) => void prompts.push(text),
    async readLine() {
      while (lines.length === 0) await new Promise<void>((resolve) => (wakeLines = resolve))
      return lines.shift()
    },
  }
  const done = follow(api, new Output(false), { goal: "g" }, typing)
  const say = (event: ServerEvent) => (events.push(event), wakeEvents())
  const type = (line: string | undefined) => (lines.push(line), wakeLines())
  return script(say, type, posted, later).then(async () => (say({ type: "end", result }), { result: await done, posted, prompts }))
}

const settle = () => Bun.sleep(20)
/**
 * Longer than a line can be mistaken for one typed before the question (400 ms). Times here are written out, not
 * taken from the program, so a window that grows or shrinks fails these tests.
 */
const READ = 450
const ask = (id: number, final = true): ServerEvent => ({ type: "ask", id, question: "This step sends: Tap Send. Do it?", final })
const QUESTION = "This step sends: Tap Send. Do it? Type 4821 to do it, or n: "

test("a line typed while the run works is a message, and a y typed before a question appears does not answer it", async () => {
  const { posted, prompts } = await scene(async (say, type) => {
    // typed ahead, both lines before the run asks anything
    type("not that one, the second result")
    type("y")
    await settle()
    say(ask(7))
    await settle()
  })
  // the sentence went as a message; the y answered nothing and was sent nowhere
  expect(posted).toEqual([["/runs/run/message", { text: "not that one, the second result" }]])
  expect(prompts).toEqual([QUESTION])
})

test("a step that sends is done only for the code shown with the question, however late a y arrives", async () => {
  const { posted, prompts } = await scene(async (say, type, _posted, later) => {
    say(ask(7))
    await later(READ)
    // a y that was typed before the prompt and only read now, long after it
    type("y")
    await settle()
    type("yes")
    await settle()
    type("4821")
    await settle()
  })
  expect(posted).toEqual([["/runs/run/answer", { id: 7, yes: true }]])
  expect(prompts).toEqual([QUESTION, "Answer the question first. Type 4821 to do it, or n: ", "Answer the question first. Type 4821 to do it, or n: "])
})

test("messages arrive in the order they were typed, though the first is slow, and before the run is left", async () => {
  const { posted } = await scene(
    async (_say, type) => {
      type("first")
      type("second")
      await settle()
    },
    undefined,
    (_path, body) => (body.text === "first" ? 150 : 0),
  )
  expect(posted).toEqual([["/runs/run/message", { text: "first" }], ["/runs/run/message", { text: "second" }]])
})

test("? and a question is asked beside the run at any time, also while the run asks; it is no answer and no message, and its reply is waited for at the end", async () => {
  const said: string[] = []
  const real = console.error
  console.error = (text: string) => void said.push(text)
  try {
    const { posted, prompts } = await scene(async (say, type, _posted, later) => {
      say(ask(7))
      await later(READ)
      type("？ is this the right item")
      await Bun.sleep(100)
      type("n")
      await settle()
      // asked as the run ends: the reply is still owed
      type("? what did it cost")
    })
    expect(posted).toEqual([["/runs/run/ask", { question: "is this the right item" }], ["/runs/run/answer", { id: 7, yes: false }], ["/runs/run/ask", { question: "what did it cost" }]])
    // the run's own question is shown again once the reply is out
    expect(prompts).toEqual([QUESTION, QUESTION])
    // printed twice, both times without the escape and the carriage return the model wrote
    expect(said.filter((line) => line.includes("it says 12"))).toEqual(["   [2Kit says 12", "   [2Kit says 12"])
  } finally {
    console.error = real
  }
})

test("a person at a terminal is not given the advice a coding agent gets after a run that ended short", () => {
  const log = spyOn(console, "log").mockImplementation(() => {})
  try {
    const out = new Output(false)
    out.aside = false
    report(out, { ...result, status: "needs", failure: "person_only", text: "the iPhone is locked" })
    expect(String(log.mock.calls[0]![0])).toContain("The iPhone is locked")
    expect(String(log.mock.calls[0]![0])).not.toContain(PERSON_ONLY)
  } finally {
    log.mockRestore()
  }
})

test("only a run that ends as done exits 0: needs (a goal the planner did not confirm done) exits 1", () => {
  expect(report(new Output(true), result)).toBe(0)
  expect(report(new Output(true), { ...result, status: "needs", text: "the planner could not check the screen against the goal, so Manina can't say it is done" })).toBe(1)
})

test("a requested step limit returns the cap and the last screen without prompting a replay", () => {
  const log = console.log
  let reply = ""
  console.log = (line: string) => void (reply = line)
  try {
    expect(report(new Output(true), { ...result, status: "max_steps", failure: "max_steps" }, { screen: ["Settings"], picture: "screen.jpg" }, 1)).toBe(1)
  } finally {
    console.log = log
  }
  expect(JSON.parse(reply).data).toMatchObject({ status: "max_steps", maxSteps: 1, screen: ["Settings"], picture: "screen.jpg" })
  expect(reply).not.toContain(GO_ON)
})

test("a run that ends on a locked iPhone tells the agent to wait for the person, not to start another run", () => {
  const said: string[] = []
  const log = console.log
  console.log = (text: string) => void said.push(text)
  try {
    report(new Output(false), { ...result, status: "needs", failure: "person_only", text: "the iPhone is locked: unlock it on the phone, then give the task again" })
  } finally {
    console.log = log
  }
  expect(said.join("\n")).toContain(PERSON_ONLY)
  expect(said.join("\n")).not.toContain(GO_ON)
})

// The error-recovery review of 2026-12-08: Ctrl-C was listened for only once the run had its id, and a stop that
// failed said nothing, so nobody knew whether the phone was still acting.
test("Ctrl-C pressed before the run has its id stops it once it has, says so, and a stop not sent says what to do", async () => {
  let started = () => {}
  const posted: string[] = []
  const api = {
    async post(path: string) {
      posted.push(path)
      if (path === "/runs") return new Promise((resolve) => (started = () => resolve({ id: "abcdef1234", phone: "p" })))
      throw new Error("the server went away")
    },
    async *events() {
      await Bun.sleep(20)
      yield { type: "end", result: { ...result, status: "stopped" } } satisfies ServerEvent
    },
  } as unknown as Connection
  const said: string[] = []
  const error = console.error
  console.error = (text: string) => void said.push(text)
  try {
    const followed = follow(api, new Output(false), { goal: "g" }, { attended: false })
    await settle()
    process.emit("SIGINT")
    expect(posted).toEqual(["/runs"])
    started()
    expect((await followed).status).toBe("stopped")
  } finally {
    console.error = error
  }
  expect(posted).toEqual(["/runs", "/runs/abcdef1234/stop"])
  expect(said).toEqual([
    "p · g",
    "stopping…",
    "the stop was not sent (the server went away): the phone may still be acting. `manina stop --run abcdef12` stops it from any terminal; `manina ask --run abcdef12` says how far it is.",
  ])
})
