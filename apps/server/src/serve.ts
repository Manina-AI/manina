import { randomBytes } from "node:crypto"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { configDir, VERSION } from "@manina/core"
import { Connection } from "@manina/client"
import type { Health } from "@manina/contracts"
import { createApp } from "./app.ts"
import { statsHeaders } from "./stats-headers.ts"
import { Scheduler } from "./scheduler.ts"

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

/** The server.json of this config dir, or of `dir`. */
export function readServerInfo(dir?: string): ServerInfo | undefined {
  try {
    return JSON.parse(readFileSync(dir === undefined ? serverFile() : join(dir, "server.json"), "utf8"))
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
 * Run the server until it is told to end: it holds the phones, does the runs, and answers the clients on this
 * computer. It listens on 127.0.0.1 only, and every API request needs the token in server.json.
 */
export async function serve(options: { schedules?: boolean; port?: number } = {}): Promise<void> {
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
  const { app, runs, phones } = createApp({ token, shutdown: end, schedules })
  const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: app.fetch, idleTimeout: 0 })
  const info: ServerInfo = { port: server.port!, token, pid: process.pid, version: VERSION, schedules }
  writeFileSync(serverFile(), JSON.stringify(info), { mode: 0o600 })
  console.error(`manina ${VERSION} serving on http://127.0.0.1:${server.port}`)
  phones.startPaired()
  const scheduler = schedules ? new Scheduler(runs) : undefined
  scheduler?.start()
  process.on("SIGINT", end)
  process.on("SIGTERM", end)
  await ended
  scheduler?.stop()
  await runs.stopAll()
  await phones.stop()
  if (readServerInfo()?.pid === process.pid) {
    rmSync(serverFile(), { force: true })
    rmSync(webDoor(), { force: true })
  }
  await server.stop(true)
}
