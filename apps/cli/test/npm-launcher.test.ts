import { afterAll, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { version } from "../../../npm/package.json"

const home = mkdtempSync(join(tmpdir(), "manina-npm-"))
afterAll(() => rmSync(home, { recursive: true, force: true }))

// The program for this computer, as the launcher unpacks it: here a script that does nothing.
const NAME = `manina-${process.platform}-${process.arch}`
const versions = join(home, ".manina", "versions")
const made = (v: string, daysAgo: number) => {
  const dir = join(versions, v)
  mkdirSync(join(dir, NAME), { recursive: true })
  writeFileSync(join(dir, NAME, "manina"), "#!/bin/sh\nexit 0\n")
  chmodSync(join(dir, NAME, "manina"), 0o755)
  const then = new Date(Date.now() - daysAgo * 86_400_000)
  utimesSync(dir, then, then)
}

test.skipIf(process.platform === "win32")("an npm install keeps the versions run lately and the installer's current one, and removes those unused for weeks", () => {
  made(version, 30)
  made("0.0.1", 30)
  made("0.0.2", 3)
  made("0.0.3", 30)
  writeFileSync(join(home, ".manina", "current-version"), "0.0.3\n")
  const ran = Bun.spawnSync([process.execPath, join(import.meta.dir, "../../../npm/bin/manina.js"), "version"], { env: { ...process.env, HOME: home, MANINA_CONFIG_DIR: join(home, "config"), MANINA_INSTALL_DIR: "" } })
  expect(ran.exitCode).toBe(0)
  expect(["0.0.1", "0.0.2", "0.0.3", version].map((v) => existsSync(join(versions, v)))).toEqual([false, true, true, true])
})
