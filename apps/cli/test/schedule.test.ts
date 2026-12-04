import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { VERSION } from "@manina/core"

// `manina schedule install` and `schedule run` end the server that is running to start the one that runs
// schedules, and a task going on in it ended with it, as "stopped", without a word. (`uninstall` is guarded the
// same way, but is not tried here: before the guard it took out this account's real login service first.)

const dir = mkdtempSync(join(tmpdir(), "manina-cli-schedule-"))
const asked: string[] = []
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
  const path = new URL(request.url).pathname
  asked.push(path)
  if (path === "/health") return Response.json({ version: VERSION, pid: process.pid, schedules: false })
  if (path === "/runs") return Response.json({ runs: [{ id: "aaaa1111-run", at: "", goal: "open settings", phone: "iPhone", steps: 3 }] })
  if (path === "/intents") return Response.json({ kind: "local", intents: [] })
  return Response.json({ ok: true })
} })
// Its pid is this test's, which stays: had the server been asked to end, the command would wait for it and fail.
writeFileSync(join(dir, "server.json"), JSON.stringify({ port: server.port, pid: process.pid, version: VERSION, token: "test", schedules: false }))
afterAll(async () => {
  await server.stop(true)
  rmSync(dir, { recursive: true, force: true })
})

test("schedule install and run refuse while a task is going on, and leave the server and the task alone", async () => {
  for (const sub of ["install", "run"]) {
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, "../src/index.ts"), "schedule", sub], {
      env: { ...process.env, MANINA_CONFIG_DIR: dir, DO_NOT_TRACK: "1" }, stdout: "pipe", stderr: "pipe",
    })
    const [code, err] = await Promise.all([proc.exited, new Response(proc.stderr).text()])
    expect([sub, code, err]).toEqual([sub, 1, "manina: a task is going on (aaaa1111 open settings): this would stop it. Wait for it to end, or `manina stop`, then run this again\n"])
  }
  expect(asked).not.toContain("/shutdown")
}, 30_000)
