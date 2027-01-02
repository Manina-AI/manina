// `manina update` on installs made up in folders of the test's own, against releases served from this process
// (fake-releases.ts). Nothing here touches this computer's ~/.manina, its skills or its server.
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { VERSION } from "@manina/core"
import { Output } from "../src/output.ts"
import { type Connection } from "@manina/client"
import { doctor, versionCheck } from "../src/doctor.ts"
import { AUTO_IDLE_MS, autoUpdate, compareVersions, howInstalled, latestRelease, newerRelease, NoStableRelease, serverUpdate, agentHints, ASK, update, hints, notices, updateHint, hintSaid, type UpdateDeps } from "../src/update.ts"
import { callTool, counted, mcpHint } from "../src/mcp.ts"
import { hintWith } from "../src/output.ts"
import { withUpdate } from "@manina/server"
import { fakeReleases, NAME, program } from "./fake-releases.ts"

const [major] = VERSION.split(".").map(Number) as [number]
const NEWER = `${major + 1}.0.0`
const NEWEST = `${major + 1}.1.0`
const OLDER = "0.0.1"
const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "manina-update-")))

let releases: Awaited<ReturnType<typeof fakeReleases>>
const ciBefore = process.env.CI
beforeAll(async () => {
  // As on CI, whether this computer's own agents have the phone skill is not looked at: a test that wants its hint gives one.
  process.env.CI = "1"
  releases = await fakeReleases(temp(), [OLDER, NEWER, NEWEST], { "9.9.6": "9.9.5" }, ["9.9.3"])
})
afterAll(() => {
  if (ciBefore === undefined) delete process.env.CI
  else process.env.CI = ciBefore
  releases?.server.stop(true)
})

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

/** The made-up world for `update`: the install, GitHub and the agents' skills; what each was asked. */
function fake(o: { latest?: string | Error; marker?: string; env?: Record<string, string>; skill?: (agent: string) => object; installer?: number; running?: string[] } = {}) {
  const install = managed({ marker: o.marker })
  // The agents' skills are looked for here, never in this computer's own.
  process.env.CLAUDE_CONFIG_DIR = join(install.dir, "claude")
  process.env.CODEX_HOME = join(install.dir, "codex")
  const did = { latest: 0, capture: [] as string[][], installed: [] as string[] }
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
    capture: async (argv) => (did.capture.push(argv), { code: 0, stdout: JSON.stringify(o.skill?.(argv.at(-2)!) ?? { status: "ok", data: {} }) }),
    installer: async (version) => (did.installed.push(version ?? ""), o.installer ?? 0),
    checkFile: join(install.dir, "update-check.json"),
    now: () => 0,
    running: async () => o.running ?? [],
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
  expect(said).toMatchObject({ code: 0, data: { current: VERSION, newest: NEWER, updated: true, removed: [] } })
  expect(pointer(root)).toBe(`${NEWER}\n`)
  expect(versions(root)).toEqual([VERSION, NEWER].sort())
  expect(readFileSync(join(root, "versions", NEWER, NAME, "native", "helper"), "utf8")).toBe(NEWER)
  expect(readdirSync(join(root, "staging"))).toEqual([])
  expect(existsSync(join(root, "update.lock"))).toBe(false)
  // Already the newest: nothing to do.
  expect(await updated({ ...deps, latest: async () => VERSION })).toMatchObject({ code: 0, data: { updated: false } })
})

