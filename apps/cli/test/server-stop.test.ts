// A task going on in the server is never ended without a word by a command that restarts or replaces the server
// (the follow-ups of #107): `manina schedule install | uninstall | run`, and any command that meets a server of
// another version. Each server here is a stand-in that notes what it is asked; the login service is one too, so
// nothing is installed or removed on this computer.

import { afterEach, beforeEach, expect, spyOn, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultConfigDir, VERSION } from "@manina/core"
import { configDirIn, connect, waiting } from "@manina/server"
import type { LiveRun } from "@manina/contracts"
import { Output } from "../src/output.ts"
import { schedule, type Service } from "../src/tasks.ts"

const TASK: LiveRun = { id: "r1234567abcdef", at: "2026-12-07T08:00:00.000Z", goal: "Open Settings", phone: "iPhone", steps: 2 }
const WAITING = 'Waiting for the task going on in the Manina server to end first: "Open Settings" (r1234567). Ctrl-C leaves it and the server as they are.'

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
  waiting.every = 1
  const err = spyOn(console, "error").mockImplementation((line) => void said.push(String(line)))
  const log = spyOn(console, "log").mockImplementation((line) => void printed.push(String(line)))
  ends.push(() => (err.mockRestore(), log.mockRestore()))
})

afterEach(() => {
  for (const end of ends.splice(0)) end()
  waiting.every = 1000
})

/**
 * A server in `dir`, named `name` in `asked`. Its process is a `sleep`, which ends at POST /shutdown, as does its
 * server.json. `runs(n)` is what its n-th GET /runs answers: "404" as servers before 0.2.1 do, which have none.
 */
function fake(name: string, dir: string, o: { version?: string; schedules?: boolean; runs?: (n: number) => LiveRun[] | "404"; health?: (n: number) => number } = {}) {
  const process = Bun.spawn(["sleep", "60"])
  const version = o.version ?? VERSION
  const schedules = o.schedules ?? false
  let healths = 0
  let polls = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      asked.push(`${name} ${request.method} ${path}`)
      if (path === "/health") {
        const status = o.health?.(++healths) ?? 200
        return status === 200 ? Response.json({ version, pid: process.pid, schedules }) : Response.json({ error: "not yet" }, { status })
      }
      if (path === "/runs") {
        const runs = o.runs?.(++polls) ?? []
        return runs === "404" ? new Response("404 Not Found", { status: 404 }) : Response.json({ runs })
      }
      if (path === "/shutdown") {
        rmSync(join(dir, "server.json"), { force: true })
        process.kill()
        return Response.json({ ok: true })
      }
      if (path === "/intents") return Response.json({ kind: "local", intents: [] })
      if (path === "/devices") return Response.json({ devices: [], problems: [] })
      return Response.json({ error: "no such thing: " + path }, { status: 404 })
    },
  })
  writeFileSync(join(dir, "server.json"), JSON.stringify({ port: server.port, token: "t", pid: process.pid, version, schedules }), { mode: 0o600 })
  ends.push(() => (process.kill(), server.stop(true)))
  return { pid: process.pid }
}

/** A login service that notes what is done to it, run by the server of `dir` (none installed: undefined). */
function service(dir?: string): Service {
  return {
    install: () => {
      asked.push("install")
      fake("new", configA)
      return "/LaunchAgents/ai.manina.server.plist"
    },
    uninstall: () => void asked.push("uninstall"),
    configDir: () => dir,
  }
}

const noServer = () => Promise.reject(new Error("no server is started here"))
const busyFor = (polls: number) => (n: number) => (n <= polls ? [TASK] : [])

test("schedule uninstall waits for the task going on, then stops the server, then removes the service", async () => {
  fake("a", configA, { runs: busyFor(2) })
  await schedule(new Output(false), ["uninstall"], noServer, service(configA))
  expect(asked).toEqual(["a GET /health", "a GET /runs", "a GET /runs", "a GET /runs", "a POST /shutdown", "uninstall"])
  expect(said).toEqual([WAITING])
  expect(printed).toEqual(["Background schedules removed."])
})

test("with no task going on, schedule uninstall says what main says", async () => {
  fake("a", configA)
  await schedule(new Output(false), ["uninstall"], noServer, service(configA))
  expect(asked).toEqual(["a GET /health", "a GET /runs", "a POST /shutdown", "uninstall"])
  expect([said, printed]).toEqual([[], ["Background schedules removed."]])
})

// #107: the login service runs config B's server, with a task going on, and uninstall is run from config A, which
// has no server.json. Before, the service was removed (which ends B's server) and B was never asked.
test("schedule uninstall asks the server of the config dir the service names, not this one's", async () => {
  fake("b", configB, { runs: busyFor(1) })
  await schedule(new Output(false), ["uninstall"], noServer, service(configB))
  expect(asked).toEqual(["b GET /health", "b GET /runs", "b GET /runs", "b POST /shutdown", "uninstall"])
  expect(said).toEqual([WAITING])
})

