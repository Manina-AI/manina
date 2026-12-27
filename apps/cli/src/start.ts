// What a person does first, one command for each case. A terminal scrolls the long usage away and leaves its end
// in sight, so `manina help` ends with this; `manina devices` with no phone and `manina doctor` say the same commands.

import { existsSync } from "node:fs"
import { join } from "node:path"
import { configDirPath } from "@manina/core"

/** No task has run with this config dir yet (it keeps every run in runs.jsonl). */
export const neverRan = () => !existsSync(join(configDirPath(), "runs.jsonl"))

/** The one command for each thing in the way of a first task. */
export const FIX = {
  android: "turn on USB debugging and plug the phone in, then `manina doctor`",
  adb: "`manina android setup`",
  unauthorized: 'tap Allow on the phone\'s "Allow USB debugging?", then `manina doctor`',
  iphone: "`manina iphone pair` (over this computer's own Bluetooth: no other device needed)",
  linuxIphone: "an iPhone pairs with a Mac or Windows PC: run `manina remote setup` there, then `manina remote connect URL TOKEN` here",
} as const

/** The block at the end of `manina help` in a terminal: the first steps, one command each. */
export function startHere(platform: string = process.platform): string {
  const iphone = platform === "linux" ? "on a Mac or Windows PC: manina remote setup; here: manina remote connect URL TOKEN" : "manina iphone pair             (over this computer's own Bluetooth: no other device needed)"
  return [
    "",
    "Start here (one command for each case):",
    "  Android phone      turn on USB debugging, plug it in, then: manina doctor",
    "  adb not installed  manina android setup",
    `  iPhone             ${iphone}`,
    "  Not signed in      manina login",
    '  Then               manina run "Open Settings"',
    "  Something wrong    manina doctor                  (names what is in the way, and the command for it)",
    "",
  ].join("\n")
}
