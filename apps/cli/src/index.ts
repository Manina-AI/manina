#!/usr/bin/env bun
import { main, ran } from "./main.ts"
import { PHONE_COMMANDS } from "./phone.ts"
import { flush, send, SEND, track } from "./telemetry.ts"

const COMMANDS = new Set(["tui", "web", "help", "version", "serve", "schedule", "auth", "models", "devices", "run", "send", "ask", "runs", "find", "intents", "iphone", "history", "mode", "telemetry", "skill", ...PHONE_COMMANDS])
/** The commands whose next word is a subcommand; for the others it is something typed (a goal, a question), never sent. */
const WITH_SUBCOMMAND = new Set(["auth", "intents", "iphone", "schedule", "history", "telemetry", "skill"])
const SUBCOMMANDS = new Set(["login", "list", "logout", "use", "pair", "status", "forget", "shot", "input", "add", "run", "rm", "show", "export", "install", "uninstall", "on", "off"])

const argv = process.argv.slice(2)
if (argv[0] === SEND) {
  await send()
  process.exit(0)
}
const code = await main(argv)
// the command and its subcommand by name only: never the goal, a path or anything else typed
const [command = "help", sub = ""] = argv.filter((arg) => !arg.startsWith("-"))
const name = ran.interface ? "tui" : command === "schedules" ? "schedule" : command === "intent" ? "intents" : command
if (name !== "telemetry" || argv[1] === "on")
  track("cli_command", { command: COMMANDS.has(name) ? name : "unknown", subcommand: WITH_SUBCOMMAND.has(name) && SUBCOMMANDS.has(sub) ? sub : "", ok: code === 0 })
flush()
process.exit(code)
