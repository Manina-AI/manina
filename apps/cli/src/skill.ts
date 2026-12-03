import { createHash } from "node:crypto"
import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve, sep } from "node:path"
import { VERSION } from "@manina/core"
import { parse, UsageError } from "./args.ts"
import type { Output } from "./output.ts"
// The skill is part of the program, so the one installed is the one that describes this version's commands.
import skill from "../../../skills/phone/SKILL.md" with { type: "text" }
import android from "../../../skills/phone/references/android.md" with { type: "text" }
import iphone from "../../../skills/phone/references/iphone.md" with { type: "text" }
import pitfalls from "../../../skills/phone/references/pitfalls.md" with { type: "text" }

/** The skill's name, and its directory's: the open agent skills format wants them the same. */
export const SKILL = "phone"
export const SKILL_FILES: Record<string, string> = {
  "SKILL.md": skill,
  "references/android.md": android,
  "references/iphone.md": iphone,
  "references/pitfalls.md": pitfalls,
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
export const AGENTS: Record<string, { name: string; skills: () => string }> = {
  claude: { name: "Claude Code", skills: () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "skills") },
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

/**
 * Write the skill into `dir`: the folders it needs, each file staged beside its place and then renamed into it,
 * the note of what was written last. Every step leaves a way back in `undo`; files an older version wrote and this
 * one does not are removed only through `after`, once every place has its skill.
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
    const from = join(dirname(to), `.${basename(to)}.${process.pid}.manina-new`)
    writeFileSync(from, text, { flag: "wx" }) // a new file: never through a link
    undo.push(() => rmSync(from, { force: true }))
    staged.push([from, to])
  }
  for (const [from, to] of staged) {
    const old = kind(to) === "file" ? readFileSync(to) : undefined
    renameSync(from, to)
    undo.push(old ? () => writeFileSync(to, old) : () => rmSync(to, { force: true }))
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

/** Take out the plain files Manina wrote here (with `force`, also ones changed since), and the folders they leave empty. */
function takeOut(dir: string, mark: Mark, force: boolean): void {
  for (const [file, sum] of Object.entries(mark.files)) {
    const at = inside(dir, file)
    if (at.kind !== "file" || at.problem || (!force && hash(readFileSync(join(dir, file))) !== sum)) continue
    rmSync(join(dir, file))
    prune(dirname(join(dir, file)), dir)
  }
  rmSync(join(dir, MARK))
  prune(dir, dir)
}

export function skillCommand(out: Output, args: string[]): void {
  const [sub, ...rest] = args
  if (sub === "show" && rest.length === 0) return out.print({ name: SKILL, files: SKILL_FILES }, skill)
  if (sub !== "install" && sub !== "uninstall") throw new UsageError(USAGE)
  const a = parse(rest, { to: "value", force: true }, USAGE)
  const to = a.value("to")
  if (to === "" || a.rest.some((agent) => !AGENTS[agent]) || (to !== undefined && a.rest.length > 0)) throw new UsageError(USAGE)
  const force = a.flag("force")
  const places =
    to !== undefined
      ? [{ agent: "", name: "", dir: resolve(to, SKILL) }]
      : [...new Set(a.rest.length ? a.rest : Object.keys(AGENTS))].map((agent) => ({ agent, name: AGENTS[agent]!.name, dir: join(AGENTS[agent]!.skills(), SKILL) }))
  const where = (place: (typeof places)[number]) => `${place.name ? place.name + ": " : ""}${place.dir}`

  if (sub === "uninstall") {
    // Someone else's skill of this name, or something else under that name, is not Manina's to take out, with
    // --force or without. Nothing is removed anywhere until every place is known.
    const left: { place: (typeof places)[number]; why: string }[] = []
    const ours: { place: (typeof places)[number]; mark?: Mark }[] = []
    const refused: string[] = []
    for (const place of places) {
      const found = kind(place.dir)
      if (found === "none") continue
      if (found === "link") left.push({ place, why: "a symbolic link, not a skill Manina installed" })
      else if (found !== "folder") left.push({ place, why: "a file, not a skill folder" })
      else {
        const { mark } = readMark(place.dir)
        if (!mark && readdirSync(place.dir).length) left.push({ place, why: "a skill Manina did not install" })
        else if (mark && !force && changed(place.dir, mark).length) refused.push(`${place.dir} was changed since Manina installed it (${changed(place.dir, mark).join(", ")})`)
        else ours.push({ place, mark })
      }
    }
    if (refused.length) throw new Error(`${refused.join("; ")}: left as it is (--force takes out what Manina wrote there all the same)`)
    for (const { place, mark } of ours) {
      try {
        if (mark) takeOut(place.dir, mark, force)
        else prune(place.dir, place.dir) // an empty folder of that name
      } catch (error) {
        throw new Error(`${where(place)} could not be taken out: ${plain(error)}`)
      }
    }
    const lines = [...ours.map(({ place }) => "removed " + where(place)), ...left.map(({ place, why }) => `left ${where(place)}: ${why}`)]
    const listed = (list: { place: (typeof places)[number] }[]) => list.map(({ place: { agent, dir } }) => ({ agent: agent || null, dir }))
    out.print({ removed: listed(ours), left: listed(left) }, lines.join("\n"))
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
    for (const step of undo.reverse()) {
      try {
        step()
      } catch {}
    }
    throw new Error(`the skill could not be installed, and nothing was changed: ${plain(error)}`)
  }
  for (const step of after) {
    try {
      step()
    } catch {}
  }
  out.print(
    { installed: places.map(({ agent, dir }) => ({ agent: agent || null, dir })) },
    places.map(where).join("\n") + "\nStart a new session of the agent, and ask it to do something on your phone.",
  )
}
