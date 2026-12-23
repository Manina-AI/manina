// What `manina feedback --connection` sends when a phone does not connect: the lines of server.log about the
// connection (the Bluetooth helper's, the receiver's own state, the links going down and coming back) and how
// Manina's programs last crashed. Chosen by what a line begins with, never "the last lines": a run's lines say what
// is on the phone's screen. Names, addresses and Bluetooth identities are replaced before anything is shown or sent.

import { readdirSync, readFileSync, statSync } from "node:fs"
import { homedir, hostname, userInfo } from "node:os"
import { join } from "node:path"

const LINES = 400
/** How old a crash report may be and still be about this (ms), and how many go. */
const CRASH_MS = 3 * 24 * 60 * 60 * 1000
const CRASHES = 3

/** The lines of server.log about a phone's connection, by how they begin. */
const ABOUT = [
  // The server's start, and its own lines about an iPhone's links.
  /^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d )?manina \d\S* .*serving on /,
  /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d iphone(:[^ ]+)?: /,
  // The Bluetooth helper's, on both systems.
  /^\d\d:\d\d:\d\d\.\d{3} /,
  // The receiver's: connections and errors, not what they carry.
  /^airplay\[\d+\] .*\b(new request|(ACTIVE|OPEN|CLOSED) CONNECTION|connection closed|errors?|failed|denied|refused|cannot|could not)\b/i,
  /^(panic|error|Uncaught)\b/,
]

/** The last lines of `log` about the connection, without names, addresses and identities. */
export function connectionLines(log: string, names: string[]): string {
  const hide = hider(names)
  return log.split("\n").filter((line) => ABOUT.some((about) => about.test(line))).slice(-LINES).map((line) => hide(line).slice(0, 500)).join("\n")
}

/**
 * Replaces what tells who or where: the `names` given, the home folder, email and network addresses, and Bluetooth
 * and AirPlay identities. The same one gets the same number each time, so a device that comes back is still seen to.
 */
export function hider(names: string[]): (text: string) => string {
  const numbers = new Map<string, number>()
  const numbered = (kind: string) => (found: string) => {
    const key = found.toLowerCase()
    if (!numbers.has(key)) numbers.set(key, numbers.size + 1)
    return `<${kind} ${numbers.get(key)}>`
  }
  // Whole words only: a user called "li" is not in "listening".
  const own = [...new Set(names)].filter((name) => name.length > 1).sort((a, b) => b.length - a.length)
    .map((name) => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "giu"))
  return (text) => {
    text = text.replaceAll(homedir(), "~")
    for (const name of own) text = text.replace(name, "<name>")
    return text
      .replace(/[^\s<>@"']+@[^\s<>@"']+\.[a-z]{2,}/gi, "<email>")
      .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, numbered("id"))
      .replace(/[0-9a-f]{2}(?:[:-][0-9a-f]{2}){5}(?![0-9a-f])/gi, numbered("id"))
      .replace(/\b(?!127\.0\.0\.1\b)\d{1,3}(?:\.\d{1,3}){3}\b/g, numbered("address"))
      .replace(/\b(?:[0-9a-f]{1,4}:){2,7}(?::?[0-9a-f]{1,4})(?:%\w+)?|\b[0-9a-f]{1,4}::[0-9a-f:]+(?:%\w+)?/gi, (found) => (/^\d\d:\d\d:\d\d$/.test(found) ? found : numbered("address")(found)))
      .replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{12,}\b/gi, numbered("id"))
  }
}

/** The names on this computer that a log line may say: the user's, and the computer's. */
export function computerNames(): string[] {
  let user = ""
  try {
    user = userInfo().username
  } catch {}
  return [user, hostname(), hostname().replace(/\.local$/, ""), process.env.COMPUTERNAME ?? ""].filter(Boolean)
}

/** How one of Manina's programs crashed, from the report macOS wrote: no memory, no paths, no other app. */
export interface Crash {
  program: string
  at: string
  signal?: string
  /** Who ended it and why, in macOS's words: "TCC", for asking for Bluetooth where it may not. */
  by?: string
  why?: string
  /** The app macOS holds responsible for it: whose permissions it was asking for. */
  responsible?: string
  os?: string
}

/** The latest crashes of Manina's own programs that macOS wrote a report about; none on another system. */
export function crashes(dir = join(homedir(), "Library", "Logs", "DiagnosticReports"), now = Date.now(), os: string = process.platform): Crash[] {
  if (os !== "darwin") return []
  try {
    return readdirSync(dir)
      .filter((file) => /^(manina|manina-helper|receiver)-\d.*\.ips$/.test(file))
      .map((file) => ({ file: join(dir, file), at: statSync(join(dir, file)).mtimeMs }))
      .filter(({ at }) => now - at < CRASH_MS)
      .sort((a, b) => b.at - a.at)
      .flatMap(({ file }) => crashOf(file) ?? [])
      .slice(0, CRASHES)
  } catch {
    return []
  }
}

function crashOf(file: string): Crash | undefined {
  try {
    // A line about the report, then the report, each JSON.
    const text = readFileSync(file, "utf8")
    const cut = text.indexOf("\n")
    const head = JSON.parse(text.slice(0, cut))
    const body = JSON.parse(text.slice(cut + 1))
    // Another program may be called "receiver" too.
    if (head.name === "receiver" && body.parentProc !== "manina") return undefined
    const word = (value: unknown, max = 400) => (typeof value === "string" && value ? value.slice(0, max) : undefined)
    return {
      program: String(head.name),
      at: String(head.timestamp),
      signal: word(body.exception?.signal),
      by: word(body.termination?.namespace),
      why: word(body.termination?.details?.[0] ?? body.termination?.indicator),
      responsible: word(body.responsibleProc),
      os: word(body.osVersion?.train),
    }
  } catch {
    return undefined
  }
}
