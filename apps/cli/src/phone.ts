import type { Connection } from "@manina/client"
import type { Acted, ActRequest, DeviceList, Found, Screen } from "@manina/contracts"
import { coded, writePrivate } from "@manina/core"
import { phoneSummary, ServerError } from "@manina/client"
import { parse, UsageError } from "./args.ts"
import { backoffMs } from "./backoff.ts"
import { modelPhone, phoneUsed, screenFile, screenNow, screenParagraph } from "./tasks.ts"
import { MODEL_UNUSABLE, noteUnusable, NOT_READY, unusableLine, type Output } from "./output.ts"

// The phone for whoever looks at its screen and decides themselves: a picture, and one thing done at a time.
// No model is asked anything by these commands, but `tap --text`: Manina-4B-Lite finds the label (find --tap).

export const PHONE_COMMANDS = ["screen", "tap", "press", "drag", "swipe", "back", "home", "type", "paste", "wait"] as const

const USAGE: Record<(typeof PHONE_COMMANDS)[number], string> = {
  screen: "manina screen [FILE] [--text [--places]] [--phone P]",
  tap: 'manina tap X Y | --text "LABEL" [--phone P]',
  press: "manina press X Y [--for MS] [--phone P]",
  drag: "manina drag X Y TO_X TO_Y [--hold MS] [--slider | --scroll] [--phone P]",
  swipe: "manina swipe up|down|left|right [--phone P]",
  back: "manina back [--phone P]",
  home: "manina home [--phone P]",
  type: 'manina type "TEXT" [--hid] [--phone P]',
  paste: 'manina paste "TEXT" [--phone P]',
  wait: 'manina wait "TEXT" [--gone] [--timeout SECONDS] [--phone P]\nmanina wait --ready [--timeout SECONDS] [--phone P]   until the phone is paired, linked and mirroring (60 s unless --timeout, at most 600)',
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
    const a = parse(args, { text: true, places: true, phone: "value" }, usage)
    if (a.value("phone") === "" || a.rest.length > 1) throw new UsageError(usage)
    const query = new URLSearchParams()
    if (a.value("phone")) query.set("phone", a.value("phone")!)
    if (a.flag("text") || a.flag("places")) query.set("text", "1")
    const { picture, ...screen } = await api.get<Screen>("/phones/screen" + (query.size ? "?" + query : ""))
    // A picture of someone's phone: theirs to read only.
    const file = a.rest[0] ?? screenFile()
    writePrivate(file, Buffer.from(picture, "base64"))
    const lines = [`${file}  ${screen.width} x ${screen.height}  ${screen.phone}${screen.name ? ` · ${screen.name}` : ""}`]
    const pieces = screen.text ?? []
    // x y printed beside each piece read as places to tap, and a place read off a picture is often a little off:
    // the text comes first with how to act on it through the model, and the places only with --places (--json keeps
    // them either way). After the model could not be used, the account comes first: taps through it would fail too.
    // A picture alone says it too: read off it, the next tap would be at a place.
    const next = out.aside ? (unusableLine() ?? TAP_HINT) : undefined
    if (next) lines.push(next)
    if (next && pieces.length) lines.push(a.flag("places") ? "The text on the screen (x y for reading, not for tapping):" : "The text on the screen, top to bottom:")
    if (a.flag("places")) for (const seen of pieces) lines.push(`${String(seen.x).padStart(5)} ${String(seen.y).padStart(5)}  ${seen.text}`)
    else for (const seen of pieces) lines.push(`  ${seen.text}`)
    phoneUsed(false, screen.phone)
    if (screen.warning) lines.unshift(`warning: ${screen.warning}`)
    out.print({ file, ...screen, ...(next && { next }) }, lines.join("\n"))
    return
  }
  if (command === "wait") return wait(api, out, args)
  if (command === "tap" && args.some((arg) => arg === "--text" || arg.startsWith("--text="))) return tapText(api, out, args)
  const a = parse(args, command === "press" ? { phone: "value", for: "value" } : command === "drag" ? { phone: "value", hold: "value", slider: true, scroll: true } : command === "type" ? { phone: "value", hid: true } : { phone: "value" }, usage)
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
    const d = a as ReturnType<typeof parse<{ phone: "value"; hold: "value"; slider: true; scroll: true }>>
    if (d.flag("slider") && d.flag("scroll")) throw new UsageError(usage)
    const held = d.value("hold")
    body = {
      op: "drag",
      x,
      y,
      toX,
      toY,
      hold: held === undefined ? undefined : place(held, usage),
      ...(d.flag("slider") ? { slider: true } : {}),
      ...(d.flag("scroll") ? { scroll: true } : {}),
      phone: chosen,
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
    const hid = command === "type" && (a as ReturnType<typeof parse<{ phone: "value"; hid: true }>>).flag("hid")
    body = command === "paste" ? { op: "paste", text: a.rest.join(" "), phone: chosen } : { op: "type", text: a.rest.join(" "), ...(hid ? { hid: true } : {}), phone: chosen }
  }
  const done = await api.post<Acted>("/phones/act", body)
  phoneUsed(true, done.phone)
  // Typed but not read back as the text in the field: not said as ok.
  // After typing, the screen's text comes with the answer: what landed in the field, without another look.
  const after = (command === "type" || command === "paste") && out.aside ? (await Bun.sleep(500), await screenNow(api, chosen)) : undefined
  // An action at a place or a swipe says what would have gone through the model: agents otherwise keep acting by hand.
  const next = out.aside && DIRECT.includes(command) ? DIRECT_HINT : undefined
  out.print({ ...done, ...after, ...(next && { next }) }, (done.note ? `not confirmed  ${done.phone}  ${done.note}` : `ok  ${done.phone}`) + screenParagraph(after))
  if (next) out.say(next)
}

