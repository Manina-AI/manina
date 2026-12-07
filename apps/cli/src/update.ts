// `manina update`: the newest published version, from the npm registry, installed the way this one was. And the
// line that says, at most once a day, that there is one.
//
// What asks the registry carries nothing but the package's name and a user agent that says "manina": no account,
// device or use. The daily check is off with MANINA_NO_UPDATE_CHECK=1, in CI, and for a run from source.

import { spawn } from "node:child_process"
import { existsSync, readFileSync, realpathSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { configDir, VERSION, writePrivate } from "@manina/core"
import { Connection } from "@manina/client"
import type { LiveRun, LiveRuns } from "@manina/contracts"
import { compiled, running, statsHeaders } from "@manina/server"
import { parse, UsageError } from "./args.ts"
import type { Output } from "./output.ts"
import { AGENTS, MARK, SKILL } from "./skill.ts"

const RELEASES = "https://github.com/Manina-AI/manina/releases"
const DAY_MS = 86_400_000

/** The hidden command that asks the registry in the background and notes the answer, for the line after a command. */
export const CHECK = "__check-update"

type Env = Record<string, string | undefined>
/** The registry's dist-tags: `latest` for X.Y.Z, `next` for a prerelease. */
export type Tags = { latest?: string; next?: string }

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

/** -1, 0 or 1 as `a` is older than, the same as or newer than `b`, by semver; undefined when either is not a version. */
export function compareVersions(a: string, b: string): number | undefined {
  const x = SEMVER.exec(a)
  const y = SEMVER.exec(b)
  if (!x || !y) return undefined
  for (const i of [1, 2, 3]) {
    const d = Number(x[i]) - Number(y[i])
    if (d) return Math.sign(d)
  }
  const p = x[4]?.split(".") ?? []
  const q = y[4]?.split(".") ?? []
  // A release is newer than its prereleases.
  if (!p.length || !q.length) return Math.sign(q.length - p.length)
  for (let i = 0; i < Math.min(p.length, q.length); i++) {
    const [s, t] = [p[i]!, q[i]!]
    const [m, n] = [/^\d+$/.test(s), /^\d+$/.test(t)]
    if (m && n && Number(s) !== Number(t)) return Math.sign(Number(s) - Number(t))
    if (m !== n) return m ? -1 : 1
    if (!m && s !== t) return s < t ? -1 : 1
  }
  return Math.sign(p.length - q.length)
}

const isVersion = (v: unknown): v is string => typeof v === "string" && compareVersions(v, v) === 0

/**
 * The newest version for someone on `current`: a release follows `latest`; a prerelease follows whichever of
 * `latest` and `next` is newer, so it comes back to releases when one passes it.
 */
export function newestFor(current: string, tags: Tags): string | undefined {
  const prerelease = SEMVER.exec(current)?.[4] !== undefined
  const channel = (prerelease ? [tags.latest, tags.next] : [tags.latest]).filter(isVersion)
  return channel.reduce<string | undefined>((best, v) => (best === undefined || compareVersions(v, best)! > 0 ? v : best), undefined)
}

const registry = (env: Env) => (env.MANINA_REGISTRY_URL || "https://registry.npmjs.org").replace(/\/+$/, "")

/** The dist-tags of the package manina. */
export async function distTags(env: Env = process.env, timeout = 10_000): Promise<Tags> {
  const res = await fetch(`${registry(env)}/-/package/manina/dist-tags`, { headers: { "User-Agent": "manina", Accept: "application/json" }, signal: AbortSignal.timeout(timeout) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = (await res.json()) as Record<string, unknown> | null
  return { ...(isVersion(body?.latest) ? { latest: body.latest } : {}), ...(isVersion(body?.next) ? { next: body.next } : {}) }
}

type Manager = "npm" | "pnpm" | "bun" | "yarn"
/** How this program came here: through the npm package's launcher (which says so as it starts it), an archive, or source. */
export type Install = { kind: "npm"; manager: Manager; launcher: string; node: string; package: string } | { kind: "archive" } | { kind: "source" }

export function howInstalled(env: Env, isCompiled: boolean): Install {
  if (!isCompiled) return { kind: "source" }
  const { MANINA_NPM_LAUNCHER: launcher, MANINA_NPM_PACKAGE: pkg, MANINA_NPM_NODE: node } = env
  if (!launcher || !pkg || !node) return { kind: "archive" }
  return { kind: "npm", manager: managerOf(pkg), launcher, node, package: pkg }
}

/**
 * Which package manager installed the package globally, from where each keeps its global packages; npm when none
 * says otherwise (whether it is npm's global one is asked of npm: `npmGlobal`).
 */
export function managerOf(dir: string): Manager {
  const at = dir.replace(/\\/g, "/").toLowerCase() + "/"
  if (/\/global\/\d+\/(node_modules|\.pnpm)\//.test(at)) return "pnpm"
  if (/\/install\/global\/node_modules\//.test(at)) return "bun"
  if (/\/yarn\/(data\/)?global\/node_modules\//.test(at)) return "yarn"
  return "npm"
}

/** Whether the package in `pkg` is in `root`, the folder of npm's global packages (`npm root -g`). */
export function npmGlobal(pkg: string, root: string | undefined): boolean {
  if (!root) return false
  const real = (at: string) => {
    try {
      return realpathSync(at)
    } catch {
      return resolve(at)
    }
  }
  return real(dirname(pkg)) === real(root)
}

const INSTALL: Record<Manager, string> = { npm: "npm install -g {package}", pnpm: "pnpm add -g {package}", bun: "bun add -g {package}", yarn: "yarn global add {package}" }

/** The command that installs `version` globally: MANINA_UPDATE_COMMAND's when set, with {version} and {package} (manina@VERSION) filled in. */
export function updateCommand(manager: Manager, version: string, env: Env): string {
  return (env.MANINA_UPDATE_COMMAND || INSTALL[manager]).replaceAll("{package}", `manina@${version}`).replaceAll("{version}", version)
}

/** The archive of this computer's program in a release, as the launcher names it. */
export function archiveName(platform: string = process.platform, arch: string = process.arch): string {
  const system = { darwin: "darwin", linux: "linux", win32: "windows" }[platform] ?? platform
  return `manina-${system}-${arch}${system === "windows" ? ".zip" : ".tar.gz"}`
}

/** Whether a release's SHA256SUMS lists `archive`. */
export const lists = (sums: string, archive: string) => sums.split("\n").some((line) => /^[0-9a-f]{64}$/.test(line.trim().split(/\s+/)[0] ?? "") && line.trim().split(/\s+/)[1] === archive)

/** Where the launcher of `version` fetches its program: MANINA_RELEASE_URL when set, as it reads it. */
const releaseOf = (version: string, env: Env) => env.MANINA_RELEASE_URL || `https://github.com/Manina-AI/manina/releases/download/v${version}`

/**
 * This config dir's server: none, or one that is running with the tasks going on in it; `runs` is undefined when
 * it did not say (an older server, no answer in time, any error), which is not the same as none.
 */
export type Going = { server: false } | { server: true; runs?: LiveRun[] }

/** As `manina runs` shows a task. */
const task = (r: LiveRun) => `${r.id.slice(0, 8)}  ${r.phone}  ${r.steps} steps  ${r.goal}`

export interface UpdateDeps {
  env: Env
  compiled: boolean
  tags: () => Promise<Tags>
  /** The text of a release's SHA256SUMS. */
  sums: (version: string) => Promise<string>
  /** Where npm keeps its global packages (`npm root -g`), if it says. */
  npmRoot: () => Promise<string | undefined>
  going: () => Promise<Going>
  /** Run a command line in the shell, its output passed through (to stderr when `toStderr`); its exit code. */
  shell: (line: string, toStderr: boolean) => Promise<number>
  /** Run a program, its output kept, what it writes on stderr passed through. */
  capture: (argv: string[]) => Promise<{ code: number; stdout: string }>
  /** What the last check of the registry found, for the line after a command. */
  checkFile: string
  now: () => number
}

/** The server is asked once, briefly. */
async function going(): Promise<Going> {
  const info = await running().catch(() => undefined)
  if (!info) return { server: false }
  const api = new Connection({ url: `http://127.0.0.1:${info.port}`, token: info.token }, statsHeaders())
  const runs = await api.get<LiveRuns>("/runs", AbortSignal.timeout(2000)).then((r) => (Array.isArray(r?.runs) ? r.runs : undefined), () => undefined)
  return { server: true, runs }
}

const shellOf = (line: string) => (process.platform === "win32" ? ["cmd.exe", "/d", "/s", "/c", line] : ["sh", "-c", line])

function exec(argv: string[], stdout: "inherit" | "pipe" | 2): Promise<{ code: number; stdout: string }> {
  return new Promise((done) => {
    const child = spawn(argv[0]!, argv.slice(1), { stdio: ["inherit", stdout, "inherit"] })
    let out = ""
    child.stdout?.on("data", (chunk) => (out += chunk))
    child.once("error", () => done({ code: 127, stdout: out }))
    child.once("close", (code) => done({ code: code ?? 1, stdout: out }))
  })
}

export const realDeps = (): UpdateDeps => ({
  env: process.env,
  compiled,
  tags: () => distTags(),
  sums: async (version) => {
    const url = `${releaseOf(version, process.env)}/SHA256SUMS`
    const res = await fetch(url, { headers: { "User-Agent": "manina" }, signal: AbortSignal.timeout(15_000) })
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
    return res.text()
  },
  npmRoot: async () => {
    const said = await exec(shellOf("npm root -g"), "pipe")
    return said.code === 0 ? said.stdout.trim() || undefined : undefined
  },
  going,
  shell: async (line, toStderr) => (await exec(shellOf(line), toStderr ? 2 : "inherit")).code,
  capture: (argv) => exec(argv, "pipe"),
  checkFile: join(configDir(), "update-check.json"),
  now: Date.now,
})

/** The version in the package.json of the launcher's package, as it is now: undefined when it cannot be read. */
function packageVersion(launcher: string): { dir: string; version?: string } {
  let dir = dirname(dirname(launcher))
  try {
    dir = dirname(dirname(realpathSync(launcher)))
    const version = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))?.version
    return { dir, version: typeof version === "string" ? version : undefined }
  } catch {
    return { dir }
  }
}

const USAGE = "manina update [--check] [--force]   install the newest version (--check: only say which it is; --force: even when this is it, or a task may be going on)"

export async function update(out: Output, args: string[], deps: UpdateDeps = realDeps()): Promise<number> {
  const a = parse(args, { check: true, force: true }, USAGE)
  if (a.rest.length) throw new UsageError(USAGE)
  const force = a.flag("force")
  const install = howInstalled(deps.env, deps.compiled)
  const current = VERSION
  if (a.flag("check")) {
    const { newest, behind } = await ask(deps)
    const next = install.kind === "npm" ? "manina update" : install.kind === "source" ? "git pull" : RELEASES
    out.print({ current, newest, behind, install: install.kind }, behind ? `manina ${newest} is out (you have ${current}): ${next}` : `manina ${current} is the newest.`)
    return 0
  }
  if (install.kind !== "npm") {
    const where = install.kind === "source" ? "this is manina run from source: `git pull` (then `bun install`) brings it up to date" : `this manina was not installed with npm, so it cannot update itself: the newest release is at ${RELEASES}`
    return out.fail(new Error(where), { current, install: install.kind })
  }
  const { newest, behind } = await ask(deps)
  if (!behind && !force) {
    out.print({ current, newest, updated: false }, `manina ${current} is the newest.`)
    return 0
  }
  const line = updateCommand(install.manager, newest, deps.env)
  const not = (error: string, data: object = {}) => out.fail(new Error(error), { current, newest, updated: false, ...data })

  // Only npm's global copy is updated with npm's global install: a project's copy is the project's to update, and
  // `npm install -g` would put another copy beside it. A command of the person's own is theirs to choose.
  if (install.manager === "npm" && !deps.env.MANINA_UPDATE_COMMAND) {
    const root = await deps.npmRoot()
    if (!npmGlobal(install.package, root)) {
      return not(
        `this manina is in ${dirname(install.package)}, not in npm's global folder (${root ?? "\`npm root -g\` did not say"}). If it is a project's, update it with that project's package manager; if it was installed with --prefix, run \`npm install -g --prefix DIR manina@${newest}\` with that DIR, or set MANINA_UPDATE_COMMAND to it.`,
        { package: install.package },
      )
    }
  }

  // The new version's launcher fetches its program from its release: that release has to have one for this computer.
  const archive = archiveName()
  const sums = await deps.sums(newest).catch((error) => (error instanceof Error ? error.message : String(error)))
  if (!lists(sums, archive)) {
    return not(`manina ${newest}'s release has no ${archive} yet (${releaseOf(newest, deps.env)}): nothing was changed. Try again later.`)
  }

  // A task going on is not put at risk: nothing is installed while one is, or while the server does not say.
  const now = await deps.going()
  if (now.server && !force) {
    if (now.runs === undefined) {
      return not("a Manina server is running and did not say whether a task is going on in it. `manina runs` lists them, and `manina serve --stop` ends the server (and any task in it); `manina update --force` updates now.")
    }
    if (now.runs.length) {
      return not(
        `a task is going on:\n  ${now.runs.map(task).join("\n  ")}\nLet it finish or end it with \`manina stop\`, then run \`manina update\` again (\`manina update --force\` updates now).`,
        { runs: now.runs.map((r) => r.id) },
      )
    }
  }

  out.say(`Updating manina ${current} to ${newest}: ${line}`)
  const code = await deps.shell(line, out.json)
  if (code !== 0) return not(`\`${line}\` did not succeed (exit ${code}), and manina is still ${current}. Run it yourself to update.`, { command: line })

  // Updated is what the launcher that started this program now is, and what it starts.
  const pkg = packageVersion(install.launcher)
  if (pkg.version !== newest) {
    return not(
      `\`${line}\` succeeded, but the manina that runs here (${pkg.dir}) is still ${pkg.version ?? "unreadable"}: it updated another copy. Install manina@${newest} where this one is${install.manager === "npm" ? ` (npm: \`npm install -g --prefix DIR manina@${newest}\`, DIR the folder above its lib/node_modules)` : ""}.`,
      { command: line, package: pkg.version ?? null },
    )
  }
  const program = [install.node, install.launcher]
  const said = await deps.capture([...program, "version", "--json"])
  const runs = parsed(said.stdout)?.data?.version
  if (said.code !== 0 || runs !== newest) {
    return not(
      `the package in ${pkg.dir} is now ${newest}, but its program ${runs ? `says it is ${runs}` : "did not start"}. Run \`manina version\`, which fetches the program for this computer when it is missing, then \`manina update\` again.`,
      { command: line, package: newest },
    )
  }

  const notes: string[] = []
  if (now.server) notes.push(`The Manina server that is running stays at ${current} until the next manina command starts ${newest}'s in its place.`)
  // The skill text is in each version: where Manina installed it before, the new version installs its own, for
  // each agent on its own, so that one changed by someone does not hold back another.
  const skills: { agent: string; ok: boolean; said?: string }[] = []
  for (const agent of Object.keys(AGENTS).filter((agent) => existsSync(join(AGENTS[agent]!.skills(), SKILL, MARK)))) {
    const result = parsed((await deps.capture([...program, "skill", "install", agent, "--json"])).stdout)
    const ok = result?.status === "ok"
    skills.push({ agent, ok, ...(ok ? {} : { said: result?.error ?? "manina skill install failed" }) })
    notes.push(ok ? `The phone skill for ${AGENTS[agent]!.name} is now ${newest}'s.` : `The phone skill for ${AGENTS[agent]!.name} was left as it is: ${result?.error ?? "manina skill install failed"}.`)
  }
  out.print({ current, newest, updated: true, command: line, server: now.server, skills }, [`manina is now ${newest} (was ${current}).`, ...notes].join("\n"))
  return 0
}

/** The newest version for this one, from the registry, and whether this one is behind it. */
async function ask(deps: UpdateDeps): Promise<{ newest: string; behind: boolean }> {
  let tags: Tags
  try {
    tags = await deps.tags()
  } catch (error) {
    throw new Error(`could not ask the npm registry (${registry(deps.env)}) for the newest version: ${error instanceof Error ? error.message : error}`)
  }
  noteCheck(deps.checkFile, { checked: deps.now(), tags })
  const newest = newestFor(VERSION, tags)
  if (!newest) throw new Error(`the npm registry (${registry(deps.env)}) names no version of manina`)
  return { newest, behind: compareVersions(newest, VERSION)! > 0 }
}

function parsed(text: string): { status?: string; error?: string; data?: any } | undefined {
  try {
    return JSON.parse(text.trim().split("\n").pop() ?? "")
  } catch {
    return undefined
  }
}

/** update-check.json in the config dir: when the registry was last asked, what it said, and when the line was last shown. */
type Check = { checked?: number; tags?: Tags; told?: number }

function readCheck(file: string): Check {
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"))
    return raw && typeof raw === "object" ? raw : {}
  } catch {
    return {}
  }
}

/** Note a change in the file; whether it was written. */
function noteCheck(file: string, change: Check): boolean {
  try {
    writePrivate(file, JSON.stringify({ ...readCheck(file), ...change }))
    return true
  } catch {
    return false
  }
}

/**
 * Whether a command is followed by the line about a newer version: only for a person at a terminal, not with
 * --json, in CI, for a run from source or when MANINA_NO_UPDATE_CHECK is set, and not after the commands that
 * say the version themselves, or the server.
 */
export function noticeWanted(args: string[], o: { json: boolean; tty: boolean; env: Env; compiled: boolean }): boolean {
  const off = o.env.MANINA_NO_UPDATE_CHECK
  if (!o.tty || o.json || o.env.CI || (off && off !== "0") || !o.compiled) return false
  return !["update", "serve", "version", "--version", "help", "-h", "--help", CHECK].includes(args[0] ?? "")
}

/**
 * After a command: the line saying a newer version is out, from what the registry said when it was last asked,
 * shown at most once a day; and when it was last asked over a day ago, it is asked again by a process of its own,
 * so this command neither waits for it nor fails with it. Its answer is for the next command. When the time of
 * asking cannot be noted, it is not asked: else every command would.
 */
export function updateNotice(args: string[], json: boolean, o: { env?: Env; tty?: boolean; compiled?: boolean; now?: number; file?: string; ask?: () => void; say?: (line: string) => void } = {}): void {
  try {
    const env = o.env ?? process.env
    const isCompiled = o.compiled ?? compiled
    if (!noticeWanted(args, { json, env, tty: o.tty ?? Boolean(process.stderr.isTTY), compiled: isCompiled })) return
    const file = o.file ?? join(configDir(), "update-check.json")
    const now = o.now ?? Date.now()
    const state = readCheck(file)
    const within = (at: unknown) => typeof at === "number" && at <= now && now - at < DAY_MS
    if (!within(state.checked) && noteCheck(file, { checked: now })) (o.ask ?? askInBackground)()
    const newest = state.tags && newestFor(VERSION, state.tags)
    if (newest && compareVersions(newest, VERSION)! > 0 && !within(state.told) && noteCheck(file, { told: now })) {
      // An archive cannot update itself: the line says where the new one is.
      const next = howInstalled(env, isCompiled).kind === "npm" ? "manina update" : RELEASES
      ;(o.say ?? ((line) => process.stderr.write(line + "\n")))(`manina ${newest} is out (you have ${VERSION}): ${next}`)
    }
  } catch {}
}

function askInBackground(): void {
  spawn(process.execPath, [CHECK], { stdio: "ignore", detached: true }).unref()
}

/** The hidden command: ask the registry, and note what it says. */
export async function checkInBackground(): Promise<void> {
  try {
    noteCheck(join(configDir(), "update-check.json"), { tags: await distTags(process.env, 10_000) })
  } catch {}
}
