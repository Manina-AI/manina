import { afterEach, expect, spyOn, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { VERSION } from "@manina/core"
import type { LiveRun } from "@manina/contracts"
import { Output } from "../src/output.ts"
import { MARK, SKILL } from "../src/skill.ts"
import { archiveName, compareVersions, howInstalled, managerOf, newestFor, noticeWanted, npmGlobal, update, updateCommand, updateNotice, type Going, type UpdateDeps } from "../src/update.ts"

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
  // A project's copy with pnpm is not pnpm's global one: whether it is npm's global one is asked of npm.
  expect(managerOf("/Users/a/app/node_modules/.pnpm/manina@0.2.0/node_modules/manina")).toBe("npm")
  expect(npmGlobal("/Users/a/app/node_modules/manina", "/usr/local/lib/node_modules")).toBe(false)
  expect(npmGlobal("/usr/local/lib/node_modules/manina", "/usr/local/lib/node_modules")).toBe(true)
  expect(npmGlobal("/usr/local/lib/node_modules/manina", undefined)).toBe(false)
  expect(updateCommand("npm", "0.3.0", {})).toBe("npm install -g manina@0.3.0")
  expect(updateCommand("pnpm", "0.3.0", {})).toBe("pnpm add -g manina@0.3.0")
  expect(updateCommand("bun", "0.3.0", {})).toBe("bun add -g manina@0.3.0")
  expect(updateCommand("npm", "0.3.0", { MANINA_UPDATE_COMMAND: "sudo npm i -g {package} # {version}" })).toBe("sudo npm i -g manina@0.3.0 # 0.3.0")
  // How it was installed: the launcher says so as it starts the program.
  const launched = { MANINA_NPM_LAUNCHER: "/p/bin/manina", MANINA_NPM_PACKAGE: "/p/lib/node_modules/manina", MANINA_NPM_NODE: "/p/bin/node" }
  expect(howInstalled(launched, true)).toEqual({ kind: "npm", manager: "npm", launcher: "/p/bin/manina", node: "/p/bin/node", package: "/p/lib/node_modules/manina" })
  expect(howInstalled({}, true)).toEqual({ kind: "archive" })
  expect(howInstalled(launched, false)).toEqual({ kind: "source" })
})

const run = (id: string, goal: string): LiveRun => ({ id, at: "", goal, phone: "iPhone", steps: 3 })
const SUMS = `${"a".repeat(64)}  ${archiveName()}\n`

/**
 * A global npm install, a registry, a release, a server, a package manager and the new launcher, all made up in a
 * folder of the test's own; what each was asked. The package manager, when it succeeds, writes `installs` into the
 * launcher's package.json, as npm would; the new launcher's program says it is `runs`.
 */
