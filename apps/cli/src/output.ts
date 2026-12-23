import { printable } from "@manina/client"
import { colorAllowed, tone } from "./theme.ts"

export { printable }

/** Whether a stream takes colors: a terminal, when nobody asked for none (NO_COLOR, FORCE_COLOR=0, TERM=dumb). */
export const colors = (stream: { isTTY?: boolean }): boolean => Boolean(stream.isTTY) && colorAllowed()

/** `text` in a signal's color (theme.ts) when `on`, else as it is. Plain output keeps to the 16 basic colors. */
export const paint = (color: "good" | "turn" | "bad", text: string, on: boolean): string => (on ? `\x1b[${tone[color].ansi}m${text}\x1b[39m` : text)

let hint: (() => unknown) | undefined

/**
 * What goes beside `status` and `data` as `update` in --json output when there is something to say: a newer
 * release (update.ts). Asked for by each answer, so what it gives is spent only when written.
 */
export function hintWith(give: (() => unknown) | undefined): void {
  hint = give
}

/** `update` for a JSON answer, when there is one. */
function hinted(): { update?: unknown } {
  try {
    const update = hint?.()
    return update === undefined ? {} : { update }
  } catch {
    return {}
  }
}

/** The codes of a phone that is there but cannot be used yet: waited out by `wait --ready`. */
export const NOT_READY = ["not_paired", "bluetooth_not_connected", "bluetooth_off", "bluetooth_permission", "not_mirroring"]

/**
 * The one command to run next after a failure with `code`, when there is one: for a phone not ready yet, the wait
 * for it, so that an agent runs that instead of writing a loop of retries. Not paired: the pairing first.
 */
export function nextAfter(code: string | undefined): string | undefined {
  if (code === "not_paired") return "manina iphone pair (in a terminal, with the person at the iPhone), then manina wait --ready"
  return code && NOT_READY.includes(code) ? "manina wait --ready" : undefined
}

/** How a command answers: text for a person, or JSON with --json. */
export class Output {
  /**
   * Whether `run` and `find --tap` end their answer with the screen's text and say what to do next through the
   * model. The MCP server says both itself, in its tools' words, and reads the screen once after all of find_tap's taps.
   */
  aside = true
  /** MCP reads the screen itself after the last tap of find_tap. */
  waitAfterTap = false
  /** MCP's find_tap asks whether a tap at the bottom edge changed the screen. */
  askEdge = false

  constructor(readonly json: boolean) {}

  /** The command's result: `data` as JSON with --json, else the text. */
  print(data: unknown, text: string): void {
    if (this.json) console.log(JSON.stringify({ status: "ok", data, ...hinted() }))
    else if (text) console.log(printable(text))
  }

  /** A line for the person while the command works; nothing with --json. */
  say(text: string): void {
    if (!this.json) console.error(printable(text))
  }

  /** What the person has to see to go on (a page to open, a code to type): on stderr, with --json too. */
  need(text: string): void {
    console.error(text)
  }

  /**
   * The result of a command that did not get what was asked, which ends with 1: the text as `print` gives it, and
   * with --json a failure that carries `data`, so that `status` agrees with the exit code.
   */
  printFailed(data: unknown, text: string): number {
    if (this.json) return this.fail(new Error(text), data)
    this.print(data, text)
    return 1
  }

  fail(error: unknown, data?: unknown): number {
    const message = error instanceof Error ? error.message : String(error)
    // The server's failure code (no_phone, busy, signed_out...) when it gave one, so a script need not read the words.
    const code = typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : undefined
    const next = nextAfter(code)
    if (this.json) console.log(JSON.stringify({ status: "error", error: message, ...(code ? { code } : {}), ...(next ? { next } : {}), data, ...hinted() }))
    // Only the name is red: the message is what to read, and often says what to do next.
    else console.error(paint("bad", "manina:", colors(process.stderr)) + " " + printable(message))
    return 1
  }
}

/** The program that opens an address or a file with what the person uses for it: a browser, for a page. */
export function launcher(target: string): string[] {
  return process.platform === "darwin" ? ["open", target] : process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler", target] : ["xdg-open", target]
}

export function openBrowser(url: string): void {
  try {
    Bun.spawn(launcher(url), { stdio: ["ignore", "ignore", "ignore"] }).unref()
  } catch {}
}

let typed: AsyncIterator<string> | undefined
let waiting: Promise<string | undefined> | undefined

/**
 * One line typed by the person, without the line end; nothing at the end of input. There is one reader of the
 * terminal for the whole program: a read that nobody waited for to its end is the next caller's.
 */
export function readLine(): Promise<string | undefined> {
  typed ??= console[Symbol.asyncIterator]()
  return (waiting ??= typed.next().then((read) => (read.done ? undefined : read.value)).finally(() => (waiting = undefined)))
}
