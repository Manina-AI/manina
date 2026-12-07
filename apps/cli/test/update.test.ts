// `manina update` on installs made up in folders of the test's own, against releases served from this process
// (fake-releases.ts). Nothing here touches this computer's ~/.manina, its skills or its server.
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { VERSION } from "@manina/core"
import type { LiveRun } from "@manina/contracts"
import { Output } from "../src/output.ts"
import { MARK, SKILL } from "../src/skill.ts"
import { serviceProgram } from "@manina/server"
import { checkInBackground, compareVersions, howInstalled, latestRelease, lock, NoStableRelease, noticeWanted, update, updateNotice, type Going, type UpdateDeps } from "../src/update.ts"
import { fakeReleases, NAME, program } from "./fake-releases.ts"

const [major] = VERSION.split(".").map(Number) as [number]
const NEWER = `${major + 1}.0.0`
const NEWEST = `${major + 1}.1.0`
const OLDER = "0.0.1"
const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "manina-update-")))

let releases: Awaited<ReturnType<typeof fakeReleases>>
beforeAll(async () => {
  releases = await fakeReleases(temp(), [OLDER, NEWER, NEWEST], { "9.9.6": "9.9.5" }, ["9.9.3"])
})
afterAll(() => releases?.server.stop(true))

test("versions are compared as semver, prereleases below their release", () => {
  const ordered = ["0.2.0-rc.1", "0.2.0-rc.2", "0.2.0-rc.10", "0.2.0-rc.10.1", "0.2.0", "0.2.1-alpha", "0.2.1-alpha.1", "0.2.1-beta", "0.2.1", "0.10.0", "1.0.0"]
  for (const [i, a] of ordered.entries()) {
    for (const [j, b] of ordered.entries()) expect([a, b, compareVersions(a, b)]).toEqual([a, b, Math.sign(i - j)])
  }
  expect(compareVersions("1.0.0-1", "1.0.0-a")).toBe(-1)
  expect(compareVersions("1.0.0+build.5", "1.0.0")).toBe(0)
  expect(compareVersions("1.0", "1.0.0")).toBeUndefined()
})

test("the newest release is the tag GitHub's releases/latest sends one to", async () => {
  releases.how.latest = NEWEST
  expect(await latestRelease({ MANINA_LATEST_URL: `${releases.url}/latest` })).toBe(NEWEST)
  await expect(latestRelease({ MANINA_LATEST_URL: `${releases.url}/nothing` })).rejects.toThrow("did not name a release (HTTP 404)")
  // None yet (as today): said plainly, with how to pick a published one.
  const none = await latestRelease({ MANINA_LATEST_URL: `${releases.url}/no-stable` }).catch((error) => error)
  expect(none).toBeInstanceOf(NoStableRelease)
  expect(none.message).toContain("no stable release of Manina is published yet")
  expect(none.message).toContain("manina update VERSION")
})

/** An install as install.sh makes one, at this program's version, with its marker; this program is its version's. */
function managed(o: { marker?: string } = {}) {
  const dir = temp()
  const root = join(dir, "manina")
  const exe = join(root, "versions", VERSION, NAME, "manina")
  mkdirSync(join(exe, ".."), { recursive: true })
  writeFileSync(exe, program(VERSION))
  chmodSync(exe, 0o755)
  writeFileSync(join(root, "current-version"), `${VERSION}\n`)
  writeFileSync(join(root, "managed-install.json"), o.marker ?? '{"kind":"manina-managed-install","schemaVersion":1,"layout":"versions-v1"}\n')
  return { dir, root, exe }
}

const run = (id: string, goal: string): LiveRun => ({ id, at: "", goal, phone: "iPhone", steps: 3 })

