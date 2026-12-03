import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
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

/** What Manina wrote in this skill directory, or undefined when it did not write it. */
function readMark(dir: string): Mark | undefined {
  try {
    const mark = JSON.parse(readFileSync(join(dir, MARK), "utf8"))
    return mark?.by === "manina" && mark.files && typeof mark.files === "object" ? mark : undefined
  } catch {}
}

/** Files Manina wrote here that are no longer as it wrote them. */
function changed(dir: string, mark: Mark): string[] {
  return Object.entries(mark.files).filter(([file, sum]) => existsSync(join(dir, file)) && hash(readFileSync(join(dir, file))) !== sum).map(([file]) => file)
}

/** Why this directory is not Manina's to write over or take out, or undefined when it is. */
function notOurs(dir: string): string | undefined {
  if (!existsSync(dir) || readdirSync(dir).length === 0) return undefined
  const mark = readMark(dir)
  if (!mark) return `${dir} holds a skill Manina did not install`
  const edited = changed(dir, mark)
  if (edited.length) return `${dir} was changed since Manina installed it (${edited.join(", ")})`
}

/** Remove a directory and the ones above it up to `top`, each only when nothing is left in it. */
function prune(dir: string, top: string): void {
  for (let at = dir; at.startsWith(top) && existsSync(at) && readdirSync(at).length === 0; at = dirname(at)) {
    rmdirSync(at)
    if (at === top) break
  }
}

/** Take out the files Manina wrote here, and the directories they leave empty. */
function takeOut(dir: string, mark: Mark): void {
  for (const file of Object.keys(mark.files)) {
    rmSync(join(dir, file), { force: true })
    prune(dirname(join(dir, file)), dir)
  }
  rmSync(join(dir, MARK), { force: true })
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
    // Someone else's skill of this name is not Manina's to take out, with --force or without.
    const left = places.filter((place) => existsSync(place.dir) && readdirSync(place.dir).length > 0 && !readMark(place.dir))
    const refused = force ? [] : places.flatMap((place) => (left.includes(place) ? [] : (notOurs(place.dir) ?? [])))
    if (refused.length) throw new Error(`${refused.join("; ")}: left as it is (--force takes out what Manina wrote there all the same)`)
    const removed = places.filter((place) => !left.includes(place) && existsSync(place.dir))
    for (const place of removed) {
      const mark = readMark(place.dir)
      if (mark) takeOut(place.dir, mark)
      else prune(place.dir, place.dir) // an empty directory of that name
    }
    const lines = [...removed.map((place) => "removed " + where(place)), ...left.map((place) => `left ${where(place)}: a skill Manina did not install`)]
    out.print({ removed: removed.map(({ agent, dir }) => ({ agent: agent || null, dir })), left: left.map(({ agent, dir }) => ({ agent: agent || null, dir })) }, lines.join("\n"))
    return
  }

  // Nothing is written anywhere until every place is known to be Manina's (or empty), so a refusal changes nothing.
  const refused = force ? [] : places.flatMap((place) => notOurs(place.dir) ?? [])
  if (refused.length) throw new Error(`${refused.join("; ")}: left as it is. Look at it first; --force writes Manina's skill over it`)
  for (const place of places) {
    const before = readMark(place.dir)
    for (const [file, text] of Object.entries(SKILL_FILES)) {
      mkdirSync(dirname(join(place.dir, file)), { recursive: true })
      writeFileSync(join(place.dir, file), text)
    }
    // A file an older version wrote and this one does not: gone, as long as nobody changed it.
    for (const [file, sum] of Object.entries(before?.files ?? {})) {
      if (SKILL_FILES[file] === undefined && existsSync(join(place.dir, file)) && hash(readFileSync(join(place.dir, file))) === sum) {
        rmSync(join(place.dir, file))
        prune(dirname(join(place.dir, file)), place.dir)
      }
    }
    const mark: Mark = { by: "manina", version: VERSION, files: Object.fromEntries(Object.entries(SKILL_FILES).map(([file, text]) => [file, hash(text)])) }
    writeFileSync(join(place.dir, MARK), JSON.stringify(mark, null, 2) + "\n")
  }
  out.print(
    { installed: places.map(({ agent, dir }) => ({ agent: agent || null, dir })) },
    places.map(where).join("\n") + "\nStart a new session of the agent, and ask it to do something on your phone.",
  )
}
