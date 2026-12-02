#!/usr/bin/env bun
import { MODES, VERSION, type Mode } from "@manina/core"
import { connect, running, serve, stopServer } from "@manina/server"
import { UsageError } from "./args.ts"
import { auth, models } from "./auth.ts"
import { iphone } from "./iphone.ts"
import { Output } from "./output.ts"
import { phone, PHONE_COMMANDS } from "./phone.ts"
import { skillCommand } from "./skill.ts"
import { devices, find, history, intents, runCommand, runs, schedule, sendCommand, askCommand } from "./tasks.ts"
import { flush, offBecause, send, SEND, setOff, track } from "./telemetry.ts"

const USAGE = `manina: let Manina AI use your phone from the terminal.

  (no command)                     in a terminal: the interface to stay in; type a goal, follow the task, change it

  auth login [PROVIDER]            connect Manina or ChatGPT's Codex (opens the browser), or any model provider (an API key)
  auth list | logout [PROVIDER]    what is connected on this computer
  auth use [--actor M] [--planner M|none]   which model looks at the screen and which one plans, as PROVIDER/MODEL
  models [PROVIDER]                the models of a provider, or of every connected one
  devices                          phones this computer reaches (Android over adb; the iPhone paired with this Mac)
  iphone pair | status | forget    an iPhone, from a Mac: it mirrors its screen here, and this Mac is its keyboard and pointer
  iphone shot FILE                 the mirrored screen now
  run "GOAL" [flags]               do a task on the phone; the planner writes the steps unless you give them
      --steps FILE|-                 your own steps, one per line (- reads stdin)
      --phone android[:SERIAL]|iphone   which phone (default: the Android phone, else the paired iPhone)
      --mode ask|auto|always         how much it does without asking, for this run (--yes is always)
      --max-steps N                  stop a run that goes nowhere (default 100; 0 = no limit)
      --save NAME                    also save it as an intent
  send "MESSAGE" [--run ID]        change what a running task is doing: it takes the message up before its next step
                                   (in the terminal of \`manina run\`, type the message and press Enter)
  ask ["QUESTION"] [--run ID]      how far a running task is; with a question, an answer in words from what it did and
                                   last saw. The task is not changed. (In the terminal of \`manina run\`: ? QUESTION)
  runs                             the runs going on now, with their ids
  find "WHAT" [--tap] [--phone P]  where one thing is on the screen now; --tap taps it
  screen [FILE] [--text]           the phone's screen now, as a picture for you to look at; --text lists the text on it
                                   with where each piece is. No model sees it, and none decides what the next ones do:
  tap X Y | press X Y [--for MS]   a tap, or a long press, at a place on that picture (its own pixels)
  swipe up|down|left|right         move the content that way
  back | home
  type "TEXT"                      into the field that has the keyboard
  open APP                         by the name on its icon
                                   (all take --phone; with several phones it has to be said)
  skill install [claude] [codex]   let a coding agent use the phone with the commands above: puts the skill that tells it
                                   how where Claude Code and Codex read skills (--to DIR: somewhere else; skill show prints it)
  intents [list]                   your saved intents (your account's when signed in to Manina)
  intents add NAME "GOAL" [--steps FILE] [--every 30m | --daily 08:30 | --weekly mon,wed@09:00] [--off]
  intents run NAME|ID [--phone P]  run one now
  intents rm NAME|ID
  schedule [list]                  scheduled intents and when they run next from this computer
  schedule install | uninstall     run schedules in the background (launchd / systemd), from login on
  schedule run                     run schedules in this terminal
  history [list] | show ID|latest  runs on this computer
  history export [--output FILE]
  mode [ask | auto | always]       how much a run does without asking: nothing it is unsure of or that publishes, sends,
                                   pays or deletes (ask, the default); those when the goal asks for them (auto); all (always)
  telemetry [on | off]             anonymous usage stats (commands, how runs end): whether they are sent, or turn them on or off
  serve [--schedules] [--stop]     the server that holds the phone and does the runs (started when needed)
  serve --ensure                   start it when it is not running, and print where it is and its token (for other programs)
  version

  --json on any command prints JSON.
`