/** The made-up world for `update`: the install, GitHub, the server and the agents' skills; what each was asked. */
function fake(o: { latest?: string | Error; going?: Going | Going[]; marker?: string; env?: Record<string, string>; skill?: (agent: string) => object } = {}) {
  const install = managed({ marker: o.marker })
  // The agents' skills are looked for here, never in this computer's own.
  process.env.CLAUDE_CONFIG_DIR = join(install.dir, "claude")
  process.env.CODEX_HOME = join(install.dir, "codex")
  const did = { latest: 0, going: 0, capture: [] as string[][] }
  const deps: UpdateDeps = {
    env: { MANINA_MANAGED_INSTALL_ROOT: install.root, MANINA_RELEASE_URL: `${releases.url}/v{version}`, ...o.env },
    compiled: true,
    program: install.exe,
    home: join(install.dir, "home"),
    latest: async () => {
      did.latest++
      if (o.latest instanceof Error) throw o.latest
      return o.latest ?? NEWER
    },
    // Asked before the update, and again just before current-version changes: one answer each, the last one after.
    going: async () => {
      const answers = Array.isArray(o.going) ? o.going : [o.going ?? { server: false }]
      return answers[Math.min(did.going++, answers.length - 1)]!
    },
    capture: async (argv) => (did.capture.push(argv), { code: 0, stdout: JSON.stringify(o.skill?.(argv.at(-2)!) ?? { status: "ok", data: {} }) }),
    checkFile: join(install.dir, "update-check.json"),
    now: () => 0,
  }
  return { ...install, deps, did }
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

const pointer = (root: string) => readFileSync(join(root, "current-version"), "utf8")
const versions = (root: string) => readdirSync(join(root, "versions")).sort()

const saved = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CODEX_HOME: process.env.CODEX_HOME }
afterEach(() => {
  for (const [name, value] of Object.entries(saved)) value === undefined ? delete process.env[name] : (process.env[name] = value)
})

test("an update fetches the newest release, tries it in staging, moves it in, and names it in current-version", async () => {
  const { root, deps } = fake()
  const said = await updated(deps)
  expect(said).toMatchObject({ code: 0, data: { current: VERSION, newest: NEWER, updated: true, removed: [], server: null } })
  expect(pointer(root)).toBe(`${NEWER}\n`)
  expect(versions(root)).toEqual([VERSION, NEWER].sort())
  expect(readFileSync(join(root, "versions", NEWER, NAME, "native", "helper"), "utf8")).toBe(NEWER)
  expect(readdirSync(join(root, "staging"))).toEqual([])
  expect(existsSync(join(root, "update.lock"))).toBe(false)
  // Already the newest: nothing to do.
  expect(await updated({ ...deps, latest: async () => VERSION })).toMatchObject({ code: 0, data: { updated: false } })
})

test("a program that does not say it is its version is never moved in, and current-version stays", async () => {
  const { root, deps } = fake()
  const said = await updated(deps, ["9.9.6"])
  expect(said).toMatchObject({ code: 1, data: { updated: false } })
  expect(said.error).toContain("says it is 9.9.5, not 9.9.6")
  expect(said.error).toContain(`manina is still ${VERSION}`)
  expect(versions(root)).toEqual([VERSION])
  expect(pointer(root)).toBe(`${VERSION}\n`)
  expect(readdirSync(join(root, "staging"))).toEqual([])
  // One that says its version and then fails has not run.
  const broken = await updated(deps, ["9.9.3"])
  expect(broken.code).toBe(1)
  expect(broken.error).toContain("did not run (exit 3: error while loading shared libraries: libfoo.so.1), not 9.9.3")
  expect(versions(root)).toEqual([VERSION])
  expect(pointer(root)).toBe(`${VERSION}\n`)
})

test("a failed download or a bad checksum leaves the version in use and current-version as they were, and says the real error", async () => {
  const { root, deps } = fake()
  const missing = await updated(deps, ["9.9.4"])
  expect(missing.code).toBe(1)
  expect(missing.error).toContain(`${releases.url}/v9.9.4/SHA256SUMS: HTTP 404`)
  releases.how.badSums.add(NEWER)
  try {
    const bad = await updated(deps)
    expect(bad.error).toContain("does not match the release's SHA256SUMS")
  } finally {
    releases.how.badSums.clear()
  }
  const offline = await updated({ ...deps, env: { ...deps.env, MANINA_RELEASE_URL: "http://127.0.0.1:9/v{version}" } })
  expect(offline.error).toContain("could not download http://127.0.0.1:9/")
  expect(offline.error).not.toContain("does not list")
  expect(versions(root)).toEqual([VERSION])
  expect(pointer(root)).toBe(`${VERSION}\n`)
})

