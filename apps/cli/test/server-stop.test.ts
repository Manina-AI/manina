// `manina schedule install | uninstall | run` stop the server of their config dir. Before that, a step asks it once
// which tasks are going on (GET /runs): in a terminal the command waits for them to end; elsewhere it does what it
// did before and says it ended them. Without a clear answer it does what it did before. Everything after that step
// is main's code, and the tests named "#112 review" hold main's outcome for what the review of #112 found.
//
// Each server is a stand-in that notes what it is asked; the login service is one too (nothing is installed on this
// computer). A stand-in server's process is a `sleep`, which ends at POST /shutdown, as does its server.json.

import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { VERSION } from "@manina/core"
import { connect } from "@manina/server"
import type { LiveRun } from "@manina/contracts"
import { main } from "../src/main.ts"
import { Output } from "../src/output.ts"
import { asking, schedule, type Service } from "../src/tasks.ts"

const TASK: LiveRun = { id: "r1234567abcdef", at: "2026-12-07T08:00:00.000Z", goal: "Open Settings", phone: "iPhone", steps: 2 }
const OTHER: LiveRun = { id: "s7654321fedcba", at: "2026-12-07T08:05:00.000Z", goal: "Check the weather", phone: "iPhone", steps: 0 }
const ASKING: LiveRun = { ...TASK, asking: { id: 3, question: "Turn Wi-Fi off?" } }
const WAITING = 'Waiting for the task going on in the Manina server to end first: "Open Settings" (r1234567). Ctrl-C cancels this command and leaves everything as it is.'
const ENDED = 'This command ended the task going on in the Manina server: "Open Settings" (r1234567).'

let asked: string[]
let said: string[]
let printed: string[]
let configA: string
let configB: string
const ends: (() => void)[] = []

beforeEach(() => {
  asked = []
  said = []
  printed = []
  configA = mkdtempSync(join(tmpdir(), "manina-a-"))
  configB = mkdtempSync(join(tmpdir(), "manina-b-"))
  process.env.MANINA_CONFIG_DIR = configA
  asking.every = 1
  asking.timeout = 50
  const err = spyOn(console, "error").mockImplementation((line) => void said.push(String(line)))
  const log = spyOn(console, "log").mockImplementation((line) => void printed.push(String(line)))
  ends.push(() => (err.mockRestore(), log.mockRestore()))
})

afterEach(() => {
  for (const end of ends.splice(0)) end()
  asking.every = 1000
  asking.timeout = 1000
})

type RunsAnswer = LiveRun[] | number | "hang" | "garbage" | "die"

interface Fake {
  version?: string
  schedules?: boolean
  /** What its n-th GET /runs answers: a list, a status, nothing, no JSON, or nothing ever again (it dies). */
  runs?: (n: number) => RunsAnswer
  health?: (n: number) => number
  /** At POST /shutdown: end (default), stay as it is, or end with a server of this version in its place. */
  shutdown?: "end" | "stay" | "replace"
}

/** A stand-in server in `dir`, named `name` in `asked`. */
function fake(name: string, dir: string, o: Fake = {}) {
  const child = Bun.spawn(["sleep", "60"])
  const version = o.version ?? VERSION
  let healths = 0
  let polls = 0
  const die = () => {
    rmSync(join(dir, "server.json"), { force: true })
    child.kill()
    server.stop(true)
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      asked.push(`${name} ${request.method} ${path}`)
      if (path === "/health") {
        const status = o.health?.(++healths) ?? 200
        return status === 200 ? Response.json({ version, pid: child.pid, schedules: o.schedules ?? false }) : Response.json({ error: "not now" }, { status })
      }
      if (path === "/runs") {
        const runs = o.runs?.(++polls) ?? []
        if (runs === "hang") return new Promise<Response>(() => {})
        if (runs === "garbage") return new Response("<html>", { status: 200 })
        if (runs === "die") return (setTimeout(die, 0), new Promise<Response>(() => {}))
        // Hono's own 404, as servers before GET /runs answer it.
        if (typeof runs === "number") return runs === 404 ? new Response("404 Not Found", { status: 404 }) : Response.json({ error: "not now" }, { status: runs })
        return Response.json({ runs })
      }
      if (path === "/shutdown") {
        if (o.shutdown !== "stay") {
          rmSync(join(dir, "server.json"), { force: true })
          child.kill()
          if (o.shutdown === "replace") fake("new", dir)
        }
        return Response.json({ ok: true })
      }
      if (path === "/intents") return Response.json({ kind: "local", intents: [] })
      if (path === "/devices") return Response.json({ devices: [], problems: [] })
      return Response.json({ error: "no such thing: " + path }, { status: 404 })
    },
  })
  writeFileSync(join(dir, "server.json"), JSON.stringify({ port: server.port, token: "t", pid: child.pid, version, schedules: o.schedules ?? false }), { mode: 0o600 })
  ends.push(() => (child.kill(), server.stop(true)))
  return { pid: child.pid }
}

