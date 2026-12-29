// For client.test.ts, in a process of its own with the test's config dir. `serve`: a stand-in server that writes
// server.json and answers /health (as SERVE_VERSION, else this version, with a task going on when SERVE_TASKS is
// set) and /shutdown, noting each request on stdout; it is also what `connect` starts in place of another version,
// since this file is the program. Otherwise: `connect`, then one request it refuses, said on stdout as JSON.
import { writeFileSync } from "node:fs"
import { VERSION } from "@manina/core"
import { connect, mayReplaceOlder } from "../src/client.ts"
import { serverFile } from "../src/serve.ts"

if (process.argv[2] === "serve") {
  const version = process.env.SERVE_VERSION || VERSION
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const path = new URL(req.url).pathname
      console.log(`${req.method} ${path}`)
      if (path === "/health") return Response.json({ version, pid: process.pid, schedules: false, tasks: process.env.SERVE_TASKS ? 1 : 0, iphones: true })
      if (path === "/shutdown") setTimeout(() => process.exit(0), 10)
      return Response.json({ error: "no such thing" }, { status: 404 })
    },
  })
  writeFileSync(serverFile(), JSON.stringify({ port: server.port, token: "t", pid: process.pid, version, schedules: false }))
  setTimeout(() => process.exit(0), 30_000) // never left behind
} else {
  // A person's command at a terminal, unless the test says it is an agent's (no terminal is ever here).
  mayReplaceOlder(!process.env.AS_AGENT)
  const api = await connect(undefined, Boolean(process.env.NO_PHONE))
  const error = await api.get("/nothing").then(() => undefined, (error: Error) => error.message)
  const health = process.env.NO_PHONE ? await api.get<{ version: string; pid: number }>("/health") : undefined
  console.log(JSON.stringify({ error, health }))
}