test("a version folder that is there is never written again: not whole, it is said and left; whole, it is only tried", async () => {
  const { root, deps } = fake()
  mkdirSync(join(root, "versions", NEWER, NAME), { recursive: true })
  writeFileSync(join(root, "versions", NEWER, NAME, "notes.txt"), "mine")
  releases.how.requests = []
  const said = await updated(deps)
  expect(said.code).toBe(1)
  expect(said.error).toContain(`${join(root, "versions", NEWER)} is there, but`)
  expect(said.error).toContain("remove that folder")
  expect(releases.how.requests).toEqual([])
  expect(readdirSync(join(root, "versions", NEWER, NAME))).toEqual(["notes.txt"])
  expect(pointer(root)).toBe(`${VERSION}\n`)
  // A whole one: tried and named, nothing fetched.
  const whole = fake()
  const exe = join(whole.root, "versions", NEWER, NAME, "manina")
  mkdirSync(join(exe, ".."), { recursive: true })
  writeFileSync(exe, program(NEWER))
  chmodSync(exe, 0o755)
  expect(await updated(whole.deps)).toMatchObject({ code: 0, data: { updated: true } })
  expect(releases.how.requests).toEqual([])
  expect(pointer(whole.root)).toBe(`${NEWER}\n`)
})

test("a version folder that appears while the update fetches it is not filled in either", async () => {
  const { root, deps } = fake()
  releases.how.onArchive = () => {
    mkdirSync(join(root, "versions", NEWER, NAME), { recursive: true })
    writeFileSync(join(root, "versions", NEWER, NAME, "notes.txt"), "mine")
  }
  try {
    const said = await updated(deps)
    expect(said.code).toBe(1)
    expect(readdirSync(join(root, "versions", NEWER, NAME))).toEqual(["notes.txt"])
    expect(pointer(root)).toBe(`${VERSION}\n`)
    expect(readdirSync(join(root, "staging"))).toEqual([])
  } finally {
    releases.how.onArchive = () => {}
  }
})

test("one update at a time; a lock left by a process that has ended is taken over", async () => {
  const { root, deps } = fake()
  const release = lock(root)
  try {
    const said = await updated(deps)
    expect(said).toMatchObject({ code: 1, data: { updated: false } })
    expect(said.error).toContain("another manina install or update is running")
    expect(pointer(root)).toBe(`${VERSION}\n`)
  } finally {
    release()
  }
  const ended = Bun.spawn(["true"])
  await ended.exited
  mkdirSync(join(root, "update.lock"))
  writeFileSync(join(root, "update.lock", "pid"), String(ended.pid))
  expect(await updated(deps)).toMatchObject({ code: 0, data: { updated: true } })
  expect(existsSync(join(root, "update.lock"))).toBe(false)
})

test("an update keeps the new version and the one that ran it, removes only other version folders, and clears what updates left in staging", async () => {
  const { root, deps } = fake()
  for (const other of [OLDER, "9.9.9-rc.1", "notes", "1.0"]) mkdirSync(join(root, "versions", other), { recursive: true })
  mkdirSync(join(root, "staging", "update-left"), { recursive: true })
  mkdirSync(join(root, "staging", "install-going"), { recursive: true })
  const said = await updated(deps)
  expect(said).toMatchObject({ code: 0, data: { updated: true } })
  expect(said.data.removed.sort()).toEqual([OLDER, "9.9.9-rc.1"].sort())
  expect(versions(root)).toEqual(["1.0", VERSION, NEWER, "notes"].sort())
  expect(readdirSync(join(root, "staging"))).toEqual(["install-going"])
})

test("`manina update VERSION` installs that release: a prerelease, or an older one", async () => {
  const { root, deps } = fake()
  expect(await updated(deps, [`v${OLDER}`])).toMatchObject({ code: 0, data: { newest: OLDER, updated: true } })
  expect(pointer(root)).toBe(`${OLDER}\n`)
  expect(await updated(deps, ["not-a-version"]).catch((error) => error.constructor.name)).toBe("UsageError")
})

