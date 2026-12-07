import { afterEach, expect, spyOn, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { VERSION } from "@manina/core"
import type { LiveRun } from "@manina/contracts"
import { Output } from "../src/output.ts"
import { MARK, SKILL } from "../src/skill.ts"
import { compareVersions, howInstalled, managerOf, newestFor, noticeWanted, update, updateCommand, updateNotice, type Going, type UpdateDeps } from "../src/update.ts"

const [major] = VERSION.split(".").map(Number) as [number]
const NEWER = `${major + 1}.0.0`
const temp = () => mkdtempSync(join(tmpdir(), "manina-update-"))

test("versions are compared as semver, prereleases below their release", () => {
  const ordered = ["0.2.0-rc.1", "0.2.0-rc.2", "0.2.0-rc.10", "0.2.0-rc.10.1", "0.2.0", "0.2.1-alpha", "0.2.1-alpha.1", "0.2.1-beta", "0.2.1", "0.10.0", "1.0.0"]
  for (const [i, a] of ordered.entries()) {
    for (const [j, b] of ordered.entries()) expect([a, b, compareVersions(a, b)]).toEqual([a, b, Math.sign(i - j)])
  }
  // A numeric identifier is below a word; build metadata does not count.
  expect(compareVersions("1.0.0-1", "1.0.0-a")).toBe(-1)
  expect(compareVersions("1.0.0+build.5", "1.0.0")).toBe(0)
  expect(compareVersions("1.0", "1.0.0")).toBeUndefined()
  expect(compareVersions("latest", "1.0.0")).toBeUndefined()
})

test("a release follows latest; a prerelease follows the newer of latest and next", () => {
  expect(newestFor("0.2.0", { latest: "0.2.1", next: "0.3.0-rc.1" })).toBe("0.2.1")
  expect(newestFor("0.3.0-rc.1", { latest: "0.2.1", next: "0.3.0-rc.2" })).toBe("0.3.0-rc.2")
  // The release has passed the prerelease: back to releases.
  expect(newestFor("0.3.0-rc.2", { latest: "0.3.0", next: "0.3.0-rc.2" })).toBe("0.3.0")
  expect(newestFor("0.3.0-rc.2", { latest: "0.3.0" })).toBe("0.3.0")
  expect(newestFor("0.2.0", { next: "0.3.0-rc.1" })).toBeUndefined()
  expect(newestFor("0.2.0", { latest: "nonsense" as string })).toBeUndefined()
})

test("the install command is the package manager's that installed the launcher, or MANINA_UPDATE_COMMAND", () => {
  expect(managerOf("/usr/local/lib/node_modules/manina")).toBe("npm")
  expect(managerOf("/Users/a/.nvm/versions/node/v24.14.0/lib/node_modules/manina")).toBe("npm")
  expect(managerOf("C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\manina")).toBe("npm")
  // npm under a Node.js that pnpm installed is still npm's.
  expect(managerOf("/Users/a/Library/pnpm/nodejs/24.1.0/lib/node_modules/manina")).toBe("npm")
  expect(managerOf("/Users/a/Library/pnpm/global/5/.pnpm/manina@0.2.0/node_modules/manina")).toBe("pnpm")
  expect(managerOf("/home/a/.local/share/pnpm/global/5/node_modules/manina")).toBe("pnpm")
  expect(managerOf("/Users/a/.bun/install/global/node_modules/manina")).toBe("bun")
  expect(managerOf("C:\\Users\\a\\.bun\\install\\global\\node_modules\\manina")).toBe("bun")
  expect(managerOf("/home/a/.config/yarn/global/node_modules/manina")).toBe("yarn")
  expect(updateCommand("npm", "0.3.0", {})).toBe("npm install -g manina@0.3.0")
  expect(updateCommand("pnpm", "0.3.0", {})).toBe("pnpm add -g manina@0.3.0")
  expect(updateCommand("bun", "0.3.0", {})).toBe("bun add -g manina@0.3.0")
  expect(updateCommand("npm", "0.3.0", { MANINA_UPDATE_COMMAND: "sudo npm i -g {package} # {version}" })).toBe("sudo npm i -g manina@0.3.0 # 0.3.0")
  // How it was installed: the launcher says so as it starts the program.
  const launched = { MANINA_NPM_LAUNCHER: "/p/bin/manina", MANINA_NPM_PACKAGE: "/p/lib/node_modules/manina", MANINA_NPM_NODE: "/p/bin/node" }
  expect(howInstalled(launched, true)).toEqual({ kind: "npm", manager: "npm", launcher: "/p/bin/manina", node: "/p/bin/node" })
  expect(howInstalled({}, true)).toEqual({ kind: "archive" })
  expect(howInstalled(launched, false)).toEqual({ kind: "source" })
})

const run = (id: string, goal: string): LiveRun => ({ id, at: "", goal, phone: "iPhone", steps: 3 })

/** An npm install, a registry, a server, a package manager and a new program, all made up; what each was asked. */
function fake(o: { tags?: object; going?: Going; shell?: number; stopFails?: boolean; newVersion?: string; skill?: string; env?: Record<string, string> } = {}) {
  const dir = temp()
  // The agents' skills are looked for here, never in this computer's own.
  process.env.CLAUDE_CONFIG_DIR = join(dir, "claude")
  process.env.CODEX_HOME = join(dir, "codex")
  const launcher = join(dir, "manina.js")
  writeFileSync(launcher, "")
  const did = { tags: 0, going: 0, stopped: 0, shell: [] as string[], capture: [] as string[][] }
  const deps: UpdateDeps = {
    env: { MANINA_NPM_LAUNCHER: launcher, MANINA_NPM_PACKAGE: join(dir, "lib/node_modules/manina"), MANINA_NPM_NODE: "node", ...o.env },
    compiled: true,
    tags: async () => (did.tags++, (o.tags ?? { latest: NEWER }) as never),
    going: async () => (did.going++, o.going ?? { runs: [], server: false, service: false }),
    stopServer: async () => {
      did.stopped++
      if (o.stopFails) throw new Error("the manina server did not end (pid 1)")
      return true
    },
    shell: async (line) => (did.shell.push(line), o.shell ?? 0),
    capture: async (argv) => {
      did.capture.push(argv)
      if (argv.includes("version")) return { code: 0, stdout: JSON.stringify({ status: "ok", data: { version: o.newVersion ?? NEWER } }) }
      return { code: 0, stdout: o.skill ?? JSON.stringify({ status: "ok", data: {} }) }
    },
    which: () => undefined,
    versions: join(dir, "versions"),
    checkFile: join(dir, "update-check.json"),
    now: () => 0,
  }
  return { deps, did, dir }
}

/** What `update` printed as JSON, and its exit code. */
async function updated(deps: UpdateDeps, args: string[] = []) {
  const said: string[] = []
  const log = spyOn(console, "log").mockImplementation((text: string) => void said.push(text))
  try {
    const code = await update(new Output(true), args, deps)
    return { code, ...JSON.parse(said.at(-1)!) }
  } finally {
    log.mockRestore()
  }
}

const saved = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CODEX_HOME: process.env.CODEX_HOME }
afterEach(() => {
  for (const [name, value] of Object.entries(saved)) value === undefined ? delete process.env[name] : (process.env[name] = value)
})

