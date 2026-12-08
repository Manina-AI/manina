import { expect, test } from "bun:test"
import { ServerError, type Connection } from "@manina/client"
import type { RunResult, ServerEvent } from "@manina/contracts"
import { Output } from "../src/output.ts"
import { follow, report } from "../src/tasks.ts"

const result: RunResult = { id: "run", at: "", goal: "g", phone: "p", planner: "own", plan: "", status: "done", seconds: 1, steps: [] }
const step: ServerEvent = { type: "step", step: { n: 1, op: "TAP", capture_ms: 1, act_ms: 1 } }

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

test("a line read just as a question appears was typed before it", async () => {
  const { posted, prompts } = await scene(async (say, type, _posted, later) => {
    say(ask(7, false))
    // an Enter read a moment after the question appeared, and one read just before the window ends
    await later(1)
    type("")
    await later(398)
    type("")
    // 400 ms: the window is over, what is read now was typed for the question
    await later(1)
    type("open the next one")
    await settle()
    type("")
    await settle()
  })
  expect(posted).toEqual([["/runs/run/answer", { id: 7, yes: true }]])
  const early = "That was typed before the question: answer it now. [Y/n] "
  expect(prompts).toEqual(["This step sends: Tap Send. Do it? [Y/n] ", early, early, "Answer the question first. [Y/n] "])
})

