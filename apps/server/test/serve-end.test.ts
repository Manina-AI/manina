import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, openSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const cli = join(import.meta.dir, "../../cli/src/index.ts")

/** A real server in a config dir of its own, its console going to server.log there as when a command starts it. */
async function start(dir: string): Promise<number> {
  const log = () => (existsSync(join(dir, "server.log")) ? readFileSync(join(dir, "server.log"), "utf8") : "")
  const before = log().length
  const env = { ...process.env, MANINA_CONFIG_DIR: dir, MANINA_TELEMETRY: "0", MANINA_IDLE: "0" }
  const fd = openSync(join(dir, "server.log"), "a")
  Bun.spawn(["bun", cli, "serve", "--background"], { env, stdio: ["ignore", fd, fd] }).unref()
  for (let i = 0; i < 150; i++) {
    await Bun.sleep(100)
    if (log().slice(before).includes("serving on") && existsSync(join(dir, "server.json"))) return JSON.parse(readFileSync(join(dir, "server.json"), "utf8")).pid
  }
  throw new Error("the server did not start:\n" + log())
}

async function gone(pid: number): Promise<void> {
  for (let i = 0; i < 100; i++) {
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
    await Bun.sleep(100)
  }
  throw new Error(`pid ${pid} did not end`)
}

test("server.log says why the server ended, and the next server says when the one before ended without a word", async () => {
  const dir = mkdtempSync(join(tmpdir(), "m-end-"))
  const log = () => readFileSync(join(dir, "server.log"), "utf8")
  let pid = await start(dir)
  process.kill(pid, "SIGTERM")
  await gone(pid)
  expect(log()).toContain("the server ends: SIGTERM from another program")
  pid = await start(dir)
  process.kill(pid, "SIGKILL")
  await gone(pid)
  pid = await start(dir)
  expect(log()).toMatch(/the server before \(pid \d+, [^)]+\) ended without saying why: it was killed \(SIGKILL\) or crashed/)
  process.kill(pid, "SIGHUP")
  await gone(pid)
  expect(log()).toContain("the server ends: SIGHUP from another program")
}, 60_000)
