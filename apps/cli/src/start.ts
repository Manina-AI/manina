// What a person reads at `manina help`: the commands used most. Where to start, for a person reading `manina help` in a terminal (the end of the long usage is what stays in
// sight), and the one command for each thing in the way, said only in the error that meets it.

import { bold } from "./theme.ts"

/** The one command for each thing in the way of a first task, for the error that says it. */
export const FIX = {
  android: "turn on USB debugging and plug the phone in, then `manina doctor`",
  adb: "`manina android setup`",
  unauthorized: 'tap Allow on the phone\'s "Allow USB debugging?", then `manina doctor`',
  iphone: "`manina iphone pair` (over this computer's own Bluetooth: no other device needed)",
  linuxIphone: "an iPhone pairs with a Mac or Windows PC: run `manina remote setup` there, then `manina remote connect URL TOKEN` here",
} as const

/** `manina help` for a person at a terminal: the commands used most, on one screen. */
export function commonHelp(platform: string = process.platform): string {
  const groups: [string, [string, string][]][] = [
    ["Start", [
      ["manina", "open it: type a goal, follow the task, change it"],
      ["manina login", "sign in to Manina"],
      ...(platform === "linux" ? [] : [["manina iphone pair", "connect an iPhone to this computer"] as [string, string]]),
      ["manina android setup", "get an Android phone ready"],
      ["manina doctor", "what is in the way, and what to do about it"],
    ]],
    ["Tasks", [
      ['manina run "GOAL"', "do a task on the phone"],
      ["manina stop", "stop the task that is running"],
      ["manina history", "the tasks done before"],
    ]],
    ["Phone", [
      ["manina devices", "the phones this computer reaches"],
      ['manina find "WHAT" --tap', "tap one thing, named in words"],
      ['manina type "TEXT"', "type into the field that has the keyboard"],
    ]],
    ["More", [
      ["manina skill install", "let Claude Code and Codex use the phone"],
      ["manina update", "get the newest version"],
      ["manina COMMAND --help", "more about one command"],
      ["manina help --all", "every command"],
    ]],
  ]
  return groups.map(([title, rows]) => `${bold(title)}\n${rows.map(([what, does]) => `  ${what.padEnd(27)}${does}`).join("\n")}\n`).join("\n")
}

/** The end of `manina help --all` in a terminal: where to start, what to try with no phone, and what is in the way. */
export function startHere(platform: string = process.platform): string {
  const phone = platform === "linux" ? "plug in an Android phone with USB debugging on" : "plug in an Android phone with USB debugging on, or `manina iphone pair`"
  const none = platform === "darwin" ? "No phone at hand? Boot an iOS Simulator in Xcode: it is used by itself." : "No phone at hand? Try the Phone-Use LLM on a screenshot: https://manina.ai/llm/screenshot-to-coordinates"
  return `\nStart here: ${phone}; then \`manina login\` and \`manina run "Open Settings"\`.\n${none}\n\`manina doctor\` says what is in the way.\n`
}
