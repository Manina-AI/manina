// `connect` against a stand-in server of this or another version (connect-worker.ts), each in a config dir and HOME
// of the test's own: no real server is started, and none of this computer's is reached.
import { expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { VERSION } from "@manina/core"
import { serviceProgram } from "../src/service.ts"

const WORKER = join(import.meta.dir, "connect-worker.ts")

/** A stand-in server of `version`, with a task going on or not, then one command's `connect`: what each saw. */
async function connectTo(version: string, task: boolean, taskNote?: object, agent = false, noPhone = false) {
  const dir = mkdtempSync(join(tmpdir(), "manina-connect-"))
  const env = { PATH: process.env.PATH ?? "", HOME: dir, MANINA_HOME: join(dir, "manina"), MANINA_CONFIG_DIR: join(dir, "config"), CLAUDE_CONFIG_DIR: join(dir, "claude"), CODEX_HOME: join(dir, "codex"), MANINA_TELEMETRY: "0" }
  const old = Bun.spawn(["bun", WORKER, "serve"], { env: { ...env, SERVE_VERSION: version, ...(task ? { SERVE_TASKS: "1" } : {}) }, stdout: "pipe" })
  const serverJson = join(dir, "config", "server.json")
  const named = () => {
    try {
      return JSON.parse(readFileSync(serverJson, "utf8"))
    } catch {
      return undefined
    }
  }
  while (named()?.pid !== old.pid) await Bun.sleep(20)
  if (taskNote) writeFileSync(join(dir, "config", "task-version.json"), JSON.stringify(taskNote))
  let replacement: number | undefined
  try {
    const client = Bun.spawn(["bun", WORKER], { env: { ...env, ...(agent ? { AS_AGENT: "1" } : {}), ...(noPhone ? { NO_PHONE: "1" } : {}) }, stdout: "pipe", stderr: "pipe" })
    const [code, stdout, stderr] = await Promise.all([client.exited, new Response(client.stdout).text(), new Response(client.stderr).text()])
    const now = named()
    if (now?.pid !== old.pid) replacement = now?.pid
    return { code, ...JSON.parse(stdout), stderr, oldEnded: old.exitCode !== null || (await Promise.race([old.exited.then(() => true), Bun.sleep(200).then(() => false)])), server: now?.version, old }
  } finally {
    old.kill()
    if (replacement) process.kill(replacement)
  }
}

const requests = async (old: Bun.Subprocess<"ignore", "pipe">) => (await new Response(old.stdout).text()).trim().split("\n")

test("a server of another version with a task going on is used as it is, and that is said once", async () => {
  const seen = await connectTo("0.0.1", true)
  expect(seen).toMatchObject({ code: 0, oldEnded: false, server: "0.0.1" })
  const note = `the Manina server running is 0.0.1, not ${VERSION}: it is replaced once its task ends`
  expect(seen.stderr).toBe(`manina: ${note}\n`)
  expect(seen.error).toBe(`no such thing (${note})`)
  expect(await requests(seen.old)).not.toContain("POST /shutdown")
})

test("an older server with no task going on is replaced by a person's command, and used as it is by an agent's", async () => {
  const seen = await connectTo("0.0.1", false)
  expect(seen).toMatchObject({ code: 0, oldEnded: true, server: VERSION, stderr: "", error: "no such thing" })
  expect(await requests(seen.old)).toContain("POST /shutdown")
  // An agent's: the iPhone stays linked, and how to start this version is said.
  const kept = await connectTo("0.0.1", false, undefined, true)
  expect(kept).toMatchObject({ code: 0, oldEnded: false, server: "0.0.1" })
  expect(kept.stderr).toContain("`manina serve --restart` starts")
  expect(await requests(kept.old)).not.toContain("POST /shutdown")
})

test("a command that needs no phone uses an older server with no task as it is, even a person's, and starts none when none runs", async () => {
  const seen = await connectTo("0.0.1", false, undefined, false, true)
  expect(seen).toMatchObject({ code: 0, oldEnded: false, server: "0.0.1", health: { version: "0.0.1" } })
  expect(await requests(seen.old)).not.toContain("POST /shutdown")
  // None running: answered in the command's own process, and no server.json names a server after it.
  const dir = mkdtempSync(join(tmpdir(), "manina-connect-"))
  const env = { PATH: process.env.PATH ?? "", HOME: dir, MANINA_HOME: join(dir, "manina"), MANINA_CONFIG_DIR: join(dir, "config"), CLAUDE_CONFIG_DIR: join(dir, "claude"), CODEX_HOME: join(dir, "codex"), MANINA_TELEMETRY: "0", NO_PHONE: "1" }
  const client = Bun.spawn(["bun", WORKER], { env, stdout: "pipe", stderr: "pipe" })
  const [code, stdout] = await Promise.all([client.exited, new Response(client.stdout).text()])
  expect(code).toBe(0)
  expect(JSON.parse(stdout).health.pid).toBe(client.pid)
  expect(existsSync(join(dir, "config", "server.json"))).toBe(false)
})

test("a server of this version is used as it is", async () => {
  const seen = await connectTo(VERSION, true)
  expect(seen).toMatchObject({ code: 0, oldEnded: false, server: VERSION, stderr: "", error: "no such thing" })
  expect(await requests(seen.old)).not.toContain("POST /shutdown")
})

test("a newer server is used as it is, even with no task going on: two versions on one computer never take turns", async () => {
  const seen = await connectTo("999.0.0", false)
  expect(seen).toMatchObject({ code: 0, oldEnded: false, server: "999.0.0" })
  expect(await requests(seen.old)).not.toContain("POST /shutdown")
})

test("a server of the version a Windows scheduled task was seen to start is used as it is: the task is not started again at every call", async () => {
  const seen = await connectTo("0.0.1", false, { client: VERSION, task: "\\ManinaServe", server: "0.0.1" })
  expect(seen).toMatchObject({ code: 0, oldEnded: false, server: "0.0.1" })
  expect(seen.stderr).toContain("the scheduled task \\ManinaServe starts Manina 0.0.1")
  expect(await requests(seen.old)).not.toContain("POST /shutdown")
  // Noted by another version of the command: this one replaces it as before.
  const other = await connectTo("0.0.1", false, { client: "0.0.2", task: "\\ManinaServe", server: "0.0.1" })
  expect(other).toMatchObject({ oldEnded: true, server: VERSION })
})

test("an agent's manina whose version an update removed starts the server through the install's command", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "manina-install-")))
  mkdirSync(join(root, "bin"))
  mkdirSync(join(root, "versions"))
  writeFileSync(join(root, "bin", "manina"), "")
  const gone = join(root, "versions", "0.0.1", "manina-darwin-arm64", "manina")
  expect(serviceProgram([gone, "serve", "--background"], { MANINA_MANAGED_INSTALL_ROOT: root }, gone)).toEqual([join(root, "bin", "manina"), "serve", "--background"])
})