function fake(o: { tags?: object; sums?: string; root?: string | null; going?: Going; shell?: number; installs?: string; runs?: string; skill?: (agent: string) => object; env?: Record<string, string> } = {}) {
  const dir = temp()
  // The agents' skills are looked for here, never in this computer's own.
  process.env.CLAUDE_CONFIG_DIR = join(dir, "claude")
  process.env.CODEX_HOME = join(dir, "codex")
  const pkg = join(dir, "lib", "node_modules", "manina")
  const launcher = join(pkg, "bin", "manina.js")
  mkdirSync(join(pkg, "bin"), { recursive: true })
  writeFileSync(launcher, "")
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "manina", version: VERSION }))
  const did = { tags: 0, going: 0, shell: [] as string[], capture: [] as string[][] }
  const deps: UpdateDeps = {
    env: { MANINA_NPM_LAUNCHER: launcher, MANINA_NPM_PACKAGE: pkg, MANINA_NPM_NODE: "node", ...o.env },
    compiled: true,
    tags: async () => (did.tags++, (o.tags ?? { latest: NEWER }) as never),
    sums: async () => o.sums ?? SUMS,
    npmRoot: async () => (o.root === null ? undefined : (o.root ?? join(dir, "lib", "node_modules"))),
    going: async () => (did.going++, o.going ?? { server: false }),
    shell: async (line) => {
      did.shell.push(line)
      if ((o.shell ?? 0) === 0) writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "manina", version: o.installs ?? line.split("@").pop() }))
      return o.shell ?? 0
    },
    capture: async (argv) => {
      did.capture.push(argv)
      if (argv.includes("version")) return { code: 0, stdout: JSON.stringify({ status: "ok", data: { version: o.runs ?? JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")).version } }) }
      return { code: 0, stdout: JSON.stringify(o.skill?.(argv.at(-2)!) ?? { status: "ok", data: {} }) }
    },
    checkFile: join(dir, "update-check.json"),
    now: () => 0,
  }
  return { deps, did, dir, launcher }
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

test("a task going on, or a server that does not say, holds the update back; no server is ever stopped", async () => {
  const going = { server: true as const, runs: [run("1234abcd-0000", "Open Settings")] }
  const { deps, did } = fake({ going })
  const refused = await updated(deps)
  expect(refused).toMatchObject({ code: 1, status: "error", data: { updated: false, runs: ["1234abcd-0000"] } })
  expect(refused.error).toContain("1234abcd  iPhone  3 steps  Open Settings")
  expect(refused.error).toContain("manina stop")
  expect(did.shell).toEqual([])
  // The review of 26ad83b: a /runs that failed (an older server's 404, no answer in time) was taken for no task.
  const silent = fake({ going: { server: true } })
  const unsure = await updated(silent.deps)
  expect(unsure).toMatchObject({ code: 1, data: { updated: false } })
  expect(unsure.error).toContain("did not say whether a task is going on")
  expect(unsure.error).toContain("manina serve --stop")
  expect(silent.did.shell).toEqual([])
  // --force updates; the server is left as it is, and said to stay at this version until the next command.
  const forced = await updated(deps, ["--force"])
  expect(forced).toMatchObject({ code: 0, data: { updated: true, server: true } })
  expect(forced.data).not.toHaveProperty("removed")
  // An idle server: the update goes on, and stops nothing.
  const idle = fake({ going: { server: true, runs: [] } })
  expect(await updated(idle.deps)).toMatchObject({ code: 0, data: { updated: true, server: true } })
  expect(Object.keys(idle.deps)).not.toContain("stopServer")
})

test("a release with no program for this computer is not installed", async () => {
  for (const sums of [`${"a".repeat(64)}  manina-plan9-mips.tar.gz\n`, "https://…/SHA256SUMS: HTTP 404"]) {
    const { deps, did } = fake({ sums })
    const said = await updated(deps)
    expect(said).toMatchObject({ code: 1, data: { updated: false } })
    expect(said.error).toContain(`has no ${archiveName()}`)
    expect(said.error).toContain("nothing was changed")
    expect(did.shell).toEqual([])
  }
})

test("a failed install says the command to run; one that updated another copy, or whose program does not start, is not success", async () => {
  const failed = await updated(fake({ shell: 243 }).deps)
  expect(failed).toMatchObject({ code: 1, data: { updated: false, command: `npm install -g manina@${NEWER}` } })
  expect(failed.error).toContain(`\`npm install -g manina@${NEWER}\``)
  // The review of 26ad83b: `npm install -g` succeeded for another prefix, and this launcher stayed at its version.
  const elsewhere = fake({ installs: VERSION })
  const other = await updated(elsewhere.deps)
  expect(other).toMatchObject({ code: 1, data: { updated: false, package: VERSION } })
  expect(other.error).toContain("updated another copy")
  // The package is the new one, but its program says the old version (or does not start).
  const stale = await updated(fake({ runs: VERSION }).deps)
  expect(stale).toMatchObject({ code: 1, data: { updated: false, package: NEWER } })
  expect(stale.error).toContain(`says it is ${VERSION}`)
})

test("only a global install is updated: a project's copy is left to the project", async () => {
  // The review of 26ad83b: a launcher in a project's node_modules got `npm install -g`.
  const project = fake({ root: "/usr/local/lib/node_modules" })
  const said = await updated(project.deps)
  expect(said).toMatchObject({ code: 1, data: { updated: false } })
  expect(said.error).toContain("that project's package manager")
  expect(project.did.shell).toEqual([])
  expect((await updated(fake({ root: null }).deps)).code).toBe(1)
  // A command of the person's own is theirs: it is run, and what it did is checked as ever.
  const own = fake({ root: "/usr/local/lib/node_modules", env: { MANINA_UPDATE_COMMAND: "npm i -g --prefix /mine {package}" } })
  expect(await updated(own.deps)).toMatchObject({ code: 0, data: { updated: true } })
  expect(own.did.shell).toEqual([`npm i -g --prefix /mine manina@${NEWER}`])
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

test("after an install, the new version installs its skill for each agent Manina installed it for, one at a time", async () => {
  const marked = (dir: string, agent: string) => {
    mkdirSync(join(dir, agent, "skills", SKILL), { recursive: true })
    writeFileSync(join(dir, agent, "skills", SKILL, MARK), "{}")
  }
  // The review of 26ad83b: Claude Code's skill was changed by someone, and Codex's, untouched, stayed at the old version.
  const { deps, did, dir, launcher } = fake({ skill: (agent) => (agent === "claude" ? { status: "error", error: "it was changed since Manina installed it" } : { status: "ok", data: {} }) })
  marked(dir, "claude")
  marked(dir, "codex")
  const said = await updated(deps)
  expect(said).toMatchObject({ code: 0, data: { updated: true, skills: [{ agent: "claude", ok: false, said: "it was changed since Manina installed it" }, { agent: "codex", ok: true }] } })
  expect(did.capture).toEqual([
    ["node", launcher, "version", "--json"],
    ["node", launcher, "skill", "install", "claude", "--json"],
    ["node", launcher, "skill", "install", "codex", "--json"],
  ])
  // A phone skill that is not Manina's is not touched.
  const plain = fake()
  mkdirSync(join(plain.dir, "codex", "skills", SKILL), { recursive: true })
  expect(await updated(plain.deps)).toMatchObject({ code: 0, data: { skills: [] } })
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
  const npm = { MANINA_NPM_LAUNCHER: "/p/bin/manina", MANINA_NPM_PACKAGE: "/p/lib/node_modules/manina", MANINA_NPM_NODE: "/p/bin/node" }
  const after = (now: number, o: { tty?: boolean } = {}) => updateNotice(["devices"], false, { env: npm, tty: o.tty ?? true, compiled: true, now, file, ask: () => asked++, say: (line) => said.push(line) })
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

test("when the time of asking cannot be noted, the registry is not asked; an archive's line names the releases page", () => {
  // The review of 26ad83b: an unwritable config dir asked the registry after every command.
  const locked = temp()
  chmodSync(locked, 0o500)
  let asked = 0
  for (const now of [1, 2, 3]) updateNotice(["devices"], false, { env: {}, tty: true, compiled: true, now, file: join(locked, "update-check.json"), ask: () => asked++, say: () => {} })
  chmodSync(locked, 0o700)
  expect(asked).toBe(process.getuid?.() === 0 ? 1 : 0)
  // Unpacked from an archive, `manina update` cannot do it: the line says where the new one is.
  const file = join(temp(), "update-check.json")
  writeFileSync(file, JSON.stringify({ checked: 1, tags: { latest: NEWER } }))
  const said: string[] = []
  updateNotice(["devices"], false, { env: {}, tty: true, compiled: true, now: 2, file, ask: () => {}, say: (line) => said.push(line) })
  expect(said).toEqual([`manina ${NEWER} is out (you have ${VERSION}): https://github.com/Manina-AI/manina/releases`])
})
