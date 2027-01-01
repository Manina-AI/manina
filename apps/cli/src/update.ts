// `manina update`: an install made by install.sh brought to the newest release, beside the version in use. The
// new version is fetched from its release, checked against the release's SHA256SUMS, unpacked into staging, run
// (it has to say it is that version), moved into versions/VERSION, and only then named in current-version; the
// versions other than it and the one that ran the update are removed. A failure before current-version changes
// leaves the version in use as it was. One update at a time (update.lock). No package manager is involved.
//
// And the line that says, after each command at a terminal while one is out, that there is a newer release; the
// interface (`manina`) and `manina doctor` say it too. An agent or a program hears it as well while one is out: at most
// once an hour from commands (an `update` field in --json output, a line on stderr off a terminal: agentHints), once in
// each MCP session (mcpHint), and each time in the server's GET /devices.
// Old versions miss fixes for driving the phone, so the agent is told to tell the person. An install made by the
// installer is also updated by its server once nothing was asked of it for an hour, no task runs and no agent's
// `manina mcp` is open (autoUpdate); `manina update --auto off` or MANINA_AUTO_UPDATE=0 stops that. GitHub is
// asked about every four hours, in the background (doctor asks each time).
// What asks GitHub which release is the newest carries nothing but a user agent that says "manina": no account,
// device or use. It is off with MANINA_NO_UPDATE_CHECK=1, in CI, and for a run from source.

import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve, sep } from "node:path"
import type { UpdateHint } from "@manina/contracts"
import { agentSessions, codingAgent, compareVersions, configDir, readConfig, VERSION, versionsRunning, writeConfig, writePrivate } from "@manina/core"
import { compiled, idleServer, readServerInfo, running } from "@manina/server"
import { parse, UsageError } from "./args.ts"
import { ASK_LOGIN, loginHint, type LoginHint } from "./login-notice.ts"
import { paint, type Output } from "./output.ts"
import { named } from "./theme.ts"
import { received, type Progress } from "./progress.ts"

export { compareVersions }
import { AGENTS, MARK, SKILL, skillHint, type SkillHint } from "./skill.ts"

const REPO = "https://github.com/Manina-AI/manina"
const RELEASES = `${REPO}/releases`
const INSTALLER = process.platform === "win32" ? "irm https://manina.ai/install.ps1 | iex" : "curl -fsSL https://manina.ai/install.sh | sh"
/** How long what GitHub last said is trusted before it is asked again (in the background). */
const CHECK_MS = 4 * 3_600_000
/** How often commands say each hint to an agent (agentHints): each is a process of its own, so no "first" is known. */
const HINT_MS = 3_600_000

/** The hidden command that asks GitHub in the background and notes the answer, for the line after a command. */
export const CHECK = "__check-update"

type Env = Record<string, string | undefined>

/** A version's name: the only names made into folders, named in current-version, or removed. */
const VERSION_NAME = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

/** GitHub has no stable release yet: releases/latest leads to the list of releases. */
export class NoStableRelease extends Error {
  constructor() {
    super(`no stable release of Manina is published yet. Pick a published one by its tag, from ${RELEASES}: \`manina update VERSION\``)
  }
}

/**
 * The newest release (GitHub's latest: never a prerelease), from where github.com/…/releases/latest sends one:
 * …/releases/tag/vVERSION; with none yet, it sends to …/releases (NoStableRelease). MANINA_LATEST_URL asks
 * elsewhere (tests).
 */
