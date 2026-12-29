import { configDir, writePrivate, type Props } from "@manina/core"
import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"

export type Check = "android" | "doctor"

/** Only an unqualified, read-only check with redirected output. The CLI has already stripped --json. */
export function scriptedCheck(args: string[], tty: boolean): Check | undefined {
  if (tty) return
  if (args[0] === "doctor" && args.length === 1) return "doctor"
  if (args[0] === "android" && (args.length === 1 || (args.length === 2 && args[1] === "status"))) return "android"
}

/** A script can launch a fresh process for each check. Only slow its exit on a second
 * missing link in quick succession. Every check still runs, and recovery returns at once. */
export function pollDelay(result: Props<"cli_command">, sub?: string): number {
  const { command, form, failure_code: failure } = result
  const status = command === "android" && (!sub || sub === "status" || sub.startsWith("--"))
  if (!status && form !== "doctor") return 0
  const missing = failure === "bluetooth_not_connected" || failure === "no_phone" || failure === "several_phones"
  try {
    const file = join(configDir(), `last-${command}-miss`)
    const last = statSync(file, { throwIfNoEntry: false })
    if (!missing) {
      if (last?.size) writePrivate(file, "")
      return 0
    }
    const same = last?.size && readFileSync(file, "utf8") === failure
    writePrivate(file, failure)
    if (!same) return 0
    const elapsed = Date.now() - Math.floor(last.mtimeMs)
    return elapsed >= 0 && elapsed < 5000 ? 2000 : 0
  } catch {
    return 0
  }
}