test("a task going on, or a server that does not say, holds the update back; the server is said to be replaced later", async () => {
  const going = { server: true as const, version: VERSION, runs: [run("1234abcd-0000", "Open Settings")] }
  const busy = fake({ going })
  const refused = await updated(busy.deps)
  expect(refused).toMatchObject({ code: 1, status: "error", data: { updated: false, runs: ["1234abcd-0000"] } })
  expect(refused.error).toContain("1234abcd  iPhone  3 steps  Open Settings")
  expect(refused.error).toContain("manina stop")
  expect(pointer(busy.root)).toBe(`${VERSION}\n`)
  const silent = fake({ going: { server: true, version: VERSION } })
  const unsure = await updated(silent.deps)
  expect(unsure).toMatchObject({ code: 1, data: { updated: false } })
  expect(unsure.error).toContain("cannot tell whether a task is going on")
  // Nothing that could start another server in place of one that does not answer (the review of 5b1ae27).
  expect(unsure.error).toContain("Try again later, or `manina update --force` updates now.")
  expect(unsure.error).not.toMatch(/manina (runs|serve|stop)/)
  expect(pointer(silent.root)).toBe(`${VERSION}\n`)
  const old = fake({ going: { ...going, version: "0.1.0" } })
  const forced = await updated(old.deps, ["--force"])
  expect(forced).toMatchObject({ code: 0, data: { updated: true, server: "0.1.0" } })
  // A task that starts while the new version is fetched: asked again just before current-version changes.
  const late = fake({ going: [{ server: true, version: VERSION, runs: [] }, going] })
  const started = await updated(late.deps)
  expect(started).toMatchObject({ code: 1, data: { updated: false, runs: ["1234abcd-0000"] } })
  expect(started.error).toContain(`manina is still ${VERSION}`)
  expect(pointer(late.root)).toBe(`${VERSION}\n`)
  expect(existsSync(join(late.root, "update.lock"))).toBe(false)
})

test("the program is tried with usage stats off, so its notice is neither spent nor anything sent", async () => {
  const { deps } = fake()
  const log = join(temp(), "probe.log")
  process.env.PROBE_LOG = log
  try {
    expect(await updated(deps)).toMatchObject({ code: 0 })
  } finally {
    delete process.env.PROBE_LOG
  }
  expect(readFileSync(log, "utf8")).toBe("telemetry=0\n")
})

test("no stable release yet: update and --check say so, and how to pick a published one; the daily line forgets the last one", async () => {
  const { root, deps } = fake({ latest: new NoStableRelease() })
  // Thrown, as every command's errors are: `main` says it and exits 1.
  for (const args of [[], ["--check"]]) {
    const said = await update(new Output(true), args, deps).catch((error) => error)
    expect(said).toBeInstanceOf(NoStableRelease)
    expect(said.message).toContain("manina update VERSION")
  }
  expect(pointer(root)).toBe(`${VERSION}\n`)
  const config = temp()
  writeFileSync(join(config, "update-check.json"), JSON.stringify({ checked: 1, latest: NEWER }))
  const saved = { MANINA_CONFIG_DIR: process.env.MANINA_CONFIG_DIR, MANINA_LATEST_URL: process.env.MANINA_LATEST_URL }
  Object.assign(process.env, { MANINA_CONFIG_DIR: config, MANINA_LATEST_URL: `${releases.url}/no-stable` })
  try {
    await checkInBackground()
  } finally {
    for (const [name, value] of Object.entries(saved)) value === undefined ? delete process.env[name] : (process.env[name] = value)
  }
  expect(JSON.parse(readFileSync(join(config, "update-check.json"), "utf8"))).toEqual({ checked: 1 })
})

test("in an install made by the installer, the login service starts its command, not a version that updates remove", () => {
  const { root, exe } = managed()
  mkdirSync(join(root, "bin"))
  writeFileSync(join(root, "bin", "manina"), "")
  const command = [exe, "serve", "--background", "--schedules"]
  expect(serviceProgram(command, { MANINA_MANAGED_INSTALL_ROOT: root }, exe)).toEqual([join(root, "bin", "manina"), "serve", "--background", "--schedules"])
  expect(serviceProgram(command, {}, exe)).toEqual(command)
  expect(serviceProgram(["/elsewhere/manina", "serve"], { MANINA_MANAGED_INSTALL_ROOT: root }, "/elsewhere/manina")).toEqual(["/elsewhere/manina", "serve"])
})

