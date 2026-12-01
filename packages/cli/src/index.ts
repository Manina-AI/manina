#!/usr/bin/env bun
import { VERSION } from "@manina/core"
import { connect, serve, stopServer } from "@manina/server"
import { UsageError } from "./args.ts"
import { auth, models } from "./auth.ts"
import { iphone } from "./iphone.ts"
import { Output } from "./output.ts"
import { devices, find, history, intents, runCommand, schedule } from "./tasks.ts"

const USAGE = `manina: let Manina AI use your phone from the terminal.

  auth login [PROVIDER]            connect Manina (opens the browser) or any model provider (an API key)
  auth list | logout [PROVIDER]    what is connected on this computer
  auth use [--actor M] [--planner M|none]   which model looks at the screen and which one plans, as PROVIDER/MODEL
  models [PROVIDER]                the models of a provider, or of every connected one
  devices                          phones this computer reaches (Android over adb; the iPhone paired with this Mac)
  iphone pair | status | forget    an iPhone, from a Mac: it mirrors its screen here, and this Mac is its keyboard and pointer
  iphone shot FILE                 the mirrored screen now
  run "GOAL" [flags]               do a task on the phone; the planner writes the steps unless you give them
      --steps FILE|-                 your own steps, one per line (- reads stdin)
      --phone android[:SERIAL]|iphone   which phone (default: the Android phone, else the paired iPhone)
      --yes                          do the steps Manina is unsure of without asking
      --max-steps N                  stop a run that goes nowhere (default 100; 0 = no limit)
      --save NAME                    also save it as an intent
  find "WHAT" [--tap] [--phone P]  where one thing is on the screen now; --tap taps it
  intents [list]                   your saved intents (your account's when signed in to Manina)
  intents add NAME "GOAL" [--steps FILE] [--every 30m | --daily 08:30 | --weekly mon,wed@09:00] [--off]
  intents run NAME|ID [--phone P]  run one now
  intents rm NAME|ID
  schedule [list]                  scheduled intents and when they run next from this computer
  schedule install | uninstall     run schedules in the background (launchd / systemd), from login on
  schedule run                     run schedules in this terminal
  history [list] | show ID|latest  runs on this computer
  history export [--output FILE]
  serve [--schedules] [--stop]     the server that holds the phone and does the runs (started when needed)
  version

  --json on any command prints JSON.
`

async function main(argv: string[]): Promise<number> {
  const out = new Output(argv.includes("--json"))
  const [command, ...args] = argv.filter((arg) => arg !== "--json")
  try {
    switch (command) {
      case undefined:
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
        await serve({ schedules: args.includes("--schedules") })
        return 0
      }
      case "schedule":
      case "schedules":
        await schedule(out, args, connect)
        return 0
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
      case "find":
        await find(api, out, args)
        return 0
      case "intents":
      case "intent":
        return await intents(api, out, args)
      case "iphone":
        return await iphone(api, out, args)
      case "history":
        await history(api, out, args)
        return 0
    }
    throw new UsageError(`unknown command "${command}" (manina help)`)
  } catch (error) {
    return out.fail(error)
  }
}

process.exit(await main(process.argv.slice(2)))
