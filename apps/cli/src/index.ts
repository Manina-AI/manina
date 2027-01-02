#!/usr/bin/env bun
import { pollDelay, scriptedCheck } from "./poll.ts"
import { noteCommand } from "./command-context.ts"
import { commandStat, isServing } from "./command-stats.ts"
import { commandArgs, json, main, ran } from "./main.ts"
import { runFailure } from "./tasks.ts"
import { flush, installEnded, notice, send, SEND, sendStats } from "./telemetry.ts"
import { agentHints, CHECK, checkInBackground, hintSaid, notices } from "./update.ts"
import { hintWith } from "./output.ts"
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
if (argv[0] === "__install-ended") {
  if (argv[1] && argv[2]) installEnded(argv[1], argv[2], argv[3])
  process.exit(0)
}
if (argv[0] === CHECK) {
  await checkInBackground()
  process.exit(0)
}
// the command and its subcommand by name only: never the goal, a path or anything else typed
const args = commandArgs(argv)
const [command, sub] = args
// A private transfer runs entirely here, without the account, stats or background update checks.
if (command === "receive" || command === "replay-bench" || (command === "feedback" && sub === "--export")) {
  const code = await main(argv)
  await written
  process.exit(code)
}
// Stats from this process go out, the server's too when this is the server. Before any is sent, a command run
// by a person says so (the server, started by a command, never does: it sends nothing until one has).
sendStats(scriptedCheck(args, Boolean(process.stdout.isTTY)))
if (command !== "telemetry" && !isServing(args)) notice()
// With --json, the answer itself says, at most once an hour, that a newer release is out and that nobody is signed in
// (`notices` otherwise).
hintWith(() => agentHints(args))
const started = performance.now()
const code = await main(argv)
const ms = performance.now() - started
if (command === "telemetry" && sub === "on") notice()
// The hint is said before the command is counted, so that its stats say which one it was.
notices(args, json(argv))
const event = commandStat(args, { code, ms, failed: ran.failed, run: runFailure(), interfaceRan: ran.interface })
if (event) noteCommand(args, { ...event, hint: hintSaid() })
flush()
await written
const { delay, say } = event && !process.stdout.isTTY ? pollDelay(event, sub) : { delay: 0, say: undefined }
if (say) console.error(`manina: ${say}`)
if (delay) await Bun.sleep(delay)
process.exit(code)
