import { expect, test } from "bun:test"
import { ServerError, type Connection } from "@manina/client"
import type { RunResult, ServerEvent } from "@manina/contracts"
import { Output } from "../src/output.ts"
import { follow } from "../src/tasks.ts"

const result: RunResult = { id: "run", at: "", goal: "g", phone: "p", planner: "own", plan: "", status: "done", seconds: 1, steps: [] }
const step: ServerEvent = { type: "step", step: { n: 1, op: "TAP", capture_ms: 1, act_ms: 1 } }

/** A server and a terminal, both scripted: what the run says and when, and what is typed and when. */
function scene(script: (say: (event: ServerEvent) => void, type: (line: string | undefined) => void, posted: [string, any][]) => Promise<void>, refuse?: (path: string) => ServerError | undefined) {
  const posted: [string, any][] = []
  const events: ServerEvent[] = []
  let wakeEvents = () => {}
  const lines: (string | undefined)[] = []
  let wakeLines = () => {}
  const prompts: string[] = []
  const api = {
    async post(path: string, body: unknown) {
      if (path === "/runs") return { id: "run", phone: "p" }
      const error = refuse?.(path)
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
    prompt: (text: string) => void prompts.push(text),
    async readLine() {
      while (lines.length === 0) await new Promise<void>((resolve) => (wakeLines = resolve))
      return lines.shift()
    },
  }
  const done = follow(api, new Output(false), { goal: "g" }, typing)
  const say = (event: ServerEvent) => (events.push(event), wakeEvents())
  const type = (line: string | undefined) => (lines.push(line), wakeLines())
  return script(say, type, posted).then(async () => (say({ type: "end", result }), { result: await done, posted, prompts }))
}

const settle = () => Bun.sleep(20)
const ask = (id: number, final = true): ServerEvent => ({ type: "ask", id, question: "This step sends: Tap Send. Do it?", final })

test("a line typed while the run works is a message, and y typed before a question appears does not answer it", async () => {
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
  expect(prompts).toEqual(["This step sends: Tap Send. Do it? [y/N] "])
})

test("a y that is read just as the question appears is taken as typed before it; a later one answers", async () => {
  const { posted, prompts } = await scene(async (say, type) => {
    say(ask(7))
    await settle()
    type("y")
    await Bun.sleep(450)
    type("open the next one")
    await settle()
    type("y")
    await settle()
  })
  expect(posted).toEqual([["/runs/run/answer", { id: 7, yes: true }]])
  expect(prompts[1]).toStartWith("That was typed before the question")
  expect(prompts[2]).toStartWith("Answer the question first: y or n.")
})

test("a question another client answered is no longer open here: the next line is a message", async () => {
  const { posted } = await scene(async (say, type) => {
    say(ask(7))
    await Bun.sleep(450)
    say(step)
    await settle()
    type("then stop")
    await settle()
  })
  expect(posted).toEqual([["/runs/run/message", { text: "then stop" }]])
})

test("an answer that did not arrive leaves the question open: the retry is an answer, not a message", async () => {
  let failed = false
  const { posted, prompts } = await scene(
    async (say, type) => {
      say(ask(7))
      await Bun.sleep(450)
      type("y")
      await settle()
      type("n")
      await settle()
    },
    (path) => (path.endsWith("/answer") && !failed ? ((failed = true), new ServerError("the server answered 500", 500)) : undefined),
  )
  expect(posted).toEqual([["/runs/run/answer", { id: 7, yes: true }], ["/runs/run/answer", { id: 7, yes: false }]])
  expect(prompts[1]).toStartWith("not answered (the server answered 500).")
})

test("the end of input is a no to the question that waits and to every later one", async () => {
  const { posted } = await scene(async (say, type) => {
    say(ask(7, false))
    await settle()
    type(undefined)
    await settle()
    say(step)
    say(ask(9))
    await settle()
  })
  expect(posted).toEqual([["/runs/run/answer", { id: 7, yes: false }], ["/runs/run/answer", { id: 9, yes: false }]])
})

test("one run after another in the same program: the terminal is read by the second as by the first", async () => {
  for (let n = 0; n < 2; n++) {
    const { posted } = await scene(async (_say, type) => {
      type("message " + n)
      await settle()
    })
    expect(posted).toEqual([["/runs/run/message", { text: "message " + n }]])
  }
})

test("? and a question is asked beside the run at any time, also while the run asks; it is no answer and no message, and its reply is waited for at the end", async () => {
  const said: string[] = []
  const real = console.error
  console.error = (text: string) => void said.push(text)
  try {
    const { posted, prompts } = await scene(async (say, type) => {
      say(ask(7))
      await Bun.sleep(450)
      type("？ is this the right item")
      await Bun.sleep(100)
      type("n")
      await settle()
      // asked as the run ends: the reply is still owed
      type("? what did it cost")
    })
    expect(posted).toEqual([["/runs/run/ask", { question: "is this the right item" }], ["/runs/run/answer", { id: 7, yes: false }], ["/runs/run/ask", { question: "what did it cost" }]])
    // the run's own question is shown again once the reply is out
    expect(prompts).toEqual(["This step sends: Tap Send. Do it? [y/N] ", "This step sends: Tap Send. Do it? [y/N] "])
    // printed twice, both times without the escape and the carriage return the model wrote
    expect(said.filter((line) => line.includes("it says 12"))).toEqual(["   [2Kit says 12", "   [2Kit says 12"])
  } finally {
    console.error = real
  }
})
