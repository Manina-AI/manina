// `manina schedule uninstall` in a process of its own, for server-stop.test.ts to press Ctrl-C in: the login
// service is a stand-in that writes the file named in MARK when it would be removed, and names this config dir.

import { writeFileSync } from "node:fs"
import { waiting } from "@manina/server"
import { Output } from "../src/output.ts"
import { schedule } from "../src/tasks.ts"

waiting.every = 10
const service = { install: () => "", uninstall: () => writeFileSync(process.env.MARK!, "removed"), configDir: () => process.env.MANINA_CONFIG_DIR }
await schedule(new Output(false), ["uninstall"], () => Promise.reject(new Error("no server is started here")), service)
