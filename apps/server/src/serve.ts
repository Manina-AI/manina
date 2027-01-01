import { Database } from "bun:sqlite"
import { randomBytes } from "node:crypto"
import { readFileSync, rmSync, writeFileSync, writeSync } from "node:fs"
import { join } from "node:path"
import { configDir, keepModelWarm, logTime, readConfig, runningManinas, VERSION } from "@manina/core"
import { Connection } from "@manina/client"
import type { Health } from "@manina/contracts"
import { createApp, type AppOptions } from "./app.ts"
import { readRemoteConfig } from "./remote.ts"
import { relayUrl } from "./relay.ts"
import { startRelayHost } from "./relay-host.ts"
import { statsHeaders } from "./stats-headers.ts"
import { Scheduler } from "./scheduler.ts"
import { tagLogLines } from "./feedback.ts"
import { rotateLog } from "./logfile.ts"

/** Where a running server is, for the clients on this computer: server.json (0600) in the config dir. */
export interface ServerInfo {
  port: number
  token: string
  pid: number
  version: string
  /** Whether this server runs scheduled intents. */
  schedules: boolean
}

export const serverFile = () => join(configDir(), "server.json")

/**
 * The token follows the # so the browser omits it from its request for the page.
 * Whoever has this address can use the server until it is started again.
 */
export const webAddress = (info: Pick<ServerInfo, "port" | "token">) => `http://127.0.0.1:${info.port}/web/#token=${info.token}`

/**
 * The file `manina web` sends a browser to, which sends it on to the page with the token: only this account can
 * read it, like server.json. It is gone with the server whose token it holds.
 */
export const webDoor = () => join(configDir(), "web.html")

export function readServerInfo(): ServerInfo | undefined {
  try {
    return JSON.parse(readFileSync(serverFile(), "utf8"))
  } catch {
    return undefined
  }
}

export const endpoint = (info: ServerInfo) => ({ url: `http://127.0.0.1:${info.port}`, token: info.token })

/** The server `info` names, with its version and whether it runs schedules, when it answers. */
export async function alive(info: ServerInfo | undefined): Promise<ServerInfo | undefined> {
  if (!info) return undefined
  try {
    const health = await new Connection(endpoint(info), statsHeaders()).get<Health>("/health", AbortSignal.timeout(2000))
    return { ...info, version: health.version, schedules: health.schedules }
  } catch {
    return undefined
  }
}

/**
 * After how many minutes with no request and no task a server that a command started ends itself, giving back
 * Bluetooth and the receiver: 30, or 120 while an iPhone still mirrors (it would have to be chosen again on the
 * phone). `manina serve --idle MINUTES` sets the minutes for both, and a running server follows it; 0 is never.
 * `MANINA_IDLE` where the server starts comes before the setting.
 */
export function idleMinutes(mirroring: boolean, set: string | number | undefined = process.env.MANINA_IDLE || readConfig().idle): number {
  const minutes = set === undefined || set === "" ? NaN : Number(set)
  return Number.isFinite(minutes) && minutes >= 0 ? minutes : mirroring ? 120 : 30
}

/**
 * Run the server until it is told to end: it holds the phones, does the runs, and answers the clients on this
 * computer. It listens on 127.0.0.1 only, and every API request needs the token in server.json. One a
 * command started (`background`) with no schedules to run also ends once nothing has asked it anything for
 * `idleMinutes`: a person's `manina serve` and the login service stay.
 */
/** How often the server asks whether it is to update itself. */
const AUTO_UPDATE_EVERY_MS = 5 * 60_000

