#!/usr/bin/env bun
import { INSTALL_KINDS, oneOf, stat } from "@manina/core"
import { commandStat, isServing } from "./command-stats.ts"
import { commandArgs, json, main, ran } from "./main.ts"
import { runFailure } from "./tasks.ts"
import { flush, INSTALLED, notice, send, SEND, sendStats } from "./telemetry.ts"
import { CHECK, checkInBackground, updateNotice } from "./update.ts"
import { format } from "node:util"
import { useSystemProxy } from "./proxy.ts"

// In a terminal Bun paints everything `console.error` writes red. Most of what goes there is not an error (a page
// to open, "Waiting for the browser…", doctor's report): it is written plain, and what is an error says so itself.
console.error = (...parts: unknown[]) => void process.stderr.write(format(...parts) + "\n")
// What console.log writes can be dropped past 64 KB when stdout is a pipe and the program exits right after: it goes
// through stdout's own writes, and the program waits for the last one before it exits.
let written: Promise<void> = Promise.resolve()
console.log = (...parts: unknown[]) => void (written = new Promise<void>((resolve) => process.stdout.write(format(...parts) + "\n", () => resolve())))

useSystemProxy()
const argv = process.argv.slice(2)
if (argv[0] === SEND) {
  await send()
  process.exit(0)
}
// install.sh and install.ps1, once the program is in place: what the install was, after the notice of what is sent.
if (argv[0] === INSTALLED) {
  sendStats()
  notice()
  stat("installed", { kind: oneOf(INSTALL_KINDS, argv[1], "new"), script: oneOf(["sh", "ps1"] as const, argv[2], "sh") })
  flush()
  process.exit(0)
}
if (argv[0] === CHECK) {
  await checkInBackground()
  process.exit(0)
}
// the command and its subcommand by name only: never the goal, a path or anything else typed
const args = commandArgs(argv)
const [command, sub] = args
// Stats from this process go out, the server's too when this is the server. Before any is sent, a command run
// by a person says so (the server, started by a command, never does: it sends nothing until one has).
sendStats()
if (command !== "telemetry" && !isServing(args)) notice()
const code = await main(argv)
if (command === "telemetry" && sub === "on") notice()
const event = commandStat(args, { code, failed: ran.failed, run: runFailure(), interfaceRan: ran.interface })
if (event) stat("cli_command", event)
flush()
updateNotice(args, json(argv))
await written
process.exit(code)
