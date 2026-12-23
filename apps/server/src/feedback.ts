// Feedback about a run, sent to the developers only when the person sends it: their words, the run as it is kept
// here (without the name they gave their iPhone), the server's log lines of that run, and the run's last screen.
// The command line sends it itself; the interface and the page through POST /feedback of this server.

import { AsyncLocalStorage } from "node:async_hooks"
import { closeSync, openSync, readFileSync, readSync, fstatSync, writeFileSync } from "node:fs"
import { arch, release } from "node:os"
import { join } from "node:path"
import { format } from "node:util"
import { describeRun } from "@manina/client"
import type { FeedbackDraft, FeedbackSent, RunResult, DeviceList } from "@manina/contracts"
import { computerNames, connectionLines, crashes, hider } from "./connection.ts"
import { account, Client, configDir, envNamed, iphoneNames, logLines, macName, readConfig, Session, VERSION } from "@manina/core"

const MAX = { details: 300_000, log: 100_000, image: 1_500_000, told: 8000 }

/** This computer's OS, as feedback says it. */
export function systemWords(): string {
  return `${{ darwin: "macOS", win32: "Windows", linux: "Linux" }[process.platform as string] ?? process.platform} (${process.platform} ${release()}, ${arch()})`
}

// --- What the server keeps for it ---

/** The short id of the run whose work this is: a line the server logs meanwhile starts with it. */
export const runLog = new AsyncLocalStorage<string>()

let tagged = false

/**
 * From now on, a line this process writes to its console during a run starts with that run's short id, and the
 * log's own lines (`logLine`) are said.
 */
export function tagLogLines(): void {
  if (tagged) return
  tagged = true
  logLines()
  for (const name of ["log", "info", "warn", "error"] as const) {
    const write = console[name].bind(console)
    console[name] = (...args: unknown[]) => {
      const id = runLog.getStore()
      if (!id) return write(...args)
      write(format(...args).split("\n").map((line) => `${id} ${line}`).join("\n"))
    }
  }
}

const screenFile = () => join(configDir(), "last-screen.json")

/** Keep the last screen of a run, in place of the one kept before: one file, read by no one but feedback about that run. */
export function keepScreen(run: string, jpeg: string): void {
  try {
    writeFileSync(screenFile(), JSON.stringify({ run, jpeg }), { mode: 0o600 })
  } catch {}
}

/** The last screen of this run, when it is the one kept. */
function screenOf(run: string): string | undefined {
  try {
    const kept = JSON.parse(readFileSync(screenFile(), "utf8")) as { run?: unknown; jpeg?: unknown }
    return kept.run === run && typeof kept.jpeg === "string" ? kept.jpeg : undefined
  } catch {}
}

/** The lines of server.log written during this run (those that start with its short id), the last of them when there are many. */
function logOf(run: string): string {
  // The last 8 MB of the file, and of the one before when it was turned over during the run (logfile.ts).
  const path = join(configDir(), "server.log")
  const text = tail(path + ".1") + "\n" + tail(path)
  const lines = text.split("\n").filter((line) => line.startsWith(run.slice(0, 8) + " "))
  const all = lines.join("\n")
  return all.length > MAX.log ? all.slice(all.length - MAX.log) : all
}

/** The last lines of server.log about the phones' connection, and the names to leave out of all that is sent with them. */
function connectionLog(names: string[]): string {
  const path = join(configDir(), "server.log")
  const text = connectionLines(tail(path + ".1") + "\n" + tail(path), names)
  return text.length > MAX.log ? text.slice(text.length - MAX.log) : text
}

/** The last 8 MB of a file (the run's lines are among the last ones), or nothing. */
function tail(path: string): string {
  try {
    const fd = openSync(path, "r")
    try {
      const size = fstatSync(fd).size
      const length = Math.min(size, 8_000_000)
      const buffer = Buffer.alloc(length)
      readSync(fd, buffer, 0, length, size - length)
      return buffer.toString("utf8")
    } finally {
      closeSync(fd)
    }
  } catch {
    return ""
  }
}

/** The anonymous id the usage stats keep, when they are on. */
function installId(): string | undefined {
  try {
    const kept = JSON.parse(readFileSync(join(configDir(), "telemetry.json"), "utf8")) as { id?: unknown; off?: unknown }
    return typeof kept.id === "string" && /^[0-9a-f-]{36}$/i.test(kept.id) && kept.off !== true ? kept.id : undefined
  } catch {}
}

