import { randomBytes } from "node:crypto"
import { existsSync, statSync } from "node:fs"
import { networkInterfaces } from "node:os"
import { basename, resolve } from "node:path"
import type { Connection } from "@manina/client"
import type { Acted, Screen } from "@manina/contracts"
import { ADB_NOT_FOUND, codingAgent, coded, stat } from "@manina/core"
import { parse, UsageError } from "./args.ts"
import type { Output } from "./output.ts"
import { pushPage } from "./push-page.ts"

export const PUSH_USAGE = "manina push FILE [--phone P]   a file from this computer onto the phone (Android: Download; iPhone: Files → Downloads)"

/** How long the iPhone gets to fetch the file once Safari is asked for it: 2 minutes, and more for a big file. */
const fetchSeconds = (bytes: number) => 120 + Math.ceil(bytes / 1_000_000)

/**
 * This computer's address on the local network, as the phone on the same Wi-Fi reaches it: a private IPv4 address
 * of a network interface, a home network's (192.168.) before others. Undefined when it has none.
 */
export function lanAddress(interfaces = networkInterfaces()): string | undefined {
  const all = Object.values(interfaces)
    .flat()
    .filter((i): i is NonNullable<typeof i> => !!i && i.family === "IPv4" && !i.internal)
    .map((i) => i.address)
  const rank = (a: string) => (a.startsWith("192.168.") ? 0 : a.startsWith("10.") ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(a) ? 2 : 3)
  return all.filter((a) => rank(a) < 3).sort((a, b) => rank(a) - rank(b))[0]
}

/**
 * `manina push FILE`: the file onto the phone. Android: adb pushes it into Download. iPhone: this computer serves it
 * once on the local network, at an address no one can guess: Safari opens a small Manina page that names the file,
 * its "Download" button and then Safari's own "Download" prompt are tapped, and Safari saves it (Files → Downloads);
 * it is done when the phone has fetched all of it.
 */
export async function push(api: Connection, out: Output, args: string[]): Promise<void> {
  const a = parse(args, { phone: "value" }, PUSH_USAGE)
  if (a.rest.length !== 1 || a.value("phone") === "") throw new UsageError(PUSH_USAGE)
  const file = resolve(a.rest[0]!)
  if (!existsSync(file) || !statSync(file).isFile()) throw new UsageError(`no file at ${file}\n${PUSH_USAGE}`)
  // Which phone: the one asked for, or the one commands go to now (a picture of its screen says which).
  const query = a.value("phone") ? "?" + new URLSearchParams({ phone: a.value("phone")! }) : ""
  const phone = (await api.get<Screen>("/phones/screen" + query)).phone
  const name = basename(file)
  if (phone.startsWith("android")) {
    const serial = phone.includes(":") ? phone.slice(phone.indexOf(":") + 1) : undefined
    const target = `/sdcard/Download/${name}`
    await adb([...(serial ? ["-s", serial] : []), "push", file, target])
    // The phone's gallery and file apps see it without a restart.
    await adb([...(serial ? ["-s", serial] : []), "shell", "am", "broadcast", "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE", "-d", `file://${target}`]).catch(() => {})
    stat("phone_used", { via: "phone", agent: codingAgent(), acted: true })
    out.print({ phone, file: name, on: target }, `ok  ${phone}  ${name} is in Download (${target})`)
    return
  }
  if (!phone.startsWith("iphone")) throw coded(new Error(`push takes an Android phone or an iPhone, not ${phone}: on a Simulator, drag the file onto its window`), "other", "cli")
  await toIphone(api, out, phone, file, name)
}

async function adb(args: string[]): Promise<void> {
  let child
  try {
    child = Bun.spawn(["adb", ...args], { stdout: "pipe", stderr: "pipe", windowsHide: true })
  } catch {
    throw coded(new Error(ADB_NOT_FOUND), "adb_not_found", "android.adb")
  }
  const [said, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  if (code !== 0) throw coded(new Error(`adb ${args.filter((x) => x !== "-s").slice(-3).join(" ")}: ${(said + err).trim()}`), "adb_failed", "android.adb")
}

async function toIphone(api: Connection, out: Output, phone: string, file: string, name: string): Promise<void> {
  const host = lanAddress()
  if (!host) throw coded(new Error("this computer has no address on a local network: put it and the iPhone on the same Wi-Fi, then push again"), "other", "iphone.open")
  const size = statSync(file).size
  const page = `/${randomBytes(12).toString("hex")}/`
  const path = page + encodeURIComponent(name)
  const html = pushPage(name, size)
  let fetched!: () => void
  const done = new Promise<void>((ok) => (fetched = ok))
  let asked = false
  const server = Bun.serve({
    hostname: host,
    port: 0,
    fetch(request) {
      const route = new URL(request.url).pathname
      if (route === page) return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } })
      if (route !== path) return new Response("not found", { status: 404 })
      asked = true
      // Counted out as it is sent: done when the last byte has gone, not when the request came.
      let sent = 0
      const body = Bun.file(file).stream().pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            controller.enqueue(chunk)
            sent += chunk.byteLength
            if (sent >= size) fetched()
          },
          flush() {
            if (sent >= size) fetched()
          },
        }),
      )
      if (size === 0) fetched()
      return new Response(body, {
        headers: {
          "content-type": "application/octet-stream",
          "content-length": String(size),
          // Downloaded, not shown: Safari would open a picture or a PDF in the tab instead.
          "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
        },
      })
    },
  })
  const url = `http://${host}:${server.port}${page}`
  try {
    const act = (line: string) => api.post("/iphone/input", { line, phone })
    // Safari, from the Home Screen's search; its address bar with Command-L.
    await api.post<Acted>("/phones/act", { op: "home", phone })
    await act("key cmd+space")
    await Bun.sleep(1200)
    await api.post<Acted>("/phones/act", { op: "type", text: "Safari", phone })
    await Bun.sleep(800)
    await act("key return")
    await Bun.sleep(2500)
    await act("key cmd+l")
    await Bun.sleep(800)
    await api.post<Acted>("/phones/act", { op: "type", text: url, phone })
    await act("key return")
    const end = Date.now() + fetchSeconds(size) * 1000
    // "Download" is tapped twice: the page's button, then Safari's prompt (Safari may open the file before it asks,
    // so a fetch that has started does not end the taps). A tap that finds no "Download" yet is tried again.
    let taps = 0
    while (Date.now() < end) {
      const finished = await Promise.race([done.then(() => true), Bun.sleep(1500).then(() => false)])
      if (finished) break
      if (taps < 2) await api.post<Acted>("/phones/act", { op: "tap", text: "Download", phone }).then(() => taps++, () => {})
    }
    const finished = await Promise.race([done.then(() => true), Bun.sleep(0).then(() => false)])
    if (!finished) {
      throw coded(
        new Error(
          asked
            ? `the iPhone started to fetch ${name} but did not finish in ${fetchSeconds(size)} s: look with \`manina screen\` and push again`
            : `the iPhone did not fetch ${name} from ${url}: check that it is on the same Wi-Fi as this computer${process.platform === "win32" ? " and that Windows' firewall lets manina take connections on private networks" : ""}, and look with \`manina screen\``,
        ),
        "other",
        "iphone.open",
      )
    }
  } finally {
    // The address works once: the server ends as soon as the file is on the phone (or it was given up on).
    await Bun.sleep(500)
    server.stop(true)
  }
  stat("phone_used", { via: "phone", agent: codingAgent(), acted: true })
  out.print({ phone, file: name, on: "Files > Downloads" }, `ok  ${phone}  ${name} is on the iPhone in Files → Downloads (Safari downloaded it)`)
}
