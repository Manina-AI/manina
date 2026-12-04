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
/** What the stand-in says it is: of this version, or of an older one, running schedules or not. */
let health = { version: VERSION, schedules: false }
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
  const path = new URL(request.url).pathname
  asked.push(path)
  if (path === "/health") return Response.json({ ...health, pid: process.pid })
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

async function schedule(sub: string) {
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, "../src/index.ts"), "schedule", sub], {
    env: { ...process.env, MANINA_CONFIG_DIR: dir, DO_NOT_TRACK: "1" }, stdout: "pipe", stderr: "pipe",
  })
  const [code, err] = await Promise.all([proc.exited, new Response(proc.stderr).text()])
  return { code, err }
}

// The review of #107: the runs were asked of a server reached with `connect`, which first ends a server of
// another version, and `schedule run` no longer left schedules already running in the background alone.
test("a server of an older version is asked for its tasks itself, and schedules running in the background are left alone", async () => {
  try {
    asked.length = 0
    health = { version: "0.1.0", schedules: true }
    expect(await schedule("run")).toEqual({ code: 1, err: "manina: schedules are already running in the background (manina schedule uninstall removes them)\n" })
    expect(asked).toEqual(["/health"])
    health = { version: "0.1.0", schedules: false }
    asked.length = 0
    const { code, err } = await schedule("install")
    expect([code, err]).toEqual([1, "manina: a task is going on (aaaa1111 open settings): this would stop it. Wait for it to end, or `manina stop`, then run this again\n"])
    expect(asked).toEqual(["/health", "/runs"])
  } finally {
    health = { version: VERSION, schedules: false }
  }
}, 30_000)
