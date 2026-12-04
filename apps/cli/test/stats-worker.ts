// One manina process noting usage stats, for telemetry.test.ts: several of these run at once on one config dir.
// `track N`: notes N commands, which wait in the queue (no batch is due). `off`: turns stats off.
// `send HOST`: the sender, posting what is due to HOST, its process ending when stats are turned or held off.

import { makeStats } from "../src/telemetry.ts"

const [what, arg = "0"] = process.argv.slice(2)
const stats = makeStats({ key: "test-key", start: () => {}, env: {}, due: { count: what === "send" ? 1 : 10_000, wait: 86_400_000 } })
if (what === "off") stats.setOff(true)
else if (what === "send") console.log(await stats.send(arg, () => process.exit(3)))
else
  for (let i = 0; i < Number(arg); i++) {
    stats.track("cli_command", { command: "run", subcommand: "", ok: true, agent: "none" })
    stats.flush()
  }
