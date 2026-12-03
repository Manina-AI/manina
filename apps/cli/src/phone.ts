import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import type { Connection } from "@manina/client"
import type { Acted, ActRequest, Screen } from "@manina/contracts"
import { codingAgent, stat } from "@manina/core"
import { parse, UsageError } from "./args.ts"
import type { Output } from "./output.ts"

// The phone for whoever looks at its screen and decides themselves: a picture, and one thing done at a time.
// No model is asked anything by these commands.

export const PHONE_COMMANDS = ["screen", "tap", "press", "swipe", "back", "home", "type"] as const

const USAGE: Record<(typeof PHONE_COMMANDS)[number], string> = {
  screen: "manina screen [FILE] [--text] [--phone P]",
  tap: "manina tap X Y [--phone P]",
  press: "manina press X Y [--for MS] [--phone P]",
  swipe: "manina swipe up|down|left|right [--phone P]",
  back: "manina back [--phone P]",
  home: "manina home [--phone P]",
  type: 'manina type "TEXT" [--phone P]',
}

/** A whole number that is a place on a picture. */
function place(word: string | undefined, usage: string): number {
  if (word === undefined || !/^\d+$/.test(word)) throw new UsageError(usage)
  return Number(word)
}

export async function phone(api: Connection, out: Output, command: (typeof PHONE_COMMANDS)[number], args: string[]): Promise<void> {
  const usage = USAGE[command]
  if (command === "screen") {
    const a = parse(args, { text: true, phone: "value" }, usage)
    if (a.value("phone") === "" || a.rest.length > 1) throw new UsageError(usage)
    const query = new URLSearchParams()
    if (a.value("phone")) query.set("phone", a.value("phone")!)
    if (a.flag("text")) query.set("text", "1")
    const { picture, ...screen } = await api.get<Screen>("/phones/screen" + (query.size ? "?" + query : ""))
    // A picture of someone's phone: theirs to read only.
    const file = a.rest[0] ?? join(tmpdir(), `manina-screen-${process.getuid?.() ?? "me"}.jpg`)
    // Replacing the entry also resets permissions on an existing file and avoids following a link.
    const scratch = mkdtempSync(join(dirname(file), ".manina-screen-"))
    try {
      const pictureFile = join(scratch, "screen.jpg")
      writeFileSync(pictureFile, Buffer.from(picture, "base64"), { mode: 0o600 })
      renameSync(pictureFile, file)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
    const lines = [`${file}  ${screen.width} x ${screen.height}  ${screen.phone}${screen.name ? ` · ${screen.name}` : ""}`]
    for (const seen of screen.text ?? []) lines.push(`${String(seen.x).padStart(5)} ${String(seen.y).padStart(5)}  ${seen.text}`)
    stat("phone_used", { via: "phone", agent: codingAgent(), acted: false })
    out.print({ file, ...screen }, lines.join("\n"))
    return
  }
  const a = parse(args, command === "press" ? { phone: "value", for: "value" } : { phone: "value" }, usage)
  const chosen = a.value("phone")
  if (chosen === "") throw new UsageError(usage)
  let body: ActRequest
  if (command === "tap" || command === "press") {
    if (a.rest.length !== 2) throw new UsageError(usage)
    const [x, y] = [place(a.rest[0], usage), place(a.rest[1], usage)]
    if (command === "tap") body = { op: "tap", x, y, phone: chosen }
    else {
      const held = (a as ReturnType<typeof parse<{ phone: "value"; for: "value" }>>).value("for")
      body = { op: "press", x, y, ms: held === undefined ? undefined : place(held, usage), phone: chosen }
    }
  } else if (command === "swipe") {
    const direction = a.rest[0]
    if (a.rest.length !== 1 || (direction !== "up" && direction !== "down" && direction !== "left" && direction !== "right")) throw new UsageError(usage)
    body = { op: "swipe", direction, phone: chosen }
  } else if (command === "back" || command === "home") {
    if (a.rest.length !== 0) throw new UsageError(usage)
    body = { op: command, phone: chosen }
  } else {
    if (a.rest.length === 0) throw new UsageError(usage)
    body = { op: "type", text: a.rest.join(" "), phone: chosen }
  }
  const done = await api.post<Acted>("/phones/act", body)
  stat("phone_used", { via: "phone", agent: codingAgent(), acted: true })
  out.print(done, `ok  ${done.phone}`)
}