/** A login service that notes what is done to it. */
function service(o: { failRemove?: boolean } = {}): Service {
  return {
    install: () => {
      asked.push("install")
      fake("new", configA)
      return "/LaunchAgents/ai.manina.server.plist"
    },
    uninstall: () => {
      asked.push("uninstall")
      if (o.failRemove) throw new Error("launchctl: no such file")
    },
  }
}

/** What a server and the service were asked, without the GET /runs of the step before: main asks none. */
const mainLike = () => asked.filter((line) => !line.endsWith("GET /runs"))
const noServer = () => Promise.reject(new Error("no server is started here"))
const busyFor = (polls: number, run = TASK) => (n: number): RunsAnswer => (n <= polls ? [run] : [])
const uninstall = (o: { json?: boolean; attended?: boolean; service?: Service } = {}) =>
  schedule(new Output(o.json ?? false), ["uninstall"], noServer, o.service ?? service(), o.json ? undefined : (o.attended ?? true))

// The step before: no clear answer is what main does.

test("no server: uninstall is main's", async () => {
  await uninstall()
  expect([asked, said, printed]).toEqual([["uninstall"], [], ["Background schedules removed."]])
})

test("a server from before GET /runs, a refusal, no answer in time, or no JSON: uninstall is main's, with a task going on", async () => {
  for (const answer of [404, 503, "hang", "garbage"] as const) {
    asked = []
    fake("a", configA, { runs: (n) => (n === 1 ? answer : [TASK]) })
    await uninstall()
    expect([answer, mainLike(), said, printed.splice(0)]).toEqual([answer, ["uninstall", "a GET /health", "a POST /shutdown"], [], ["Background schedules removed."]])
    expect(asked[0]).toBe("a GET /runs")
  }
})

test("no task going on: uninstall and install are main's, in text and in JSON", async () => {
  fake("a", configA)
  await uninstall()
  expect([mainLike(), said, printed]).toEqual([["uninstall", "a GET /health", "a POST /shutdown"], [], ["Background schedules removed."]])
  expect(asked[0]).toBe("a GET /runs")
  asked = []
  fake("a", configA)
  await schedule(new Output(true), ["install"], connect, service())
  expect([mainLike(), said, printed.slice(1)]).toEqual([
    ["a GET /health", "a GET /intents", "a GET /health", "a POST /shutdown", "install", "new GET /health"],
    [],
    ['{"status":"ok","data":{"service":"/LaunchAgents/ai.manina.server.plist"}}'],
  ])
  expect(asked[0]).toBe("a GET /runs")
})

// In a terminal: wait, then main.

test("in a terminal, uninstall waits for the task going on, then does what main does", async () => {
  fake("a", configA, { runs: busyFor(2) })
  await uninstall()
  expect(asked).toEqual(["a GET /runs", "a GET /runs", "a GET /runs", "uninstall", "a GET /health", "a POST /shutdown"])
  expect([said, printed]).toEqual([[WAITING], ["Background schedules removed."]])
})

test("a task that starts while the command waits is waited for and named; so is one waiting for an answer", async () => {
  const answers: RunsAnswer[] = [[TASK], [OTHER], [OTHER, ASKING], [ASKING], []]
  fake("a", configA, { runs: (n) => answers[n - 1]! })
  await uninstall()
  expect(asked.filter((line) => line === "a GET /runs").length).toBe(5)
  expect(said).toEqual([
    WAITING,
    'Still waiting, for: "Check the weather" (s7654321).',
    'Still waiting, for: "Open Settings" (r1234567), which is waiting for an answer.',
  ])
})

test("a server that refuses once while the command waits is asked again; one that dies lets main go on", async () => {
  fake("a", configA, { runs: (n) => (n === 2 ? 503 : n === 1 ? [TASK] : []) })
  await uninstall()
  expect(asked).toEqual(["a GET /runs", "a GET /runs", "a GET /health", "a GET /runs", "uninstall", "a GET /health", "a POST /shutdown"])
  asked = []
  said = []
  fake("a", configA, { runs: (n) => (n === 1 ? [TASK] : "die") })
  await uninstall()
  expect([asked, said]).toEqual([["a GET /runs", "a GET /runs", "uninstall"], [WAITING]])
})

/** `schedule ARG` in a terminal in a process of its own, Ctrl-C once it says it waits. */
async function ctrlC(arg: string, o: Fake) {
  const { pid } = fake("a", configA, o)
  const mark = join(configB, "service")
  const worker = Bun.spawn([process.execPath, join(import.meta.dir, "schedule-worker.ts"), arg], {
    env: { ...process.env, MANINA_CONFIG_DIR: configA, MARK: mark, DO_NOT_TRACK: "1" },
    stdout: "pipe",
    stderr: "pipe",
  })
  let stderr = ""
  const decoder = new TextDecoder()
  for await (const chunk of worker.stderr) if ((stderr += decoder.decode(chunk)).includes("Ctrl-C cancels")) break
  worker.kill("SIGINT")
  await worker.exited
  return { stderr: stderr.trim(), signal: worker.signalCode, others: asked.filter((line) => line !== "a GET /runs"), service: existsSync(mark), server: alive(pid) }
}