export async function latestRelease(env: Env = process.env, timeout = 10_000): Promise<string> {
  const url = env.MANINA_LATEST_URL || `${RELEASES}/latest`
  const res = await fetch(url, { redirect: "manual", headers: { "User-Agent": "manina" }, signal: AbortSignal.timeout(timeout) })
  void res.body?.cancel().catch(() => {})
  const location = res.headers.get("location") ?? ""
  if (/\/releases\/?$/.test(location)) throw new NoStableRelease()
  const tag = /\/releases\/tag\/v?([^/?#]+)$/.exec(location)?.[1]
  if (!tag || !VERSION_NAME.test(tag)) throw new Error(`${url} did not name a release (HTTP ${res.status})`)
  return tag
}

/** Where a version's archives are: its GitHub release, or MANINA_RELEASE_URL with {version} filled in. */
const releaseOf = (version: string, env: Env) => (env.MANINA_RELEASE_URL || `${RELEASES}/download/v{version}`).replaceAll("{version}", version)

const system = { darwin: "darwin", linux: "linux", win32: "windows" }[process.platform as string] ?? process.platform
const NAME = `manina-${system}-${process.arch}`
const WINDOWS = process.platform === "win32"
const ARCHIVE = `${NAME}${WINDOWS ? ".zip" : ".tar.gz"}`
const PROGRAM = WINDOWS ? "manina.exe" : "manina"
// Windows' own tar.exe (bsdtar) opens the zip; another tar on PATH (Git's, MSYS2's) may not.
const TAR = WINDOWS ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar"
const programOf = (root: string, version: string) => join(root, "versions", version, NAME, PROGRAM)

const real = (at: string) => {
  try {
    return realpathSync(at)
  } catch {
    return resolve(at)
  }
}
// Windows' paths are the same in any case (C:\Users and c:\users).
const folded = (at: string) => (WINDOWS ? real(at).toLowerCase() : real(at))
const inside = (at: string, dir: string) => folded(at).startsWith(folded(dir) + sep)

/**
 * How this program came here. Managed: by install.sh, whose command says where the install is
 * (MANINA_MANAGED_INSTALL_ROOT), which has its marker, and this program is one of its versions. Npm: one of the npm
 * launcher's programs (~/.manina/versions, which the launcher shares, or its MANINA_INSTALL_DIR). Brew: the formula
 * in Manina-AI/homebrew-tap, which keeps the program in Homebrew's Cellar/manina. Else an archive unpacked by hand,
 * or Bun running the source.
 */
export type Install = { kind: "managed"; root: string } | { kind: "npm" } | { kind: "brew" } | { kind: "archive" } | { kind: "source" }

export function howInstalled(env: Env, isCompiled: boolean, program: string = process.execPath, home: string = homedir()): Install {
  if (!isCompiled) return { kind: "source" }
  const root = env.MANINA_MANAGED_INSTALL_ROOT
  if (root && marked(root) && inside(program, join(root, "versions"))) return { kind: "managed", root: real(root) }
  if (inside(program, join(home, ".manina", "versions")) || (env.MANINA_INSTALL_DIR && inside(program, env.MANINA_INSTALL_DIR))) return { kind: "npm" }
  if (real(program).includes(`${sep}Cellar${sep}manina${sep}`)) return { kind: "brew" }
  return { kind: "archive" }
}

/** Whether the install's marker is install.sh's. */
function marked(root: string): boolean {
  try {
    const marker = JSON.parse(readFileSync(join(root, "managed-install.json"), "utf8"))
    return marker?.kind === "manina-managed-install" && marker.schemaVersion === 1 && marker.layout === "versions-v1"
  } catch {
    return false
  }
}

/** What to do to update an install that `manina update` does not. */
function howElse(install: Install): string {
  if (install.kind === "npm") return `this manina came from npm: \`npm i -g manina@latest\` updates it (or install it with \`${INSTALLER}\`, which \`manina update\` keeps up to date)`
  if (install.kind === "brew") return "this manina came from Homebrew: `brew upgrade manina` updates it"
  if (install.kind === "source") return "this is manina run from source: `git pull` (then `bun install`) brings it up to date"
  return `this manina was unpacked from an archive, which \`manina update\` does not change. \`manina update --install\` installs it the official way in one step (it runs \`${INSTALLER}\`); from then on \`manina update\` keeps it up to date`
}

/** What gets the newest release, for the line about it: a command, or where to download it. */
const nextStep = (install: Install) => (install.kind === "managed" ? "manina update" : install.kind === "npm" ? "npm i -g manina@latest" : install.kind === "brew" ? "brew upgrade manina" : install.kind === "archive" ? "manina update --install" : RELEASES)

/** Run a program, its output kept, what it writes on stderr passed through unless `quiet`. */
function exec(argv: string[], o: { quiet?: boolean; env?: Env } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done) => {
    const child = spawn(argv[0]!, argv.slice(1), { stdio: ["ignore", "pipe", o.quiet ? "pipe" : "inherit"], env: o.env ?? process.env })
    let [out, err] = ["", ""]
    child.stdout?.on("data", (chunk) => (out += chunk))
    child.stderr?.on("data", (chunk) => (err += chunk))
    child.once("error", (error) => done({ code: 127, stdout: out, stderr: error.message }))
    child.once("close", (code) => done({ code: code ?? 1, stdout: out, stderr: err }))
  })
}

export interface UpdateDeps {
  env: Env
  compiled: boolean
  /** This program, and the home folder: where the npm launcher keeps its programs. */
  program: string
  home: string
  latest: () => Promise<string>
  /** Run a program, its output kept, what it writes on stderr passed through. */
  capture: (argv: string[]) => Promise<{ code: number; stdout: string }>
  /** Run the official installer (install.sh, or install.ps1 on Windows), its output shown: its exit status. */
  installer: (version?: string) => Promise<number>
  /** What the last check found, for the line after a command. */
  checkFile: string
  now: () => number
  /** The versions something on this computer runs from now (a server, an agent's `manina mcp`): kept by an update. */
  running: () => Promise<string[]>
  /** The server on this computer: none, one with no task (restarted as the new version), or one with a task going on. */
  server?: () => Promise<"idle" | "busy" | undefined>
}

