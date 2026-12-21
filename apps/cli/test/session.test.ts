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
      if (path.startsWith("/history")) return { runs: [result()] }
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
      if (path === "/feedback") return (body as any).send ? { sent: { id: "fb-1", via: "feedback" } } : { draft: { words: (body as any).words, run: { id: "run-1", goal: "g", status: "done", steps: 1, notes: 0 }, logLines: 3, screenshot: false, about: "Manina 1.2.3" } }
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
  expect(posts()[0]).toEqual(["POST", "/runs", { goal: "Open Settings and go to Wi-Fi", phone: "auto", attended: true }])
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
  expect(session.view.ended).toEqual({ goal: "Open Settings and go to Wi-Fi", phone: "Pixel", plan: "1. Open Settings\n2. Tap Wi-Fi", status: "done", text: undefined, steps: 1, seconds: 12, id: "run-1", feedback: expect.stringContaining("github.com") })
  expect(session.view.lines.find((line) => line.kind === "step")!.step).toMatchObject({ n: 1, op: "OPEN" })
  expect(session.view.lines.at(-1)!.status).toBe("done")
  expect(texts()).toEqual([
    "info: manina 1.2.3 · type a goal, or /help",
    "goal: Open Settings and go to Wi-Fi",
    "plan: plan:\n   1. Open Settings\n   2. Tap Wi-Fi",
    'step:  1 Open Settings',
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
    "done: done · 1 step · 12s · run run-1\nWrong result? Tell the developers: /feedback",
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

test("/feedback shows what goes and Enter alone sends it; a goal typed instead lets it go", async () => {
  const { session, posts } = server()
  await session.open()
  await session.submit("/feedback it tapped the wrong row")
  expect(session.view.feedback).toBe(true)
  await session.submit("")
  expect(posts().filter(([, path]) => path === "/feedback").map(([, , body]) => (body as any).send ?? false)).toEqual([false, true])
  expect(session.view.feedback).toBeUndefined()
  await session.submit("/feedback")
  await session.submit("Open Wi-Fi")
  await session.submit("")
  expect(posts().filter(([, path]) => path === "/feedback")).toHaveLength(3)
})

test("opened with nobody signed in, Enter signs in through the browser and the steps to connect a phone follow", async () => {
  let signedIn = false
  const opened: string[] = []
  const posts: string[] = []
  const api = {
    async get(path: string) {
      if (path === "/auth") return { providers: [{ id: "manina", name: "Manina", method: "browser", connected: signedIn }, { id: "google", name: "Google", method: "key", connected: true }], config: {} }
      if (path === "/devices") return { devices: [], problems: [], mac: {} }
      if (path === "/runs") return { runs: [] }
      if (path === "/auth/manina/login?attempt=7") return (signedIn = true) && { state: "done", email: "a@b.c" }
      if (path === "/account") return { freeCredit: { remainingMicroUsd: 2_000_000 } }
      throw new ServerError("no such thing: " + path, 404)
    },
    async post(path: string) {
      posts.push(path)
      return path === "/auth/manina/login" ? { state: "waiting", attempt: 7, url: "https://manina.ai/cli/login" } : {}
    },
  } as unknown as Connection
  const session = new Session(api, { version: "1.2.3", pollMs: 0, signInMs: 1, open: (url) => void opened.push(url) })
  await session.open()
  // The step to sign in comes first: no window to pair is opened yet.
  expect(session.view.signIn).toEqual({})
  expect(posts).toEqual([])
  await session.submit("")
  expect(opened).toEqual(["https://manina.ai/cli/login"])
  expect(session.view.guide).toEqual({ email: "a@b.c", money: "balance unavailable · free credit $2.00" })
  expect(session.view.signIn).toBeUndefined()
  expect(session.view.connect).toBeDefined()
  expect(posts).toEqual(["/auth/manina/login", "/iphone/pair"])
})

test("manina doctor --ask runs the checks the model names on this computer and ends with its answer", async () => {
  const { askDoctor } = await import("../src/ask-doctor.ts")
  const sent: { turns: { tool: string; result: string }[] }[] = []
  const api = {
    async get(path: string) {
      if (path === "/devices") return { devices: [{ id: "iphone", platform: "iphone", name: "Ada's iPhone", state: "connecting", iphone: { name: "main", receiver: "Manina", bluetooth: "powered on", paired: true, keyboard: true, mirroring: false, stage: "", model: "iPhone 15", phoneIp: null, pairingSeconds: 0 } }], problems: [], mac: { app: "Terminal" } }
      throw new ServerError("no such thing: " + path, 404)
    },
    async post(_path: string, body: (typeof sent)[number]) {
      sent.push(structuredClone(body))
      return ["phones", "shell"][body.turns.length] ? { tool: ["phones", "shell"][body.turns.length]! } : { answer: "Choose Screen Mirroring → Manina on the iPhone." }
    },
  } as unknown as Connection
  const notes: string[] = []
  expect(await askDoctor(async () => api, { problem: "it never mirrors", note: (text) => notes.push(text) })).toBe("Choose Screen Mirroring → Manina on the iPhone.")
  // What the phone is called stays here; a check this version does not have is said so, and run by nothing.
  expect(sent[1]!.turns[0]!.result).toContain('"mirroring": false')
  expect(sent[1]!.turns[0]!.result).not.toContain("Ada")
  expect(sent[2]!.turns[1]).toEqual({ tool: "shell", result: "this version of Manina cannot run that check" })
  expect(notes[0]).toBe("reading the phones")
})

test("choosing email while waiting opens the same sign-in without starting a second attempt", async () => {
  const url = "https://manina.ai/cli/login?port=1234&state=test&kinds=firebase,manina&from=cli"
  let starts = 0
  const api = {
    post: async () => ({ state: "waiting", attempt: ++starts, url }),
    get: async () => ({ state: "waiting" }),
  } as unknown as Connection
  const opened: string[] = []
  const session = new Session(api, { version: "test", signInMs: 5, open: (page) => void opened.push(page) })
  const waiting = session.signIn()
  await Bun.sleep(10)
  await session.submit("/login --email")
  session.hideConnect()
  await waiting
  expect(starts).toBe(1)
  expect(opened).toEqual([url, url + "&method=email"])
})

test("stopping the welcome screen while choosing a login method never opens a late browser", async () => {
  const opened: string[] = []
  const api = {
    post: async () => ({ state: "waiting", attempt: 7, url: "https://manina.ai/cli/login" }),
    get: async () => ({ state: "waiting" }),
  } as unknown as Connection
  const session = new Session(api, {
    version: "test", signInMs: 5, open: (url) => void opened.push(url),
    preferEmail: async () => { await Bun.sleep(30); return true },
  })
  const job = session.signIn()
  await Bun.sleep(5)
  session.hideConnect()
  await job
  expect(opened).toEqual([])
})

test("email selected during a slow check takes over the original attempt", async () => {
  const url = "https://manina.ai/cli/login?port=1234&state=test&kinds=firebase,manina&from=cli"
  const opened: string[] = []
  let starts = 0
  const api = {
    post: async () => ({ state: "waiting", attempt: ++starts, url }),
    get: async () => ({ state: "waiting" }),
  } as unknown as Connection
  const session = new Session(api, {
    version: "test", signInMs: 5, open: (page) => void opened.push(page),
    preferEmail: (_, signal) => new Promise((resolve) => signal.addEventListener("abort", () => resolve(false))),
  })
  const job = session.signIn()
  await Bun.sleep(5)
  await session.submit("/login --email")
  await Bun.sleep(5)
  session.hideConnect()
  await job
  expect(starts).toBe(1)
  expect(opened).toEqual([url + "&method=email"])
})

test("a lost server ends the sign-in wait and leaves the welcome screen ready to retry", async () => {
  const stopped: string[] = []
  let offline = true
  const api = {
    post: async () => ({ state: "waiting", attempt: 3, url: "https://manina.ai/cli/login" }),
    get: async () => {
      if (offline) throw new Error("disconnected")
      return { state: "error", error: "stopped" }
    },
    delete: async (path: string) => void stopped.push(path),
  } as unknown as Connection
  const session = new Session(api, { version: "test", signInMs: 1 })
  const waiting = session.signIn()
  await Promise.race([waiting, Bun.sleep(150)])
  offline = false
  await waiting
  expect(stopped).toEqual(["/auth/manina/login?attempt=3"])
  expect(session.view.signIn?.url).toBeUndefined()
  expect(session.view.signIn?.error).toBeTruthy()
})

test("steps to connect an iPhone shown by themselves close once an Android phone is ready", async () => {
  let devices: unknown[] = []
  const api = {
    async get(path: string) {
      if (path === "/auth") return { providers: [{ id: "manina", name: "Manina", method: "browser", connected: true }], config: {} }
      if (path === "/devices") return { devices, problems: [], mac: {} }
      if (path === "/runs") return { runs: [] }
      throw new ServerError("no such thing: " + path, 404)
    },
    async post() {
      return {}
    },
  } as unknown as Connection
  const session = new Session(api, { version: "1.2.3", pollMs: 5 })
  await session.open()
  expect(session.view.connect).toBeDefined()
  devices = [{ id: "abc", platform: "android", name: "Pixel", state: "device" }]
  await Bun.sleep(30)
  expect(session.view.connect).toBeUndefined()
  expect(session.view.lines.at(-1)?.text).toBe("Pixel is ready: type a goal to start.")
  await session.quit()
})
