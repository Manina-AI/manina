import { randomBytes } from "node:crypto"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { configDir, readConfig, VERSION } from "@manina/core"
import { Connection } from "@manina/client"
import type { Health } from "@manina/contracts"
import { createApp } from "./app.ts"
import { statsHeaders } from "./stats-headers.ts"
import { Scheduler } from "./scheduler.ts"
import { tagLogLines } from "./feedback.ts"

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
export async function serve(options: { schedules?: boolean; port?: number; background?: boolean } = {}): Promise<void> {
  // Lines written during a run start with its short id: feedback about it takes them.
  tagLogLines()
  const port = options.port ?? (Number(process.env.MANINA_PORT) || 0)
  const schedules = Boolean(options.schedules)
  // One server per config dir: two would both hold the phone.
  const other = readServerInfo()
  if (other && other.pid !== process.pid) {
    if (await alive(other)) {
      console.error(`manina is already serving on http://127.0.0.1:${other.port} (pid ${other.pid}): manina serve --stop ends it`)
      return
    }
  }
  const token = randomBytes(24).toString("hex")
  let end!: () => void
  const ended = new Promise<void>((resolve) => (end = resolve))
  const leaves = Boolean(options.background) && !schedules
  const started = Date.now()
  let asked = started
  const { app, runs, phones } = createApp({ token, shutdown: end, schedules, started, idle: () => (leaves ? idleMinutes(phones.mirroring()) : 0) })
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    fetch: (request, bun) => {
      // Any request is a use of it: an open page or interface asks every few seconds, so it stays for them.
      asked = Date.now()
      return app.fetch(request, bun)
    },
    idleTimeout: 0,
  })
  const info: ServerInfo = { port: server.port!, token, pid: process.pid, version: VERSION, schedules }
  writeFileSync(serverFile(), JSON.stringify(info), { mode: 0o600 })
  console.error(`manina ${VERSION} serving on http://127.0.0.1:${server.port}`)
  phones.startPaired()
  const scheduler = schedules ? new Scheduler(runs) : undefined
  scheduler?.start()
  const watch = setInterval(() => {
    const minutes = leaves ? idleMinutes(phones.mirroring()) : 0
    if (!minutes || runs.tasks() || Date.now() - asked < minutes * 60_000) return
    console.error(`manina: nothing asked for ${minutes} minutes, the server ends (the next command starts it again)`)
    end()
  }, 5000)
  process.on("SIGINT", end)
  process.on("SIGTERM", end)
  await ended
  clearInterval(watch)
  scheduler?.stop()
  await runs.stopAll()
  await phones.stop()
  if (readServerInfo()?.pid === process.pid) {
    rmSync(serverFile(), { force: true })
    rmSync(webDoor(), { force: true })
  }
  await server.stop(true)
}
