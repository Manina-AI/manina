import { createHash } from "node:crypto"
import { accessSync, chmodSync, constants, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve, sep } from "node:path"
import { codingAgent, type Agent, VERSION } from "@manina/core"
import { parse, UsageError } from "./args.ts"
import type { Output } from "./output.ts"
// The skill is part of the program, so the one installed is the one that describes this version's commands.
import skill from "../../../skills/phone/SKILL.md" with { type: "text" }
import android from "../../../skills/phone/references/android.md" with { type: "text" }
import iphone from "../../../skills/phone/references/iphone.md" with { type: "text" }
import pitfalls from "../../../skills/phone/references/pitfalls.md" with { type: "text" }
import runs from "../../../skills/phone/references/runs.md" with { type: "text" }
import twoPhones from "../../../skills/phone/references/two-phones.md" with { type: "text" }

/** The skill's name, and its directory's: the open agent skills format wants them the same. */
export const SKILL = "phone"
export const SKILL_FILES: Record<string, string> = {
  "SKILL.md": skill,
  "references/android.md": android,
  "references/iphone.md": iphone,
  "references/pitfalls.md": pitfalls,
  "references/runs.md": runs,
  "references/two-phones.md": twoPhones,
}

/**
 * Written beside the skill by `install`: what Manina wrote there, each file with its SHA-256. A skill without it
 * is someone else's, and a file that no longer has its hash was changed by someone: neither is written over or
 * removed unless `--force` says so.
 */
export const MARK = ".manina-skill.json"

interface Mark {
  by: "manina"
  version: string
  files: Record<string, string>
}

/**
 * Where each coding agent reads a person's own skills, following the agent's own setting of its directory
 * (their documentation, December 2026; Codex 0.173's skill installer writes to $CODEX_HOME/skills).
 */
export const AGENTS: Record<string, { name: string; skills: () => string; allSkills?: () => string[] }> = {
  claude: {
    name: "Claude Code",
    skills: () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "skills"),
    allSkills: () => {
      if (process.env.CLAUDE_CONFIG_DIR) return [join(process.env.CLAUDE_CONFIG_DIR, "skills")]
      const home = homedir()
      let extra: string[] = []
      try {
        extra = readdirSync(home, { withFileTypes: true })
          .filter((e) => e.isDirectory() && /^\.claude-[A-Za-z0-9._-]+$/.test(e.name))
          .map((e) => e.name)
          .sort()
          .map((name) => join(home, name, "skills"))
      } catch {}
      return [join(home, ".claude", "skills"), ...extra]
    },
  },
  codex: { name: "Codex", skills: () => (process.env.CODEX_HOME ? join(process.env.CODEX_HOME, "skills") : join(homedir(), ".agents", "skills")) },
}

const USAGE = `manina skill install [claude] [codex] [--to DIR] [--force]   put the skill that lets a coding agent use the phone where the agent
                                                              reads skills (both when none is named; --to: into DIR/${SKILL} instead)
manina skill uninstall [claude] [codex] [--to DIR] [--force]  take out what install put there
manina skill show                                             print it
A ${SKILL} skill that Manina did not write, or one changed since, is left as it is unless --force is given.`

const hash = (text: string | Buffer) => createHash("sha256").update(text).digest("hex")