test("Ctrl-C while uninstall waits leaves the task, the server and the service as they are", async () => {
  expect(await ctrlC("uninstall", { runs: () => [TASK] })).toEqual({ stderr: WAITING, signal: "SIGINT", others: [], service: false, server: true })
})

// The review of #112: skipping the wait in the foreground `schedule run` was caught by no test. This server does not
// end at /shutdown, so a run that did not wait fails after main's ten seconds instead of serving.
test("schedule run in a terminal waits too, after main's check of a server that runs schedules", async () => {
  expect(await ctrlC("run", { runs: () => [TASK], shutdown: "stay" })).toEqual({ stderr: WAITING, signal: "SIGINT", others: ["a GET /health"], service: false, server: true })
})

// Not in a terminal: main, and it is said.

test("not in a terminal, uninstall does not wait: it does what main does and says it ended the task", async () => {
  fake("a", configA, { runs: () => [TASK] })
  await uninstall({ attended: false })
  expect([asked, said, printed]).toEqual([["a GET /runs", "uninstall", "a GET /health", "a POST /shutdown"], [ENDED], ["Background schedules removed."]])
})

test("with --json, the tasks it ended are an added field, and nothing waits", async () => {
  fake("a", configA, { runs: () => [TASK] })
  await uninstall({ json: true })
  expect([asked, said]).toEqual([["a GET /runs", "uninstall", "a GET /health", "a POST /shutdown"], []])
  expect(printed).toEqual(['{"status":"ok","data":{"removed":true,"ended":[{"id":"r1234567abcdef","goal":"Open Settings"}]}}'])
})

// #107: a server of version 0.1.0 that runs schedules in the background, with a task going on.
test("schedule run asks only /health of a server that runs schedules, and ends nothing", async () => {
  fake("a", configA, { version: "0.1.0", schedules: true, runs: () => [TASK] })
  const error = await schedule(new Output(false), ["run"], noServer, service(), true).catch((e) => e)
  expect([error.message, asked]).toEqual(["schedules are already running in the background (manina schedule uninstall removes them)", ["a GET /health"]])
})

// The review of #112. Each expected value is what an export of main (c3a12f5) gave for the same scenario, with the
// login service passed in as here (`mainLike` leaves out the step before's GET /runs).

test("#112 review 1: a removal that throws ends with main's error, and the server still running", async () => {
  const { pid } = fake("a", configA)
  const error = await uninstall({ service: service({ failRemove: true }) }).catch((e) => e)
  expect([error.message, mainLike(), printed, alive(pid)]).toEqual(["launchctl: no such file", ["uninstall"], [], true])
})

test("#112 review 2 and 6: without a terminal, a task waiting for an answer does not hold uninstall, nor a later install", async () => {
  fake("a", configA, { runs: () => [ASKING] })
  await uninstall({ attended: false })
  fake("c", configA)
  await schedule(new Output(false), ["install"], connect, service(), false)
  expect(mainLike()).toEqual(["uninstall", "a GET /health", "a POST /shutdown", "c GET /health", "c GET /intents", "c GET /health", "c POST /shutdown", "install", "new GET /health"])
})

test("#112 review 3 and 5: the server of another config dir is never asked, even one that does not answer", async () => {
  fake("b", configB, { runs: () => [TASK] })
  await uninstall()
  fake("b", configB, { health: () => 503 })
  await uninstall()
  expect([asked, printed]).toEqual([["uninstall", "uninstall"], ["Background schedules removed.", "Background schedules removed."]])
})

test("#112 review 4: with --json, a server from before GET /runs is stopped as on main, with main's output", async () => {
  fake("a", configA, { version: "0.2.0", runs: () => 404 })
  await uninstall({ json: true })
  expect([mainLike(), said, printed]).toEqual([["uninstall", "a GET /health", "a POST /shutdown"], [], ['{"status":"ok","data":{"removed":true}}']])
})

test("#112 review 5: a refused GET /runs on an idle server does not fail uninstall", async () => {
  fake("a", configA, { runs: () => 503 })
  await uninstall()
  expect([mainLike(), said, printed]).toEqual([["uninstall", "a GET /health", "a POST /shutdown"], [], ["Background schedules removed."]])
})

test("#112 review 7: a command that meets a server of another version replaces it, as on main", async () => {
  fake("old", configA, { version: "0.1.0", runs: () => [TASK], shutdown: "replace" })
  const api = await connect()
  expect(await api.get("/devices")).toEqual({ devices: [], problems: [] })
  expect([asked, said]).toEqual([["old GET /health", "old GET /health", "old GET /health", "old GET /health", "old POST /shutdown", "new GET /health", "new GET /devices"], []])
})

test("#112 review 8: serve --stop when /health answers 503 then 200 is main's: not running, nothing stopped", async () => {
  const { pid } = fake("a", configA, { health: (n) => (n === 1 ? 503 : 200), runs: () => [TASK] })
  expect(await main(["serve", "--stop"], noServer)).toBe(0)
  expect([asked, printed, alive(pid)]).toEqual([["a GET /health"], ["The server is not running."], true])
})

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