test("already the newest: nothing is installed; --force installs it anyway", async () => {
  const { deps, did } = fake({ tags: { latest: VERSION } })
  expect(await updated(deps)).toMatchObject({ code: 0, status: "ok", data: { current: VERSION, newest: VERSION, updated: false } })
  expect(did.shell).toEqual([])
  expect(await updated(deps, ["--force"])).toMatchObject({ code: 0, data: { updated: true } })
  expect(did.shell).toEqual([`npm install -g manina@${VERSION}`])
})

test("a task going on is not ended: update stops before installing, and says which", async () => {
  const going = { runs: [run("1234abcd-0000", "Open Settings")], server: true, service: false }
  const { deps, did } = fake({ going })
  const refused = await updated(deps)
  expect(refused).toMatchObject({ code: 1, status: "error", data: { updated: false, runs: ["1234abcd-0000"] } })
  expect(refused.error).toContain("1234abcd  iPhone  3 steps  Open Settings")
  expect(refused.error).toContain("manina stop")
  expect([did.shell, did.stopped]).toEqual([[], 0])
  // --force updates, and the server stopped says which task it ended.
  const forced = await updated(deps, ["--force"])
  expect(forced).toMatchObject({ code: 0, data: { updated: true, server: "stopped" } })
  expect([did.shell.length, did.stopped]).toEqual([1, 1])
})

