import { configDir, writePrivate, type Props } from "@manina/core"
import { statSync } from "node:fs"
import { join } from "node:path"

/** A script can launch a fresh process for each check. Only slow its exit on a second
 * missing link in quick succession. Every check still runs, and recovery returns at once. */
export function pollDelay(result: Props<"cli_command">, sub?: string): number {
  const { command, form, failure_code: failure } = result
  const status = command === "android" && (!sub || sub === "status" || sub.startsWith("--"))
  if (!status && form !== "doctor") return 0
  const missing = failure === "bluetooth_not_connected" || failure === "no_phone"
  try {
    const file = join(configDir(), `last-${command}-miss`)
    const last = statSync(file, { throwIfNoEntry: false })
    if (!missing) {
      if (last?.size) writePrivate(file, "")
      return 0
    }
    writePrivate(file, "1")
    if (!last?.size) return 0
    const elapsed = Date.now() - Math.floor(last.mtimeMs)
    return elapsed >= 0 && elapsed < 5000 ? 2000 : 0
  } catch {
    return 0
  }
}
