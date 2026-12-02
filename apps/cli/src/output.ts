/**
 * Text for a person, made safe to print: no control characters that move the cursor or repaint the terminal.
 * What a model wrote, what was on the phone's screen and what a provider answered all end up in what is said.
 */
export function printable(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "")
}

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

  fail(error: unknown): number {
    const message = error instanceof Error ? error.message : String(error)
    if (this.json) console.log(JSON.stringify({ status: "error", error: message }))
    else console.error("manina: " + printable(message))
    return 1
  }
}

export function openBrowser(url: string): void {
  const command = process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler", url] : ["xdg-open", url]
  try {
    Bun.spawn(command, { stdio: ["ignore", "ignore", "ignore"] }).unref()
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
