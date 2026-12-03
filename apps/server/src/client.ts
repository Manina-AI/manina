import { Database, SQLiteError } from "bun:sqlite"
import { openSync } from "node:fs"
import { join } from "node:path"
import { codingAgent, configDir, statsOffHere, VERSION, type Way } from "@manina/core"
import { Connection, STATS_HEADERS } from "@manina/client"
import type { Health } from "@manina/contracts"
import { readServerInfo, type ServerInfo } from "./serve.ts"
import { installService, servicePid } from "./service.ts"

const endpoint = (info: ServerInfo) => ({ url: `http://127.0.0.1:${info.port}`, token: info.token })

/**
 * What every request of this client tells the server, for the usage stats: the coding agent it runs under, the
 * way in when it uses the phone, and that this client's stats are off, for any reason this program has (its
 * environment, `manina telemetry off`, a build from source with no key). The server it reaches may be another
 * build that has been running since before: from the first request that says so, it sends nothing until it ends.
 */
export function statsHeaders(way?: Way): Record<string, string> {
  const headers: Record<string, string> = { [STATS_HEADERS.agent]: codingAgent() }
  if (way) headers[STATS_HEADERS.way] = way
  if (statsOffHere()) headers[STATS_HEADERS.off] = "1"
  return headers
}

async function alive(info: ServerInfo | undefined): Promise<ServerInfo | undefined> {
  if (!info) return undefined
  try {
    const health = await new Connection(endpoint(info), statsHeaders()).get<Health>("/health", AbortSignal.timeout(2000))
    return { ...info, version: health.version, schedules: health.schedules }
  } catch {
    return undefined
  }
}

/** The command that starts this same program as the server: the compiled binary, or bun with the entry file. */
export function serveCommand(schedules = false): string[] {
  const compiled = !/^bun(\.exe)?$/.test(process.execPath.split(/[\\/]/).pop() ?? "")
  return [process.execPath, ...(compiled ? [] : [Bun.main]), "serve", ...(schedules ? ["--schedules"] : [])]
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
 * service's (it ended cleanly, so the service would not start it again before the next login).
 */
async function start(): Promise<ServerInfo> {
  let info = await current() // another client may have started it while this one waited
  if (info) return info
  const old = await alive(readServerInfo())
  const service = old?.schedules && servicePid() === old.pid
  if (old) await stopServer()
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
