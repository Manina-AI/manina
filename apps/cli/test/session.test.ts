import { expect, test } from "bun:test"
import { ServerError, type Connection } from "@manina/client"
import type { RunResult, ServerEvent } from "@manina/contracts"
import { Session } from "@manina/client"

const result = (status: RunResult["status"] = "done"): RunResult => ({ id: "run-1", at: "", goal: "g", phone: "Pixel", planner: "auto", plan: "", status, text: status, seconds: 12, steps: [{ n: 1, op: "TAP", capture_ms: 1, act_ms: 1 }] })

/** A server the interface talks to, scripted: what it holds, and what the task says and when. */
function server(live: { id: string; goal: string; phone: string; at: string; steps: number }[] = [], slow = new Map<string, number>()) {
  const calls: [string, string, any?][] = []
  const events: ServerEvent[] = []
  let wake = () => {}
  let config: Record<string, unknown> = { actor: "mine/seer" }
  let clock = 0
  const api = {
    async get(path: string) {
      calls.push(["GET", path])
      if (path === "/auth") return { providers: [{ id: "mine", name: "Mine", method: "key", connected: true }], config }
      if (path === "/devices") return { devices: [{ id: "abc", platform: "android", name: "Pixel", state: "device" }], problems: [] }
      if (path === "/runs") return { runs: live }
      if (path === "/runs/run-1") return { id: "run-1", at: "", goal: "g", messages: [], phone: "Pixel", plan: "1. Tap", steps: [], phase: "acting", seconds: 3 }
      if (path === "/intents") return { kind: "local", intents: [{ id: "i1", title: "Wi-Fi check", goal: "Open Wi-Fi", steps: "Open Settings", platform: "android", schedule: null, enabled: true }] }
      if (path === "/history") return { runs: [result()] }
      if (path.startsWith("/models")) return { models: [{ id: "mine/seer", name: "Seer", vision: true, chat: true }] }
      throw new ServerError("no such thing: " + path, 404)
    },
    async post(path: string, body?: unknown) {
      await Bun.sleep(slow.get(path) ?? 0)
      calls.push(["POST", path, body])
      if (path === "/runs") {
        live.push({ id: "run-1", goal: (body as any).goal, phone: "Pixel", at: "", steps: 0 })
        return { id: "run-1", phone: "Pixel" }
      }
      if (path.endsWith("/ask")) return { answer: "\u001b[2Jone step in", model: "mine/seer", sawScreen: false }
      if (path.endsWith("/message") && (body as any).text === "refuse me") throw new ServerError("this run has ended", 409)
      return { ok: true }
    },
    async put(path: string, body: any) {
      calls.push(["PUT", path, body])
      return (config = { ...config, ...body })
    },
    async *events() {
      for (;;) {
        while (events.length === 0) await new Promise<void>((resolve) => (wake = resolve))
        const event = events.shift()!
        yield event
        if (event.type === "end") return
      }
    },
  } as unknown as Connection
  const suspended: string[][] = []
  const session = new Session(api, { version: "1.2.3", now: () => clock, code: () => "4821", login: async (args) => void suspended.push(args) })
  session.suspend = (work) => work()
  const say = async (event: ServerEvent) => {
    events.push(event)
    wake()
    await Bun.sleep(5)
  }
  const texts = () => session.view.lines.map((line) => `${line.kind}: ${line.text}`)
  const posts = () => calls.filter(([method]) => method !== "GET")
  return { session, say, texts, posts, calls, suspended, wait: (ms: number) => (clock += ms) }
}

test("only the greeting is marked for omission and the question keeps its own answer-like text", async () => {
  const { session, say } = server()
  await session.submit("/help")
  await session.open()
  // a command is said as it was typed, before its answer
  expect(session.view.lines.map((line) => line.kind)).toEqual(["you", "info", "info"])
  expect(session.view.lines[0]!.text).toBe("/help")
  expect(session.view.lines[0]!.opening).toBeUndefined()
  expect(session.view.lines[2]!.opening).toBe(true)
  await session.submit("Open Settings")
  for (const [id, final] of [false, true].entries()) {
    const question = "First line\nType this literally:  Type 1234 to do it, or n.  y or n"
    await say({ type: "ask", id, final, question })
    expect(session.view.lines.at(-1)).toMatchObject({ question, text: question + (final ? "  Type 4821 to do it, or n." : "  y or n") })
    await say({ type: "answered", id, yes: false })
  }
  await say({ type: "end", result: result() })
})