export const realDeps = (): UpdateDeps => ({
  env: process.env,
  compiled,
  program: process.execPath,
  home: homedir(),
  latest: () => latestRelease(),
  capture: (argv) => exec(argv),
  installer: (version) =>
    new Promise((done) => {
      const argv = WINDOWS ? ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", INSTALLER] : ["sh", "-c", INSTALLER]
      const child = spawn(argv[0]!, argv.slice(1), { stdio: "inherit", env: { ...process.env, MANINA_INSTALL_REASON: "update", MANINA_NO_START: "1", ...(version && { MANINA_VERSION: version }) } })
      child.once("error", () => done(127))
      child.once("close", (code) => done(code ?? 1))
    }),
  checkFile: join(configDir(), "update-check.json"),
  now: Date.now,
  running: async () => [...(await versionsRunning()), readServerInfo()?.version ?? ""],
  server: async () => ((await idleServer()) ? "idle" : (await running()) ? "busy" : undefined),
})

/** Run a program and require that it says it is `version`; else why not: its exit status and what it said on stderr. */
async function tryIt(program: string, version: string): Promise<void> {
  // Usage stats are off for this run: it is not the person's, and their first notice is not spent on it.
  const ran = await exec([program, "version", "--json"], { quiet: true, env: { ...process.env, MANINA_TELEMETRY: "0", MANINA_NO_UPDATE_CHECK: "1" } })
  const said = parsed(ran.stdout)?.data?.version
  if (ran.code !== 0 || said !== version) {
    const stderr = ran.stderr.trim().split("\n").slice(-3).join(" ")
    const why = ran.code !== 0 || !said ? `did not run (exit ${ran.code}${stderr ? `: ${stderr}` : ""})` : `says it is ${said}`
    throw new Error(`${program} ${why}, not ${version}`)
  }
}

/** No byte for this long: the download stalled. */
const STALL_MS = 60_000

