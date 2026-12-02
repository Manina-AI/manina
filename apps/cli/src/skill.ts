import { mkdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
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

/** Where each coding agent reads a person's own skills (their documentation, December 2026). */
export const AGENTS: Record<string, { name: string; skills: () => string }> = {
  claude: { name: "Claude Code", skills: () => join(homedir(), ".claude", "skills") },
  codex: { name: "Codex", skills: () => join(homedir(), ".agents", "skills") },
}

const USAGE = `manina skill install [claude] [codex] [--to DIR]   put the skill that lets a coding agent use the phone where the agent reads skills
                                                    (both when none is named; --to: into DIR/${SKILL} instead)
manina skill show                                   print it`

export function skillCommand(out: Output, args: string[]): void {
  const [sub, ...rest] = args
  if (sub === "show" && rest.length === 0) return out.print({ name: SKILL, files: SKILL_FILES }, skill)
  if (sub !== "install") throw new UsageError(USAGE)
  const a = parse(rest, { to: "value" }, USAGE)
  if (a.rest.some((agent) => !AGENTS[agent]) || (a.value("to") !== undefined && a.rest.length > 0)) throw new UsageError(USAGE)
  const to = a.value("to")
  const places = to !== undefined ? [{ agent: "", name: "", dir: resolve(to, SKILL) }] : (a.rest.length ? a.rest : Object.keys(AGENTS)).map((agent) => ({ agent, name: AGENTS[agent]!.name, dir: join(AGENTS[agent]!.skills(), SKILL) }))
  for (const place of places) {
    for (const [file, text] of Object.entries(SKILL_FILES)) {
      mkdirSync(dirname(join(place.dir, file)), { recursive: true })
      writeFileSync(join(place.dir, file), text)
    }
  }
  out.print(
    { installed: places.map(({ agent, dir }) => ({ agent: agent || null, dir })) },
    places.map((place) => `${place.name ? place.name + ": " : ""}${place.dir}`).join("\n") + "\nStart a new session of the agent, and ask it to do something on your phone.",
  )
}