test("a goal starts a task, its events become lines, and what is typed while it runs is a message, a question about it, or an answer", async () => {
  const { session, say, texts, posts, wait } = server()
  await session.open()
  expect(session.view.status).toBe("Pixel ready · actor mine/seer · planner default · mode ask")
  await session.submit("  Open Settings and go to Wi-Fi ")
  expect(posts()[0]).toEqual(["POST", "/runs", { goal: "Open Settings and go to Wi-Fi", phone: undefined, attended: true }])
  expect(session.view.run).toMatchObject({ id: "run-1", phone: "Pixel", phase: "starting" })
  await say({ type: "planning" })
  expect(session.view.run!.phase).toBe("planning")
  await say({ type: "plan", plan: "1. Open Settings\n2. Tap Wi-Fi" })
  await say({ type: "step", step: { n: 1, op: "OPEN", text: "Open Settings", value: "Settings", capture_ms: 1, act_ms: 1 } })
  expect(session.view.run).toMatchObject({ phase: "acting", steps: 1 })
  // a message, then a question about the task and its progress
  await session.submit("the 5 GHz one")
  await session.submit("? how far")
  await session.submit("?")
  expect(posts().slice(1)).toEqual([["POST", "/runs/run-1/message", { text: "the 5 GHz one" }], ["POST", "/runs/run-1/ask", { question: "how far" }]])
  await say({ type: "message", text: "the 5 GHz one" })
  // a question before a step that sends: only the code is a yes, and only once it can have been read
  await say({ type: "ask", id: 7, question: "This step sends: Tap Send. Do it?", final: true })
  expect(session.view.run!.asking).toMatchObject({ id: 7, code: "4821" })
  await session.submit("4821")
  wait(500)
  await session.submit("y")
  await session.submit("tap the other one")
  await session.submit("？ which one")
  expect(posts().slice(3)).toEqual([["POST", "/runs/run-1/ask", { question: "which one" }]])
  await session.submit("4821")
  expect(posts().at(-1)).toEqual(["POST", "/runs/run-1/answer", { id: 7, yes: true }])
  await say({ type: "answered", id: 7, yes: true })
  expect(session.view.run!.asking).toBeUndefined()
  // the code typed once more, after its question closed: not a message to the task
  await session.submit("4821")
  // what a view sets out in parts, beside the lines: the plan the task is on, and what it would be done with
  expect(session.view.run!.plan).toBe("1. Open Settings\n2. Tap Wi-Fi")
  expect(session.view.setup).toEqual({ phone: "Pixel ready", phoneReady: true, actor: "mine/seer", planner: "default", mode: "ask", connected: true })
  await say({ type: "end", result: result() })
  expect(session.view.run).toBeUndefined()
  // how it ended stays to be shown, with the goal and the plan it was on
  expect(session.view.ended).toEqual({ goal: "Open Settings and go to Wi-Fi", phone: "Pixel", plan: "1. Open Settings\n2. Tap Wi-Fi", status: "done", text: undefined, steps: 1, seconds: 12, id: "run-1" })
  expect(session.view.lines.find((line) => line.kind === "step")!.step).toMatchObject({ n: 1, op: "OPEN" })
  expect(session.view.lines.at(-1)!.status).toBe("done")
  expect(texts()).toEqual([
    "info: manina 1.2.3 · type a goal, or /help",
    "goal: Open Settings and go to Wi-Fi",
    "plan: plan:\n   1. Open Settings\n   2. Tap Wi-Fi",
    'step:  1 opened Settings  for: Open Settings',
    // what the model wrote is shown without the escape that would clear the screen
    "answer: how far\n[2Jone step in\n(mine/seer answered from the steps alone)",
    expect.stringContaining("answer: run-1 · Pixel · g"),
    "you: the 5 GHz one",
    "ask: This step sends: Tap Send. Do it?  Type 4821 to do it, or n.",
    "problem: That was typed before the question: answer it now.",
    "problem: Answer the question first: type 4821 to do it, or n.",
    "problem: Answer the question first: type 4821 to do it, or n.",
    "answer: which one\n[2Jone step in\n(mine/seer answered from the steps alone)",
    "you: yes",
    'problem: no question is waiting: "4821" was not sent',
    "done: done · 1 step · 12s · run run-1",
  ])
  // with no task: a stray answer is not a goal, and a question has nothing to be about
  await session.submit("y")
  await session.submit("? how far")
  expect(texts().slice(-2)).toEqual(['problem: no question is waiting: "y" was not sent', "problem: no task is going on to ask about"])
  expect(posts().length).toBe(5)
})

