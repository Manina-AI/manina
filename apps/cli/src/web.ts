// `manina web`: the page in a browser. The server sends the page; what is done here is handing a browser the
// address, which carries the server's token, without saying the token where others on this computer could read it.

import { chmodSync, writeFileSync } from "node:fs"
import { webAddress, webDoor, type ServerInfo } from "@manina/server"

/**
 * Whether the server that is running has the page. One started by a manina from before the page existed answers
 * like any server of its version, and would be handed out as an address that shows nothing.
 */
export async function servesPage(info: Pick<ServerInfo, "port">): Promise<boolean> {
  try {
    const page = await fetch(`http://127.0.0.1:${info.port}/web/`, { signal: AbortSignal.timeout(30_000) })
    return page.ok && (page.headers.get("content-type") ?? "").startsWith("text/html")
  } catch {
    return false
  }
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
 * Open the page in the person's browser, and say whether a browser was started. The address is not given to the
 * program that starts the browser: a program's arguments can be read by the other accounts of a computer, and
 * this one lets whoever has it use the phone. The browser is sent to a file that only this account can read
 * (`file`, beside server.json, which holds the same token), and the file sends it on.
 */
export async function openPage(info: Pick<ServerInfo, "port" | "token">, file = webDoor(), launch: (file: string) => string[] = launcher): Promise<boolean> {
  writeFileSync(file, doorway(webAddress(info)), { mode: 0o600 })
  // The mode above is for a file that was not there: one left by an earlier run keeps its own.
  chmodSync(file, 0o600)
  try {
    const started = Bun.spawn(launch(file), { stdio: ["ignore", "ignore", "ignore"] })
    // Some openers stay until the browser they started is closed: one that has not failed by now has opened it.
    const code = await Promise.race([started.exited, Bun.sleep(3000).then(() => 0)])
    started.unref()
    return code === 0
  } catch {
    return false
  }
}
