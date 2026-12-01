#!/usr/bin/env bun
import { VERSION } from "@manina/core"
import { connect, readServerInfo, serve, Connection } from "@manina/server"
import { UsageError } from "./args.ts"
import { auth } from "./auth.ts"
import { Output } from "./output.ts"
import { devices, find, history, runCommand } from "./tasks.ts"

const USAGE = `manina: let Manina AI use your phone from the terminal.

  auth login [PROVIDER]            connect Manina (opens the browser) or a model of your own (an API key)
  auth list | logout [PROVIDER]    what is connected on this computer
  auth use [--actor P] [--planner P|none]   which provider looks at the screen, and which one plans
  devices                          phones this computer reaches (Android over adb)
  run "GOAL" [flags]               do a task on the phone; the planner writes the steps unless you give them
      --steps FILE|-                 your own steps, one per line (- reads stdin)
      --phone android[:SERIAL]       which phone (default: the only Android phone)
      --yes                          do the steps Manina is unsure of without asking
      --max-steps N                  stop a run that goes nowhere (default 100; 0 = no limit)
  find "WHAT" [--tap] [--phone P]  where one thing is on the screen now; --tap taps it
  history [list] | show ID|latest  runs on this computer
  history export [--output FILE]
  serve [--stop]                   the server that holds the phone and does the runs (started when needed)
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
        if (args[0] === "--stop") {
          const info = readServerInfo()
          const stopped = info ? await new Connection(info).post("/shutdown").then(() => true, () => false) : false
          out.print({ stopped }, stopped ? "The server is stopping." : "The server is not running.")
          return 0
        }
        await serve()
        return 0
      }
    }
    const api = await connect()
    switch (command) {
      case "auth":
        await auth(api, out, args)
        return 0
      case "devices":
        await devices(api, out)
        return 0
      case "run":
        return await runCommand(api, out, args)
      case "find":
        await find(api, out, args)
        return 0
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