/** The interface was what ran: said in the usage stats in place of a command. */
let interfaceRan = false

async function main(argv: string[]): Promise<number> {
  const out = new Output(argv.includes("--json"))
  const [command, ...args] = argv.filter((arg) => arg !== "--json")
  try {
    switch (command) {
      case undefined:
        // In a terminal, with nothing asked for: the interface to stay in.
        if (!out.json && process.stdin.isTTY && process.stdout.isTTY) {
          interfaceRan = true
          return await (await import("./tui/index.tsx")).tui(await connect())
        }
        process.stdout.write(USAGE)
        return 0
      case "help":
      case "-h":
      case "--help":
        process.stdout.write(USAGE)
        return 0
      case "version":
      case "--version":
        out.print({ version: VERSION }, "manina " + VERSION)
        return 0
      case "serve": {
        if (args.includes("--stop")) {
          const stopped = await stopServer()
          out.print({ stopped }, stopped ? "The server has stopped." : "The server is not running.")
          return 0
        }
        if (args.includes("--ensure")) {
          // For a program that is a client without being this one (the desktop app): the server is started
          // when it is not running, and where it is and its token are printed, as JSON, for that program alone.
          await connect()
          const info = await running()
          if (!info) throw new Error("the manina server did not start")
          console.log(JSON.stringify({ url: `http://127.0.0.1:${info.port}`, token: info.token, version: info.version, pid: info.pid }))
          return 0
        }
        await serve({ schedules: args.includes("--schedules") })
        return 0
      }
      case "schedule":
      case "schedules":
        await schedule(out, args, connect)
        return 0
      case "skill":
        skillCommand(out, args)
        return 0
      case "telemetry": {
        if (args[0] === "on" || args[0] === "off") setOff(args[0] === "off")
        else if (args[0] !== undefined) throw new UsageError("manina telemetry [on | off]")
        const why = offBecause()
        out.print({ sending: !why, why: why ?? null }, why ? `Usage stats are off: ${why}.` : "Usage stats are on (`manina telemetry off` turns them off).")
        return 0
      }
    }
    const api = await connect()
    switch (command) {
      case "auth":
        await auth(api, out, args)
        return 0
      case "models":
        await models(api, out, args)
        return 0
      case "devices":
        await devices(api, out)
        return 0
      case "run":
        return await runCommand(api, out, args)
      case "send":
        await sendCommand(api, out, args)
        return 0
      case "ask":
        await askCommand(api, out, args)
        return 0
      case "runs":
        await runs(api, out)
        return 0
      case "find":
        await find(api, out, args)
        return 0
      case "screen":
      case "tap":
      case "press":
      case "swipe":
      case "back":
      case "home":
      case "type":
      case "open":
        await phone(api, out, command, args)
        return 0
      case "intents":
      case "intent":
        return await intents(api, out, args)
      case "iphone":
        return await iphone(api, out, args)
      case "history":
        await history(api, out, args)
        return 0
      case "mode": {
        if (args.length > 1 || (args[0] !== undefined && !MODES.includes(args[0] as Mode))) throw new UsageError("manina mode [ask | auto | always]")
        const config = args[0] ? await api.put("/config", { mode: args[0] }) : (await api.get("/auth")).config
        out.print({ mode: config.mode ?? "ask" }, `mode: ${config.mode ?? "ask"}`)
        return 0
      }
    }
    throw new UsageError(`unknown command "${command}" (manina help)`)
  } catch (error) {
    return out.fail(error)
  }
}

const COMMANDS = new Set(["tui", "help", "version", "serve", "schedule", "auth", "models", "devices", "run", "send", "ask", "runs", "find", "intents", "iphone", "history", "mode", "telemetry", "skill", ...PHONE_COMMANDS])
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
const name = interfaceRan ? "tui" : command === "schedules" ? "schedule" : command === "intent" ? "intents" : command
if (name !== "telemetry" || argv[1] === "on")
  track("cli_command", { command: COMMANDS.has(name) ? name : "unknown", subcommand: WITH_SUBCOMMAND.has(name) && SUBCOMMANDS.has(sub) ? sub : "", ok: code === 0 })
flush()
process.exit(code)
