import { Database, SQLiteError } from "bun:sqlite"
import { existsSync, openSync, readFileSync, rmSync, statSync } from "node:fs"
import { join } from "node:path"
import { codingAgent, coded, compareVersions, configDir, keptPids, maninasNow, VERSION, writePrivate, type Way } from "@manina/core"
import { Connection } from "@manina/client"
import type { Health } from "@manina/contracts"
import { statsHeaders } from "./stats-headers.ts"
import { remoteEndpoint } from "./remote.ts"
import { alive, endpoint, readServerInfo, type ServerInfo } from "./serve.ts"
import { installService, servicePid, serviceProgram } from "./service.ts"
import { compiled } from "./web.ts"
import { runTask, serverTask, sshWithoutTerminal } from "./windows-task.ts"

/**
 * Said to a server that a program started (a command that needed one, or the login service), not a person: it is
 * not counted as a command in the usage stats.
 */
export const BACKGROUND = "--background"

/**
 * The command that starts this same program as the server: the compiled binary, or bun with the entry file. A
 * program a later `manina update` removed (an agent's `manina mcp` open through two updates) cannot: the install's
 * command starts the version in use instead.
 */
export function serveCommand(schedules = false): string[] {
  const command = [process.execPath, ...(compiled ? [] : [Bun.main]), "serve", BACKGROUND, ...(schedules ? ["--schedules"] : [])]
  return existsSync(process.execPath) ? command : serviceProgram(command)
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
  const connection = await findLocal(way)
  connection.reconnect = () => findLocal(way)
  return connection
}

async function findLocal(way?: Way): Promise<Connection> {
  const now = await current()
  if (now) return new Connection(endpoint(now), statsHeaders(way))
  const info = await alone(start)
  const said = await health(info)
  if (info.version === VERSION && said?.iphones) return new Connection(endpoint(info), statsHeaders(way))
  // One of another version, or of this one from before several iPhones, kept while its task goes on; a newer one, kept.
  const note =
    info.version === VERSION ? "the Manina server running is from before several iPhones: it is replaced once its task ends"
    : newer(info) ? `the Manina server running is ${info.version}, newer than this ${VERSION}: it is used as it is (\`manina serve --restart\` starts this one in its place)`
    : taskGives(info) ? `the scheduled task ${taskGives(info)} starts Manina ${info.version}, not this ${VERSION}: its server is used as it is (to use this one, make the task run this manina, then \`manina serve --restart\`)`
    : !replaceOlder && !(await busy(info)) ? `the Manina server running is ${info.version}, older than this ${VERSION}: it is used as it is, so the iPhone stays linked (\`manina serve --restart\` starts ${VERSION} in its place, and the iPhone links again)`
    : `the Manina server running is ${info.version}, not ${VERSION}: it is replaced once its task ends`
  // Said once for each server it is said of: an agent's every command would else repeat it.
  if (saidOnce(info.pid, note)) process.stderr.write(`manina: ${note}\n`)
  return new Connection(endpoint(info), statsHeaders(way), note, !said?.iphones)
}

/**
 * Connect to the configured remote server (MANINA_URL + MANINA_TOKEN, or saved via `manina remote connect`),
 * or to the local server on this computer, starting it when needed.
 */
export async function connect(way?: Way, noPhone = false): Promise<Connection> {
  const remote = remoteEndpoint()
  if (remote) return new Connection(remote.endpoint, statsHeaders(way))
  return noPhone ? connectNoPhone(way) : connectLocal(way)
}

/**
 * For a command that needs no phone (`connect(way, true)`: `history`, `runs`, `auth`, `model`, `mode`): the server
 * running on this computer, whatever its version, or, when none runs, this process's own server app with no phone in
 * it, gone when the command ends. Such a command never starts a server: one it started beside a server it cannot see (another config dir, or
 * one whose server.json was gone) held the same Bluetooth radio and receivers, and the iPhone stopped mirroring.
 */
async function connectNoPhone(way?: Way): Promise<Connection> {
  const info = await alive(readServerInfo())
  if (info) return new Connection(endpoint(info), statsHeaders(way))
  const { createApp } = await import("./app.ts")
  const token = crypto.randomUUID()
  const { app } = createApp({ token })
  const own = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch })
  own.unref()
  return new Connection({ url: `http://127.0.0.1:${own.port}`, token }, statsHeaders(way))
}

/** Whether the server says a task is going on in it; a server that does not say has none. */
async function busy(info: ServerInfo): Promise<boolean> {
  return Boolean((await health(info))?.tasks)
}