/** The commands that act at a place on the picture, or move the content, without the model. */
const DIRECT: readonly string[] = ["tap", "press", "drag", "swipe"]

/** Said after `screen --text`: the places are for reading, taps go through the model. */
export const TAP_HINT = 'To act on this screen: manina find "LABEL" --tap for one control (Manina-4B-Lite aims at the screen as it is now), or manina run "GOAL" with the rest of the goal (it opens apps, goes through pages, scrolls, taps, types and moves sliders).'

/** Said after `tap X Y`, `press`, `drag` and `swipe`: that was by hand, the rest can go through the model. */
export const DIRECT_HINT = 'That was at a place, without Manina\'s model. Next: manina run "GOAL" with the rest of the goal (it finds, scrolls, taps and sets sliders itself), or manina find "WHAT" --tap with the next control\'s words.'

/**
 * A tap on the one piece of text that is LABEL: found by Manina-4B-Lite (find --tap), which aims at the label as it
 * is on the screen now. When the model cannot be used or does not find it, the server reads the screen, waits for
 * the label to stand still, reads it once more and taps it, all while it holds the phone: one request, so no other
 * command acts in between.
 */
async function tapText(api: Connection, out: Output, args: string[]): Promise<void> {
  const usage = USAGE.tap
  const a = parse(args, { text: "value", phone: "value" }, usage)
  const label = a.value("text")
  if (!label?.trim() || a.rest.length || a.value("phone") === "") throw new UsageError(usage)
  const phone = await modelPhone(api, out, a.value("phone"))
  let unusable: ServerError | undefined
  const found = await api.post<Found>("/find", { what: label, tap: true, text: true, phone }).catch((error) => {
    // The model could not be used: the tap goes by the text read off the screen.
    if (error instanceof ServerError && MODEL_UNUSABLE.test(error.code ?? "")) {
      noteUnusable(error.code)
      unusable = error
      return undefined
    }
    throw error
  })
  phoneUsed(found?.tapped === true, phone)
  if (found?.tapped) return out.print({ ...found, text: label }, `ok  tapped ${quoted(label)} at ${found.x} ${found.y} (found by Manina-4B-Lite)`)
  const done = await api.post<Acted>("/phones/act", { op: "tap", text: label, phone }).catch((error) => {
    // Not tapped by the text either, with no credit for the model: the credit is what to fix.
    if (unusable?.code === "out_of_credit" && error instanceof ServerError && error.status < 500) {
      throw new ServerError(`${quoted(label)} was not tapped: ${unusable.message}`, unusable.status, unusable.code, unusable.stage)
    }
    throw error
  })
  phoneUsed(true, done.phone)
  out.print(done, `ok  ${done.phone}  tapped ${quoted(done.text ?? label)} at ${done.x} ${done.y}`)
}