test("an answer typed while the one before it is still on its way is not taken for the next question", async () => {
  const { posted } = await scene(
    async (say, type, _posted, later) => {
      say(ask(7, false))
      await later(READ)
      type("n")
      await settle()
      // typed while the first answer has not arrived: it is judged now, when no question is open to it
      type("n")
      await settle()
      say({ type: "answered", id: 7, yes: false })
      say(step)
      say(ask(9, false))
      await Bun.sleep(350)
    },
    undefined,
    (path) => (path.endsWith("/answer") ? 150 : 0),
  )
  expect(posted).toEqual([["/runs/run/answer", { id: 7, yes: false }]])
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

test("a question another client answered is closed here at once: the next line is a message", async () => {
  const { posted } = await scene(async (say, type, _posted, later) => {
    say(ask(7))
    await later(READ)
    say({ type: "answered", id: 7, yes: true })
    await settle()
    type("then stop")
    await settle()
  })
  expect(posted).toEqual([["/runs/run/message", { text: "then stop" }]])
})

test("a code typed after another client answered its question is not sent to the task as a message", async () => {
  const { posted } = await scene(async (say, type, _posted, later) => {
    say(ask(7))
    await later(READ)
    say({ type: "answered", id: 7, yes: false })
    say(step)
    await settle()
    // the person was still typing the code when the question closed
    type("4821")
    await settle()
    type("carry on with the next one")
    await settle()
  })
  expect(posted).toEqual([["/runs/run/message", { text: "carry on with the next one" }]])
})

test("the end of input while an answer is on its way: when that answer does not arrive it is sent again, and nobody is asked again", async () => {
  let failed = false
  const { posted, prompts } = await scene(
    async (say, type, _posted, later) => {
      say(ask(7, false))
      await later(READ)
      type("y")
      type(undefined)
      // the answer is on its way, fails, and is sent again, all while the run goes on
      await Bun.sleep(300)
    },
    (path) => (path.endsWith("/answer") && !failed ? ((failed = true), new ServerError("the server answered 500", 500)) : undefined),
    (path) => (path.endsWith("/answer") ? 100 : 0),
  )
  expect(posted).toEqual([["/runs/run/answer", { id: 7, yes: true }], ["/runs/run/answer", { id: 7, yes: true }]])
  expect(prompts).toEqual(["This step sends: Tap Send. Do it? [Y/n] "])
})

test("an answer that did not arrive leaves the question open: the retry is an answer, not a message", async () => {
  let failed = false
  const { posted, prompts } = await scene(
    async (say, type, _posted, later) => {
      say(ask(7))
      await later(READ)
      type("4821")
      await settle()
      type("n")
      await settle()
    },
    (path) => (path.endsWith("/answer") && !failed ? ((failed = true), new ServerError("the server answered 500", 500)) : undefined),
  )
  expect(posted).toEqual([["/runs/run/answer", { id: 7, yes: true }], ["/runs/run/answer", { id: 7, yes: false }]])
  expect(prompts[1]).toStartWith("not answered (the server answered 500).")
})

test("the end of input is a no to the question that waits and to every later one, tried again when it does not arrive", async () => {
  let failed = false
  const { posted } = await scene(
    async (say, type) => {
      say(ask(7, false))
      await settle()
      type(undefined)
      // the no fails and is sent again before the run moves on
      await Bun.sleep(100)
      say(step)
      say(ask(9))
      await settle()
    },
    (path) => (path.endsWith("/answer") && !failed ? ((failed = true), new ServerError("the server answered 500", 500)) : undefined),
  )
  expect(posted).toEqual([["/runs/run/answer", { id: 7, yes: false }], ["/runs/run/answer", { id: 7, yes: false }], ["/runs/run/answer", { id: 9, yes: false }]])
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

test("only a run that ends as done exits 0: needs (a goal the planner did not confirm done) exits 1", () => {
  expect(report(new Output(true), result)).toBe(0)
  expect(report(new Output(true), { ...result, status: "needs", text: "the planner could not check the screen against the goal, so Manina can't say it is done" })).toBe(1)
})

test("a run on iphone:any says which iPhone it took when it starts and when it ends, and --json has it as chosen", async () => {
  const api = {
    post: async () => ({ id: "run", phone: "iPhone (iPhone 12)", chosen: "iphone:twelve" }),
    async *events() {
      yield { type: "end", result } satisfies ServerEvent
    },
  } as unknown as Connection
  const said: string[] = []
  const [log, error] = [console.log, console.error]
  console.log = console.error = (text: string) => void said.push(text)
  try {
    const followed = await follow(api, new Output(false), { goal: "g", phone: "iphone:any" }, { attended: false })
    expect(followed).toEqual({ ...result, chosen: "iphone:twelve" })
    report(new Output(false), followed)
    report(new Output(true), followed)
    // Without iphone:any nothing is added.
    report(new Output(false), result)
  } finally {
    ;[console.log, console.error] = [log, error]
  }
  expect(said).toEqual([
    "iphone:twelve · iPhone (iPhone 12) · g",
    "done · 0 steps · 1s · run run · on iphone:twelve",
    JSON.stringify({ status: "ok", data: { ...result, chosen: "iphone:twelve" } }),
    "done · 0 steps · 1s · run run",
  ])
})

// The new-user test of 2026-12-08: `4 SWIPE_UP  点右侧"点赞"按钮` read as a Like that never happened, a number in
// the step's times was typed as the code, and a step that took ten seconds left the terminal silent.
test("a step says what was done before the plan line it was for, and a long silence says which step it is on", async () => {
  const events: ServerEvent[] = [
    { type: "plan", plan: "1. 向上滑\n2. 点右侧\"点赞\"按钮" },
    { type: "step", step: { n: 1, op: "SWIPE_UP", text: '点右侧"点赞"按钮', capture_ms: 7158, act_ms: 2261 } },
  ]
  let release = () => {}
  const api = {
    get: async () => ({ providers: [{ id: "manina", connected: true }], config: {} }),
    post: async () => ({ id: "run", phone: "p" }),
    async *events() {
      yield* events
      await new Promise<void>((resolve) => (release = resolve))
      yield { type: "end", result: { ...result, status: "max_steps", steps: [step.step] } } satisfies ServerEvent
    },
  } as unknown as Connection
  const said: string[] = []
  const [log, error] = [console.log, console.error]
  console.log = console.error = (text: string) => void said.push(text)
  try {
    const running = follow(api, new Output(false), { goal: "g" }, { attended: true, quietMs: 30, readLine: () => new Promise(() => {}), prompt: () => {} })
    while (!said.some((line) => line.includes("working on"))) await Bun.sleep(10)
    release()
    report(new Output(false), await running)
  } finally {
    ;[console.log, console.error] = [log, error]
  }
  expect(said).toEqual([
    "p · g",
    // with only the Manina account, a question in words would be refused: only ? alone is offered
    "  (while it runs: type a message to change the task, or ? to see how far it is)",
    'plan:\n   1. 向上滑\n   2. 点右侧"点赞"按钮',
    ' 1 swiped up      for: 点右侧"点赞"按钮',
    "   working on step 2…",
    "step limit · 1 step · 1s · run run\nIt took 1 step without finishing. Look at the phone; if it was getting there, run it again with a higher --max-steps.\nNot what you expected? Tell the developers: manina feedback run",
  ])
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

test("with --json a run that was not done says error outside, as its exit code does, and keeps its own ending inside", () => {
  const said: string[] = []
  const log = console.log
  console.log = (text: string) => void said.push(text)
  try {
    expect(report(new Output(true), { ...result, status: "max_steps" })).toBe(1)
  } finally {
    console.log = log
  }
  const printed = JSON.parse(said[0]!)
  expect([printed.status, printed.data.status, printed.error.split("\n")[0]]).toEqual(["error", "max_steps", "step limit · 0 steps · 1s · run run"])
})
