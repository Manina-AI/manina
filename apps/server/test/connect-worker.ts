// For client.test.ts, in a process of its own with the test's config dir. `serve`: a stand-in server that writes
// server.json and answers /health (as SERVE_VERSION, else this version), /runs (with a task when SERVE_RUNS is
// set) and /shutdown, noting each request on stdout; it is also what `connect` starts in place of another version,
// since this file is the program. Otherwise: `connect`, then one request it refuses, said on stdout as JSON.
import { writeFileSync } from "node:fs"
import { VERSION } from "@manina/core"
import { connect } from "../src/client.ts"
import { serverFile } from "../src/serve.ts"

if (process.argv[2] === "serve") {
  const version = process.env.SERVE_VERSION || VERSION
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const path = new URL(req.url).pathname
      console.log(`${req.method} ${path}`)
      if (path === "/health") return Response.json({ version, pid: process.pid, schedules: false })
      if (path === "/runs") return Response.json({ runs: process.env.SERVE_RUNS ? [{ id: "1234abcd", at: "", goal: "Open Settings", phone: "iPhone", steps: 3 }] : [] })
      if (path === "/shutdown") setTimeout(() => process.exit(0), 10)
      return Response.json({ error: "no such thing" }, { status: 404 })
    },
  })
  writeFileSync(serverFile(), JSON.stringify({ port: server.port, token: "t", pid: process.pid, version, schedules: false }))
  setTimeout(() => process.exit(0), 30_000) // never left behind
} else {
  const api = await connect()
  const error = await api.get("/nothing").then(() => undefined, (error: Error) => error.message)
  console.log(JSON.stringify({ error }))
}