/** A file of a release; `progress` hears how much has come. */
async function download(url: string, progress?: Progress): Promise<Buffer> {
  const stall = new AbortController()
  let timer = setTimeout(() => stall.abort(), STALL_MS)
  try {
    const res = await fetch(url, { redirect: "follow", headers: { "User-Agent": "manina" }, signal: stall.signal })
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
    return await received(res, {
      at(got, total) {
        clearTimeout(timer)
        timer = setTimeout(() => stall.abort(), STALL_MS)
        progress?.at(got, total)
      },
    })
  } catch (error) {
    throw new Error(`could not download ${url}: ${stall.signal.aborted ? "the connection stalled" : (error as Error).message}`)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Version `version` in versions/, made whole in staging, tried, and moved in. A version folder already there gets
 * the files it lacks (a helper removed since by security software, say), none of its own written over, and is tried.
 * Its program.
 */
async function put(root: string, version: string, env: Env, out: Output): Promise<string> {
  const dir = join(root, "versions", version)
  const program = programOf(root, version)
  const release = releaseOf(version, env)
  const progress = out.progress(`Downloading manina ${version}`)
  const [sums, bytes] = await Promise.all([download(`${release}/SHA256SUMS`), download(`${release}/${ARCHIVE}`, progress)])
  out.status(`Installing manina ${version}…`)
  const wanted = sums.toString().split("\n").map((line) => line.trim().split(/\s+/)).find(([, file]) => file === ARCHIVE)?.[0]
  if (!wanted) throw new Error(`the release's SHA256SUMS (${release}) does not list ${ARCHIVE}`)
  if (createHash("sha256").update(bytes).digest("hex") !== wanted) throw new Error(`${ARCHIVE} does not match the release's SHA256SUMS`)
  mkdirSync(join(root, "staging"), { recursive: true })
  const stage = mkdtempSync(join(root, "staging", "update-"))
  const fill = async () => {
    cpSync(stage, dir, { recursive: true, force: false })
    await tryIt(program, version).catch((error) => {
      throw new Error(`${dir} is there, but ${error.message}: remove that folder and run \`manina update\` again`)
    })
  }
  try {
    writeFileSync(join(stage, ARCHIVE), bytes)
    const unpacked = await exec([TAR, WINDOWS ? "-xf" : "-xzf", join(stage, ARCHIVE), "-C", stage], { quiet: true })
    rmSync(join(stage, ARCHIVE))
    if (unpacked.code !== 0) throw new Error(`could not unpack ${ARCHIVE}: ${unpacked.stderr.trim()}`)
    await tryIt(join(stage, NAME, PROGRAM), version)
    mkdirSync(join(root, "versions"), { recursive: true })
    // There already (kept from before, or put there by the installer meanwhile, when Windows refuses the rename and
    // waiting does not help): only what it lacks goes in.
    if (existsSync(dir)) await fill()
    else
      try {
        rename(stage, dir)
      } catch (error) {
        if (!existsSync(dir)) throw error
        await fill() // the installer put it there at the same moment
      }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
  return program
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

/**
 * The update lock, shared with install.sh: one install or update at a time. One left by a process that has ended is
 * taken over. Its release.
 */
export function lock(root: string): () => void {
  const at = join(root, "update.lock")
  for (let tries = 0; tries < 2; tries++) {
    try {
      mkdirSync(at)
      writeFileSync(join(at, "pid"), String(process.pid))
      return () => rmSync(at, { recursive: true, force: true })
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === "EACCES" || code === "EPERM") {
        const fix = WINDOWS ? `give your account Full control of it (its Properties → Security)` : `\`sudo chown -R "$(id -un)" "${root}"\``
        throw new Error(`${root} is not yours to write (made with sudo, or by another user): ${fix}, then \`manina update\` again`)
      }
      if (code !== "EEXIST") throw error
      let pid = 0
      try {
        pid = Number(readFileSync(join(at, "pid"), "utf8"))
      } catch {}
      // No pid yet: one just taken, unless it is old.
      const fresh = !pid && Date.now() - statSync(at).mtimeMs < 10_000
      if ((pid && alive(pid)) || fresh) break
      rmSync(at, { recursive: true, force: true })
    }
  }
  throw new Error("another manina install or update is running; try again when it has finished")
}

/** Under the lock: what updates left in staging (the installer's own it removes itself). */
function cleanStaging(root: string): void {
  try {
    for (const entry of readdirSync(join(root, "staging"))) if (entry.startsWith("update-")) rmSync(join(root, "staging", entry), { recursive: true, force: true })
  } catch {}
}

/**
 * A rename that waits out Windows holding the file a moment (an antivirus scanning the new program, another manina
 * reading current-version): up to 3 s, then the error as it is.
 */
function rename(from: string, to: string): void {
  for (let tries = 0; ; tries++) {
    try {
      return renameSync(from, to)
    } catch (error) {
      const busy = ["EPERM", "EBUSY", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")
      if (!WINDOWS || !busy || tries >= 30) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
    }
  }
}

/** Name `version` in current-version, in one rename. */
function activate(root: string, version: string): void {
  const temp = join(root, `current-version.${process.pid}`)
  try {
    writeFileSync(temp, `${version}\n`)
    rename(temp, join(root, "current-version"))
  } finally {
    rmSync(temp, { force: true })
  }
}

/**
 * Remove the versions other than `keep`: only folders named as versions; one that cannot go stays till the next
 * update. On Windows a program running cannot be removed: its version's program goes first, and while it cannot, the
 * folder stays whole rather than half removed.
 */
function prune(root: string, keep: string[]): string[] {
  const removed: string[] = []
  let entries: string[] = []
  try {
    entries = readdirSync(join(root, "versions"))
  } catch {}
  for (const entry of entries) {
    if (!VERSION_NAME.test(entry) || keep.includes(entry)) continue
    try {
      if (WINDOWS) rmSync(programOf(root, entry), { force: true })
      rmSync(join(root, "versions", entry), { recursive: true, force: true })
      removed.push(entry)
    } catch {}
  }
  return removed
}

const USAGE =
  "manina update [VERSION] [--check] [--install] [--auto on|off]   install the newest release, or VERSION (--check: only say which is the newest; --install: a manina unpacked by hand is installed the official way; --auto: whether the server updates by itself after an hour unused)"

export async function update(out: Output, args: string[], deps: UpdateDeps = realDeps()): Promise<number> {
  const a = parse(args, { check: true, install: true, auto: "value" }, USAGE)
  const auto = a.value("auto")
  if (auto !== undefined) {
    if (auto !== "on" && auto !== "off") throw new UsageError(USAGE)
    const config = readConfig()
    if (auto === "off") config.autoUpdate = false
    else delete config.autoUpdate
    writeConfig(config)
    out.print({ auto: auto === "on" }, auto === "on" ? "The server updates an install made by the installer by itself, once nothing was asked of it for an hour and no task or agent session is going on." : "The server no longer updates manina by itself: `manina update` does.")
    return 0
  }
  if (a.rest.length > 1 || (a.rest[0] !== undefined && !VERSION_NAME.test(a.rest[0].replace(/^v/, "")))) throw new UsageError(USAGE)
  const asked = a.rest[0]?.replace(/^v/, "")
  const install = howInstalled(deps.env, deps.compiled, deps.program, deps.home)
  const current = VERSION
  if (a.flag("check")) {
    const newest = await newestRelease(deps)
    const behind = compareVersions(newest, current)! > 0
    out.print({ current, newest, behind, install: install.kind }, behind ? `manina ${newest} is out (you have ${current}): ${nextStep(install)}` : `manina ${current} is up to date (the newest release is ${newest}).`)
    return 0
  }
  if (install.kind === "archive" && a.flag("install")) return migrate(out, deps, asked)
  if (install.kind !== "managed") return out.fail(new Error(howElse(install)), { current, install: install.kind })
  const target = asked ?? (await newestRelease(deps))
  if (asked ? target === current : compareVersions(target, current)! <= 0) {
    out.print({ current, newest: target, updated: false }, asked ? `manina ${current} is the one in use.` : `manina ${current} is up to date (the newest release is ${target}).`)
    return 0
  }

  let program: string
  let removed: string[]
  try {
    const release = lock(install.root)
    try {
      cleanStaging(install.root)
      program = await put(install.root, target, deps.env, out)
      activate(install.root, target)
      // The one that ran this update stays too, and any other still running (a server, an agent's `manina mcp`).
      removed = prune(install.root, [target, current, ...(await deps.running().catch(() => []))])
    } finally {
      release()
    }
  } catch (error) {
    return out.fail(new Error(`${error instanceof Error ? error.message : error}. manina is still ${current}.`), { current, newest: target, updated: false })
  }

  const notes: string[] = []
  if (WINDOWS) notes.push(...(await allowReceiver(deps, install.root, target, removed, (line) => out.say(line))))
  // The skill text is in each version: in each folder where Manina installed it before (an agent's, a Claude Code
  // profile's), and only there, the new version installs its own, each on its own, so that one changed by someone,
  // or someone else's skill in another folder, does not hold back another.
  const skills: { agent: string; dir: string; ok: boolean; said?: string }[] = []
  for (const [agent, entry] of Object.entries(AGENTS))
    for (const root of entry.allSkills?.() ?? [entry.skills()]) {
      if (!existsSync(join(root, SKILL, MARK))) continue
      const result = parsed((await deps.capture([program, "skill", "install", "--to", root, "--json"])).stdout)
      const ok = result?.status === "ok"
      const dir = join(root, SKILL)
      skills.push({ agent, dir, ok, ...(ok ? {} : { said: result?.error ?? "manina skill install failed" }) })
      if (!ok) notes.push(`The phone skill for ${entry.name} (${dir}) was left as it is: ${result?.error ?? "manina skill install failed"}.`)
    }
  const renewed = [...new Set(skills.filter((s) => s.ok).map((s) => AGENTS[s.agent]!.name))]
  if (renewed.length) notes.unshift(`The phone skill is updated too (${renewed.join(", ")}).`)
  // The server is the new version's from now, but not in the middle of a task: commands of agents and scripts no
  // longer replace an older one (each replacement restarts Bluetooth), so the update does.
  const server = await deps.server?.().catch(() => undefined)
  let restarted: boolean | undefined
  if (server === "idle") {
    restarted = (await deps.capture([program, "serve", "--restart", "--json"])).code === 0
    notes.push(restarted ? "The server was restarted: an iPhone links again by itself." : `The server is still ${current}: \`manina serve --restart\` starts ${target}.`)
  } else if (server === "busy") notes.push(`The server goes on as ${current} while its task runs: \`manina serve --restart\` after it starts ${target}.`)
  out.print({ current, newest: target, updated: true, removed, skills, ...(server ? { server: restarted ? "restarted" : server === "busy" ? "busy" : "kept" } : {}) }, [`✓ Updated manina from ${current} to ${target}.`, ...notes].join("\n"), (text) => named(text).replace("✓", (mark) => paint("good", mark, true)))
  return 0
}

/**
 * A manina unpacked by hand, installed the official way: the installer puts the release in its own folder and
 * links ~/.local/bin/manina to it (in place of a link to this one). This program is left where it is.
 */
async function migrate(out: Output, deps: UpdateDeps, version?: string): Promise<number> {
  out.say(`Installing manina the official way: ${INSTALLER}`)
  const code = await deps.installer(version)
  if (code !== 0) return out.fail(new Error(`the installer stopped (exit status ${code}); this manina is left as it was`), { current: VERSION, install: "archive", migrated: false })
  const note = WINDOWS
    ? "Open a new terminal to use it."
    : `Open a new terminal to use it. This one, ${deps.program}, was left where it is: delete it if \`command -v manina\` still names it.`
  out.print({ current: VERSION, install: "archive", migrated: true }, `Installed the official way; \`manina update\` keeps it up to date from now on. ${note}`)
  return 0
}

/**
 * On Windows, the firewall rule that lets the iPhone's screen in to the new version's receiver: a rule names its
 * program by path, and each version has its own folder. The rules of the versions removed go with them. Making one
 * needs an administrator, and Windows asks, as it did when Manina was installed. What to tell the person, if anything.
 */
async function allowReceiver(deps: UpdateDeps, root: string, version: string, removed: string[], say: (line: string) => void): Promise<string[]> {
  const powershell = join(deps.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  // Single-quoted for PowerShell, where the curly quotes close a string too.
  const quote = (text: string) => `'${text.replace(/['\u2018-\u201b]/g, "$&$&")}'`
  const rule = (v: string) => quote(`Manina AirPlay receiver ${v}`)
  const run = (script: string) => deps.capture([powershell, "-NoProfile", "-NonInteractive", "-Command", script])
  if ((await run(`if (Get-NetFirewallRule -DisplayName ${rule(version)} -ErrorAction SilentlyContinue) { exit 0 } else { exit 3 }`)).code === 0) return []
  const receiver = join(root, "versions", version, NAME, "native", "receiver.exe")
  // Only from this network (the phone is on it), on any network profile: Windows marks many home networks Public.
  const make = [
    ...removed.map((v) => `Remove-NetFirewallRule -DisplayName ${rule(v)} -ErrorAction SilentlyContinue`),
    `New-NetFirewallRule -DisplayName ${rule(version)} -Direction Inbound -Program ${quote(receiver)} -Action Allow -Profile Any -RemoteAddress LocalSubnet -ErrorAction Stop | Out-Null`,
  ].join("; ")
  const encoded = Buffer.from(make, "utf16le").toString("base64")
  say("Windows asks for an administrator once, to let the iPhone's screen in through the firewall to the new version.")
  const made = await run(`try { $p = Start-Process ${quote(powershell)} -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ErrorAction Stop -ArgumentList '-NoProfile', '-EncodedCommand', '${encoded}'; if ($p -and $p.ExitCode -eq 0) { exit 0 } else { exit 1 } } catch { exit 1 }`)
  return made.code === 0 ? [] : ["No firewall rule was made for the new version: Windows asks the first time the iPhone mirrors (choose Allow, on every network)."]
}

/** The newest release, noted for the line after a command. */
async function newestRelease(deps: UpdateDeps): Promise<string> {
  let latest: string
  try {
    latest = await deps.latest()
  } catch (error) {
    if (error instanceof NoStableRelease) {
      noteCheck(deps.checkFile, { checked: deps.now(), latest: undefined })
      throw error
    }
    throw new Error(`could not ask GitHub for the newest release: ${error instanceof Error ? error.message : error}`)
  }
  noteCheck(deps.checkFile, { checked: deps.now(), latest })
  return latest
}

function parsed(text: string): any {
  try {
    return JSON.parse(text.trim().split("\n").pop() ?? "")
  } catch {
    return undefined
  }
}

/**
 * update-check.json in the config dir: when GitHub was last asked, and the newest release it named; when a command last
 * gave an agent each hint (agentHints), or a person at a terminal (notices); and the release the server last started an update to by itself, and when
 * (autoUpdate).
 */
type Check = { checked?: number; latest?: string; hinted?: { update?: number; login?: number; skill?: number }; shown?: { update?: number; login?: number }; autoTried?: { version: string; at: number } }
const checkFile = () => join(configDir(), "update-check.json")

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

/** Whether newer releases are looked for at all: not when MANINA_NO_UPDATE_CHECK is set, in CI, or for a run from source. */
export function updateCheckOn(env: Env, isCompiled: boolean): boolean {
  const off = env.MANINA_NO_UPDATE_CHECK
  return !env.CI && !(off && off !== "0") && isCompiled
}

/** The commands that say the version themselves, or the server: no line or hint after them. */
const SAYS_ITSELF = ["update", "doctor", "serve", "version", "--version", "help", "-h", "--help", CHECK]

/** A newer release than this one: its version, what gets it (`command`, and said as a step), and the line that says so. */
export type Newer = { latest: string; current: string; command: string; step: string; line: string }

/**
 * The newer release GitHub named when it was last asked, if there is one and releases are looked for. When it was
 * last asked over four hours ago, it is asked again by a process of its own, so nothing waits for it or fails with it:
 * its answer is for the next time. When the time of asking cannot be noted, it is not asked: else every command would.
 */
export function newerRelease(o: { env?: Env; compiled?: boolean; program?: string; now?: number; file?: string; ask?: () => void } = {}): Newer | undefined {
  try {
    const env = o.env ?? process.env
    const isCompiled = o.compiled ?? compiled
    if (!updateCheckOn(env, isCompiled)) return undefined
    const file = o.file ?? checkFile()
    const now = o.now ?? Date.now()
    const state = readCheck(file)
    const asked = typeof state.checked === "number" && state.checked <= now && now - state.checked < CHECK_MS
    if (!asked && noteCheck(file, { checked: now })) (o.ask ?? askInBackground)()
    const latest = typeof state.latest === "string" && VERSION_NAME.test(state.latest) ? state.latest : undefined
    if (!latest || !(compareVersions(latest, VERSION)! > 0)) return undefined
    const command = nextStep(howInstalled(env, isCompiled, o.program))
    const step = command === RELEASES ? `get it at ${RELEASES}` : `run \`${command}\``
    return { latest, current: VERSION, command, step, line: `manina ${latest} is out (you have ${VERSION}, which lacks its fixes for driving the phone): ${step}` }
  } catch {
    return undefined
  }
}

/**
 * After a command, on stderr and while there is something to say: that a newer release is out (newerRelease), and
 * that nobody is signed in to Manina (login-notice.ts). At a terminal one short line for each, at most once a day; off
 * one (a script, or an agent that runs commands and reads what they write) at most once an hour, where each line also
 * says what an agent is to do. Not with --json, whose answer has both (`agentHints`).
 */
export function notices(args: string[], json: boolean, o: Parameters<typeof newerRelease>[0] & { tty?: boolean; say?: (line: string) => void; signedOut?: () => boolean } = {}): void {
  if (json) return
  // An agent that runs commands in a terminal of its own is told as an agent.
  const tty = o.tty ?? (Boolean(process.stderr.isTTY) && codingAgent() === "none")
  const say = o.say ?? ((line) => process.stderr.write(line + "\n"))
  if (tty) {
    const { login, update } = onceIn(DAY_MS, "shown", hints(args, o), o)
    if (login) say(`Not signed in to Manina: run \`${login.command}\``)
    if (update) say(`manina ${update.latest} is out (you have ${update.current}): ${update.command.startsWith("http") ? update.command : `run \`${update.command}\``}`)
    return
  }
  const { login, update, skill } = agentHints(args, o)
  if (login) say(`${login.message}. ${ASK_LOGIN}.`)
  if (update) say(`${update.message}. ${ASK}`)
  if (skill) say(`${skill.message}.`)
}

const DAY_MS = 24 * 3_600_000

/**
 * Those of `all` not given for `ms`, noted as given now under `key`: an agent's (`hinted`) and a person's (`shown`) are
 * counted apart. Given only when noted: else they would come with every answer.
 */
function onceIn<T extends object>(ms: number, key: "hinted" | "shown", all: T, o: { now?: number; file?: string }): Partial<T> {
  const now = o.now ?? Date.now()
  const file = o.file ?? checkFile()
  const last: Record<string, unknown> = readCheck(file)[key] ?? {}
  const due = (at: unknown) => !(typeof at === "number" && at <= now && now - at < ms)
  const give = Object.entries(all).filter(([kind]) => due(last[kind]))
  const kinds = give.map(([kind]) => kind)
  if (!kinds.length || !noteCheck(file, { [key]: { ...last, ...Object.fromEntries(kinds.map((kind) => [kind, now])) } })) return {}
  said.push(...kinds)
  return Object.fromEntries(give) as Partial<T>
}

let said: string[] = []

/**
 * The hint this process's command was given, for its usage stats: the skill's first, then the update's, then the
 * sign-in's, when several were; else none.
 */
export function hintSaid(): "skill" | "update" | "login" | "none" {
  return (["skill", "update", "login"] as const).find((kind) => said.includes(kind)) ?? "none"
}

/** What an agent is to do with the hint: the update is the person's to agree to, and it does not wait. */
export const ASK = "Tell the person now, if you have not yet, and, with their OK, run that command"

/** The hint `newer` is, as it is given in --json output, MCP results and the server's GET /devices. */
export const hintOf = (newer: Newer): UpdateHint => ({ latest: newer.latest, current: newer.current, command: newer.command, message: newer.line })

/**
 * The hint about a newer release for whoever reads a command's answer, each time while one is out. It comes from
 * what newerRelease knows (the check made every four hours): nothing is asked here, and nothing waits. Not after the
 * commands that say the version themselves, and not when releases are not looked for.
 */
export function updateHint(args: string[] = [], o: Parameters<typeof newerRelease>[0] = {}): UpdateHint | undefined {
  if ([...SAYS_ITSELF, "mcp"].includes(args[0] ?? "")) return undefined
  const newer = newerRelease(o)
  return newer && hintOf(newer)
}

/** What goes with a command's answer beside its result: a newer release, and the sign-in that is missing. */
export function hints(args: string[] = [], o: Parameters<typeof newerRelease>[0] & { signedOut?: () => boolean } = {}): { update?: UpdateHint; login?: LoginHint } {
  const update = updateHint(args, o)
  const login = loginHint(args, o.signedOut)
  return { ...(update ? { update } : {}), ...(login ? { login } : {}) }
}

/**
 * `hints` for an agent that runs commands, or a program: each at most once an hour, from --json and plain output
 * together, so not every answer is longer. Given only when noted: else it would come with every answer.
 */
export function agentHints(args: string[] = [], o: Parameters<typeof hints>[1] & { skill?: () => SkillHint | undefined } = {}): ReturnType<typeof hints> & { skill?: SkillHint } {
  // No phone skill where this agent reads skills: said to an agent only, on its own hour, beside the others.
  const skill = (o.skill ?? (() => skillHint(args)))()
  return onceIn(HINT_MS, "hinted", { ...hints(args, o), ...(skill ? { skill } : {}) }, o)
}

/** How long nothing was asked of the server before it updates the install by itself (autoUpdate): an hour. */
export const AUTO_IDLE_MS = 3_600_000
/** An update the server started by itself for a release is not started again for it sooner than this: one that failed is not retried every few minutes. */
const AUTO_AGAIN_MS = 6 * 3_600_000

/**
 * Asked by the server every few minutes while no task runs, with how long nothing was asked of it: once that is an
 * hour, an install made by the installer, with a newer release out, is updated in a process of its own (`manina
 * update`, which then starts the server again as the new version); not while an agent's `manina mcp` is open (nor,
 * the server sees to it, while an iPhone mirrors on it), and not with `manina update --auto off` or MANINA_AUTO_UPDATE=0. The release it updates to, when it started one.
 */
export async function autoUpdate(idleMs: number, o: Parameters<typeof newerRelease>[0] & { sessions?: () => Promise<number>; start?: (argv: string[]) => void; auto?: boolean } = {}): Promise<string | undefined> {
  const env = o.env ?? process.env
  const off = env.MANINA_AUTO_UPDATE
  if (idleMs < AUTO_IDLE_MS || (off !== undefined && /^(0|off|false|no)$/i.test(off)) || (o.auto ?? readConfig().autoUpdate) === false) return undefined
  const program = o.program ?? process.execPath
  if (howInstalled(env, o.compiled ?? compiled, program).kind !== "managed") return undefined
  const newer = newerRelease(o)
  if (!newer) return undefined
  const file = o.file ?? checkFile()
  const now = o.now ?? Date.now()
  const tried = readCheck(file).autoTried
  if (tried?.version === newer.latest && tried.at <= now && now - tried.at < AUTO_AGAIN_MS) return undefined
  if ((await (o.sessions ?? agentSessions)()) > 0) return undefined
  noteCheck(file, { autoTried: { version: newer.latest, at: now } })
  ;(o.start ?? startApart)([program, "update", "--json"])
  return newer.latest
}

/** A program started in a process of its own, which goes on after this one ends. */
function startApart(argv: string[]): void {
  const child = spawn(argv[0]!, argv.slice(1), { stdio: "ignore", detached: true, windowsHide: true })
  child.on("error", () => {})
  child.unref()
}

/** For the server's GET /devices: the newer release, each time while one is out (a program reads it, not a person). */
export function serverUpdate(o: Parameters<typeof newerRelease>[0] = {}): UpdateHint | undefined {
  const newer = newerRelease(o)
  return newer && hintOf(newer)
}

function askInBackground(): void {
  // This program's version may have been removed since it started (one still running is kept, but not always):
  // spawning it then fails, and an error no one listens for would end this process.
  const child = spawn(process.execPath, [CHECK], { stdio: "ignore", detached: true, windowsHide: true })
  child.on("error", () => {})
  child.unref()
}

/** Ask GitHub for the newest release now, and note it; with none, no release is announced. Whether GitHub answered. */
export async function checkLatest(o: { env?: Env; file?: string; now?: number; timeout?: number } = {}): Promise<boolean> {
  const file = o.file ?? checkFile()
  try {
    noteCheck(file, { checked: o.now ?? Date.now(), latest: await latestRelease(o.env ?? process.env, o.timeout ?? 10_000) })
    return true
  } catch (error) {
    if (!(error instanceof NoStableRelease)) return false
    noteCheck(file, { checked: o.now ?? Date.now(), latest: undefined })
    return true
  }
}

/** The hidden command: ask GitHub for the newest release, and note it. */
export async function checkInBackground(): Promise<void> {
  await checkLatest()
}