// --- What is sent ---

/** The body of POST /api/feedback. */
export interface FeedbackBody {
  feedback_id: string
  source: "cli"
  install_id?: string
  comment?: string
  contact?: string
  about: string
  run_id?: string
  status?: string
  details?: string
  log?: string
  image?: string
}

/**
 * The phones as this server sees them, without what a phone is called, its serial and its address: the kind, the
 * state and an iPhone's links. What `manina doctor --ask` tells the model, and feedback takes along.
 */
export function phonesSummary(list: DeviceList, phone?: string, o: { problemsNamed?: boolean } = { problemsNamed: true }): Record<string, unknown> {
  const phones = list.devices.map((d) => {
    const s = d.iphone
    // The phone the question is about, when one was named: the others are only beside it.
    return { ...(phone && list.devices.length > 1 ? { askedAbout: d.id === phone || d.id === `iphone:${phone}` } : {}), platform: d.platform, state: d.state, ...(s ? { iphone: { bluetooth: s.bluetooth, paired: s.paired, keyboard: s.keyboard, mirroring: s.mirroring, mirroringLost: s.mirroringLost, pointerSeen: s.pointerSeen, stage: s.stage, model: s.model, secondsLeftToPair: s.pairingSeconds, otherPhonesPicture: Boolean(s.otherPicture) } } : {}) }
  })
  // A problem's text can name the phone (an iPhone's name, an adb serial): feedback keeps only which kind it was about.
  const problems = o.problemsNamed ? list.problems : list.problems.map((p) => (p.startsWith("android") ? "an Android phone could not be listed" : "an iPhone could not be read"))
  return { phones, problems, iphonesFromHere: Boolean(list.mac), ...(list.mac ? { terminal: list.mac.app, terminalMayClick: list.mac.accessibility, windows: Boolean(list.mac.windows) } : {}) }
}

/**
 * The run as it is kept, as JSON, without the name the person gave their iPhone or the text each step typed (the
 * account's History leaves it out too); steps are left out from the middle of one too long.
 */
function details(run: RunResult, phones?: Record<string, unknown>): string {
  const kept = { ...run, local: undefined, steps: run.steps.map((step) => ({ ...step, value: undefined })), ...(phones ? { phones } : {}) }
  let text = JSON.stringify(kept)
  while (text.length > MAX.details && kept.steps.length > 0) {
    kept.steps.splice(Math.floor(kept.steps.length / 2), Math.max(1, Math.ceil(kept.steps.length / 10)))
    text = JSON.stringify(kept)
  }
  return text.length > MAX.details ? JSON.stringify({ ...kept, notes: undefined, calls: undefined }).slice(0, MAX.details) : text
}

/** What feedback about this run (or about none) holds, and a short account of it for the person to read first. */
export function draftFeedback(run: RunResult | undefined, o: { words?: string; contact?: string; screenshot?: boolean; phones?: Record<string, unknown> } = {}): { body: FeedbackBody; draft: FeedbackDraft } {
  const config = readConfig()
  const words = o.words?.trim()
  const log = run ? logOf(run.id) : ""
  const image = run && o.screenshot !== false ? screenOf(run.id) : undefined
  const body: FeedbackBody = {
    feedback_id: crypto.randomUUID(),
    source: "cli",
    ...(installId() ? { install_id: installId() } : {}),
    ...(words ? { comment: words } : {}),
    ...(o.contact ? { contact: o.contact } : {}),
    about: [`manina ${VERSION}`, systemWords(), `actor ${config.actor || "default"}`, `planner ${config.planner || "default"}`, ...(run ? [run.phone] : [])].join(" · "),
    ...(run ? { run_id: run.id, status: run.status, details: details(run, o.phones) } : o.phones ? { details: JSON.stringify({ phones: o.phones }) } : {}),
    ...(log ? { log } : {}),
    ...(image && image.length <= MAX.image ? { image } : {}),
  }
  const draft: FeedbackDraft = {
    words: words ?? "",
    about: body.about,
    ...(run ? { run: { id: run.id, goal: run.goal, status: run.status, steps: run.steps.length, notes: run.notes?.length ?? 0 } } : {}),
    logLines: log ? log.split("\n").length : 0,
    screenshot: Boolean(body.image),
    phones: Boolean(o.phones),
  }
  return { body, draft }
}