/** How long `wait` gives the screen by default, and at most. */
export const WAIT = { seconds: 10, most: 120 }
/** How long `wait --ready` gives the phone by default, and at most: the person may have to unlock it or choose mirroring. */
export const WAIT_READY = { seconds: 60, most: 600 }


/**
 * Until the phone can be used (`POST /phones/ready`, which makes it ready as any command does: Bluetooth linked
 * again, mirroring chosen again), saying once each thing it still lacks. A server before the route: its phone list.
 */
const WAIT_READY_CAP_MS = 15_000
async function waitReady(api: Connection, out: Output, given: string | undefined, chosen: string | undefined, poll = 1000, random = Math.random): Promise<void> {
  const seconds = given === undefined ? WAIT_READY.seconds : Number(given)
  if (!(seconds > 0 && seconds <= WAIT_READY.most)) throw new UsageError(USAGE.wait)
  const started = performance.now()
  const deadline = started + seconds * 1000
  let said = ""
  for (let tries = 1; ; tries++) {
    let lacks: string
    const ready = (phone: string) => {
      const waited = Math.round((performance.now() - started) / 100) / 10
      out.print({ phone, ready: true, seconds: waited }, `${phone} is ready after ${waited} s`)
    }
    try {
      const done = await api.post<{ phone: string }>("/phones/ready", chosen ? { phone: chosen } : {}, AbortSignal.timeout(Math.max(1000, deadline - performance.now())))
      return ready(done.phone)
    } catch (error) {
      if (error instanceof ServerError && error.status === 404) {
        const summary = phoneSummary(await api.get<DeviceList>("/devices"), chosen ?? "")
        if (summary.ready) return ready(chosen ?? summary.text)
        lacks = summary.text
      } else if (error instanceof ServerError && NOT_READY.includes(error.code ?? "")) lacks = error.message
      else if (performance.now() >= deadline) lacks = said
      else throw error
    }
    if (lacks !== said) out.status(`waiting: ${(said = lacks)}`)
    // 0.5 s, 1, 2, 4... up to 15 s between asks; the last ask is made at the deadline, not skipped.
    const left = deadline - performance.now()
    if (left <= 0) throw coded(new Error(`after ${seconds} s the phone is still not ready: ${lacks}`), "timeout", "cli")
    await Bun.sleep(Math.min(left, poll > 0 ? backoffMs(tries, WAIT_READY_CAP_MS, random) : 0))
  }
}

/**
 * Until TEXT is on the screen (or, with --gone, no longer is), looking about once a second: `poll` ms between the
 * end of one look and the next. Only tests pass another.
 */
export async function wait(api: Connection, out: Output, args: string[], poll = 700): Promise<void> {
  const usage = USAGE.wait
  const a = parse(args, { gone: true, ready: true, timeout: "value", phone: "value" }, usage)
  if (a.flag("ready")) {
    if (a.rest.length || a.flag("gone") || a.value("phone") === "") throw new UsageError(usage)
    return waitReady(api, out, a.value("timeout"), a.value("phone"), poll > 0 ? 1000 : 0)
  }
  const label = a.rest.join(" ")
  const given = a.value("timeout")
  const seconds = given === undefined ? WAIT.seconds : Number(given)
  if (!label.trim() || a.value("phone") === "" || !(seconds > 0 && seconds <= WAIT.most)) throw new UsageError(usage)
  const gone = a.flag("gone")
  const started = performance.now()
  const deadline = started + seconds * 1000
  const signal = AbortSignal.timeout(Math.ceil(seconds * 1000))
  const timeout = () => coded(new Error(`after ${seconds} s the screen did not confirm that ${quoted(label)} ${gone ? "disappeared" : "appeared"}: look with \`manina screen FILE --text\` or wait longer with --timeout`), "timeout", "cli")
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
      phoneUsed(false, screen.phone)
      const hit = hits[0]
      out.print(
        { phone: screen.phone, seconds: waited, ...(hit ? { text: hit.text, x: hit.x, y: hit.y } : {}) },
        hit ? `${quoted(hit.text)} at ${hit.x} ${hit.y} after ${waited} s` : `${quoted(label)} is gone after ${waited} s`,
      )
      return
    }
    await Bun.sleep(Math.max(0, Math.min(poll, Math.ceil(deadline - performance.now()))))
  }
}
