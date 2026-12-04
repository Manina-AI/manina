#!/usr/bin/env bun
import { stat } from "@manina/core"
import { commandStat, isServing } from "./command-stats.ts"
import { commandArgs, main, ran } from "./main.ts"
import { runFailure } from "./tasks.ts"
import { flush, notice, send, SEND, sendStats } from "./telemetry.ts"

const argv = process.argv.slice(2)
if (argv[0] === SEND) {
  await send()
  process.exit(0)
}
// the command and its subcommand by name only: never the goal, a path or anything else typed
const args = commandArgs(argv)
const [command, sub] = args
// Stats from this process go out, the server's too when this is the server. Before any is sent, a command run
// by a person says so (the server, started by a command, never does: it sends nothing until one has). They wait in a
// queue; the server looks every minute whether a batch is due, and a command when it ends.
sendStats(isServing(args))
if (command !== "telemetry" && !isServing(args)) notice()
const code = await main(argv)
if (command === "telemetry" && sub === "on") notice()
const event = commandStat(args, { code, failed: ran.failed, run: runFailure(), interfaceRan: ran.interface })
if (event) stat("cli_command", event)
flush()
process.exit(code)
