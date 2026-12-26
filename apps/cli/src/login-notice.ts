// The reminder to sign in to Manina while nobody is (how often: update.ts): most of what makes Manina quick and exact (its
// model that finds and taps, `run`) needs the account, and an agent that never runs `manina doctor` would not know.

import { account, credential, readConfig } from "@manina/core"
import { remoteEndpoint } from "@manina/server"

/** What is missing and the command that gives it: `login` in --json output. */
export type LoginHint = { command: string; message: string }

/** What an agent is to do about it. The person signs in: an agent cannot, and one told no does not ask again. */
export const ASK_LOGIN = "Ask the person to run it now, if you have not yet; do not ask again if they chose to go on without an account"

/** The commands that are the sign-in, say it themselves, or are about nothing it is for. */
const NOT_AFTER = ["login", "logout", "auth", "doctor", "serve", "mcp", "update", "version", "--version", "help", "-h", "--help", "telemetry", "skill", "uninstall", "remote", "__check-update"]

/**
 * Whether nothing can run a task here for want of a sign-in: no Manina account, no model of the person's own
 * (`manina model`, or a TypeSafe key), and no other computer's Manina that has its own. As `canRun` of the interface.
 */
export function signedOut(env: Record<string, string | undefined> = process.env): boolean {
  return !(env.CI || account() || readConfig().actor || env.TYPESAFE_API_KEY || credential("typesafe") || remoteEndpoint())
}

/** The reminder that goes with `args`' answer, when nobody is signed in. */
export function loginHint(args: string[], out: () => boolean = signedOut): LoginHint | undefined {
  try {
    if (NOT_AFTER.includes(args[0] ?? "") || !out()) return undefined
    return { command: "manina login", message: "nobody is signed in to Manina, so its model cannot find, tap or run for you: run `manina login` (a new account is made on the same page)" }
  } catch {
    return undefined
  }
}
