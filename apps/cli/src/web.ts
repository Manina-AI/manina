// `manina web`: the page in a browser. The server sends the page; what is done here is handing a browser the
// address, which carries the server's token, without saying the token where others on this computer could read it.

import { randomBytes } from "node:crypto"
import { closeSync, openSync, renameSync, writeFileSync } from "node:fs"
import { unlink } from "node:fs/promises"
import { statsHeaders, webAddress, webDoor, type ServerInfo } from "@manina/server"

/**
 * Whether the server that is running has the page. One started by a manina from before the page existed answers
 * like any server of its version, and would be handed out as an address that shows nothing: it is known by
 * asking for the page and being asked for the token. Any other trouble with the page is said as what it is.
 */
export async function hasPage(info: Pick<ServerInfo, "port">): Promise<boolean> {
  let page: Response
  try {
    page = await fetch(`http://127.0.0.1:${info.port}/web/`, { headers: statsHeaders(), signal: AbortSignal.timeout(30_000) })
  } catch (error) {
    throw new Error("the Manina server did not send the page: " + (error as Error).message)
  }
  if (page.ok && (page.headers.get("content-type") ?? "").startsWith("text/html")) return true
  if (page.status === 401) return false
  const said = ((await page.json().catch(() => null)) as { error?: string } | null)?.error
  throw new Error(`the Manina server could not send the page (HTTP ${page.status}${said ? ": " + said : ""})`)
}

/** A page that does one thing: send the browser that opens it on to `url`. No script, and nothing else is asked for. */
export function doorway(url: string): string {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/web\/#token=[0-9a-f]+$/.test(url)) throw new Error("not the address of the page")
  return `<!doctype html>\n<meta charset="utf-8">\n<meta name="referrer" content="no-referrer">\n<meta http-equiv="refresh" content="0; url=${url}">\n<title>Manina</title>\n<p><a href="${url}">Open Manina</a></p>\n`
}

/** The program that opens a file with what the person uses for it, here a browser for an .html file. */
function launcher(file: string): string[] {
  return process.platform === "darwin" ? ["open", file] : process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler", file] : ["xdg-open", file]
}

/**
 * Open the page in the person's browser, and say how that went: "yes" when the program that opens a browser said
 * it did, "no" when it could not be started, said it failed, or the file for it could not be written, and
 * "unknown" when it was started and has not said either yet (some stay until the browser they started is closed).
 *
 * The address is not given to that program: a program's arguments can be read by the other accounts of a
 * computer, and this address lets whoever has it use the phone. The browser is sent to a file that only this
 * account can read (`file`, beside server.json, which holds the same token), and the file sends it on. The file is
 * written under another name, private from its first byte, and then takes the place of the one before it: one
 * left readable by others never holds the new token. (On Windows the mode says nothing, and the file is as
 * private as the config dir it is in, like server.json.)
 */
export async function openPage(info: Pick<ServerInfo, "port" | "token">, file?: string, launch: (file: string) => string[] = launcher, patience = 3000): Promise<"yes" | "no" | "unknown"> {
  let created: string | undefined
  try {
    file ??= webDoor()
    const fresh = `${file}.${randomBytes(6).toString("hex")}.tmp`
    const made = openSync(fresh, "wx", 0o600)
    created = fresh
    try {
      writeFileSync(made, doorway(webAddress(info)))
    } finally {
      closeSync(made)
    }
    renameSync(fresh, file)
  } catch {
    if (created) await unlink(created).catch(() => {})
    return "no"
  }
  try {
    const started = Bun.spawn(launch(file), { stdio: ["ignore", "ignore", "ignore"] })
    const code = await Promise.race([started.exited, Bun.sleep(patience).then(() => undefined)])
    started.unref()
    return code === undefined ? "unknown" : code === 0 ? "yes" : "no"
  } catch {
    return "no"
  }
}
