import { readFileSync } from "node:fs"
import { join } from "node:path"
import { printable } from "@manina/client"
import { codingAgent, configDir, writePrivate } from "@manina/core"
import { downloading, type Progress } from "./progress.ts"
import { colorAllowed, dim, tone } from "./theme.ts"

export { printable }

/** Whether a stream takes colors: a terminal, when nobody asked for none (NO_COLOR, FORCE_COLOR=0, TERM=dumb). */
export const colors = (stream: { isTTY?: boolean }): boolean => Boolean(stream.isTTY) && colorAllowed()

/** `text` in a signal's color (theme.ts) when `on`, else as it is. Plain output keeps to the 16 basic colors. */
export const paint = (color: "good" | "turn" | "bad", text: string, on: boolean): string => (on ? `\x1b[${tone[color].ansi}m${text}\x1b[39m` : text)

let hint: (() => Record<string, unknown>) | undefined

/** What goes beside `status` and `data` in --json output when there is something to say: `update`, `login` (update.ts). */
export function hintWith(give: (() => Record<string, unknown>) | undefined): void {
  hint = give
}

/** Those fields for a JSON answer. */
function hinted(): Record<string, unknown> {
  try {
    return hint?.() ?? {}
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

/** The model could not be used for this (signed out, out of credit, none connected or reachable). */
export const MODEL_UNUSABLE = /^(model_|signed_out|out_of_credit|plan_limit|account_)/

/** For how long `screen --text` leads with the account after the model could not be used: 30 minutes. */
const UNUSABLE_MS = 30 * 60_000

const unusableFile = () => join(configDir(), "model-unusable.json")

/**
 * Noted in the config dir when a command's failure says the model could not be used: each command is a process of
 * its own, and the `screen --text` after it is to lead with the account, not with taps through the model.
 */
export function noteUnusable(code: string | undefined): void {
  if (!code || !MODEL_UNUSABLE.test(code)) return
  try {
    writePrivate(unusableFile(), JSON.stringify({ code, at: Date.now() }))
  } catch {}
}

/** The line `screen --text` leads with when the model could not be used in the last 30 minutes; else undefined. */
export function unusableLine(now = Date.now()): string | undefined {
  try {
    const { code, at } = JSON.parse(readFileSync(unusableFile(), "utf8"))
    const minutes = Math.round((now - at) / 60_000)
    if (typeof code !== "string" || !(now - at < UNUSABLE_MS)) return undefined
    return `Manina's model could not be used ${minutes ? `${minutes} min ago` : "just now"} (${code}): \`manina auth\` shows the account (\`manina login\` signs in; out of credit, it says how to top up). Then manina find "LABEL" --tap and manina run "GOAL" work again. Wait for the model before acting on this screen.`
  } catch {
    return undefined
  }
}

/** How a command answers: text for a person, or JSON with --json. */
export class Output {
  /**
   * Whether `run` and `find --tap` end their answer with the screen's text and say what to do next through the
   * model. The MCP server says both itself, in its tools' words, and reads the screen once after all of find_tap's taps.
   * Not for a person at a terminal either (`outputFor`): they have the phone, and the advice is an agent's.
   */
  aside = true
  /** Typed by a person at a terminal (`outputFor`): what they read is laid out for them and to the terminal's width. */
  person = false
  /** MCP reads the screen itself after the last tap of find_tap. */
  waitAfterTap = false
  /** MCP's find_tap asks whether a tap at the bottom edge changed the screen. */
  askEdge = false

  /** Whether a status line is on the terminal now. */
  private drawn = false

  constructor(readonly json: boolean) {}

  /** Whether a line can be drawn over itself: text, on a terminal that moves its cursor. */
  private get live(): boolean {
    return !this.json && Boolean(process.stderr.isTTY) && process.env.TERM !== "dumb"
  }

  private draw(line: string): void {
    process.stderr.write(`\r\x1b[2K${line}`)
    this.drawn = true
  }

  /** Take the status line away: what comes next starts at the edge. */
  clear(): void {
    if (this.drawn) process.stderr.write("\r\x1b[2K")
    this.drawn = false
  }

  /** What is going on now. In a terminal the next line takes its place; elsewhere it is a line as `say` writes it. */
  status(text: string): void {
    if (!this.live) return this.say(text)
    const line = printable(text)
    const columns = process.stderr.columns || 80
    // A letter can take two columns: a line that may wrap could not be drawn over.
    if (Bun.stringWidth(line) >= columns) return this.say(text)
    this.draw(colors(process.stderr) ? dim(line) : line)
  }

  /** A download named `label`: one line with a bar in a terminal; elsewhere the label, once. */
  progress(label: string): Progress {
    this.status(`${label}…`)
    if (!this.live) return { at: () => {} }
    return downloading(label, (line) => this.draw(line), () => process.stderr.columns)
  }

  /** The command's result: `data` as JSON with --json, else the text, which `tint` colors where the terminal takes colors. */
  print(data: unknown, text: string, tint?: (text: string) => string): void {
    this.clear()
    if (this.json) console.log(JSON.stringify({ status: "ok", data, ...hinted() }))
    else if (text) console.log(tint && colors(process.stdout) ? tint(printable(text)) : printable(text))
  }

  /** A line for the person while the command works; nothing with --json. */
  say(text: string): void {
    this.clear()
    if (!this.json) console.error(printable(text))
  }

  /** What the person has to see to go on (a page to open, a code to type): on stderr, with --json too. */
  need(text: string): void {
    this.clear()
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
    this.clear()
    const message = error instanceof Error ? error.message : String(error)
    // The server's failure code (no_phone, busy, signed_out...) when it gave one, so a script need not read the words.
    const code = typeof (error as { code?: unknown })?.code === "string" ? (error as { code: string }).code : undefined
    const next = nextAfter(code)
    noteUnusable(code)
    if (this.json) console.log(JSON.stringify({ status: "error", error: message, ...(code ? { code } : {}), ...(next ? { next } : {}), data, ...hinted() }))
    // Only the name is red: the message is what to read, and often says what to do next.
    else console.error(paint("bad", "manina:", colors(process.stderr)) + " " + printable(message))
    return 1
  }
}

/** The output of a command typed here: for a person at a terminal, without what only an agent acts on. */
export function outputFor(json: boolean): Output {
  const out = new Output(json)
  if (!json && process.stdout.isTTY && process.stderr.isTTY && codingAgent() === "none") {
    out.person = true
    out.aside = false
  }
  return out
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
