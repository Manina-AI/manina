// The server's log (server.log, on this computer only): a line for each step of a run, each aim of an iPhone's
// pointer and each measurement of its travel. Said only once the server turns it on (`logLines`): not in tests, not
// by a command run on its own.

import { format } from "node:util"

let on = false

/** From now on, `logLine` writes to the console (which the server sends to server.log). */
export function logLines(enable = true): void {
  on = enable
}

/** The local time, to the second, as a log line starts with it: "2026-12-11 09:30:05". */
export function logTime(at = new Date()): string {
  return at.toLocaleString("sv")
}

/** A line of the server's log, after the time; nothing when the log is off. */
export function logLine(...args: unknown[]): void {
  if (on) console.error(`${logTime()} ${format(...args)}`)
}