test("only an install made by the installer updates itself; npm, an archive and source are told how", async () => {
  const npmHome = temp()
  const npmProgram = join(npmHome, ".manina", "versions", VERSION, NAME, "manina")
  mkdirSync(join(npmProgram, ".."), { recursive: true })
  writeFileSync(npmProgram, "")
  expect(howInstalled({}, true, npmProgram, npmHome)).toEqual({ kind: "npm" })
  expect(howInstalled({}, true, "/somewhere/manina", npmHome)).toEqual({ kind: "archive" })
  expect(howInstalled({}, false)).toEqual({ kind: "source" })
  for (const [o, kind, says] of [
    [{ marker: "{}" }, "archive", "https://github.com/Manina-AI/manina/releases"],
    [{ env: { MANINA_MANAGED_INSTALL_ROOT: "" } }, "archive", "install.sh | sh"],
  ] as const) {
    const { root, deps, did } = fake(o)
    const said = await updated(deps)
    expect(said).toMatchObject({ code: 1, data: { install: kind } })
    expect(said.error).toContain(says)
    expect([did.latest, pointer(root)]).toEqual([0, `${VERSION}\n`])
    expect(await updated(deps, ["--check"])).toMatchObject({ code: 0, data: { current: VERSION, newest: NEWER, behind: true, install: kind } })
  }
  const npm = fake()
  const said = await updated({ ...npm.deps, env: {}, program: npmProgram, home: npmHome })
  expect(said.error).toContain("npm i -g manina@latest")
  const source = fake()
  expect((await updated({ ...source.deps, compiled: false })).error).toContain("git pull")
})

test("after an update, the new program installs its skill for each agent Manina installed it for, one at a time", async () => {
  const { dir, root, deps, did } = fake({ skill: (agent) => (agent === "claude" ? { status: "error", error: "it was changed since Manina installed it" } : { status: "ok", data: {} }) })
  for (const agent of ["claude", "codex"]) {
    mkdirSync(join(dir, agent, "skills", SKILL), { recursive: true })
    writeFileSync(join(dir, agent, "skills", SKILL, MARK), "{}")
  }
  const said = await updated(deps)
  expect(said).toMatchObject({ code: 0, data: { updated: true, skills: [{ agent: "claude", ok: false, said: "it was changed since Manina installed it" }, { agent: "codex", ok: true }] } })
  const exe = join(root, "versions", NEWER, NAME, "manina")
  expect(did.capture).toEqual([
    [exe, "skill", "install", "claude", "--json"],
    [exe, "skill", "install", "codex", "--json"],
  ])
})

/**
 * `update` with this computer's own server client in a process of its own: HOME and the config dir are the test's,
 * the config dir's server.json names a stand-in that notes every request (update-worker.ts).
 */
async function inWorker(runs: "none" | "404" | "task" | "503") {
  const { dir, root, exe } = managed()
  const newer = join(root, "versions", NEWER, NAME, "manina")
  mkdirSync(join(newer, ".."), { recursive: true })
  writeFileSync(newer, program(NEWER))
  chmodSync(newer, 0o755)
  const requests: string[] = []
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const path = new URL(req.url).pathname
      requests.push(`${req.method} ${path}`)
      if (path === "/health") return runs === "503" ? new Response("", { status: 503 }) : Response.json({ version: "0.1.0", pid: 1, schedules: false })
      if (path === "/runs" && runs !== "404") return Response.json({ runs: runs === "task" ? [run("1234abcd-0000", "Open Settings")] : [] })
      return new Response("", { status: 404 })
    },
  })
  try {
    mkdirSync(join(dir, "config"))
    // The server's process is there (this one's pid stands in for it).
    writeFileSync(join(dir, "config", "server.json"), JSON.stringify({ port: server.port, token: "t", pid: process.pid, version: "0.1.0", schedules: false }))
    const child = Bun.spawn(["bun", join(import.meta.dir, "update-worker.ts")], {
      env: { PATH: process.env.PATH ?? "", HOME: join(dir, "home"), MANINA_CONFIG_DIR: join(dir, "config"), CLAUDE_CONFIG_DIR: join(dir, "claude"), CODEX_HOME: join(dir, "codex"), ROOT: root, PROGRAM: exe, NEWER },
      stdout: "pipe",
      stderr: "pipe",
    })
    const [code, stdout] = await Promise.all([child.exited, new Response(child.stdout).text()])
    return { code, result: JSON.parse(stdout.trim().split("\n").pop()!), requests, pointer: pointer(root).trim() }
  } finally {
    server.stop(true)
  }
}

