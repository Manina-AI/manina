// What goes with a command in the usage stats to tell why an agent taps at x, y instead of asking Manina's model:
// whether an account is signed in, whether credit was left when last read, how old the installed skill is, and, for
// `tap X Y`, whether this stretch of use looked at the help, doctor or the model first. Yes, no and fixed words only.

import { credit } from "@manina/client"
import type { Account } from "@manina/contracts"
import { account, type Props, stat } from "@manina/core"
import { optionsOf } from "./args.ts"
import { skillState } from "./skill.ts"
import { recall } from "./telemetry.ts"

type Credit = "has" | "none"

let creditNow: Credit | undefined

/** The account as a command read it for itself (`doctor`, `auth`): nothing is asked of the service for the stats. */
export function creditRead(read: Account | undefined): void {
  const { status } = credit(read)
  if (status !== "unavailable") creditNow = status === "available" ? "has" : "none"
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
