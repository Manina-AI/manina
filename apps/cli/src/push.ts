import { randomBytes } from "node:crypto"
import { existsSync, statSync } from "node:fs"
import { networkInterfaces } from "node:os"
import { basename, resolve } from "node:path"
import type { Connection } from "@manina/client"
import type { Acted, Screen } from "@manina/contracts"
import { adbCommand, adbSaid, addToSimulator, coded } from "@manina/core"
import { remoteEndpoint } from "@manina/server"
import { adbRun } from "./android.ts"
import { parse, UsageError } from "./args.ts"
import type { Output } from "./output.ts"
import { pushPage } from "./push-page.ts"
import { phoneUsed } from "./tasks.ts"

export const PUSH_USAGE = "manina push FILE [--phone P]   a file from this computer onto the phone (Android: Download; iPhone: Files, through its browser)"

/** A photo or a video, which apps pick from Photos (and `simctl addmedia` puts in a simulator's Photos). */
const MEDIA = /\.(jpe?g|png|heic|heif|gif|webp|tiff?|bmp|mov|mp4|m4v)$/i

/** How long the iPhone gets to fetch the file once its browser is asked for it: 2 minutes, and more for a big file. */
const fetchSeconds = (bytes: number) => 120 + Math.ceil(bytes / 1_000_000)

/**
 * This computer's address on the local network, as the phone on the same Wi-Fi reaches it: a private IPv4 address
 * of a network interface, a home network's (192.168.) before others. Undefined when it has none.
 */
export function lanAddress(interfaces = networkInterfaces()): string | undefined {
  const all = Object.entries(interfaces)
    // A virtual machine's or a VPN's network is not the Wi-Fi the phone is on (192.168.56.1, VirtualBox's, on a PC).
    .filter(([name]) => !/virtualbox|vboxnet|vmware|vmnet|vethernet|hyper-v|docker|bridge|utun|tun|tap|tailscale|zerotier|wireguard/i.test(name))
    .flatMap(([, list]) => list ?? [])
    .filter((i) => i.family === "IPv4" && !i.internal)
    .map((i) => i.address)
  return all.filter((a) => lanRank(a) < 3).sort((a, b) => lanRank(a) - lanRank(b))[0]
}

/** A home network's address (192.168.) before 10. and 172.16–31.; 3 for one that is not private. */
export function lanRank(address: string): number {
  return address.startsWith("192.168.") ? 0 : address.startsWith("10.") ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(address) ? 2 : 3
}

/**
 * The address this computer goes out from: the one a UDP socket pointed at a public address gets (nothing is sent).
 * A PC's other private addresses can belong to a virtual machine's network (192.168.56.1, VirtualBox's), which the
 * phone cannot reach. Undefined with no route out.
 */
export async function routeAddress(): Promise<string | undefined> {
  const { createSocket } = await import("node:dgram")
  return new Promise((done) => {
    const socket = createSocket("udp4")
    const end = (address?: string) => {
      try {
        socket.close()
      } catch {}
      done(address && address !== "0.0.0.0" ? address : undefined)
    }
    socket.on("error", () => end())
    socket.connect(53, "1.1.1.1", () => {
      try {
        end(socket.address().address)
      } catch {
        end()
      }
    })
  })
}

/**
 * `manina push FILE`: the file onto the phone. Android: adb pushes it into Download. iPhone: this computer serves it
 * once on the local network, at an address no one can guess: the phone's default browser opens a small Manina page that names the file,
 * its "Download" button and then the browser's own steps are tapped, and the browser saves it in Files;
 * it is done when the phone has fetched all of it.
 */
export async function push(api: Connection, out: Output, args: string[]): Promise<void> {
  const a = parse(args, { phone: "value" }, PUSH_USAGE)
  if (a.rest.length !== 1 || a.value("phone") === "") throw new UsageError(PUSH_USAGE)
  const file = resolve(a.rest[0]!)
  if (!existsSync(file) || !statSync(file).isFile()) throw new UsageError(`no file at ${file}\n${PUSH_USAGE}`)
  // The file goes from this computer, by its adb or its network: a remote server's phone is not attached to it.
  if (remoteEndpoint()) throw coded(new Error("push moves a file from this computer, and the phone is attached to the remote Manina server's: run `manina push` on that computer"), "other", "cli")
  // Which phone: the one asked for, or the one commands go to now (a picture of its screen says which).
  const query = a.value("phone") ? "?" + new URLSearchParams({ phone: a.value("phone")! }) : ""
  const phone = (await api.get<Screen>("/phones/screen" + query)).phone
  const name = basename(file)
  if (phone.startsWith("android")) {
    const serial = phone.includes(":") ? phone.slice(phone.indexOf(":") + 1) : undefined
    const target = `/sdcard/Download/${name}`
    await adb([...(serial ? ["-s", serial] : []), "push", file, target])
    // The phone's gallery and file apps see it without a restart. adb hands the words to the phone's shell joined by
    // spaces, so the address is one quoted word there: a space, a bracket or a `;` in the name stays part of it.
    await adb([...(serial ? ["-s", serial] : []), "shell", "am", "broadcast", "-a", "android.intent.action.MEDIA_SCANNER_SCAN_FILE", "-d", shellWord(`file://${target}`)]).catch(() => {})
    phoneUsed(true, phone)
    out.print({ phone, file: name, on: target }, `ok  ${phone}  ${name} is in Download (${target})`)
    return
  }
  if (phone.startsWith("simulator:") && MEDIA.test(name)) {
    // A photo or a video goes into the simulator's Photos, as dropping it on its window does.
    await addToSimulator(phone.slice("simulator:".length), file)
    phoneUsed(true, phone)
    out.print({ phone, file: name, on: "Photos" }, `ok  ${phone}  ${name} is in Photos`)
    return
  }
  if (!phone.startsWith("iphone")) throw coded(new Error(`push takes an Android phone, an iPhone, or a photo or video for a Simulator, not ${name} on ${phone}: on a Simulator, drag the file onto its window`), "other", "cli")
  await toIphone(api, out, phone, file, name)
}