/**
 * A server newer than this command is never replaced by it. Two Manina programs on one computer (an MCP server of one
 * version beside a command line of another) would otherwise replace each other's server on every call, and each
 * replacement restarts Bluetooth: the iPhone drops off and links again, over and over. The newer one stays.
 */
const newer = (info: ServerInfo) => (compareVersions(info.version, VERSION) ?? 0) > 0

/**
 * Whether a command may replace an older server with no task: only one a person typed at a terminal (`manina serve
 * --restart` and `manina update` restart it on purpose). An agent's command, an MCP server's call, a script, or a
 * command that needs no phone (`manina auth`, `model`, `history`) uses the older one as it is: each replacement
 * restarts Bluetooth, and the iPhone drops off and links again in the middle of the agent's work.
 */
let replaceOlder = Boolean(process.stdin.isTTY) && codingAgent() === "none"
export function mayReplaceOlder(on: boolean): void {
  replaceOlder = on
}

/**
 * A Windows scheduled task that starts the server runs the manina it names, whatever version that is. Once this
 * command started the task and got a server of another version back, that version is what the task gives: a server
 * of it is used as it is from then on, not stopped and started again (and waited for) at every call, which dropped
 * the iPhone's Bluetooth each time. The note is this command's version, the task's name and the version it gave.
 */
const taskNote = () => join(configDir(), "task-version.json")

/** Whether `note` about the server of `pid` is new: noted in the config dir, so that the next command does not say it again. */
function saidOnce(pid: number, note: string): boolean {
  const file = join(configDir(), "server-note.json")
  try {
    const was = JSON.parse(readFileSync(file, "utf8"))
    if (was?.pid === pid && was?.note === note) return false
  } catch {}
  try {
    writePrivate(file, JSON.stringify({ pid, note }))
  } catch {}
  return true
}

/** The server running with no task going on in it, if there is one: what `manina update` restarts as the new version. */
export async function idleServer(): Promise<ServerInfo | undefined> {
  const info = await alive(readServerInfo())
  return info && !(await busy(info)) ? info : undefined
}