/**
 * What feedback about a phone that does not connect holds: the phones' links as the running server sees them, the
 * log's lines about them, and how Manina's own programs last crashed. No run, no picture, no name or address.
 */
export function draftConnection(o: { words?: string; contact?: string; phones?: Record<string, unknown> } = {}): { body: FeedbackBody; draft: FeedbackDraft } {
  const { body, draft } = draftFeedback(undefined, o)
  // "main" is the first iPhone's name before the person gives it one, and a word of the log's.
  const names = [...iphoneNames().filter((name) => name !== "main"), macName() ?? "", ...computerNames()]
  const hide = hider(names)
  const log = connectionLog(names)
  const crashed = crashes().map((crash) => ({ ...crash, ...(crash.why ? { why: hide(crash.why) } : {}) }))
  return {
    body: { ...body, status: "connection", details: hide(JSON.stringify({ kind: "connection", ...(o.phones ? { phones: o.phones } : { server: "not running" }), crashes: crashed })), ...(log ? { log } : {}) },
    draft: { ...draft, logLines: log ? log.split("\n").length : 0, connection: { crashes: crashed.length } },
  }
}

/** Where the Manina API is: the address set for it, or the signed-in account's, or manina.ai's. */
function api(): string {
  if (process.env.MANINA_SITE && process.env.MANINA_API) return envNamed().api
  return account()?.env.api ?? envNamed().api
}

const HEADERS = { "Content-Type": "application/json", "User-Agent": "manina-cli/" + VERSION }

/** What the API said in refusing, or a sentence for its status. */
async function refusal(res: Response): Promise<Error> {
  const said = (await res.json().catch(() => undefined)) as { error?: { code?: string; message?: string } } | undefined
  if (res.status === 429) return new Error("you have sent as much feedback as a day takes: send it tomorrow, or with --github as a GitHub issue")
  return new Error(`Manina did not take the feedback (${res.status}${said?.error?.message ? ": " + said.error.message : ""})`)
}

/**
 * Send it to the developers. Until POST /api/feedback is there (it answers 404), feedback goes as a report of the
 * signed-in Manina account, or, signed out, as a GitHub issue the person submits (`github`). That fallback is all
 * in the branch on 404 below.
 */
export async function sendFeedback(body: FeedbackBody, run: RunResult | undefined, o: { session?: () => Session; signal?: AbortSignal } = {}): Promise<FeedbackSent> {
  const signal = o.signal ?? AbortSignal.timeout(60_000)
  const res = await fetch(api() + "/api/feedback", { method: "POST", headers: HEADERS, body: JSON.stringify(body), signal }).catch((error: Error) => {
    throw new Error(`could not reach Manina (${error.message}): try again later, or send it with --github as a GitHub issue`)
  })
  if (res.status === 201) {
    const answer = (await res.json().catch(() => ({}))) as { id?: unknown }
    return { via: "feedback", id: typeof answer.id === "string" ? answer.id : body.feedback_id }
  }
  if (res.status !== 404) throw await refusal(res)
  if (!account() && !o.session) return { via: "github", why: "Manina does not take feedback without signing in yet" }
  const told = run ? describeRun({ ...run, local: undefined }) + (run.notes?.length ? "\nnotes:\n" + run.notes.map((n) => `  after step ${n.step}: ${n.text}`).join("\n") : "") : ""
  const id = await new Client((o.session ?? Session.load)()).report(
    {
      report_id: body.feedback_id,
      source: "cli",
      ...(run ? { run_id: run.id, goal: run.goal, ai_text: told.slice(0, MAX.told) } : {}),
      reason: "cli_feedback",
      ...(body.comment ? { comment: body.comment } : {}),
      ...(body.image ? { image: body.image } : {}),
    },
    signal,
  )
  return { via: "report", id }
}

/** Delete feedback sent before: false when there is none with that id. No Content-Type: the API refuses a JSON
 *  request that has no body. */
export async function deleteFeedback(id: string, signal: AbortSignal = AbortSignal.timeout(30_000)): Promise<boolean> {
  const res = await fetch(api() + "/api/feedback/" + encodeURIComponent(id), { method: "DELETE", headers: { "User-Agent": HEADERS["User-Agent"] }, signal })
  if (res.status === 404) return false
  if (res.status >= 300) throw await refusal(res)
  return true
}
