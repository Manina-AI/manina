// The command run, for the usage stats: its name and subcommand only, never anything else typed, and when it
// failed, what failed as codes.

import { resolve, sep } from "node:path"
import { ADB_COMMANDS, codingAgent, configDirPath, COMMANDS, describeFailure, ERROR_CLASSES, FAILURES, type FailureCode, type Form, httpStatus, oneOf, STAGES, SUBCOMMANDS, WITH_SUBCOMMAND, type Props } from "@manina/core"
import { ServerError } from "@manina/client"
import { UsageError } from "./args.ts"
import { BACKGROUND } from "@manina/server"
import type { runFailure } from "./tasks.ts"

const aliases = new Map([["--version", "version"], ["-h", "help"], ["--help", "help"], ["schedules", "schedule"], ["intent", "intents"]])

/** The server itself, as distinct from a client asking it to start or stop. */
export function isServing(argv: string[]): boolean {
  return argv[0] === "serve" && !argv.includes("--stop") && !argv.includes("--ensure")
}

/**
 * What made a command fail, in the usage stats' words, never its message: `error` is what it threw, if anything,
 * and `run` what ended the run it followed (`runFailure`).
 * A run it followed that was not done is counted as the server counted it (stopped, a code from the phone or the
 * model), and a refusal by the server with the server's code: the command and the server say the same.
 */
export function commandFailure(error: unknown, run?: ReturnType<typeof runFailure>) {
  if (error === undefined && run) {
    const status = httpStatus(run.http_status)
    return {
      failure_code: oneOf(FAILURES, run.code, "other"),
      failure_stage: oneOf(STAGES, run.stage, "other"),
      error_class: oneOf(ERROR_CLASSES, run.error_class, "other"),
      ...(status ? { http_status: status } : {}),
    }
  }
  if (error === undefined) return {}
  if (error instanceof UsageError) return { failure_code: "usage", failure_stage: "cli", error_class: "UsageError" } as const
  if (error instanceof ServerError) {
    const status = httpStatus(error.status)
    return {
      failure_code: oneOf(FAILURES, error.code, "server_refused"),
      failure_stage: oneOf(STAGES, error.stage, "server"),
      error_class: "ServerError",
      ...(status ? { http_status: status } : {}),
      ...(error.adb ? { adb_command: oneOf(ADB_COMMANDS, error.adb, "other") } : {}),
    } as const
  }
  // fetch's own failure: nothing answered.
  if (error instanceof TypeError) return { failure_code: "server_unreachable", failure_stage: "cli", error_class: "TypeError" } as const
  const { code: described, stage, errorClass, status, adb } = describeFailure(error, { code: "other", stage: "cli" })
  const code: FailureCode = described === "other" ? (systemFailure(error) ?? "other") : described
  return { failure_code: code, failure_stage: stage, error_class: oneOf(ERROR_CLASSES, errorClass, "other"), ...(status ? { http_status: status } : {}), ...(adb ? { adb_command: adb } : {}) }
}

/** For the commands that have more than one form, which one this is: from its options alone (before any "--"). */
export function commandForm(argv: string[]): Form | undefined {
  const [command, ...rest] = argv
  const end = rest.indexOf("--")
  const options = end < 0 ? rest : rest.slice(0, end)
  const has = (name: string) => options.some((arg) => arg === `--${name}` || arg.startsWith(`--${name}=`))
  if (command === "find") return has("tap") ? "find_tap" : "find"
  if (command === "run") return has("steps") ? "run_steps" : "run"
  if (command === "tap") return has("text") ? "tap_text" : "tap_xy"
  if (command === "screen") return has("text") ? "screen_text" : "screen"
  if (command === "wait") return has("gone") ? "wait_gone" : "wait"
  if (command === "doctor") return has("ask") ? "doctor_ask" : "doctor"
  return undefined
}

/**
 * What an error from the system says (its errno, on it or a cause), as a code, never its path: refused in the config
 * dir or a folder it is in (a home that is not the person's, or read-only) is told from refused anywhere else.
 */
function systemFailure(error: unknown) {
  for (let at = error, depth = 0; at && depth < 5; at = (at as { cause?: unknown }).cause, depth++) {
    const { code: errno, syscall, path } = at as { code?: unknown; syscall?: unknown; path?: unknown }
    if (typeof errno !== "string" || typeof syscall !== "string") continue
    if (["EACCES", "EPERM", "EROFS"].includes(errno)) return typeof path === "string" && inConfig(path) ? ("config_unwritable" as const) : ("permission_denied" as const)
    if (["ENOSPC", "EDQUOT"].includes(errno)) return "disk_full" as const
    return "os_error" as const
  }
  return undefined
}

/** Whether `path` is the config dir, a folder it is in, or in it. */
function inConfig(path: string): boolean {
  const [dir, at] = [resolve(configDirPath()), resolve(path)]
  return dir === at || dir.startsWith(at.endsWith(sep) ? at : at + sep) || at.startsWith(dir + sep)
}

/**
 * The `cli_command` event for a command that ended with `code`, or undefined when none is noted: `manina telemetry`
 * unless it turned them on, and the server when a program started it (`--background`: it is not a command a
 * person ran, and the one that started or stopped it is counted already).
 */
export function commandStat(argv: string[], o: { code: number; ms?: number; via?: "cli" | "mcp"; failed?: unknown; run?: ReturnType<typeof runFailure>; interfaceRan?: boolean }): Props<"cli_command"> | undefined {
  const [command = "help", sub = ""] = argv
  if (isServing(argv) && argv.includes(BACKGROUND)) return undefined
  if (command === "telemetry" && sub !== "on") return undefined
  const name = o.interfaceRan ? "tui" : aliases.get(command) ?? command
  const known = (COMMANDS as readonly string[]).includes(name)
  const subcommand = known && WITH_SUBCOMMAND.includes(name) && (SUBCOMMANDS as readonly string[]).includes(sub) ? (sub as (typeof SUBCOMMANDS)[number]) : ""
  const form = o.interfaceRan ? undefined : commandForm(argv)
  return { command: known ? (name as (typeof COMMANDS)[number]) : "unknown", subcommand, ...(form ? { form } : {}), via: o.via ?? "cli", ...(o.ms !== undefined ? { ms: Math.max(0, Math.round(o.ms)) } : {}), ok: o.code === 0, agent: codingAgent(), ...(o.code === 0 ? {} : commandFailure(o.failed, o.run)) }
}