/** A file name Manina may write or take out: a relative path of plain names, so always inside the skill's folder. */
const ownable = (file: string) => file !== MARK && /^[A-Za-z0-9_][A-Za-z0-9._-]*(\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/.test(file)

type Kind = "none" | "file" | "folder" | "link" | "other"

/** What is at a path, the link itself when it is one: nothing here is written or removed through a link. */
function kind(path: string): Kind {
  try {
    const found = lstatSync(path)
    return found.isSymbolicLink() ? "link" : found.isFile() ? "file" : found.isDirectory() ? "folder" : "other"
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "none"
    throw error
  }
}

/**
 * What is at `file` inside the skill's folder `dir`, and why it may not be written or removed there: a link or
 * anything but a folder on the way, or anything but a plain file at the end.
 */
function inside(dir: string, file: string): { kind: Kind; problem?: string } {
  let at = dir
  const parts = file.split("/")
  for (const [i, part] of parts.entries()) {
    at = join(at, part)
    const found = kind(at)
    if (found === "none") return { kind: found }
    if (found === "link") return { kind: found, problem: `${at} is a symbolic link` }
    if (i < parts.length - 1 && found !== "folder") return { kind: found, problem: `${at} is a file, not a folder` }
    if (i === parts.length - 1 && found !== "file") return { kind: found, problem: `${at} is ${found === "folder" ? "a folder" : "not a plain file"}` }
  }
  return { kind: "file" }
}

/** What Manina wrote in this skill folder; `foreign` says why the note there is not one it wrote. */
function readMark(dir: string): { mark?: Mark; foreign?: string } {
  const at = join(dir, MARK)
  if (kind(at) === "none") return {}
  if (kind(at) !== "file") return { foreign: `${at} is not a plain file` }
  try {
    const mark = JSON.parse(readFileSync(at, "utf8"))
    const files = mark?.files
    const valid = (entry: [string, unknown]) => ownable(entry[0]) && typeof entry[1] === "string" && /^[0-9a-f]{64}$/.test(entry[1])
    if (mark?.by === "manina" && files && typeof files === "object" && !Array.isArray(files) && Object.entries(files).every(valid)) return { mark }
  } catch {}
  return { foreign: `${at} is not a note Manina wrote` }
}

/** Files Manina wrote here that are no longer as it wrote them, or are no longer plain files. */
function changed(dir: string, mark: Mark): string[] {
  return Object.entries(mark.files)
    .filter(([file, sum]) => {
      const found = inside(dir, file)
      return found.problem !== undefined || (found.kind === "file" && hash(readFileSync(join(dir, file))) !== sum)
    })
    .map(([file]) => file)
}

/** A file system error as a sentence. */
function plain(error: unknown): string {
  const { code, path, message } = error as NodeJS.ErrnoException
  const said: Record<string, string> = {
    EACCES: "permission denied",
    EPERM: "not permitted",
    ENOSPC: "the disk is full",
    EROFS: "the disk is read-only",
    ENOTDIR: "part of that path is a file, not a folder",
    EISDIR: "it is a folder",
    EEXIST: "something is already there",
    ENOENT: "it is not there",
  }
  return code && said[code] ? `${path ? path + ": " : ""}${said[code]}` : message
}

/**
 * Before installing into `dir`: `hard`, what stops it even with --force (a link, a file where a folder goes, a
 * folder where a file goes); `foreign`, what --force writes over (a skill Manina did not write, one changed
 * since, a file this version adds that the person already has).
 */
function checkInstall(dir: string): { hard: string[]; foreign: string[]; mark?: Mark } {
  // The folders above it are made where missing; the nearest that is there has to be a folder.
  for (let at = dirname(dir); ; at = dirname(at)) {
    try {
      if (!statSync(at).isDirectory()) return { hard: [`${at} is a file, not a folder`], foreign: [] }
      break
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if ((code !== "ENOENT" && code !== "ENOTDIR") || at === dirname(at)) throw error
    }
  }
  const found = kind(dir)
  if (found === "link") return { hard: [`${dir} is a symbolic link: Manina writes no skill through one`], foreign: [] }
  if (found !== "none" && found !== "folder") return { hard: [`${dir} is a file, not a folder`], foreign: [] }
  if (found === "none") return { hard: [], foreign: [] }
  const hard: string[] = []
  const foreign: string[] = []
  const { mark, foreign: notMark } = readMark(dir)
  if (kind(join(dir, MARK)) !== "none" && kind(join(dir, MARK)) !== "file") hard.push(`${join(dir, MARK)} is not a plain file`)
  else if (notMark) foreign.push(`${dir} holds a skill Manina did not install (${notMark})`)
  else if (!mark && readdirSync(dir).length) foreign.push(`${dir} holds a skill Manina did not install`)
  const edited = mark ? changed(dir, mark).filter((file) => !inside(dir, file).problem || SKILL_FILES[file] === undefined) : []
  for (const file of Object.keys(SKILL_FILES)) {
    const at = inside(dir, file)
    if (at.problem) hard.push(at.problem)
    else if (at.kind === "file" && mark && mark.files[file] === undefined) foreign.push(`${join(dir, file)} is not Manina's, and this version would write over it`)
  }
  if (edited.length) foreign.push(`${dir} was changed since Manina installed it (${edited.join(", ")})`)
  return { hard, foreign, mark }
}

/** A name beside `path` for Manina's own short-lived copies: new files staged, old ones kept, files on their way out. */
const beside = (path: string, what: "new" | "old" | "gone") => join(dirname(path), `.${basename(path)}.${process.pid}.manina-${what}`)

/**
 * Write the skill into `dir`: the folders it needs, each file staged beside its place and then renamed into it,
 * the note of what was written last. A file that was there is first renamed aside, so a way back puts back that
 * very file (its mode, owner and all), and the new one takes its mode. Every step leaves a way back in `undo`;
 * what is let go only once every place has its skill (the files kept aside, files an older version wrote and this
 * one does not) is in `after`.
 */
function write(dir: string, before: Mark | undefined, undo: (() => void)[], after: (() => void)[]): void {
  const folder = (at: string) => {
    const missing: string[] = []
    for (let up = at; kind(up) === "none"; up = dirname(up)) missing.unshift(up)
    for (const made of missing) {
      mkdirSync(made)
      undo.push(() => rmdirSync(made))
    }
  }
  const mark: Mark = { by: "manina", version: VERSION, files: Object.fromEntries(Object.entries(SKILL_FILES).map(([file, text]) => [file, hash(text)])) }
  const staged: [from: string, to: string][] = []
  for (const [file, text] of [...Object.entries(SKILL_FILES), [MARK, JSON.stringify(mark, null, 2) + "\n"] as const]) {
    const to = join(dir, file)
    folder(dirname(to))
    const from = beside(to, "new")
    writeFileSync(from, text, { flag: "wx" }) // a new file: never through a link
    undo.push(() => rmSync(from, { force: true }))
    if (kind(to) === "file") chmodSync(from, lstatSync(to).mode & 0o777)
    staged.push([from, to])
  }
  for (const [from, to] of staged) {
    if (kind(to) === "file") {
      const kept = beside(to, "old")
      if (kind(kept) !== "none") throw new Error(`${kept} is in the way`)
      renameSync(to, kept)
      undo.push(() => {
        try {
          renameSync(kept, to)
        } catch (error) {
          throw new Error(`${to} could not be put back: it is at ${kept} (${plain(error)})`)
        }
      })
      after.push(() => rmSync(kept))
    }
    renameSync(from, to)
    undo.push(() => rmSync(to, { force: true }))
  }
  for (const [file, sum] of Object.entries(before?.files ?? {})) {
    if (SKILL_FILES[file] !== undefined) continue
    after.push(() => {
      if (inside(dir, file).kind === "file" && !inside(dir, file).problem && hash(readFileSync(join(dir, file))) === sum) {
        rmSync(join(dir, file))
        prune(dirname(join(dir, file)), dir)
      }
    })
  }
}

/** Remove a folder and the ones above it up to `top`, each only when it is a plain folder with nothing left in it. */
function prune(dir: string, top: string): void {
  for (let at = dir; (at === top || at.startsWith(top + sep)) && kind(at) === "folder" && readdirSync(at).length === 0; at = dirname(at)) {
    rmdirSync(at)
    if (at === top) break
  }
}

/** The plain files Manina wrote here that uninstall takes out (with `force`, also ones changed since), the note last. */
function owned(dir: string, mark: Mark, force: boolean): string[] {
  const files = Object.entries(mark.files)
    .filter(([file, sum]) => {
      const at = inside(dir, file)
      return at.kind === "file" && !at.problem && (force || hash(readFileSync(join(dir, file))) === sum)
    })
    .map(([file]) => join(dir, file))
  return [...files, join(dir, MARK)]
}

/** Why a file cannot be taken out of its folder, checked before anything is: the folder is not writable. */
function blocked(file: string): string | undefined {
  try {
    accessSync(dirname(file), constants.W_OK | constants.X_OK)
  } catch (error) {
    return plain(error)
  }
}

/**
 * The same folder however it is named: the folder above it by device and inode (through links, and letters in
 * another case on a disk that ignores case), then the names below that are not there yet.
 */
function identity(dir: string): string {
  const below = [basename(dir)]
  for (let at = dirname(dir); ; at = dirname(at)) {
    try {
      const { dev, ino } = statSync(at)
      return `${dev}:${ino}/${below.join("/")}`
    } catch {
      if (at === dirname(at)) return dir
      below.unshift(basename(at))
    }
  }
}

export function skillCommand(out: Output, args: string[]): void {
  const [sub, ...rest] = args
  if (sub === "show" && rest.length === 0) return out.print({ name: SKILL, files: SKILL_FILES }, skill)
  if (sub !== "install" && sub !== "uninstall") throw new UsageError(USAGE)
  const a = parse(rest, { to: "value", force: true }, USAGE)
  const to = a.value("to")
  if (to === "" || a.rest.some((agent) => !Object.hasOwn(AGENTS, agent)) || (to !== undefined && a.rest.length > 0)) throw new UsageError(USAGE)
  const force = a.flag("force")
  const asked =
    to !== undefined
      ? [{ agent: "", name: "", dir: resolve(to, SKILL) }]
      : [...new Set(a.rest.length ? a.rest : Object.keys(AGENTS))].flatMap((agent) => {
          const entry = AGENTS[agent]!
          const roots = entry.allSkills ? entry.allSkills() : [entry.skills()]
          return roots.map((root) => ({ agent, name: entry.name, dir: join(root, SKILL) }))
        })
  // Agents told to keep their skills in the same folder share one place: it is installed and taken out once.
  const places: { agents: { agent: string; name: string }[]; dir: string }[] = []
  const seen = new Map<string, (typeof places)[number]>()
  for (const { agent, name, dir } of asked) {
    const same = seen.get(identity(dir))
    if (same) same.agents.push({ agent, name })
    else {
      const place = { agents: [{ agent, name }], dir }
      seen.set(identity(dir), place)
      places.push(place)
    }
  }
  const where = (place: (typeof places)[number]) => {
    const names = place.agents.map(({ name }) => name).filter(Boolean)
    return `${names.length ? names.join(", ") + ": " : ""}${place.dir}`
  }
  const listed = (list: (typeof places)[number][]) => list.flatMap(({ agents, dir }) => agents.map(({ agent }) => ({ agent: agent || null, dir })))

  if (sub === "uninstall") {
    // Someone else's skill of this name, or something else under that name, is not Manina's to take out, with
    // --force or without. Nothing is removed anywhere until every place is known.
    const left: { place: (typeof places)[number]; why: string }[] = []
    const ours: { place: (typeof places)[number]; mark: Mark }[] = []
    const refused: string[] = []
    for (const place of places) {
      const found = kind(place.dir)
      if (found === "none") continue
      if (found === "link") left.push({ place, why: "a symbolic link, not a skill Manina installed" })
      else if (found !== "folder") left.push({ place, why: "a file, not a skill folder" })
      else {
        const { mark } = readMark(place.dir)
        if (!mark) left.push({ place, why: "a skill Manina did not install" })
        else if (!force && changed(place.dir, mark).length) refused.push(`${place.dir} was changed since Manina installed it (${changed(place.dir, mark).join(", ")})`)
        else ours.push({ place, mark })
      }
    }
    if (refused.length) throw new Error(`${refused.join("; ")}: left as it is (--force takes out what Manina wrote there all the same)`)
    // Every file of every place is checked, then moved aside; only when all have moved is any of them deleted.
    // A move that fails moves every one back, so a place is taken out whole or not at all, and so is the lot.
    const tops = new Map<string, string>() // each file, and the skill folder it is in
    for (const { place, mark } of ours) for (const file of owned(place.dir, mark, force)) tops.set(file, place.dir)
    const files = [...tops.keys()]
    const stuck = [...new Set(files.flatMap((file) => blocked(file) ?? []))]
    if (stuck.length) throw new Error(`nothing was taken out: ${stuck.join("; ")}`)
    const moved: [file: string, gone: string][] = []
    try {
      for (const file of files) {
        const gone = beside(file, "gone")
        if (kind(gone) !== "none") throw new Error(`${gone} is in the way`)
        renameSync(file, gone)
        moved.push([file, gone])
      }
    } catch (error) {
      const failed: string[] = []
      for (const [file, gone] of moved.reverse()) {
        try {
          renameSync(gone, file)
        } catch (back) {
          failed.push(`${file} could not be put back: it is at ${gone} (${plain(back)})`)
        }
      }
      throw new Error(
        failed.length ? `the skill could not be taken out (${plain(error)}), and putting it back failed: ${failed.join("; ")}` : `nothing was taken out: ${plain(error)}`,
      )
    }
    const notes: string[] = []
    for (const [, gone] of moved) {
      try {
        rmSync(gone)
      } catch (error) {
        notes.push(`${gone} could not be deleted: ${plain(error)}`)
      }
    }
    for (const file of files) {
      try {
        prune(dirname(file), tops.get(file)!)
      } catch (error) {
        notes.push(`the empty folder ${dirname(file)} was left: ${plain(error)}`)
      }
    }
    const lines = [...ours.map(({ place }) => "removed " + where(place)), ...left.map(({ place, why }) => `left ${where(place)}: ${why}`), ...notes]
    out.print({ removed: listed(ours.map(({ place }) => place)), left: listed(left.map(({ place }) => place)), notes }, lines.join("\n"))
    return
  }

  // Nothing is written anywhere until every place is known to take the skill, so a refusal changes nothing; --force
  // writes over a skill that is not Manina's, never through a link or over a file where a folder goes.
  const checks = places.map((place) => checkInstall(place.dir))
  const hard = [...new Set(checks.flatMap((check) => check.hard))]
  if (hard.length) throw new Error(`nothing was installed: ${hard.join("; ")}. Move it out of the way first`)
  const refused = force ? [] : checks.flatMap((check) => check.foreign)
  if (refused.length) throw new Error(`${refused.join("; ")}: left as it is. Look at it first; --force writes Manina's skill over it`)
  const undo: (() => void)[] = []
  const after: (() => void)[] = []
  try {
    for (const [i, place] of places.entries()) write(place.dir, checks[i]!.mark, undo, after)
  } catch (error) {
    const failed: string[] = []
    for (const step of undo.reverse()) {
      try {
        step()
      } catch (back) {
        failed.push(plain(back))
      }
    }
    throw new Error(
      failed.length
        ? `the skill could not be installed (${plain(error)}), and putting back what was there failed: ${failed.join("; ")}`
        : `the skill could not be installed, and nothing was changed: ${plain(error)}`,
    )
  }
  const notes: string[] = []
  for (const step of after) {
    try {
      step()
    } catch (error) {
      notes.push(`${plain(error)}: left there`)
    }
  }
  out.print(
    { installed: listed(places), notes },
    [...places.map(where), ...notes].join("\n") + "\nStart a new session of the agent, and ask it to do something on your phone.",
  )
}

/**
 * The skill where the coding agent running this reads a person's own (any agent's, when none says it is running):
 * "current" as this version has it, "stale" when Manina put another version's there, "other" when Manina's note is
 * not beside it. One in a project's folder or a plugin is not seen: "none".
 */
export function skillState(agent: Agent = codingAgent()): "none" | "current" | "stale" | "other" {
  const own = agent === "claude_code" ? [AGENTS.claude!] : agent === "codex" ? [AGENTS.codex!] : Object.values(AGENTS)
  for (const { skills } of own) {
    const dir = join(skills(), SKILL)
    try {
      if (!lstatSync(join(dir, "SKILL.md")).isFile()) continue
      if (Object.entries(SKILL_FILES).every(([file, text]) => readOrNone(join(dir, file)) === text)) return "current"
      return readOrNone(join(dir, MARK)) === undefined ? "other" : "stale"
    } catch {} // not there
  }
  return "none"
}

function readOrNone(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return undefined
  }
}

/** What the skill hint says, and the command that installs the skill: `skill` in --json output. */
export type SkillHint = { command: string; message: string }

/** The commands that act on or look at the phone: an agent using them without the skill is told of it. */
const PHONE_USE = ["run", "find", "screen", "tap", "press", "drag", "swipe", "type", "paste", "back", "home", "wait", "iphone", "android"]

// In CI (the tests run the commands there) nothing is said of it, as of a missing sign-in.
const skillHere = () => (process.env.CI ? undefined : skillState())

/**
 * Said to an agent (at most once an hour, as the other hints) that uses the phone with no phone skill where its
 * kind reads them: agents without it went on by hand at places read off pictures. Never to a person at a terminal.
 */
export function skillHint(args: string[], state: () => ReturnType<typeof skillState> | undefined = skillHere): SkillHint | undefined {
  try {
    if (!PHONE_USE.includes(args[0] ?? "") || state() !== "none") return undefined
    return {
      command: "manina skill install",
      message: 'no phone skill is installed for this agent: `manina skill install` adds the guide. Do phone tasks through Manina\'s model: `manina run "GOAL"` opens apps, taps, types and scrolls itself; `manina find "WHAT" --tap` taps one thing',
    }
  } catch {
    return undefined
  }
}
