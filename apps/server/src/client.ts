import { Database, SQLiteError } from "bun:sqlite"
import { openSync } from "node:fs"
import { join } from "node:path"
import { configDir, VERSION, type Way } from "@manina/core"
import { Connection, printable, ServerError } from "@manina/client"
import type { LiveRun, LiveRuns } from "@manina/contracts"
import { statsHeaders } from "./stats-headers.ts"
import { alive, endpoint, readServerInfo, type ServerInfo } from "./serve.ts"
import { installService, servicePid } from "./service.ts"
import { compiled } from "./web.ts"

/**
 * Said to a server that a program started (a command that needed one, or the login service), not a person: it is
 * not counted as a command in the usage stats.
 */
export const BACKGROUND = "--background"

/** The command that starts this same program as the server: the compiled binary, or bun with the entry file. */
export function serveCommand(schedules = false): string[] {
  return [process.execPath, ...(compiled ? [] : [Bun.main]), "serve", BACKGROUND, ...(schedules ? ["--schedules"] : [])]
}

/** The running server of this version, if there is one. */
async function current(): Promise<ServerInfo | undefined> {
  const info = await alive(readServerInfo())
  return info?.version === VERSION ? info : undefined
}

/**
 * Connect to the server on this computer, starting it when it is not running (or is another version). It
 * stays up after the client leaves: it is what holds the phone. Each request carries `statsHeaders`, the first
 * one (whether it is running) too.
 */
export async function connect(way?: Way): Promise<Connection> {
  return new Connection(endpoint((await current()) ?? (await alone(start))), statsHeaders(way))
}

/**
 * One client at a time starts the server: two at once would start two, each holding the phone. The lock is a
 * write transaction on a database in the config dir, which ends with the process that holds it.
 */
async function alone<T>(work: () => Promise<T>): Promise<T> {
  using db = new Database(join(configDir(), "start.lock"))
  for (;;) {
    try {
      db.run("BEGIN IMMEDIATE")
      return await work()
    } catch (error) {
      if (!(error instanceof SQLiteError) || error.code !== "SQLITE_BUSY") throw error
      await Bun.sleep(100)
    }
  }
}

/**
 * Start the server, in place of one of another version, and wait until it answers. What the old one did in the
 * background goes on: one that ran schedules is started with them, by the installed service when it was the
 * service's (it ended cleanly, so the service would not start it again before the next login). While a task goes
 * on in the old one, it is kept, and used: the first command after the task ends replaces it.
 */
async function start(): Promise<ServerInfo> {
  let info = await current() // another client may have started it while this one waited
  if (info) return info
  const old = await alive(readServerInfo())
  const service = old?.schedules && servicePid() === old.pid
  if (old && (await stop(old, "keep", aside)) === "kept") {
    aside(`A task is going on in the Manina server that is running (${old.version}): this command uses it, and the first command after the task ends starts ${VERSION} in its place.`)
    return old
  }
  if (service) installService(serveCommand(true))
  else {
    const log = openSync(join(configDir(), "server.log"), "a", 0o600)
    Bun.spawn(serveCommand(old?.schedules), { stdio: ["ignore", log, log], detached: true }).unref()
  }
  for (let i = 0; i < 100; i++) {
    await Bun.sleep(100)
    if ((info = await current())) return info
  }
  throw new Error(`the manina server did not start: see ${join(configDir(), "server.log")}`)
}

/** The running server, if there is one. */
export function running(): Promise<ServerInfo | undefined> {
  return alive(readServerInfo())
}

/** A line for the person, beside what the command prints. */
export type Say = (line: string) => void
const aside: Say = (line) => console.error(printable(line))

/** How long a stop that waits for the tasks going on in a server waits before it asks again (a test shortens it). */
export const waiting = { every: 1000 }

/**
 * Ask the running server (of this config dir, or of `dir`) to end, and wait until it has. False when none was
 * running; it throws when it stays. `tasks` says what becomes of the tasks going on in it: "end" ends them with it
 * (`manina serve --stop`); "wait" waits until there are none, saying once which it waits for, and only then asks
 * it to end. A task that starts in the moment between its last look and the end is not waited for.
 */
export async function stopServer(tasks: "end" | "wait", say: Say = aside, dir?: string): Promise<boolean> {
  const info = await answering(readServerInfo(dir))
  if (!info) return false
  return (await stop(info, tasks, say)) === "stopped"
}

/**
 * The server a server.json names, when it answers. One whose process is there and does not answer is asked twice
 * more: a server that is slow for a moment is not taken for gone (and what ends it unasked, as the login service
 * does when it is removed, would end a task in it).
 */
async function answering(file: ServerInfo | undefined): Promise<ServerInfo | undefined> {
  for (let i = 0; ; i++) {
    const info = await alive(file)
    if (info || !file || !exists(file.pid) || i === 2) return info
    await Bun.sleep(waiting.every)
  }
}

/** The tasks going on in a server; undefined when it cannot say (servers before 0.2.1 have no `GET /runs`). */
async function goingOn(info: ServerInfo): Promise<LiveRun[] | undefined> {
  try {
    return (await new Connection(endpoint(info), statsHeaders()).get<LiveRuns>("/runs", AbortSignal.timeout(2000))).runs
  } catch (error) {
    if (error instanceof ServerError && error.status === 404) return undefined
    if (!exists(info.pid)) return [] // it ended meanwhile
    throw new Error(`the manina server did not say whether a task is going on in it: ${error instanceof Error ? error.message : error}`)
  }
}

const named = (run: LiveRun) => `"${run.goal.length > 60 ? run.goal.slice(0, 59) + "…" : run.goal}" (${run.id.slice(0, 8)})`

/**
 * End the server `info` names after its tasks, as `tasks` says (see `stopServer`); "keep" leaves it running while
 * a task goes on in it. The look at its tasks is right before it is asked to end.
 */
async function stop(info: ServerInfo, tasks: "end" | "wait" | "keep", say: Say): Promise<"stopped" | "kept"> {
  for (let told = false; tasks !== "end"; told = true) {
    const going = await goingOn(info)
    if (!going) say(`The Manina server that is running (${info.version}) cannot say whether a task is going on in it: it is stopped all the same, and such a task ends with it.`)
    if (!going?.length) break
    if (tasks === "keep") return "kept"
    if (!told) say(`Waiting for ${going.length === 1 ? "the task" : "the tasks"} going on in the Manina server to end first: ${going.map(named).join(", ")}. Ctrl-C leaves ${going.length === 1 ? "it" : "them"} and the server as they are.`)
    await Bun.sleep(waiting.every)
  }
  await new Connection(endpoint(info), statsHeaders()).post("/shutdown", {}, AbortSignal.timeout(2000)).catch(() => {})
  // Its process is what has to be gone: a server that is slow to answer is still there.
  for (let i = 0; i < 100 && exists(info.pid); i++) await Bun.sleep(100)
  if (exists(info.pid)) throw new Error(`the manina server did not end (pid ${info.pid})`)
  return "stopped"
}

function exists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH"
  }
}
