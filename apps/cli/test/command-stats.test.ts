import { expect, test } from "bun:test"
import { BACKGROUND, serveCommand } from "@manina/server"
import { UsageError } from "../src/args.ts"
import { commandStat } from "../src/command-stats.ts"

test("a server a program started is not counted as a command; the one that started or stopped it is, once", () => {
  // What a command that needed the server, and the login service, start.
  expect(serveCommand()).toContain(BACKGROUND)
  expect(serveCommand(true)).toEqual(expect.arrayContaining([BACKGROUND, "--schedules"]))
  expect(commandStat(serveCommand().slice(serveCommand().indexOf("serve")), { code: 0 })).toBeUndefined()
  expect(commandStat(["serve", BACKGROUND, "--schedules"], { code: 0 })).toBeUndefined()
  // A person's own.
  expect(commandStat(["serve", "--stop"], { code: 0 })).toMatchObject({ command: "serve", subcommand: "", ok: true })
  expect(commandStat(["serve"], { code: 0 })).toMatchObject({ command: "serve", ok: true })
  expect(commandStat(["history"], { code: 0 })).toMatchObject({ command: "history", ok: true })
})

test("a command is counted by name and subcommand only, with what failed as codes", () => {
  expect(commandStat(["run", "send Alice the recipe"], { code: 1, failed: new UsageError("x") })).toMatchObject({ command: "run", subcommand: "", ok: false, failure_code: "usage", failure_stage: "cli", error_class: "UsageError" })
  expect(commandStat(["iphone", "pair"], { code: 0 })).toMatchObject({ command: "iphone", subcommand: "pair" })
  expect(commandStat(["buy", "milk"], { code: 0 })).toMatchObject({ command: "unknown", subcommand: "" })
  expect(commandStat(["telemetry", "off"], { code: 0 })).toBeUndefined()
  expect(commandStat(["telemetry", "on"], { code: 0 })).toMatchObject({ command: "telemetry", subcommand: "on" })
  // A run it followed that was not done: as the server counted it.
  expect(commandStat(["run", "g"], { code: 1, run: { code: "stopped", stage: "run.decide", error_class: "none" } })).toMatchObject({ ok: false, failure_code: "stopped", failure_stage: "run.decide", error_class: "none" })
  // A command that failed with nothing to say more: no codes are made up.
  expect(commandStat(["runs"], { code: 1 })).toEqual({ command: "runs", subcommand: "", ok: false, agent: expect.any(String) })
})
