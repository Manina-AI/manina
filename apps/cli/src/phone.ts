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

export const PHONE_COMMANDS = ["screen", "tap", "press", "drag", "swipe", "back", "home", "type", "wait"] as const

const USAGE: Record<(typeof PHONE_COMMANDS)[number], string> = {
  screen: "manina screen [FILE] [--text] [--phone P]",
  tap: 'manina tap X Y | --text "LABEL" [--phone P]',
  press: "manina press X Y [--for MS] [--phone P]",
  drag: "manina drag X Y TO_X TO_Y [--hold MS] [--phone P]",
  swipe: "manina swipe up|down|left|right [--phone P]",
  back: "manina back [--phone P]",
  home: "manina home [--phone P]",
  type: 'manina type "TEXT" [--phone P]',
  wait: 'manina wait "TEXT" [--gone] [--timeout SECONDS] [--phone P]',
}

type Seen = NonNullable<Screen["text"]>[number]

/** Text as it is compared: case, width and spaces do not count (OCR is loose about all three). */
const loose = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, "")

/**
 * The pieces of text read off the screen that are `label`: those that are it exactly when there are any, else
 * those that have it in them (OCR often runs a label together with what is beside it).
 */
export function lookUp(seen: readonly Seen[], label: string): Seen[] {
  const wanted = loose(label)
  if (!wanted) return []
  const exact = seen.filter((piece) => loose(piece.text) === wanted)
  return exact.length ? exact : seen.filter((piece) => loose(piece.text).includes(wanted))
}

const quoted = (text: string) => JSON.stringify(text)
const places = (hits: readonly Seen[]) => hits.map((hit) => `${hit.x} ${hit.y}`).join(", ")

/** The screen now with its text, which also tells the server the size of the picture taps are given on. */
async function read(api: Connection, chosen?: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ text: "1" })
  if (chosen) query.set("phone", chosen)
  const screen = await api.get<Screen>("/phones/screen?" + query, signal)
  if (!Array.isArray(screen.text)) throw new Error("the server did not return screen text: check OCR with `manina doctor`")
  return { ...screen, text: screen.text }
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
  if (command === "wait") return wait(api, out, args)
  if (command === "tap" && args.some((arg) => arg === "--text" || arg.startsWith("--text="))) return tapText(api, out, args)
  const a = parse(args, command === "press" ? { phone: "value", for: "value" } : command === "drag" ? { phone: "value", hold: "value" } : { phone: "value" }, usage)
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
  } else if (command === "drag") {
    if (a.rest.length !== 4) throw new UsageError(usage)
    const [x, y, toX, toY] = a.rest.map((word) => place(word, usage)) as [number, number, number, number]
    const held = (a as ReturnType<typeof parse<{ phone: "value"; hold: "value" }>>).value("hold")
    body = { op: "drag", x, y, toX, toY, hold: held === undefined ? undefined : place(held, usage), phone: chosen }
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

/** Maximum attempts and delay between reads for a label that is still moving. */
export const STILL = { looks: 4, gap: 250 }

/** A tap on the one piece of text that is LABEL, read off the screen now. */
async function tapText(api: Connection, out: Output, args: string[]): Promise<void> {
  const usage = USAGE.tap
  const a = parse(args, { text: "value", phone: "value" }, usage)
  const label = a.value("text")
  if (!label?.trim() || a.rest.length || a.value("phone") === "") throw new UsageError(usage)
  // The screen may still be moving (a page sliding in, a list loading): the label is tapped once two looks in a
  // row find it in the same place.
  let screen = await read(api, a.value("phone"))
  const chosen = screen.phone
  const wanted = label.trim().normalize("NFC")
  const matching = (s: typeof screen) => s.text.filter((piece) => piece.text.trim().normalize("NFC") === wanted)
  let hits = matching(screen)
  for (let look = 1; look < STILL.looks && hits.length === 1; look++) {
    await Bun.sleep(STILL.gap)
    const again = await read(api, chosen)
    if (again.phone !== chosen || again.width !== screen.width || again.height !== screen.height) {
      throw new Error("the phone or screen size changed: look at the screen again")
    }
    const now = matching(again)
    const [before, after] = [hits[0]!, now[0]]
    ;[screen, hits] = [again, now]
    if (now.length === 1 && after!.x === before.x && after!.y === before.y) break
    if (look === STILL.looks - 1 && now.length === 1) throw new Error(`${quoted(label)} is still moving on the screen: look again once it settles`)
  }
  if (hits.length === 0) {
    throw new Error(`${quoted(label)} is not on the screen as text: look with \`manina screen FILE --text\` and tap the place you see (\`manina tap X Y\`); it may be an icon without a label, or further down (\`manina swipe up\`)`)
  }
  if (hits.length > 1) {
    throw new Error(`${quoted(label)} is on the screen ${hits.length} times (at ${places(hits)}): look at the picture and tap the one you mean with \`manina tap X Y\``)
  }
  const [hit] = hits as [Seen]
  const done = await api.post<Acted>("/phones/act", { op: "tap", x: hit.x, y: hit.y, phone: chosen })
  stat("phone_used", { via: "phone", agent: codingAgent(), acted: true })
  out.print({ ...done, text: hit.text, x: hit.x, y: hit.y }, `ok  ${done.phone}  tapped ${quoted(hit.text)} at ${hit.x} ${hit.y}`)
}

/** How long `wait` gives the screen by default, and at most. */
export const WAIT = { seconds: 10, most: 120 }

/** Until TEXT is on the screen (or, with --gone, no longer is), looking about once a second. */
async function wait(api: Connection, out: Output, args: string[]): Promise<void> {
  const usage = USAGE.wait
  const a = parse(args, { gone: true, timeout: "value", phone: "value" }, usage)
  const label = a.rest.join(" ")
  const given = a.value("timeout")
  const seconds = given === undefined ? WAIT.seconds : Number(given)
  if (!label.trim() || a.value("phone") === "" || !(seconds > 0 && seconds <= WAIT.most)) throw new UsageError(usage)
  const gone = a.flag("gone")
  const started = performance.now()
  const deadline = started + seconds * 1000
  const signal = AbortSignal.timeout(Math.ceil(seconds * 1000))
  const timeout = () => new Error(`after ${seconds} s the screen did not confirm that ${quoted(label)} ${gone ? "disappeared" : "appeared"}: look with \`manina screen FILE --text\` or wait longer with --timeout`)
  let chosen = a.value("phone")
  for (;;) {
    if (performance.now() >= deadline) throw timeout()
    let screen: Awaited<ReturnType<typeof read>>
    try {
      screen = await read(api, chosen, signal)
    } catch (error) {
      if (signal.aborted) throw timeout()
      throw error
    }
    if (performance.now() >= deadline) throw timeout()
    chosen = screen.phone
    const hits = lookUp(screen.text, label)
    const waited = Math.round((performance.now() - started) / 100) / 10
    if (gone ? hits.length === 0 : hits.length > 0) {
      stat("phone_used", { via: "phone", agent: codingAgent(), acted: false })
      const hit = hits[0]
      out.print(
        { phone: screen.phone, seconds: waited, ...(hit ? { text: hit.text, x: hit.x, y: hit.y } : {}) },
        hit ? `${quoted(hit.text)} at ${hit.x} ${hit.y} after ${waited} s` : `${quoted(label)} is gone after ${waited} s`,
      )
      return
    }
    await Bun.sleep(Math.max(0, Math.min(700, Math.ceil(deadline - performance.now()))))
  }
}