export async function serve(options: { schedules?: boolean; port?: number; background?: boolean; update?: AppOptions["update"]; autoUpdate?: (idleMs: number) => Promise<string | undefined> } = {}): Promise<void> {
  // Lines written during a run start with its short id: feedback about it takes them.
  tagLogLines()
  const remoteHost = readRemoteConfig().host
  const preferredPort = options.port ?? (Number(process.env.MANINA_PORT) || (remoteHost?.enabled && remoteHost.localPort ? remoteHost.localPort : 0))
  const schedules = Boolean(options.schedules)
  // One server per config dir: two would both hold the phone.
  const other = readServerInfo()
  if (other && other.pid !== process.pid) {
    if (await alive(other)) {
      console.error(`manina is already serving on http://127.0.0.1:${other.port} (pid ${other.pid}): manina serve --stop ends it`)
      return
    }
  }
  // A server that ends removes server.json: one left by a process that is gone ended without a line of its own.
  const unannounced = other && other.pid !== process.pid && !running(other.pid) ? other : undefined
  // Held until this server ends: one starting at the same moment (before either answers) finds it taken.
  const held = new Database(join(configDir(), "serve.lock"))
  try {
    held.run("BEGIN IMMEDIATE")
  } catch {
    held.close()
    console.error(`manina is already serving${other ? ` (pid ${other.pid})` : ""}: manina serve --stop ends it`)
    return
  }
  // On Windows a server of another config dir, or one started from another session, holds the PC's one Bluetooth
  // radio too: two servers fight over it (links open, but never carry the keyboard). A config dir with no iPhone paired
  // yet is no exception: its server advertises on the same radio to let one pair (a second config dir on our test PC
  // was let start next to the PC's server).
  const rival = process.platform === "win32" ? (await runningManinas()).find((o) => o.what === "server") : undefined
  if (rival) {
    held.close()
    console.error(`another manina server is running on this PC (pid ${rival.pid}, ${rival.path}): it holds the Bluetooth radio. End it first (manina serve --stop where it was started, or taskkill /T /PID ${rival.pid}), then start this one`)
    return
  }
  const token = randomBytes(24).toString("hex")
  let resolveEnded!: () => void
  const ended = new Promise<void>((resolve) => (resolveEnded = resolve))
  // Every way the server ends says why in server.log, once: a server gone with no such line was killed (SIGKILL)
  // or crashed, and the next one says so (`unannounced`).
  let why: string | undefined
  const end = (reason: string) => {
    if (why) return
    why = reason
    console.error(`${logTime()} manina: the server ends: ${reason}`)
    resolveEnded()
  }
  let keep = false
  const leaves = Boolean(options.background) && !schedules
  const effectiveIdle = () => (leaves && !readRemoteConfig().host?.enabled && !relayUrl() ? idleMinutes(phones.mirroring()) : 0)
  const started = Date.now()
  let asked = started
  let scheduler: Scheduler | undefined
  const { app, runs, phones, skydives } = createApp({ token, shutdown: (kept, by) => ((keep = Boolean(kept)), end(`asked to stop${kept ? " (the receivers kept)" : ""}${by ? ` by ${by}` : ""}`)), schedules, started, idle: effectiveIdle, update: options.update, intentsChanged: () => scheduler?.refresh() })
  const serveOptions = {
    hostname: "127.0.0.1",
    fetch: (request: Request, bun: unknown) => {
      // Any request is a use of it: an open page or interface asks every few seconds, so it stays for them.
      asked = Date.now()
      return app.fetch(request, bun as never)
    },
    idleTimeout: 0,
  }
  let server: ReturnType<typeof Bun.serve>
  try {
    server = Bun.serve({ ...serveOptions, port: preferredPort })
  } catch (error) {
    // Remote access forwards to the saved port whoever listens there: another port would leave every remote request,
    // with its token, going to the program that holds it.
    if (!options.port && !process.env.MANINA_PORT && preferredPort !== 0) {
      held.close()
      throw new Error(`port ${preferredPort}, where remote access sends remote agents' requests and their token, is held by another program, so this server does not start. Stop that program, or run \`manina remote off\` and then \`manina remote setup\` for another port and a new token`)
    }
    throw error
  }
  const info: ServerInfo = { port: server.port!, token, pid: process.pid, version: VERSION, schedules }
  writeFileSync(serverFile(), JSON.stringify(info), { mode: 0o600 })
  // server.log turned over when it is big, now and every minute; its first line from this server says which version.
  const log = join(configDir(), "server.log")
  rotateLog(log)
  const rotating = setInterval(() => rotateLog(log), 60_000)
  rotating.unref()
  console.error(`${logTime()} manina ${VERSION} (${process.platform} ${process.arch}) serving on http://127.0.0.1:${server.port} (pid ${process.pid}, started by pid ${process.ppid})`)
  if (unannounced) console.error(`${logTime()} manina: the server before (pid ${unannounced.pid}, ${unannounced.version}) ended without saying why: it was killed (SIGKILL) or crashed`)
  const lastWords = watchLastWords(() => why)
  phones.startPaired()
  // Experimental, off unless MANINA_RELAY names a relay: viewers reach this server through it, end to end encrypted.
  const relay = relayUrl()
  const stopRelay = relay ? startRelayHost(relay, (request) => app.fetch(request), token) : () => {}
  // The model's socket is kept by this server, opened now and kept ready with a fresh token while it runs: the first
  // find or run, and the first one after a pause, does not wait for a connection.
  const stopWarm = keepModelWarm()
  scheduler = schedules ? new Scheduler(runs) : undefined
  scheduler?.start()
  const watch = setInterval(() => {
    const minutes = effectiveIdle()
    if (!minutes || runs.tasks() || Date.now() - asked < minutes * 60_000) return
    end(`nothing asked for ${minutes} minutes (the next command starts it again)`)
  }, 5000)
  // An install made by the installer updates itself once nothing was asked for an hour (`autoUpdate` says when), and
  // not while an iPhone mirrors here: the new version's server starts a receiver of its own, and the phone would have
  // to choose it again on its screen. An iPhone stops mirroring when it locks, which it may do 10 minutes after it was
  // last used (`manina iphone awake`): the update comes then, when starting again costs the phone nothing.
  const updating = setInterval(async () => {
    if (!options.autoUpdate || runs.tasks() || phones.mirroring()) return
    const latest = await options.autoUpdate(Date.now() - asked).catch(() => undefined)
    if (latest) console.error(`${logTime()} manina: nothing asked for an hour and ${latest} is out: updating to it (manina update --auto off stops this)`)
  }, AUTO_UPDATE_EVERY_MS)
  updating.unref()
  // SIGHUP too: by default it ended the server with no line at all.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => end(`${signal} from another program`))
  await ended
  clearInterval(updating)
  clearInterval(watch)
  clearInterval(rotating)
  stopWarm()
  stopRelay()
  scheduler?.stop()
  await runs.stopAll()
  await skydives.close()
  await phones.stop(keep)
  if (readServerInfo()?.pid === process.pid) {
    rmSync(serverFile(), { force: true })
    rmSync(webDoor(), { force: true })
  }
  await server.stop(true)
  held.close()
  lastWords()
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

/**
 * Last words in server.log for what would end the server without one: an error nothing caught (written with its
 * time, then the server ends as before) and the exit itself, with its code. Written straight to stderr's file: at
 * exit nothing waits for a stream. What it returns takes them off again, for a server that ended as it should.
 */
function watchLastWords(why: () => string | undefined): () => void {
  const say = (text: string) => {
    try {
      writeSync(2, `${logTime()} manina: ${text}\n`)
    } catch {}
  }
  let crashed = false
  const uncaught = (error: unknown) => {
    crashed = true
    say(`the server ends on an error nothing caught: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
    process.exit(1)
  }
  const rejected = (error: unknown) => say(`a promise failed with nothing to catch it, the server goes on: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`)
  const exiting = (code: number) => say(`the server process exits with code ${code}${why() || crashed ? "" : " before it said why it ends"}`)
  process.on("uncaughtException", uncaught)
  process.on("unhandledRejection", rejected)
  process.on("exit", exiting)
  return () => {
    process.off("uncaughtException", uncaught)
    process.off("unhandledRejection", rejected)
    process.off("exit", exiting)
  }
}
