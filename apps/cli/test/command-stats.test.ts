import { expect, test } from "bun:test"
import { ServerError } from "@manina/client"
import { BACKGROUND, serveCommand } from "@manina/server"
import { UsageError } from "../src/args.ts"
import { commandStat } from "../src/command-stats.ts"
import { coded } from "@manina/core"
import { homedir } from "node:os"
import { join } from "node:path"

test("a server a program started is not counted as a command; the one that started or stopped it is, once", () => {
  // What a command that needed the server, and the login service, start.
  expect(serveCommand()).toContain(BACKGROUND)
  expect(serveCommand(true)).toEqual(expect.arrayContaining([BACKGROUND, "--schedules"]))
  expect(commandStat(serveCommand().slice(serveCommand().indexOf("serve")), { code: 0 })).toBeUndefined()
  expect(commandStat(["serve", BACKGROUND, "--schedules"], { code: 0 })).toBeUndefined()
  // A person's own.
  expect(commandStat(["serve", "--stop"], { code: 0 })).toMatchObject({ command: "serve", subcommand: "", ok: true })
  for (const action of ["--stop", "--ensure"]) {
    expect(commandStat(["serve", BACKGROUND, action], { code: 0 })).toMatchObject({ command: "serve", ok: true })
  }
  expect(commandStat(["serve"], { code: 0 })).toMatchObject({ command: "serve", ok: true })
  expect(commandStat(["history"], { code: 0 })).toMatchObject({ command: "history", ok: true })
})

test("a command is counted by name and subcommand only, with what failed as codes", () => {
  expect(commandStat(["run", "send Alice the recipe"], { code: 1, failed: new UsageError("x") })).toMatchObject({ command: "run", subcommand: "", ok: false, failure_code: "usage", failure_stage: "cli", error_class: "UsageError" })
  expect(commandStat(["iphone", "pair"], { code: 0 })).toMatchObject({ command: "iphone", subcommand: "pair" })
  // A direct phone command by its name alone, never its places or text; `skill` with its subcommand.
  expect(commandStat(["tap", "100", "200"], { code: 0 })).toMatchObject({ command: "tap", subcommand: "" })
  expect(commandStat(["type", "my secret"], { code: 0 })).toMatchObject({ command: "type", subcommand: "" })
  expect(commandStat(["skill", "install", "claude"], { code: 0 })).toMatchObject({ command: "skill", subcommand: "install" })
  expect(commandStat(["open", "设置"], { code: 1 })).toMatchObject({ command: "unknown", subcommand: "" })
  expect(commandStat(["buy", "milk"], { code: 0 })).toMatchObject({ command: "unknown", subcommand: "" })
  expect(commandStat(["--version"], { code: 0 })).toMatchObject({ command: "version" })
  expect(commandStat(["--unknown", "run"], { code: 1 })).toMatchObject({ command: "unknown" })
  expect(commandStat(["telemetry", "off"], { code: 0 })).toBeUndefined()
  expect(commandStat(["telemetry", "on"], { code: 0 })).toMatchObject({ command: "telemetry", subcommand: "on" })
  // A run it followed that was not done: as the server counted it.
  expect(commandStat(["run", "g"], { code: 1, run: { code: "stopped", stage: "run.decide", error_class: "none" } })).toMatchObject({ ok: false, failure_code: "stopped", failure_stage: "run.decide", error_class: "none" })
  // A command that failed with nothing to say more: no codes are made up.
  expect(commandStat(["runs"], { code: 1 })).toEqual({ command: "runs", subcommand: "", via: "cli", ok: false, agent: expect.any(String) })
})

test("a server's free-text 409 and run outcome cannot become command properties", () => {
  const text = "private fixture text"
  const failed = new ServerError(text, 409, text, text)
  const refusal = commandStat(["run", text], { code: 1, failed })
  expect(refusal).toMatchObject({ failure_code: "server_refused", failure_stage: "server", http_status: 409 })
  expect(JSON.stringify(refusal)).not.toContain(text)
  const run = commandStat(["run", text], { code: 1, run: { code: text, stage: text, error_class: text } })
  expect(run).toMatchObject({ failure_code: "other", failure_stage: "other", error_class: "other" })
  expect(JSON.stringify(run)).not.toContain(text)
})

test("a command with more than one form says which, from its options alone, with how long it took", () => {
  const form = (argv: string[]) => commandStat(argv, { code: 0, ms: 1234.6 })
  expect(form(["find", "--tap", "--", "the --ask button"])).toMatchObject({ command: "find", form: "find_tap", via: "cli", ms: 1235 })
  expect(form(["find", "the --tap button"])).toMatchObject({ form: "find" })
  expect(form(["run", "g", "--steps", "-"])).toMatchObject({ form: "run_steps" })
  expect(form(["run", "--steps=/tmp/s.txt", "g"])).toMatchObject({ form: "run_steps" })
  expect(form(["run", "g"])).toMatchObject({ form: "run" })
  expect(form(["tap", "1", "2"])).toMatchObject({ form: "tap_xy" })
  expect(form(["tap", "--text", "OK"])).toMatchObject({ form: "tap_text" })
  expect(form(["screen", "--text"])).toMatchObject({ form: "screen_text" })
  expect(form(["wait", "--gone", "--", "Loading"])).toMatchObject({ form: "wait_gone" })
  expect(form(["doctor", "--ask"])).toMatchObject({ form: "doctor_ask" })
  expect(form(["devices"])).not.toHaveProperty("form")
})

test("a first run that failed on this computer says what failed: the config dir, the disk, the server", () => {
  const errno = (code: string, path: string) => Object.assign(new Error(`${code}: x, mkdir '${path}'`), { code, syscall: "mkdir", path })
  const home = process.env.MANINA_CONFIG_DIR ? join(process.env.MANINA_CONFIG_DIR, "..") : join(homedir(), ".config")
  expect(commandStat([], { code: 1, failed: errno("EACCES", home), interfaceRan: true })).toMatchObject({ command: "tui", failure_code: "config_unwritable", failure_stage: "cli", error_class: "Error" })
  expect(commandStat([], { code: 1, failed: errno("EACCES", "/elsewhere/file"), interfaceRan: true })).toMatchObject({ failure_code: "permission_denied" })
  expect(commandStat([], { code: 1, failed: errno("ENOSPC", home), interfaceRan: true })).toMatchObject({ failure_code: "disk_full" })
  expect(commandStat([], { code: 1, failed: errno("EIO", "/dev/tty"), interfaceRan: true })).toMatchObject({ failure_code: "os_error" })
  const late = coded(new Error("the manina server did not start"), "server_not_started", "server.start")
  expect(commandStat([], { code: 1, failed: late, interfaceRan: true })).toMatchObject({ failure_code: "server_not_started", failure_stage: "server.start" })
  // An error of our own that only carries a `code` word is not taken for the system's.
  expect(commandStat([], { code: 1, failed: Object.assign(new Error("x"), { code: "EACCES" }) })).toMatchObject({ failure_code: "other" })
})
