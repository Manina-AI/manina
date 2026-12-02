import { Database, SQLiteError } from "bun:sqlite"
import { openSync } from "node:fs"
import { join } from "node:path"
import { configDir, VERSION } from "@manina/core"
import type { ServerEvent } from "./runs.ts"
import { readServerInfo, type ServerInfo } from "./serve.ts"
import { installService, servicePid } from "./service.ts"

/** The server refused, with its own words. */
export class ServerError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

/** A connection to the server on this computer. */
export class Connection {
  constructor(private info: ServerInfo) {}

  private fetch(path: string, init: RequestInit = {}) {
    return fetch(`http://127.0.0.1:${this.info.port}${path}`, {
      ...init,
      headers: { Authorization: "Bearer " + this.info.token, ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers },
    })
  }

  private async json<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const res = await this.fetch(path, { method, body: body === undefined ? undefined : JSON.stringify(body), signal })
    const out = (await res.json().catch(() => ({}))) as any
    if (!res.ok) throw new ServerError(out.error ?? `the server answered ${res.status}`, res.status)
    return out as T
  }

  get = <T = any>(path: string, signal?: AbortSignal) => this.json<T>("GET", path, undefined, signal)
  post = <T = any>(path: string, body: unknown = {}, signal?: AbortSignal) => this.json<T>("POST", path, body, signal)
  put = <T = any>(path: string, body: unknown, signal?: AbortSignal) => this.json<T>("PUT", path, body, signal)
  delete = <T = any>(path: string, signal?: AbortSignal) => this.json<T>("DELETE", path, undefined, signal)

  /** The body of a GET as bytes (a picture). */
  async bytes(path: string, signal?: AbortSignal): Promise<Uint8Array> {
    const res = await this.fetch(path, { signal })
    if (!res.ok) throw new ServerError(((await res.json().catch(() => ({}))) as any).error ?? `the server answered ${res.status}`, res.status)
    return res.bytes()
  }

  /** A run's events from its start, until it ends. */
  async *events(runId: string, signal?: AbortSignal): AsyncGenerator<ServerEvent> {
    const res = await this.fetch(`/runs/${runId}/events`, { signal })
    if (!res.ok || !res.body) throw new ServerError("couldn't follow the run", res.status)
    let buffer = ""
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk
      for (let end; (end = buffer.indexOf("\n\n")) >= 0; buffer = buffer.slice(end + 2)) {
        const data = buffer.slice(0, end).split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n")
        if (data) yield JSON.parse(data)
      }
    }
  }
}

async function alive(info: ServerInfo | undefined): Promise<ServerInfo | undefined> {
  if (!info) return undefined
  try {
    const health = await new Connection(info).get<{ version: string; schedules: boolean }>("/health", AbortSignal.timeout(2000))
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
 * stays up after the client leaves: it is what holds the phone.
 */
export async function connect(): Promise<Connection> {
  return new Connection((await current()) ?? (await alone(start)))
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
  await new Connection(info).post("/shutdown", {}, AbortSignal.timeout(2000)).catch(() => {})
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
