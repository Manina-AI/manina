import { configDir, writePrivate, type Props } from "@manina/core"
import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { backoffMs } from "./backoff.ts"

/** `other`: any other redirected command, grouped in the stats only when the same missing link failed it again. */
export type Check = "android" | "doctor" | "other"

/** The most a repeated check waits before it exits: far above the few seconds a real pairing takes. */
export const POLL_CAP_MS = 30_000

/** Only redirected output. The CLI has already stripped --json. */
export function scriptedCheck(args: string[], tty: boolean): Check | undefined {
  if (tty) return
  if (args[0] === "doctor" && args.length === 1) return "doctor"
  if (args[0] === "android" && (args.length === 1 || (args.length === 2 && args[1] === "status"))) return "android"
  if (args.length && !["doctor", "android", "telemetry", "serve", "login", "logout"].includes(args[0]!)) return "other"
}

const MISSING = ["bluetooth_not_connected", "no_phone", "several_phones", "not_mirroring"]

/**
 * A script can launch a fresh process for each check. A second miss of the same kind soon after the last waits
 * before it exits, longer for each one after it (0.5 s, 1, 2, 4... up to POLL_CAP_MS), never refusing to run: every
 * check still runs, and recovery returns at once. `say` is told once when the waits begin and once when they end.
 */
export function pollDelay(result: Props<"cli_command">, sub?: string, random: () => number = Math.random, now: () => number = Date.now): { delay: number; say?: string } {
  const { command, form, failure_code: failure } = result
  if (command === "android" && sub && sub !== "status" && !sub.startsWith("--")) return { delay: 0 }
  if (command === "doctor" && form !== "doctor") return { delay: 0 }
  const missing = failure !== undefined && MISSING.includes(failure)
  try {
    const file = join(configDir(), `last-${command}-miss`)
    const last = statSync(file, { throwIfNoEntry: false })
    // "kind misses waited": a file from before the count has the kind alone.
    const [kind, misses = "1", waited = "0"] = last?.size ? readFileSync(file, "utf8").split(" ") : []
    if (!missing) {
      if (last?.size) writePrivate(file, "")
      return Number(misses) > 1 ? { delay: 0, say: "the phone check works again" } : { delay: 0 }
    }
    // The next run of a script follows the last one's wait at once: a longer silence is a new start.
    const elapsed = last ? now() - Math.floor(last.mtimeMs) : Infinity
    const again = kind === failure && elapsed >= 0 && elapsed < 2 * Number(waited) + 5000
    const count = again ? Number(misses) + 1 : 1
    const delay = backoffMs(count - 1, POLL_CAP_MS, random)
    writePrivate(file, `${failure} ${count} ${delay}`)
    const first = delay > 0 && !(again && Number(misses) > 1)
    return { delay, ...(first ? { say: `${failure!.replaceAll("_", " ")}: checking again right away waits a little longer each time (up to ${POLL_CAP_MS / 1000} s); it will not stop checking` } : {}) }
  } catch {
    return { delay: 0 }
  }
}