test("without a task, the server is stopped after the install; the login service's is left for the next command", async () => {
  const stopped = fake({ going: { runs: [], server: true, service: false } })
  expect(await updated(stopped.deps)).toMatchObject({ code: 0, data: { server: "stopped" } })
  expect(stopped.did.stopped).toBe(1)
  const service = fake({ going: { runs: [], server: true, service: true } })
  expect(await updated(service.deps)).toMatchObject({ code: 0, data: { server: "left" } })
  expect(service.did.stopped).toBe(0)
  // A failed install stops nothing, and says the command to run.
  const failed = fake({ going: { runs: [], server: true, service: false }, shell: 243 })
  const said = await updated(failed.deps)
  expect(said).toMatchObject({ code: 1, data: { updated: false, command: `npm install -g manina@${NEWER}` } })
  expect(said.error).toContain(`\`npm install -g manina@${NEWER}\``)
  expect(failed.did.stopped).toBe(0)
})

test("pnpm's and bun's global installs are updated with pnpm and bun", async () => {
  for (const [dir, line] of [
    ["/Users/a/Library/pnpm/global/5/.pnpm/manina@0.2.0/node_modules/manina", `pnpm add -g manina@${NEWER}`],
    ["/Users/a/.bun/install/global/node_modules/manina", `bun add -g manina@${NEWER}`],
  ] as const) {
    const { deps, did } = fake({ env: { MANINA_NPM_PACKAGE: dir } })
    await updated(deps)
    expect(did.shell).toEqual([line])
  }
})

test("an archive or a run from source is not updated, and says where the newest is; --check works for both", async () => {
  const archive = fake({ env: { MANINA_NPM_LAUNCHER: "" } })
  const refused = await updated(archive.deps)
  expect(refused).toMatchObject({ code: 1, status: "error", data: { install: "archive" } })
  expect(refused.error).toContain("https://github.com/Manina-AI/manina/releases")
  expect([archive.did.tags, archive.did.shell]).toEqual([0, []])
  expect(await updated(archive.deps, ["--check"])).toMatchObject({ code: 0, data: { current: VERSION, newest: NEWER, behind: true, install: "archive" } })
  const source = fake()
  source.deps.compiled = false
  expect((await updated(source.deps)).error).toContain("git pull")
  expect(await updated(source.deps, ["--check"])).toMatchObject({ code: 0, data: { install: "source", behind: true } })
  expect(source.did.shell).toEqual([])
})

test("after an install, the skill Manina installed is the new version's, and other versions' programs go", async () => {
  const marked = (dir: string) => {
    mkdirSync(join(dir, "claude", "skills", SKILL), { recursive: true })
    writeFileSync(join(dir, "claude", "skills", SKILL, MARK), "{}")
  }
  const { deps, did, dir } = fake()
  marked(dir)
  // Codex has a phone skill of its own, not Manina's: it is not touched.
  mkdirSync(join(dir, "codex", "skills", SKILL), { recursive: true })
  for (const version of ["0.1.0", VERSION, NEWER, "not-a-version"]) mkdirSync(join(deps.versions, version), { recursive: true })
  const said = await updated(deps)
  expect(said).toMatchObject({ code: 0, data: { updated: true, skill: { agents: ["claude"], ok: true }, removed: expect.arrayContaining(["0.1.0", VERSION]) } })
  expect(did.capture).toEqual([
    ["node", deps.env.MANINA_NPM_LAUNCHER!, "version", "--json"],
    ["node", deps.env.MANINA_NPM_LAUNCHER!, "skill", "install", "claude", "--json"],
  ])
  expect(readdirSync(deps.versions).sort()).toEqual([NEWER, "not-a-version"].sort())
  // A skill someone changed is left as skill install leaves it, and said so.
  const changed = fake({ skill: JSON.stringify({ status: "error", error: "it was changed since Manina installed it" }) })
  marked(changed.dir)
  expect(await updated(changed.deps)).toMatchObject({ code: 0, data: { skill: { ok: false, said: "it was changed since Manina installed it" } } })
})

