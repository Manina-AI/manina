// Where to start, for a person reading `manina help` in a terminal (the end of the long usage is what stays in
// sight), and the one command for each thing in the way, said only in the error that meets it.

/** The one command for each thing in the way of a first task, for the error that says it. */
export const FIX = {
  android: "turn on USB debugging and plug the phone in, then `manina doctor`",
  adb: "`manina android setup`",
  unauthorized: 'tap Allow on the phone\'s "Allow USB debugging?", then `manina doctor`',
  iphone: "`manina iphone pair` (over this computer's own Bluetooth: no other device needed)",
  linuxIphone: "an iPhone pairs with a Mac or Windows PC: run `manina remote setup` there, then `manina remote connect URL TOKEN` here",
} as const

/** The end of `manina help` in a terminal: where to start, what to try with no phone, and what is in the way. */
export function startHere(platform: string = process.platform): string {
  const phone = platform === "linux" ? "plug in an Android phone with USB debugging on" : "plug in an Android phone with USB debugging on, or `manina iphone pair`"
  const none = platform === "darwin" ? "No phone at hand? Boot an iOS Simulator in Xcode: it is used by itself." : "No phone at hand? Try the Phone-Use LLM on a screenshot: https://manina.ai/llm/screenshot-to-coordinates"
  return `\nStart here: ${phone}; then \`manina login\` and \`manina run "Open Settings"\`.\n${none}\n\`manina doctor\` says what is in the way.\n`
}
