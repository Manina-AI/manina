import { Database, SQLiteError } from "bun:sqlite"
import { openSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { coded, configDir, VERSION, type Way } from "@manina/core"
import { Connection } from "@manina/client"
import type { Health } from "@manina/contracts"
import { statsHeaders } from "./stats-headers.ts"
import { remoteEndpoint } from "./remote.ts"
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

/** The running server of this version, if there is one: one of this version from before several iPhones is not. */
async function current(): Promise<ServerInfo | undefined> {
  const info = await alive(readServerInfo())
  return info?.version === VERSION && (await health(info))?.iphones ? info : undefined
}

function health(info: ServerInfo): Promise<Health | undefined> {
  return new Connection(endpoint(info), statsHeaders()).get<Health>("/health", AbortSignal.timeout(2000)).catch(() => undefined)
}

/**
 * Connect to the server on this computer, starting it when it is not running (or is another version with no task
 * going on). Always targets 127.0.0.1 even when a remote server is configured.
 */
export async function connectLocal(way?: Way): Promise<Connection> {
  const now = await current()
  if (now) return new Connection(endpoint(now), statsHeaders(way))
  const info = await alone(start)
  const said = await health(info)
  if (info.version === VERSION && said?.iphones) return new Connection(endpoint(info), statsHeaders(way))
  // One of another version, or of this one from before several iPhones, kept while its task goes on.
  const note = info.version === VERSION ? "the Manina server running is from before several iPhones: it is replaced once its task ends" : `the Manina server running is ${info.version}, not ${VERSION}: it is replaced once its task ends`
  process.stderr.write(`manina: ${note}\n`)
  return new Connection(endpoint(info), statsHeaders(way), note, !said?.iphones)
}

/**
 * Connect to the configured remote server (MANINA_URL + MANINA_TOKEN, or saved via `manina remote connect`),
 * or to the local server on this computer, starting it when needed.
 */
export async function connect(way?: Way): Promise<Connection> {
  const remote = remoteEndpoint()
  if (remote) return new Connection(remote.endpoint, statsHeaders(way))
  return connectLocal(way)
}

/** Whether the server says a task is going on in it; a server that does not say has none. */
async function busy(info: ServerInfo): Promise<boolean> {
  return Boolean((await health(info))?.tasks)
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
 * Start the server, in place of one of another version, and wait until it answers. One of another version with a
 * task going on is not replaced: it is the one to use, until a command finds it with none. What the old one did in
 * the background goes on: one that ran schedules is started with them, by the installed service when it was the
 * service's (it ended cleanly, so the service would not start it again before the next login).
 */
async function start(): Promise<ServerInfo> {
  let info = await current() // another client may have started it while this one waited
  if (info) return info
  const old = await alive(readServerInfo())
  if (old && (await busy(old))) return old
  const service = old?.schedules && servicePid() === old.pid
  if (old) await stopServer()
  const log = join(configDir(), "server.log")
  const before = statSync(log, { throwIfNoEntry: false })?.size ?? 0
  if (service) installService(serveCommand(true))
  else {
    const out = openSync(log, "a", 0o600)
    Bun.spawn(serveCommand(old?.schedules), { stdio: ["ignore", out, out], detached: true, windowsHide: true }).unref()
  }
  for (let i = 0; i < 100; i++) {
    await Bun.sleep(100)
    if ((info = await current())) return info
  }
  const last = lastLines(log, before, 5)
  throw coded(new Error(`the manina server did not start in 10 seconds: see ${log}${last ? `, which ends:\n${last}` : ""}`), "server_not_started", "server.start")
}

/** The last `count` lines that are not empty written to a file past `from`, or "": what a person reads first. */
function lastLines(file: string, from: number, count: number): string {
  try {
    return readFileSync(file).subarray(from).toString("utf8").split("\n").filter((line) => line.trim()).slice(-count).map((line) => "  " + line).join("\n")
  } catch {
    return ""
  }
}

/** The running server, if there is one. */
export function running(): Promise<ServerInfo | undefined> {
  return alive(readServerInfo())
}

/** Ask the running server to end, and wait until it has. False when none was running; it throws when it stays. */
export async function stopServer(): Promise<boolean> {
  const info = await alive(readServerInfo())
  if (!info) return false
  await new Connection(endpoint(info), statsHeaders()).post("/shutdown", {}, AbortSignal.timeout(2000)).catch(() => {})
  // Its process is what has to be gone: a server that is slow to answer is still there.
  for (let i = 0; i < 100 && exists(info.pid); i++) await Bun.sleep(100)
  if (exists(info.pid)) throw new Error(`the manina server did not end (pid ${info.pid})`)
  return true
}

function exists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH"
  }
}