/** `text` as one word for a POSIX shell, such as the phone's under `adb shell`: in single quotes, a `'` as `'\''`. */
export function shellWord(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`
}

async function adb(args: string[]): Promise<void> {
  const { out: said, err, code } = await adbRun(args)
  if (code !== 0) throw coded(new Error(`adb ${args.filter((x) => x !== "-s").slice(-3).join(" ")}: ${(said + err).trim()}`), adbSaid(err) ?? "adb_failed", "android.adb", { adb: adbCommand(args) })
}

/** The address to serve a page to a phone on the same Wi-Fi at: the one this computer goes out from, when private. */
export async function lanHost(): Promise<string | undefined> {
  const route = await routeAddress()
  return route && lanRank(route) < 3 ? route : lanAddress()
}

async function toIphone(api: Connection, out: Output, phone: string, file: string, name: string): Promise<void> {
  const host = await lanHost()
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
  let saved = "Files → Downloads"
  try {
    const act = (line: string) => api.post("/iphone/input", { line, phone })
    // Whether the address came through is told by the phone fetching it: a read-back of the address that fails (a
    // PC's text recognition misread it on our test iPhone 15) does not stop the push.
    const typeUrl = () => api.post<Acted>("/phones/act", { op: "type", text: url, phone }).catch(() => undefined)
    // The Home Screen's search opens the phone's default browser (Safari, or Chrome on our test 13 Pro) on a web
    // search for what was typed, the address among it; the address is then typed into that browser's own address bar
    // (Command-L), where it opens as an address.
    await api.post<Acted>("/phones/act", { op: "home", phone })
    await Bun.sleep(800)
    await act("key cmd+space")
    await Bun.sleep(1500)
    await typeUrl()
    await Bun.sleep(800)
    await act("key enter")
    await Bun.sleep(2500)
    await act("key cmd+l")
    await Bun.sleep(800)
    await typeUrl()
    await act("key enter")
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
    // Chrome keeps a download until its "Save…" and its sheet's Files and Save: those are tapped too (`keep`). Safari
    // has already put it in Downloads.
    if (finished) saved = await keep(api, phone)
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
  phoneUsed(true, phone)
  const next = photosNext(name, phone)
  out.print({ phone, file: name, on: saved, ...(next ? { next } : {}) }, `ok  ${phone}  ${name} is on the iPhone in ${saved}${next ? `\n${next}` : ""}`)
}

/**
 * What to do next with a photo or a video in an iPhone's Files: an app that asks for a picture (a profile photo, a
 * post) shows Photos, where a download is not. Undefined for any other file.
 */
export function photosNext(name: string, phone: string): string | undefined {
  if (!MEDIA.test(name)) return undefined
  const goal = `In the Files app, find the file ${name}, open it, tap the share button and save it to Photos`
  return `An app that picks from Photos does not see it in Files. To put it in Photos: manina run ${JSON.stringify(goal)} --phone ${JSON.stringify(phone)}`
}

/**
 * After the phone fetched the file. Safari has put it in Files → Downloads. Chrome keeps it until its banner's
 * "Save…" (live once the download is done), then its own sheet: Files, Save; it says "Download complete" after, and
 * the file is in Files → On My iPhone → Chrome. Each is tapped where the screen's text has it: at the screen's foot a
 * tap by its label could not see the pointer on our test 13 Pro. A tap on "Save…" can open nothing (on our test iPhone
 * 15 the pointer stopped just below it), so while its sheet has not come and "Save…" is still on the screen, it is
 * found again and tapped again, up to 4 times.
 */
async function keep(api: Connection, phone: string): Promise<string> {
  const look = async () => (await api.get<Screen>("/phones/screen?" + new URLSearchParams({ text: "1", phone }))).text ?? []
  const at = (t: { x: number; y: number }) => api.post<Acted>("/phones/act", { op: "tap", x: t.x, y: t.y, phone })
  const find = async (test: (text: string) => boolean, seconds: number) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await Bun.sleep(700)) {
      const hits = (await look()).filter((t) => test(t.text.trim()))
      if (hits.length) return hits.sort((a, b) => b.y - a.y)[0]
    }
    return undefined
  }
  await Bun.sleep(1500)
  const save = await find((t) => /^Save\s*(…|\.\.\.?)$/.test(t), 3)
  if (!save) return "Files → Downloads"
  const failed = (what: string) => coded(new Error(`the browser fetched the file, but ${what}: look with \`manina screen\` and save it there`), "other", "iphone.open")
  let files
  for (let tries = 0, bar: typeof save | undefined = save; bar && !files && tries < 4; tries++) {
    await at(bar)
    files = await find((t) => t === "Files", 4)
    if (!files) bar = await find((t) => /^Save\s*(…|\.\.\.?)$/.test(t), 2)
  }
  if (!files) throw failed('its "Save in" sheet did not show Files')
  await at(files)
  await Bun.sleep(800)
  const button = await find((t) => t === "Save", 3)
  if (!button) throw failed("its sheet had no Save")
  await at(button)
  if (!(await find((t) => /complete/i.test(t), 8))) throw failed('it did not say "Download complete"')
  return "Files → On My iPhone → Chrome"
}