test("an update removes the old versions but keeps one still running (a server, an agent's manina mcp)", async () => {
  const { root, deps } = fake({ running: ["0.0.2"] })
  for (const old of [OLDER, "0.0.2"]) mkdirSync(join(root, "versions", old, NAME), { recursive: true })
  const said = await updated(deps)
  expect(said.data.removed).toEqual([OLDER])
  expect(versions(root)).toEqual(["0.0.2", VERSION, NEWER].sort())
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

test("only an install made by the installer updates itself; npm, an archive and source are told how", async () => {
  const npmHome = temp()
  const npmProgram = join(npmHome, ".manina", "versions", VERSION, NAME, "manina")
  mkdirSync(join(npmProgram, ".."), { recursive: true })
  writeFileSync(npmProgram, "")
  expect(howInstalled({}, true, npmProgram, npmHome)).toEqual({ kind: "npm" })
  expect(howInstalled({}, true, "/somewhere/manina", npmHome)).toEqual({ kind: "archive" })
  const brewProgram = join(temp(), "Cellar", "manina", VERSION, "libexec", "manina")
  expect(howInstalled({}, true, brewProgram, npmHome)).toEqual({ kind: "brew" })
  expect(howInstalled({}, false)).toEqual({ kind: "source" })
  for (const [o, kind, says] of [
    [{ marker: "{}" }, "archive", "manina update --install"],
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
  const brew = fake()
  expect((await updated({ ...brew.deps, env: {}, program: brewProgram, home: npmHome })).error).toContain("brew upgrade manina")
  expect(await updated({ ...brew.deps, env: {}, program: brewProgram, home: npmHome }, ["--check"])).toMatchObject({ data: { install: "brew" } })
  const source = fake()
  expect((await updated({ ...source.deps, compiled: false })).error).toContain("git pull")
})

test("a manina unpacked by hand: --install runs the official installer once, for the version asked", async () => {
  const { root, deps, did } = fake({ marker: "{}" })
  expect(await updated(deps, ["--install"])).toMatchObject({ code: 0, data: { install: "archive", migrated: true } })
  expect(await updated(deps, ["--install", "9.9.5"])).toMatchObject({ code: 0, data: { migrated: true } })
  expect(did.installed).toEqual(["", "9.9.5"])
  expect(pointer(root)).toBe(`${VERSION}\n`)
  const failed = fake({ marker: "{}", installer: 1 })
  expect(await updated(failed.deps, ["--install"])).toMatchObject({ code: 1, data: { migrated: false } })
  // An install made by the installer updates as before: --install does not run the installer again.
  const own = fake()
  expect(await updated(own.deps, ["--install"])).toMatchObject({ code: 0, data: { updated: true } })
  expect(own.did.installed).toEqual([])
})

test("while a newer release is known, a command at a terminal says so once a day; GitHub is asked at most every four hours", () => {
  const { root, exe, dir } = managed()
  const file = join(dir, "update-check.json")
  const env = { MANINA_MANAGED_INSTALL_ROOT: root }
  let asked = 0
  const said: string[] = []
  const after = (args: string[], o: { json?: boolean; tty?: boolean; env?: Record<string, string>; compiled?: boolean; now?: number } = {}) =>
    notices(args, o.json ?? false, { signedOut: () => false, env: o.env ?? env, tty: o.tty ?? true, compiled: o.compiled ?? true, program: exe, file, now: o.now ?? 1000, ask: () => void asked++, say: (line) => void said.push(line) })
  after(["devices"])
  expect([asked, said]).toEqual([1, []])
  writeFileSync(file, JSON.stringify({ checked: 1000, latest: NEWER }))
  for (const now of [1000, 2000, 3000]) after(["tap", "1", "2"], { now })
  expect(asked).toBe(1)
  expect(said).toEqual([`manina ${NEWER} is out (you have ${VERSION}): run \`manina update\``])
  // Four hours on, GitHub is asked again in the background; the line comes again the day after.
  after(["devices"], { now: 1000 + 4 * 3_600_000 })
  expect([asked, said.length]).toEqual([2, 1])
  writeFileSync(file, JSON.stringify({ checked: 1000 + 24 * 3_600_000, latest: NEWER, shown: { update: 1000 } }))
  after(["devices"], { now: 1000 + 24 * 3_600_000 })
  expect(said).toHaveLength(2)
  // Not with --json, off a terminal, in CI, when turned off, from source, or after `manina update` and `doctor` (it has its own check).
  for (const o of [{ json: true }, { env: { ...env, CI: "1" } }, { env: { ...env, MANINA_NO_UPDATE_CHECK: "1" } }, { compiled: false }]) after(["devices"], o)
  after(["update"])
  after(["doctor"])
  expect(said).toHaveLength(2)
  // Off a terminal (a script, an agent's shell): once an hour, with what the agent is to do.
  for (const now of [5000, 6000, 5000 + 3_600_000]) after(["screen", "--text"], { tty: false, now })
  expect(said).toHaveLength(4)
  expect(said[3]).toBe(`manina ${NEWER} is out (you have ${VERSION}, which lacks its fixes for driving the phone): run \`manina update\`. ${ASK}`)
  // This version or older is nothing to say; an npm install is told its own command.
  writeFileSync(file, JSON.stringify({ checked: 1000, latest: VERSION }))
  after(["devices"])
  expect(said).toHaveLength(4)
  writeFileSync(file, JSON.stringify({ checked: 1000, latest: NEWER }))
  expect(newerRelease({ env: {}, compiled: true, program: "/somewhere/manina", file, now: 1000 })).toMatchObject({ command: "manina update --install", step: "run `manina update --install`" })
})

test("an install made by the installer updates itself after an hour unused, not with an agent's session open or turned off, and once per release", async () => {
  const { root, exe, dir } = managed()
  const file = join(dir, "update-check.json")
  writeFileSync(file, JSON.stringify({ checked: 1000, latest: NEWER }))
  const started: string[][] = []
  let sessions = 0
  const tick = (idle: number, o: { env?: Record<string, string>; auto?: boolean; program?: string; now?: number } = {}) =>
    autoUpdate(idle, { env: o.env ?? { MANINA_MANAGED_INSTALL_ROOT: root }, compiled: true, program: o.program ?? exe, file, now: o.now ?? 2000, ask: () => {}, auto: o.auto ?? true, sessions: async () => sessions, start: (argv) => void started.push(argv) })
  expect(await tick(AUTO_IDLE_MS - 1)).toBeUndefined()
  sessions = 1
  expect(await tick(AUTO_IDLE_MS)).toBeUndefined()
  sessions = 0
  expect(await tick(AUTO_IDLE_MS, { auto: false })).toBeUndefined()
  expect(await tick(AUTO_IDLE_MS, { env: { MANINA_MANAGED_INSTALL_ROOT: root, MANINA_AUTO_UPDATE: "0" } })).toBeUndefined()
  expect(await tick(AUTO_IDLE_MS, { program: "/somewhere/manina" })).toBeUndefined()
  expect(started).toEqual([])
  expect(await tick(AUTO_IDLE_MS)).toBe(NEWER)
  expect(started).toEqual([[exe, "update", "--json"]])
  // The same release is not started again a few minutes later (an update that failed).
  expect(await tick(AUTO_IDLE_MS, { now: 2000 + 5 * 60_000 })).toBeUndefined()
  expect(started).toHaveLength(1)
})

test("an agent hears of a newer release once an hour from commands and once in an MCP session, and GET /devices says it each time, from the cached check only", async () => {
  const { root, exe, dir } = managed()
  const file = join(dir, "update-check.json")
  const env = { MANINA_MANAGED_INSTALL_ROOT: root }
  let asked = 0
  const o = (now = 1000, more: { env?: Record<string, string>; compiled?: boolean } = {}) => ({ env: more.env ?? env, compiled: more.compiled ?? true, program: exe, file, now, ask: () => void asked++ })
  const hint = { latest: NEWER, current: VERSION, command: "manina update", message: `manina ${NEWER} is out (you have ${VERSION}, which lacks its fixes for driving the phone): run \`manina update\`` }
  // Nothing known yet: no hint, and the check is left to its own process.
  expect(updateHint(["devices"], o())).toBeUndefined()
  expect(asked).toBe(1)
  writeFileSync(file, JSON.stringify({ checked: 1000, latest: NEWER }))
  const line = `${hint.message}. ${ASK}; then restart this MCP server (\`manina mcp\`) so the new version answers.`
  const signedIn = { signedOut: () => false }
  expect([2000, 3000, 2000 + 3_600_000].map((now) => agentHints(["tap", "1", "2"], { ...o(now), ...signedIn }))).toEqual([{ update: hint }, {}, { update: hint }])
  const session = new Set<"login" | "update">()
  expect([2000, 3000, 2000 + 3_600_000].map((now) => mcpHint({ ...o(now), ...signedIn }, session))).toEqual([line, undefined, undefined])
  // Signed out later in the session: that is said once too.
  expect(mcpHint({ ...o(), signedOut: () => true }, session)).toMatch(/^nobody is signed in/)
  expect(asked).toBe(1)
  // Four hours on, GitHub is asked again in its own process.
  expect(updateHint(["devices"], o(2000 + 4 * 3_600_000))).toEqual(hint)
  expect(asked).toBe(2)
  // Not after the commands that say the version themselves, and not when release checks are off.
  writeFileSync(file, JSON.stringify({ checked: 1000, latest: NEWER }))
  for (const command of ["version", "doctor", "update", "serve", "mcp"]) expect(updateHint([command], o())).toBeUndefined()
  for (const more of [{ env: { ...env, CI: "1" } }, { env: { ...env, MANINA_NO_UPDATE_CHECK: "1" } }, { compiled: false }]) expect(updateHint(["devices"], o(1000, more))).toBeUndefined()
  expect(asked).toBe(2)
  // The server's /devices says it each time while it is out; nothing when this version is the newest.
  const list = { devices: [], problems: [] }
  expect(withUpdate(list, () => serverUpdate(o()))).toEqual({ ...list, update: hint })
  expect(withUpdate(list, () => serverUpdate(o()))).toEqual({ ...list, update: hint })
  expect(withUpdate(list, () => { throw new Error("no") })).toEqual(list)
  writeFileSync(file, JSON.stringify({ checked: 1000, latest: VERSION }))
  expect(withUpdate(list, () => serverUpdate(o()))).toEqual(list)
  expect(asked).toBe(2)
})

test("while nobody is signed in, a command says so with `manina login`, to an agent once an hour; not the commands about signing in", () => {
  const { exe, dir } = managed()
  const o = { env: {}, compiled: false, program: exe, file: join(dir, "update-check.json"), signedOut: () => true }
  const said: string[] = []
  const say = (line: string) => void said.push(line)
  notices(["screen"], false, { ...o, tty: true, say })
  notices(["screen"], false, { ...o, tty: false, say })
  notices(["screen"], false, { ...o, tty: false, say })
  expect(agentHints(["screen"], o)).toEqual({})
  expect(said).toEqual([expect.stringMatching(/run `manina login`/), expect.stringMatching(/run `manina login`.*Ask the person to run it now/)])
  expect(hints(["devices"], o)).toEqual({ login: { command: "manina login", message: expect.stringContaining("nobody is signed in") } })
  expect(mcpHint(o, new Set())).toBe(said[1])
  for (const command of ["login", "auth", "doctor", "mcp"]) expect(hints([command], o)).toEqual({})
  expect(hints(["devices"], { ...o, signedOut: () => false })).toEqual({})
})

test("--json output carries the hint as `update` beside status and data, only when there is one", () => {
  const printed: string[] = []
  const log = spyOn(console, "log").mockImplementation((line: string) => void printed.push(line))
  try {
    let next: object | undefined = { latest: NEWER }
    hintWith(() => (next ? { update: next } : {}))
    new Output(true).print({ a: 1 }, "")
    next = undefined
    new Output(true).print({ a: 1 }, "")
    next = { latest: NEWER }
    new Output(true).fail(new Error("no"))
    expect(printed.map((line) => JSON.parse(line))).toEqual([{ status: "ok", data: { a: 1 }, update: { latest: NEWER } }, { status: "ok", data: { a: 1 } }, { status: "error", error: "no", update: { latest: NEWER } }])
  } finally {
    hintWith(undefined)
    log.mockRestore()
  }
})

test("an MCP tool result ends with the hint's line when there is one, after the answer, on success or failure", async () => {
  const ok = await callTool("devices", {}, counted(async (_, out) => (out.print({}, "one phone"), 0)), undefined, () => "manina 9.0.0 is out")
  expect(ok.content).toEqual([{ type: "text", text: "one phone" }, { type: "text", text: "manina 9.0.0 is out" }])
  const failed = await callTool("devices", {}, counted(async (_, out) => out.fail(new Error("no phone"))), undefined, () => "manina 9.0.0 is out")
  expect([failed.isError, failed.content.at(-1)]).toEqual([true, { type: "text", text: "manina 9.0.0 is out" }])
  const none = await callTool("devices", {}, counted(async (_, out) => (out.print({}, "one phone"), 0)), undefined, () => undefined)
  expect(none.content).toEqual([{ type: "text", text: "one phone" }])
})

test("doctor has a version check: a note with the step when a newer release is out, and the JSON names it for an agent", async () => {
  const { root, exe, dir } = managed()
  const file = join(dir, "update-check.json")
  const o = { env: { MANINA_MANAGED_INSTALL_ROOT: root, MANINA_LATEST_URL: `${releases.url}/latest` }, compiled: true, program: exe, file, ask: () => {} }
  releases.how.latest = NEWEST
  const newer = await versionCheck(o)
  expect(newer?.check).toEqual({ name: "version", ok: false, optional: true, saw: `manina ${NEWEST} is out (you have ${VERSION})`, next: "run `manina update`" })
  releases.how.latest = VERSION
  expect((await versionCheck(o))?.check).toEqual({ name: "version", ok: true, saw: `${VERSION}, the newest` })
  expect(await versionCheck({ ...o, env: { ...o.env, MANINA_NO_UPDATE_CHECK: "1" } })).toBeUndefined()
  expect(await versionCheck({ ...o, compiled: false })).toBeUndefined()

  // A newer release does not fail doctor: it is a note, and the JSON carries what to tell the person.
  const answers: Record<string, unknown> = {
    "/devices": { devices: [{ platform: "iphone", id: "phone" }], problems: [] },
    "/iphone": { name: "main", receiver: "Manina", bluetooth: "powered on", advertising: true, paired: true, keyboard: true, mirroring: true, stage: "" },
    "/look": { pieces: [] },
    "/auth": { providers: [] },
  }
  const api = { get: async (path: string) => answers[path.split("?")[0]!] } as unknown as Connection
  const out = new Output(true)
  const printed: unknown[] = []
  spyOn(out, "print").mockImplementation((data) => void printed.push(data))
  spyOn(out, "fail").mockImplementation((_text, data) => (printed.push(data), 1))
  await doctor(out, async () => api, undefined, async () => newer)
  const data = printed[0] as { checks: { name: string }[]; update: unknown }
  expect(data.checks.at(-1)).toEqual(newer!.check)
  expect(data.update).toEqual({ latest: NEWEST, current: VERSION, command: "manina update" })
  printed.length = 0
  await doctor(out, async () => api, undefined, async () => undefined)
  expect(printed[0]).not.toHaveProperty("update")
})

test("an agent with no phone skill hears of `manina skill install` and of run once an hour, after phone commands only, never at a terminal", async () => {
  const { exe, dir } = managed()
  const o = { env: {}, compiled: false, program: exe, file: join(dir, "update-check.json"), signedOut: () => false }
  const { skillHint } = await import("../src/skill.ts")
  const none = () => skillHint(["screen"], () => "none")
  const said: string[] = []
  const say = (line: string) => void said.push(line)
  notices(["screen"], false, { ...o, tty: true, say, skill: none } as Parameters<typeof notices>[2])
  expect(said).toEqual([])
  expect(hintSaid()).not.toBe("skill")
  expect([1000, 2000, 1000 + 3_600_000].map((now) => Boolean(agentHints(["screen"], { ...o, now, skill: none }).skill))).toEqual([true, false, true])
  expect(none()?.message).toContain('manina run "GOAL"')
  // The command's stats say which hint it carried: the skill's, given above.
  expect(hintSaid()).toBe("skill")
  // Signed out too: the sign-in hint does not push it out; both come, each on its own hour.
  const out = { ...o, file: join(dir, "signed-out.json"), signedOut: () => true, skill: none }
  expect(Object.keys(agentHints(["screen"], { ...out, now: 1000 })).sort()).toEqual(["login", "skill"])
  expect(agentHints(["screen"], { ...out, now: 2000 })).toEqual({})
  expect(skillHint(["doctor"], () => "none")).toBeUndefined()
  expect(skillHint(["tap"], () => "current")).toBeUndefined()
})