test("a task that is going on when the interface opens is followed, and can be stopped; a refusal is said, not thrown", async () => {
  const { session, say, texts, posts } = server([{ id: "run-1", goal: "g", phone: "Pixel", at: "", steps: 2 }])
  await session.open()
  expect(session.view.run).toMatchObject({ id: "run-1", goal: "g" })
  expect(texts().at(-1)).toBe("goal: g  (going on since before, on Pixel)")
  expect(session.view.run?.plan).toBe("1. Tap")
  await say({ type: "plan", plan: "1. Look again", why: "replanned" })
  expect(session.view.run?.plan).toBe("1. Look again")
  await session.submit("another goal while one runs is a message to it")
  await session.submit("refuse me")
  expect(texts().at(-1)).toBe("problem: this run has ended")
  await session.submit("/stop")
  expect(posts().at(-1)).toEqual(["POST", "/runs/run-1/stop", undefined])
  await say({ type: "end", result: result("stopped") })
  expect(texts().at(-1)).toBe("problem: stopped · 1 step · 12s · run run-1")
  expect(session.view.run).toBeUndefined()
})

test("the commands: phone, mode, model, intents, history, sign-in with the terminal handed over, and leaving", async () => {
  const { session, texts, posts, calls, suspended } = server()
  await session.open()
  await session.submit("/phone")
  expect(texts().at(-1)).toContain("android  abc")
  await session.submit("/phone iphone")
  expect(session.view.status).toStartWith("iphone · ")
  await session.submit("/phone tablet")
  expect(texts().at(-1)).toBe("problem: /phone android[:SERIAL] | iphone[:NAME] | auto")
  const said = texts().length
  await session.submit("/mode auto")
  expect(posts().at(-1)).toEqual(["PUT", "/config", { mode: "auto" }])
  expect(session.view.status).toEndWith("mode auto")
  // a command that only sets something says nothing: the view shows the setting
  expect(texts().length).toBe(said)
  await session.submit("/mode sometimes")
  expect(texts().at(-1)).toBe("problem: /mode ask | auto | always")
  await session.submit("/model planner mine/seer")
  // only what was chosen is sent: the mode is whatever it is by now, changed here or elsewhere
  expect(posts().at(-1)).toEqual(["PUT", "/config", { planner: "mine/seer" }])
  await session.submit("/model list mine")
  expect(calls.at(-1)).toEqual(["GET", "/models?provider=mine"])
  expect(texts().at(-1)).toContain("mine/seer")
  await session.submit("/history")
  expect(texts().at(-1)).toContain("done")
  await session.submit("/login openai-codex")
  expect(suspended).toEqual([["openai-codex"]])
  // an intent runs with its own steps, on the phone chosen here
  await session.submit("/run wi-fi check")
  expect(posts().at(-1)).toEqual(["POST", "/runs", { goal: "Open Wi-Fi", steps: "Open Settings", phone: "iphone", intentId: "i1", attended: true }])
  await session.submit("/nothing")
  expect(texts().at(-1)).toBe("problem: no command /nothing: /help")
  await session.submit("/schedule")
  expect(texts().at(-1)).toBe("problem: no such thing: /schedule")
  await session.submit("/quit")
  expect(session.view.quit).toBe(true)
})

test("an answer counts only when it was typed after the question was there, and it goes in its turn and once", async () => {
  const slow = new Map<string, number>([["/runs/run-1/message", 120]])
  const { session, say, texts, posts, wait } = server([], slow)
  await session.open()
  await session.submit("a goal")
  await say({ type: "step", step: { n: 1, op: "TAP", capture_ms: 1, act_ms: 1 } })
  // a y typed while the task was working, and Enter pressed long after the question came
  const typedAt = wait(0)
  await say({ type: "ask", id: 7, question: "Manina isn't sure: TAP. Do it?" })
  wait(5000)
  await session.submit("y", typedAt)
  expect(texts().at(-1)).toBe("problem: That was typed before the question: answer it now.")
  expect(posts().length).toBe(1)
  await say({ type: "answered", id: 7, yes: false })
  // a correction that is slow to arrive, then an answer to the next question: the answer does not overtake it
  await say({ type: "step", step: { n: 2, op: "TAP", capture_ms: 1, act_ms: 1 } })
  void session.submit("not that one")
  await say({ type: "ask", id: 9, question: "Manina isn't sure: TAP. Do it?" })
  wait(1000)
  const answered = session.submit("y")
  // typed again before the first has arrived: the question takes one answer
  await session.submit("y")
  expect(texts().at(-1)).toBe('problem: no question is waiting: "y" was not sent')
  await answered
  expect(posts().slice(1)).toEqual([["POST", "/runs/run-1/message", { text: "not that one" }], ["POST", "/runs/run-1/answer", { id: 9, yes: true }]])
  await say({ type: "end", result: result() })
})