test("nothing is removed from a MANINA_INSTALL_DIR, nor when the new program does not answer as the new version", async () => {
  for (const o of [{ env: { MANINA_INSTALL_DIR: "/elsewhere" } }, { newVersion: VERSION }]) {
    const { deps } = fake(o)
    mkdirSync(join(deps.versions, "0.1.0"), { recursive: true })
    expect(await updated(deps)).toMatchObject({ code: 0, data: { removed: [] } })
    expect(existsSync(join(deps.versions, "0.1.0"))).toBe(true)
  }
  // A server that did not stop runs on from this version's folder, with its helpers: it stays.
  const { deps } = fake({ going: { runs: [], server: true, service: false }, stopFails: true })
  for (const version of ["0.1.0", VERSION]) mkdirSync(join(deps.versions, version), { recursive: true })
  expect(await updated(deps)).toMatchObject({ code: 0, data: { server: "none", removed: ["0.1.0"] } })
  expect(existsSync(join(deps.versions, VERSION))).toBe(true)
})

test("the line about a newer version: only at a terminal, not with --json, in CI, from source, when turned off or after update, serve, version, help", () => {
  const at = { json: false, tty: true, env: {}, compiled: true }
  expect(noticeWanted(["run", "x"], at)).toBe(true)
  expect(noticeWanted([], at)).toBe(true)
  expect(noticeWanted(["run"], { ...at, tty: false })).toBe(false)
  expect(noticeWanted(["run"], { ...at, json: true })).toBe(false)
  expect(noticeWanted(["run"], { ...at, env: { CI: "true" } })).toBe(false)
  expect(noticeWanted(["run"], { ...at, env: { MANINA_NO_UPDATE_CHECK: "1" } })).toBe(false)
  expect(noticeWanted(["run"], { ...at, env: { MANINA_NO_UPDATE_CHECK: "0" } })).toBe(true)
  expect(noticeWanted(["run"], { ...at, compiled: false })).toBe(false)
  for (const command of ["update", "serve", "version", "--version", "help", "--help", "-h"]) expect(noticeWanted([command], at)).toBe(false)
})

test("the registry is asked at most once a day, in the background, and the line is shown at most once a day", () => {
  const file = join(temp(), "update-check.json")
  let asked = 0
  const said: string[] = []
  const after = (now: number, o: { tty?: boolean } = {}) => updateNotice(["devices"], false, { env: {}, tty: o.tty ?? true, compiled: true, now, file, ask: () => asked++, say: (line) => said.push(line) })
  const day = 86_400_000
  after(1000, { tty: false })
  expect([asked, said]).toEqual([0, []])
  after(1000)
  // Nothing known yet: the answer is for a later command.
  expect([asked, said]).toEqual([1, []])
  after(2000)
  expect(asked).toBe(1)
  // What the background check notes.
  const state = JSON.parse(require("node:fs").readFileSync(file, "utf8"))
  writeFileSync(file, JSON.stringify({ ...state, tags: { latest: NEWER } }))
  after(3000)
  expect(said).toEqual([`manina ${NEWER} is out (you have ${VERSION}): manina update`])
  after(4000)
  expect([asked, said.length]).toEqual([1, 1])
  after(3000 + day)
  expect([asked, said.length]).toEqual([2, 2])
  // The same version, or none newer: nothing to say.
  writeFileSync(file, JSON.stringify({ checked: 5 * day, tags: { latest: VERSION } }))
  after(5 * day + 1)
  expect(said.length).toBe(2)
})