/** The name of the scheduled task known to give the version `info` is, to a command of this version; else undefined. */
function taskGives(info: ServerInfo): string | undefined {
  try {
    const note = JSON.parse(readFileSync(taskNote(), "utf8"))
    return note.client === VERSION && note.server === info.version && typeof note.task === "string" ? note.task : undefined
  } catch {
    return undefined
  }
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
 * task going on is not replaced: it is the one to use, until a command finds it with none; nor is a newer one (`newer`).
 * What the old one did in the background goes on: one that ran schedules is started with them, by the installed
 * service when it was the service's (it ended cleanly, so the service would not start it again before the next login).
 */
async function start(): Promise<ServerInfo> {
  let info = await current() // another client may have started it while this one waited
  if (info) return info
  const old = await alive(readServerInfo())
  if (old && (newer(old) || taskGives(old) || (!replaceOlder && (await health(old))?.iphones) || (await busy(old)))) return old
  // Another version (`manina update`): an iPhone that mirrors goes on mirroring when the receiver did not change.
  return replace(old, true)
}

/**
 * Start a new server in place of `old` (or of none). What the old one did in the background goes on: one that ran
 * schedules is started with them, by the installed service when it was the service's (it ended cleanly, so the
 * service would not start it again before the next login). `keep`: see `stopServer`.
 */
async function replace(old: ServerInfo | undefined, keep = false): Promise<ServerInfo> {
  const service = old?.schedules && servicePid() === old.pid
  // A Windows scheduled task that keeps the server is started (or waited for) in place of a server of this command's
  // own: that one would run next to the task's, and the two would fight for the Bluetooth radio.
  const task = service ? undefined : serverTask()
  if (!service && !task && sshWithoutTerminal()) throw new Error("no Manina server is running, and one started from this ssh session would run outside the PC's desktop session: start `manina serve` on the PC, or set MANINA_START_SERVER=1 to start it from here anyway")
  if (old) await stopServer(keep)
  const log = join(configDir(), "server.log")
  const before = statSync(log, { throwIfNoEntry: false })?.size ?? 0
  if (service) installService(serveCommand(true))
  else if (task) {
    // Looked at again once an old server is gone: it may have been the task's, whose shell ends a moment after it.
    let now = old ? (serverTask() ?? task) : task
    for (let i = 0; old && now.running && i < 10; i++) await Bun.sleep(500), (now = serverTask() ?? now)
    if (!now.running) runTask(now)
  } else {
    const out = openSync(log, "a", 0o600)
    Bun.spawn(serveCommand(old?.schedules), { stdio: ["ignore", out, out], detached: true, windowsHide: true }).unref()
  }
  // A task's server can take longer: the task starts a shell that starts it.
  let info: ServerInfo | undefined
  for (let i = 0; i < (task ? 600 : START_MS / 100); i++) {
    await Bun.sleep(100)
    if ((info = await current())) {
      if (task) rmSync(taskNote(), { force: true })
      return info
    }
    // The task's server, of the version the task runs: noted (`taskGives`), and used.
    const started = task && (await alive(readServerInfo()))
    if (started && started.pid !== old?.pid && (await health(started))) {
      writePrivate(taskNote(), JSON.stringify({ client: VERSION, task: task.name, server: started.version }))
      return started
    }
  }
  const last = lastLines(log, before, 5)
  const ends = last ? `, which ends:\n${last}` : ""
  const message = task ? `the scheduled task ${task.name} was started, but the Manina server it starts did not answer within a minute: see that task's log, and ${log}${ends}` : `the manina server did not start in ${START_MS / 1000} seconds: see ${log}${ends}`
  throw coded(new Error(message), "server_not_started", "server.start")
}

/**
 * How long a server this command starts may take to answer, in ms. Longer on Windows, where the first start of a
 * new version's programs waits for the antivirus to look at them.
 */
const START_MS = process.platform === "win32" ? 20_000 : 10_000

/** The last `count` lines that are not empty written to a file past `from`, or "": what a person reads first. */
function lastLines(file: string, from: number, count: number): string {
  try {
    return readFileSync(file).subarray(from).toString("utf8").split("\n").filter((line) => line.trim()).slice(-count).map((line) => "  " + line).join("\n")
  } catch {
    return ""
  }
}

/**
 * Start the server again now, whatever its version (`manina serve --restart`): the old one is gone, with its
 * helpers, before the new one starts. The receiver of an iPhone that mirrors is kept running for the new one, which
 * takes it over: the phone mirrors on, and nothing is chosen again on it.
 */
export function restartServer(): Promise<ServerInfo> {
  return alone(async () => replace(await alive(readServerInfo()), true))
}
/** The running server, if there is one. */
export function running(): Promise<ServerInfo | undefined> {
  return alive(readServerInfo())
}

/**
 * Ask the running server to end, and wait until it has, with the helpers it started (Bluetooth, video, receivers).
 * False when none was running; it throws when one stays. `keep`: the receiver of an iPhone that mirrors is left
 * running for the next server (`restartServer`), and is the one thing that stays.
 */
export async function stopServer(keep = false): Promise<boolean> {
  const info = await alive(readServerInfo())
  if (!info) return false
  const helpers = (await maninasNow()).filter((o) => o.ppid === info.pid)
  await new Connection(endpoint(info), statsHeaders()).post("/shutdown", { ...(keep ? { keep } : {}), by: asker() }, AbortSignal.timeout(2000)).catch(() => {})
  // Its process is what has to be gone: a server that is slow to answer is still there.
  for (let i = 0; i < 100 && exists(info.pid); i++) await Bun.sleep(100)
  if (exists(info.pid)) throw new Error(`the manina server did not end (pid ${info.pid})`)
  // Its helpers end with it (a receiver left behind would be listed twice on the phone, a radio would hold the
  // Bluetooth name), but for the receivers it kept.
  const stays = () => {
    const kept = new Set(keptPids())
    return helpers.filter((o) => exists(o.pid) && !kept.has(o.pid))
  }
  for (let i = 0; i < 50 && stays().length; i++) await Bun.sleep(100)
  const left = stays()
  if (left.length) throw new Error(`the manina server ended, but not its ${left.map((o) => `${o.what} (pid ${o.pid})`).join(", ")}`)
  return true
}

/**
 * This program, as the server it stops writes it in server.log: its pid and version, its command by name (never what
 * follows, a goal may be private) and the program that started it, so a server ended by an agent's cleanup says whose.
 */
export function asker(argv = process.argv.slice(2)): string {
  const command = [argv[0], argv[1]?.startsWith("--") ? argv[1] : undefined].filter(Boolean).join(" ")
  let parent = ""
  if (process.platform !== "win32") {
    try {
      parent = Bun.spawnSync(["ps", "-o", "comm=", "-p", String(process.ppid)], { stderr: "ignore" }).stdout.toString().trim().split("/").pop() ?? ""
    } catch {}
  }
  return `pid ${process.pid} (manina ${VERSION}${command ? ` ${command}` : ""}), started by pid ${process.ppid}${parent ? ` (${parent})` : ""}`
}

function exists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH"
  }
}
