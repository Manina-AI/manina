// `manina schedule uninstall` or `manina schedule run` (the first argument) in a process of its own, as if in a
// terminal, for server-stop.test.ts to press Ctrl-C in. The login service is a stand-in that writes the file named
// in MARK when it would be installed or removed: nothing is installed on this computer.

import { writeFileSync } from "node:fs"
import { Output } from "../src/output.ts"
import { asking, schedule } from "../src/tasks.ts"

asking.every = 10
const mark = (what: string) => () => (writeFileSync(process.env.MARK!, what), "")
const service = { install: mark("installed"), uninstall: mark("removed") }
await schedule(new Output(false), [process.argv[2]!], () => Promise.reject(new Error("no server is started here")), service, true)
