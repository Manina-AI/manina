import { STATS_HEADERS } from "@manina/client"
import { codingAgent, statsOffHere, type Way } from "@manina/core"

/**
 * What every request of this client tells the server, for the usage stats: the coding agent it runs under, the
 * way in when it uses the phone, and that this client's stats are off, for any reason this program has (its
 * environment, `manina telemetry off`, a build from source with no key). The server it reaches may be another
 * build that has been running since before: from the first request that says so, it sends nothing until it ends.
 */
export function statsHeaders(way?: Way): Record<string, string> {
  const headers: Record<string, string> = { [STATS_HEADERS.agent]: codingAgent() }
  if (way) headers[STATS_HEADERS.way] = way
  if (statsOffHere()) headers[STATS_HEADERS.off] = "1"
  return headers
}