test("leaving sends what was typed and taken first; a task that is starting is not idle; the task followed is not followed again", async () => {
  const slow = new Map<string, number>([["/runs/run-1/message", 100], ["/runs", 80]])
  const { session, say, texts, posts } = server([], slow)
  await session.open()
  const starting = session.submit("a goal")
  await Bun.sleep(10)
  // the server has not answered yet: nothing typed now starts a second task, and there is something to stop soon
  expect(session.view.run).toMatchObject({ id: "", phase: "starting" })
  await session.submit("another goal")
  await session.submit("/stop")
  expect(texts().slice(-3)).toEqual(["problem: the task is starting: say it again when its first line is here", "you: /stop", "problem: the task is starting: stop it when its first line is here"])
  await starting
  expect(posts().filter(([, path]) => path === "/runs").length).toBe(1)
  // following the task that is already followed would leave it first, and a task left by its last follower while it asks is answered no
  await say({ type: "ask", id: 7, question: "Do it?" })
  await session.submit("/follow run-1")
  expect(texts().at(-1)).toBe("info: that task is the one followed here")
  expect(session.view.run!.asking).toMatchObject({ id: 7 })
  await say({ type: "answered", id: 7, yes: true })
  void session.submit("first")
  void session.submit("second")
  await session.submit("/quit")
  expect(session.view.quit).toBe(true)
  expect(posts().slice(-2)).toEqual([["POST", "/runs/run-1/message", { text: "first" }], ["POST", "/runs/run-1/message", { text: "second" }]])
})

test("a failed start or a lost stream never inherits the preceding ending", async () => {
  let starts = 0
  let release!: () => void
  const waiting = new Promise<void>((resolve) => { release = resolve })
  const session = new Session({
    async post() {
      if (++starts === 2) throw new Error("could not start")
      return { id: "run-" + starts, phone: "iPhone" }
    },
    async *events(id: string) {
      if (id === "run-1") yield { type: "end", result: result() }
      else await waiting
    },
  } as unknown as Connection, { version: "test" })
  await session.submit("first")
  await Bun.sleep(0)
  expect(session.view.ended?.goal).toBe("first")
  await session.submit("second")
  expect(session.view.ended).toBeUndefined()
  expect(session.view.lines.at(-1)).toMatchObject({ kind: "problem", text: "could not start" })
  await session.submit("third")
  expect(session.view.run).toMatchObject({ goal: "third", plan: "" })
  release()
  await Bun.sleep(0)
  expect(session.view.run).toBeUndefined()
  expect(session.view.ended).toBeUndefined()
  expect(session.view.lines.at(-1)?.text).toStartWith("lost the task")
})

test("a message shows at once as waiting, one the task ended before taking is said, and quick commands each answer under their own line", async () => {
  const slow = new Map<string, number>([["/runs/run-1/message", 50]])
  const { session, say, texts } = server([], slow)
  await session.open()
  await session.submit("a goal")
  const sent = session.submit("the 5 GHz one")
  expect(session.view.run!.queued).toEqual(["the 5 GHz one"])
  await sent
  await say({ type: "message", text: "the 5 GHz one" })
  expect(session.view.run!.queued).toEqual([])
  // a note reads from the left edge; the commands it names for an agent are not a person's to run
  await say({ type: "note", text: `the phone couldn't: no candidate starts "拍得真好" (saw: none): look at the field with \`manina screen\`, and type what is missing in shorter parts` })
  expect(texts().at(-1)).toBe(`note: the phone couldn't: no candidate starts "拍得真好" (saw: none)`)
  await say({ type: "end", result: { ...result("max_steps"), late: ["go back"] } })
  expect(texts().slice(-2)).toEqual(["problem: step limit · 1 step · 12s · run run-1\nIt took 1 step without finishing. Look at the phone; if it was getting there, run it again.\nNot what you expected? Tell the developers: /feedback run-1", 'problem: too late, the task had ended: not done "go back"'])
  void session.submit("/intents")
  void session.submit("/runs")
  await session.submit("/history")
  expect(session.view.lines.slice(-6).map((line) => line.kind + ": " + line.text.split("\n")[0])).toEqual([
    "you: /intents",
    "info: Wi-Fi check          Open Wi-Fi",
    "you: /runs",
    expect.stringMatching(/^info: run-1/),
    "you: /history",
    expect.stringMatching(/^info: run-1 /),
  ])
})

test("/help in a browser leaves out what does nothing there", async () => {
  const session = new Session({} as Connection, { version: "test" })
  await session.submit("/help")
  const rows = session.view.lines.at(-1)!.table!.map(([what]) => what)
  expect(rows).toContain("Esc twice, /stop")
  expect(rows).not.toContain("/quit")
  expect(rows).not.toContain("/login [PROVIDER]")
})
