import { printable } from "@manina/client"

export { printable }

/** How a command answers: text for a person, or JSON with --json. */
export class Output {
  constructor(readonly json: boolean) {}

  /** The command's result: `data` as JSON with --json, else the text. */
  print(data: unknown, text: string): void {
    if (this.json) console.log(JSON.stringify({ status: "ok", data }))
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

  fail(error: unknown, data?: unknown): number {
    const message = error instanceof Error ? error.message : String(error)
    if (this.json) console.log(JSON.stringify({ status: "error", error: message, data }))
    else console.error("manina: " + printable(message))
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
