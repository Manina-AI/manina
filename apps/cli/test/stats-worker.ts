// One manina process noting usage stats, for telemetry.test.ts: several of these run at once on one config dir.
// `track N`: notes N commands and prints each batch it would send, one per line. `off`: turns stats off.

import { makeStats } from "../src/telemetry.ts"

const [what, count = "0"] = process.argv.slice(2)
const stats = makeStats({ key: "test-key", deliver: (body) => void process.stdout.write(body + "\n"), env: {} })
if (what === "off") stats.setOff(true)
else
  for (let i = 0; i < Number(count); i++) {
    stats.track("cli_command", { command: "run", subcommand: "", ok: true, agent: "none" })
    stats.flush()
  }