test("with the real server client: a task, a /runs that fails, or a server that does not answer, holds the update back, and update never stops the server", async () => {
  const unsure = await inWorker("404")
  expect(unsure).toMatchObject({ code: 1, result: { status: "error" }, pointer: VERSION })
  expect(unsure.result.error).toContain("cannot tell whether a task is going on")
  // The review of 1cd0c9a: its process is there, but /health fails.
  const unhealthy = await inWorker("503")
  expect(unhealthy).toMatchObject({ code: 1, result: { status: "error" }, pointer: VERSION })
  expect(unhealthy.result.error).toContain("cannot tell whether a task is going on")
  const busy = await inWorker("task")
  expect(busy).toMatchObject({ code: 1, result: { status: "error", data: { runs: ["1234abcd-0000"] } }, pointer: VERSION })
  const idle = await inWorker("none")
  expect(idle).toMatchObject({ code: 0, result: { status: "ok", data: { updated: true, server: "0.1.0" } }, pointer: NEWER })
  // Asked, never told to end: nothing but questions.
  expect(idle.requests.every((r) => r === "GET /health" || r === "GET /runs")).toBe(true)
})

test("the line about a newer release: only at a terminal, not with --json, in CI, from source, when turned off or after update, serve, version, help", () => {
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

test("GitHub is asked about once a day, in the background, and the line is shown about once a day, with the step for this install", () => {
  const { root, exe } = managed()
  const file = join(temp(), "update-check.json")
  let asked = 0
  const said: string[] = []
  const after = (now: number, o: { tty?: boolean } = {}) =>
    updateNotice(["devices"], false, { env: { MANINA_MANAGED_INSTALL_ROOT: root }, program: exe, tty: o.tty ?? true, compiled: true, now, file, ask: () => asked++, say: (line) => said.push(line) })
  const day = 86_400_000
  after(1000, { tty: false })
  expect([asked, said]).toEqual([0, []])
  after(1000)
  // Nothing known yet: the answer is for a later command.
  expect([asked, said]).toEqual([1, []])
  after(2000)
  expect(asked).toBe(1)
  // What the background check notes.
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), latest: NEWER }))
  after(3000)
  expect(said).toEqual([`manina ${NEWER} is out (you have ${VERSION}): manina update`])
  after(4000)
  expect([asked, said.length]).toEqual([1, 1])
  after(3000 + day)
  expect([asked, said.length]).toEqual([2, 2])
  // The same version, or none newer: nothing to say.
  writeFileSync(file, JSON.stringify({ checked: 5 * day, latest: VERSION }))
  after(5 * day + 1)
  expect(said.length).toBe(2)
})

test("when the time of asking cannot be noted, GitHub is not asked; an archive's line names the releases page", () => {
  const locked = temp()
  chmodSync(locked, 0o500)
  let asked = 0
  for (const now of [1, 2, 3]) updateNotice(["devices"], false, { env: {}, tty: true, compiled: true, now, file: join(locked, "update-check.json"), ask: () => asked++, say: () => {} })
  chmodSync(locked, 0o700)
  expect(asked).toBe(process.getuid?.() === 0 ? 1 : 0)
  const file = join(temp(), "update-check.json")
  writeFileSync(file, JSON.stringify({ checked: 1, latest: NEWER }))
  const said: string[] = []
  updateNotice(["devices"], false, { env: {}, program: "/somewhere/manina", tty: true, compiled: true, now: 2, file, ask: () => {}, say: (line) => said.push(line) })
  expect(said).toEqual([`manina ${NEWER} is out (you have ${VERSION}): https://github.com/Manina-AI/manina/releases`])
})
