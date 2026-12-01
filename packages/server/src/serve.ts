import { randomBytes } from "node:crypto"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { configDir, VERSION } from "@manina/core"
import { createApp } from "./app.ts"

/** Where a running server is, for the clients on this computer: server.json (0600) in the config dir. */
export interface ServerInfo {
  port: number
  token: string
  pid: number
  version: string
}

export const serverFile = () => join(configDir(), "server.json")

export function readServerInfo(): ServerInfo | undefined {
  try {
    return JSON.parse(readFileSync(serverFile(), "utf8"))
  } catch {
    return undefined
  }
}

/**
 * Run the server until it is told to end: it holds the phones, does the runs, and answers the clients on this
 * computer. It listens on 127.0.0.1 only, and every request needs the token in server.json.
 */
export async function serve(port = Number(process.env.MANINA_PORT) || 0): Promise<void> {
  const token = randomBytes(24).toString("hex")
  let end!: () => void
  const ended = new Promise<void>((resolve) => (end = resolve))
  const { app, runs } = createApp({ token, shutdown: end })
  const server = Bun.serve({ hostname: "127.0.0.1", port, fetch: app.fetch, idleTimeout: 0 })
  const info: ServerInfo = { port: server.port!, token, pid: process.pid, version: VERSION }
  writeFileSync(serverFile(), JSON.stringify(info), { mode: 0o600 })
  console.error(`manina ${VERSION} serving on http://127.0.0.1:${server.port}`)
  process.on("SIGINT", end)
  process.on("SIGTERM", end)
  await ended
  await runs.stopAll()
  if (readServerInfo()?.pid === process.pid) rmSync(serverFile(), { force: true })
  await server.stop(true)
}
