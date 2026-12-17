// `manina web`: the page in a browser. The server sends the page; what is done here is handing a browser the
// address, which carries the server's token, without saying the token where others on this computer could read it.

import { writePrivate } from "@manina/core"
import { statsHeaders, webAddress, webDoor, type ServerInfo } from "@manina/server"
import { launcher } from "./output.ts"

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
  if (!/^http:\/\/127\.0\.0\.1:\d+\/web\/(?:\?skydive)?#token=[0-9a-f]+$/.test(url)) throw new Error("not the address of the page")
  return `<!doctype html>\n<meta charset="utf-8">\n<meta name="referrer" content="no-referrer">\n<meta http-equiv="refresh" content="0; url=${url}">\n<title>Manina</title>\n<p><a href="${url}">Open Manina</a></p>\n`
}

/**
 * Open the page in the person's browser, and say how that went: "yes" when the program that opens a browser said
 * it did, "no" when it could not be started, said it failed, or the file for it could not be written, and
 * "unknown" when it was started and has not said either yet (some stay until the browser they started is closed).
 *
 * The address is not given to that program: a program's arguments can be read by the other accounts of a
 * computer, and this address lets whoever has it use the phone. The browser is sent to a file that only this
 * account can read (`file`, beside server.json, which holds the same token, written by `writePrivate`), and the
 * file sends it on. (On Windows the file is as private as the config dir it is in, like server.json.)
 */
export async function openPage(info: Pick<ServerInfo, "port" | "token">, file?: string, launch: (file: string) => string[] = launcher, patience = 3000): Promise<"yes" | "no" | "unknown"> {
  try {
    file ??= webDoor()
    writePrivate(file, doorway(webAddress(info)))
  } catch {
    return "no"
  }
  return launchPage(file, launch, patience)
}

/** Give the private file as the fallback, so even --no-open never prints the server credential. */
export async function openSkydivePage(info: Pick<ServerInfo, "port" | "token">, skipLaunch: boolean, file = webDoor()) {
  writePrivate(file, doorway(webAddress(info).replace("#", "?skydive#")))
  const opened = skipLaunch ? "no" : await launchPage(file, launcher, 3000)
  return { file, opened }
}

async function launchPage(file: string, launch: (file: string) => string[], patience: number): Promise<"yes" | "no" | "unknown"> {
  try {
    const started = Bun.spawn(launch(file), { stdio: ["ignore", "ignore", "ignore"] })
    const code = await Promise.race([started.exited, Bun.sleep(patience).then(() => undefined)])
    started.unref()
    return code === undefined ? "unknown" : code === 0 ? "yes" : "no"
  } catch {
    return "no"
  }
}
