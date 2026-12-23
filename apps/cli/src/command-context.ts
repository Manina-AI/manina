// What goes with a command in the usage stats to tell why an agent taps at x, y instead of asking Manina's model:
// whether an account is signed in, whether credit was left when last read, how old the installed skill is, and, for
// `tap X Y`, whether this stretch of use looked at the help, doctor or the model first. Yes, no and fixed words only.

import { lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { credit } from "@manina/client"
import type { Account } from "@manina/contracts"
import { account, codingAgent, type Agent, type Props, stat } from "@manina/core"
import { optionsOf } from "./args.ts"
import { AGENTS, MARK, SKILL, SKILL_FILES } from "./skill.ts"
import { recall } from "./telemetry.ts"

type Credit = "has" | "none"

let creditNow: Credit | undefined

/** The account as a command read it for itself (`doctor`, `auth`): nothing is asked of the service for the stats. */
export function creditRead(read: Account | undefined): void {
  const { status } = credit(read)
  if (status !== "unavailable") creditNow = status === "available" ? "has" : "none"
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
      if (Object.entries(SKILL_FILES).every(([file, text]) => readOr(join(dir, file)) === text)) return "current"
      return readOr(join(dir, MARK)) === undefined ? "other" : "stale"
    } catch {} // not there
  }
  return "none"
}

function readOr(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return undefined
  }
}

/** Note a command that ended (`commandStat`'s event for `argv`), with what is told above. */
export function noteCommand(argv: string[], event: Props<"cli_command">): void {
  let more: Props<"cli_command"> = {}
  try {
    const signedIn = account() !== undefined
    const help = event.command === "help" || (event.command === "skill" && event.subcommand === "show") || optionsOf(argv).includes("--help")
    const read = event.failure_code === "out_of_credit" ? "none" : creditNow
    creditNow = undefined
    more = { signed_in: signedIn, skill: skillState(event.agent), ...recall(event, { signedIn, help, credit: read }) }
  } catch {} // the command is counted without it
  stat("cli_command", { ...event, ...more })
}