// #107: the first GET /health answers 503 and the next 200, with a task going on. Before, a server that did not
// answer once was taken for none, and the service was removed under it.
test("a server whose process is there and does not answer once is asked again before anything ends it", async () => {
  fake("a", configA, { health: (n) => (n === 1 ? 503 : 200), runs: busyFor(1) })
  await schedule(new Output(false), ["uninstall"], noServer, service(configA))
  expect(asked).toEqual(["a GET /health", "a GET /health", "a GET /runs", "a GET /runs", "a POST /shutdown", "uninstall"])
})

// #107: a server of another version, without schedules, with a task going on. Before, install went through
// connect(), which replaced the server (and ended the task) before anything asked it.
test("schedule install keeps a server of another version while its task goes on, waits for it, then installs", async () => {
  fake("old", configA, { version: "0.1.0", runs: busyFor(2) })
  await schedule(new Output(false), ["install"], connect, service())
  expect(asked).toEqual([
    "old GET /health", "old GET /health", "old GET /health", "old GET /runs", "old GET /intents",
    "old GET /health", "old GET /runs", "old GET /runs", "old POST /shutdown", "install", "new GET /health",
  ])
  expect(said).toEqual([
    `A task is going on in the Manina server that is running (0.1.0): this command uses it, and the first command after the task ends starts ${VERSION} in its place.`,
    WAITING,
  ])
  expect(printed).toEqual(["Schedules now run in the background (/LaunchAgents/ai.manina.server.plist). Keep the phone connected and the computer awake."])
})

// #107: a server of version 0.1.0 that runs schedules in the background, with a task going on.
test("schedule run asks only /health of a server that runs schedules, and ends nothing", async () => {
  fake("a", configA, { version: "0.1.0", schedules: true, runs: busyFor(9) })
  const error = await schedule(new Output(false), ["run"], noServer, service()).catch((e) => e)
  expect(error.message).toBe("schedules are already running in the background (manina schedule uninstall removes them)")
  expect(asked).toEqual(["a GET /health"])
})

test("any command that meets a server of another version with a task going on uses it, and says so", async () => {
  fake("old", configA, { version: "0.1.0", runs: busyFor(1) })
  const api = await connect()
  expect(await api.get("/devices")).toEqual({ devices: [], problems: [] })
  expect(asked).toEqual(["old GET /health", "old GET /health", "old GET /health", "old GET /runs", "old GET /devices"])
  expect(said).toEqual([`A task is going on in the Manina server that is running (0.1.0): this command uses it, and the first command after the task ends starts ${VERSION} in its place.`])
})

// Servers before 0.2.1 have no GET /runs: what they answer is Hono's own 404.
test("a server that cannot say whether a task is going on is stopped as before, and that is said", async () => {
  fake("a", configA, { version: "0.2.0", runs: () => "404" })
  await schedule(new Output(false), ["uninstall"], noServer, service(configA))
  expect(asked).toEqual(["a GET /health", "a GET /runs", "a POST /shutdown", "uninstall"])
  expect(said).toEqual(["The Manina server that is running (0.2.0) cannot say whether a task is going on in it: it is stopped all the same, and such a task ends with it."])
})

test("Ctrl-C while schedule uninstall waits leaves the task, the server and the service as they are", async () => {
  const { pid } = fake("a", configA, { runs: () => [TASK] })
  const mark = join(configB, "removed")
  const worker = Bun.spawn([process.execPath, join(import.meta.dir, "schedule-worker.ts")], {
    env: { ...process.env, MANINA_CONFIG_DIR: configA, MARK: mark, DO_NOT_TRACK: "1" },
    stdout: "pipe",
    stderr: "pipe",
  })
  let stderr = ""
  const decoder = new TextDecoder()
  for await (const chunk of worker.stderr) if ((stderr += decoder.decode(chunk)).includes("Ctrl-C leaves")) break
  worker.kill("SIGINT")
  await worker.exited
  expect([stderr.trim(), worker.signalCode]).toEqual([WAITING, "SIGINT"])
  expect(asked.filter((line) => !line.endsWith("GET /runs"))).toEqual(["a GET /health"])
  expect([existsSync(mark), alive(pid)]).toEqual([false, true])
})

test("the config dir of the service's server is read from its plist or unit", () => {
  const plist = "<key>EnvironmentVariables</key><dict><key>PATH</key><string>/bin</string><key>MANINA_CONFIG_DIR</key><string>/tmp/manina-b &#38; c</string></dict>"
  expect(configDirIn(plist)).toBe("/tmp/manina-b & c")
  expect(configDirIn("[Service]\nEnvironment=PATH=/bin\nEnvironment=MANINA_CONFIG_DIR=/tmp/manina-b\n")).toBe("/tmp/manina-b")
  expect(configDirIn("<key>EnvironmentVariables</key><dict><key>PATH</key><string>/bin</string></dict>")).toBe(defaultConfigDir())
})

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
