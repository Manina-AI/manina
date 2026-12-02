/** How a command answers: text for a person, or JSON with --json. */
export class Output {
  constructor(readonly json: boolean) {}

  /** The command's result: `data` as JSON with --json, else the text. */
  print(data: unknown, text: string): void {
    if (this.json) console.log(JSON.stringify({ status: "ok", data }))
    else if (text) console.log(text)
  }

  /** A line for the person while the command works; nothing with --json. */
  say(text: string): void {
    if (!this.json) console.error(text)
  }

  /** What the person has to see to go on (a page to open, a code to type): on stderr, with --json too. */
  need(text: string): void {
    console.error(text)
  }

  fail(error: unknown): number {
    const message = error instanceof Error ? error.message : String(error)
    if (this.json) console.log(JSON.stringify({ status: "error", error: message }))
    else console.error("manina: " + message)
    return 1
  }
}

export function openBrowser(url: string): void {
  const command = process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler", url] : ["xdg-open", url]
  try {
    Bun.spawn(command, { stdio: ["ignore", "ignore", "ignore"] }).unref()
  } catch {}
}

/** One line typed by the person, without the line end; nothing at the end of input. */
export async function readLine(): Promise<string | undefined> {
  for await (const line of console) return line
}
