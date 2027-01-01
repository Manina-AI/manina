// Anonymous usage stats from released builds, to PostHog. What may be sent is declared in packages/core/src/stats.ts,
// and only that: booleans, numbers, and words written there. Never goals, steps' text, screens, apps, accounts,
// keys, devices or error messages.
//
// The PostHog project key is put in by the release build (scripts/build.ts reads MANINA_TELEMETRY_KEY, the release
// workflow sets it from the repository variable of that name): a build from source has none and sends nothing.
// Off with `manina telemetry off`, DO_NOT_TRACK=1 or MANINA_TELEMETRY=0, and in CI. The server is this same
// program: what it notes goes out the same way, and a client whose stats are off holds them off in it.
//
// Turning them off stops everything, at each step: what is noted and not sent yet is dropped, and the sender, a
// process of its own, checks all of it once more just before it sends (the key, the environment, the setting, the
// notice, and every event and its envelope), so a batch made before stats were turned off is not sent after.
// That holds when they are on again by then too: the file keeps an epoch that every off changes, each event noted
// carries the epoch it was noted in, and only those of the epoch the file says now are sent.

import { Database } from "bun:sqlite"
import { spawn, type ChildProcess } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { compiled } from "@manina/server"
import { POLL_CAP_MS, type Check } from "./poll.ts"
import { howInstalled } from "./update.ts"
import { base, configDir, FUNNEL, type InstallWord, funnelSteps, invalid, setStatsOffHere, setStatsSink, span, statsHeldOff, statsOffByEnv, writePrivate, type EventName, type Props, type Value } from "@manina/core"

declare const MANINA_TELEMETRY_KEY: string
const KEY = typeof MANINA_TELEMETRY_KEY === "string" ? MANINA_TELEMETRY_KEY : ""
const HOST = "https://us.i.posthog.com"
const NOTICE =
  "manina sends anonymous usage stats: which commands and ways in you use, how tasks and the iPhone's connection go,\n" +
  "including Bluetooth retry counts, how its helper ended, completion checks, stuck tasks, install method and outcome, doctor's checks, and whether\n" +
  "you are signed in, have credit and have the current skill. Only counts, times and fixed words\n" +
  "(such as whether a goal is in Chinese or English); never goals, screens, apps or what you type.\n" +
  "Turn them off with `manina telemetry off` or DO_NOT_TRACK=1.\n"
/** The notice as it was last changed: one seen before that is shown again, since more is sent now. */
const NOTICE_VERSION = 7
/** The most events one batch may hold: the sender refuses a bigger one. */
const MOST = 200

/** The id is a random UUID (version 4) made here, nothing else: anything else in the file is replaced by a new one. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

/**
 * When an event happened, to the hour: enough for the counts per day the stats are read as (in any time zone a
 * whole number of hours from UTC), and the spans of the way in are measured here, not from these times.
 */
export const hour = (ms: number) => new Date(Math.floor(ms / 3_600_000) * 3_600_000).toISOString()
const HOUR = /^\d{4}-\d\d-\d\dT\d\d:00:00\.000Z$/

/**
 * telemetry.json in the config dir: a random id that names this computer to PostHog, the choices made, and what
 * the stats count from (kept here, never sent as they are): when the first run was, whether that was before
 * this file said so (an upgrade), the steps of the way in already sent, and the last day anything was.
 */
interface State {
  id: string
  off?: boolean
  /** The version of the notice that was shown; `true` was the first one. */
  noticed?: boolean | number
  first?: string
  upgraded?: boolean
  funnel?: string[]
  day?: string
  /**
   * Changed each time stats are turned off, and when the file is made anew: an event noted in another epoch was
   * noted before stats were last turned off, and is never sent. Absent in a file of an older version: "".
   */
  epoch?: string
  /** One of Manina's own test machines (`manina telemetry internal`): every event says so, to be left out of the counts. */
  internal?: boolean
  /**
   * Attempts since Bluetooth first blocked a command or task, shared by the server and short-lived clients, with when
   * the first and the last were (ms; absent in a file of an older version).
   */
  blocked?: { commands: number; starts: number; since?: number; at?: number }
  checks?: Partial<Record<Check | "doctor_ended", PendingCheck>>
  /** Whether the account could pay for a call when a command last read it; gone when it is signed out. */
  credit?: "has" | "none"
  /** This stretch of use (no pause of SESSION_MS): when its last command was, and which kinds it has had. */
  session?: { at: number; help?: boolean; doctor?: boolean; model?: boolean }
}

type PendingCheck = {
  signature: string
  since: number
  at: number
  repeats: number
  failure_code?: Props<"cli_command">["failure_code"]
  failure_stage?: Props<"cli_command">["failure_stage"]
}

/**
 * Two failures this far apart are still one repeat. It is far longer than the most a scripted check waits between
 * tries (POLL_CAP_MS and a quarter more for jitter, poll.ts), so a check that backs off, or a script or agent that
 * asks once a minute or every few, is still grouped (it was 42 s: a poll a minute later was a new event each time).
 * It matches SESSION_MS, which ends a run of repeated Bluetooth failures.
 */
const REPEAT_MS = 30 * 60_000
/** A repeat count is sent this often while the same failure goes on: a poll a minute is six events an hour, not sixty. */
const SUMMARY_MS = 10 * 60_000

const CHECKS = ["android", "doctor", "doctor_ended", "other"] as const

/** A tool call of an agent is no redirected command, but it repeats the same way: grouped like one. */
function mcpCheck(event: EventName, props: Record<string, Value>): Check | undefined {
  if (event !== "cli_command" || props.via !== "mcp") return undefined
  return props.command === "android" || props.command === "doctor" ? props.command : "other"
}

/** Group only repeated, redirected status checks. Keep each change in the doctor report even when the
 * command's first failure stays the same. The exact comparison stays local and excludes elapsed time. */
function updateChecks(state: State, check: Check | undefined, at: number, event: EventName, props: Record<string, Value>) {
  const summaries: Props<"check_retries">[] = []
  let duplicate = false
  let changed = false
  const current = event === "doctor_ended" && check === "doctor" ? "doctor_ended"
    : event === "cli_command" && (props.via === "cli" || props.via === "mcp") && (check === props.command || (check === "other" && props.command !== "android" && props.command !== "doctor")) ? check : undefined
  const { failure_code, failure_stage } = props as Props<"cli_command">
  const failed = current === "doctor_ended"
    ? props.ready === false && [props.phone, props.bluetooth, props.iphone, props.mirroring].includes("fail")
    : props.ok === false && !(failure_stage === "phones.ready" && failure_code === "bluetooth_not_connected") &&
      ["bluetooth_not_connected", "no_phone", "several_phones", "not_mirroring"].includes(failure_code ?? "")
  for (const name of CHECKS) {
    const previous = state.checks?.[name]
    const recent = previous && at >= previous.at && at - previous.at < REPEAT_MS
    const recovered = (event === "iphone_connected" && name !== "android") || (event === "phone_used" && props.acted === true)
    if (name !== current && recent && !recovered) continue
    const signature = name === current && failed ? JSON.stringify(props, (key, value) => key === "ms" ? undefined : value) : undefined
    if (!previous && !signature) continue
    changed = true
    const same = recent && previous.signature === signature
    if (previous && (!same || at - previous.since >= SUMMARY_MS)) {
      const { repeats, failure_code, failure_stage } = previous
      if (repeats) summaries.push({ check: name, repeats, ...(failure_code ? { failure_code } : {}), ...(failure_stage ? { failure_stage } : {}) })
      delete state.checks![name]
    }
    if (signature) {
      const pending = (state.checks ??= {})[name] ??= { signature, since: at, at, repeats: 0, failure_code, failure_stage }
      pending.at = at
      if (same) {
        duplicate = true
        pending.repeats++
      }
    }
  }
  return { changed, duplicate, summaries }
}

/** The file as it is: none yet, one that cannot be read (stats are off then, until they are turned on), or a state. */
type Read = { missing: true } | { broken: true } | { state: State; repairedId: boolean }

const DAY_MS = 86_400_000
/** A pause this long between commands begins a new stretch of use. */
const SESSION_MS = 30 * 60_000
const file = () => join(configDir(), "telemetry.json")
const shown = (state: State) => (state.noticed === true ? 1 : typeof state.noticed === "number" ? state.noticed : 0)
const EPOCH = /^[0-9a-f]{12}$/
const newEpoch = () => randomBytes(6).toString("hex")
const epochOf = (state: State) => state.epoch ?? ""
/** A file made anew, now. */
const fresh = (at: number): State => ({ id: randomUUID(), first: new Date(at).toISOString(), epoch: newEpoch() })

/** Read the file, keeping what it says and making good what an older version or a hand left out or wrong. */
function read(now: number): Read {
  let text: string
  try {
    text = readFileSync(file(), "utf8")
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? { missing: true } : { broken: true }
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return { broken: true }
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { broken: true }
  const r = raw as Record<string, unknown>
  if (Object.hasOwn(r, "off") && typeof r.off !== "boolean") return { broken: true }
  const id = typeof r.id === "string" && UUID.test(r.id) ? r.id : undefined
  const state: State = { id: id ?? randomUUID() }
  if (r.off === true) state.off = true
  if (r.noticed === true || typeof r.noticed === "number") state.noticed = r.noticed
  // Made by a version that did not count from the first run: an upgrade, counted from now.
  if (typeof r.first === "string" && Number.isFinite(Date.parse(r.first))) state.first = r.first
  else Object.assign(state, { first: new Date(now).toISOString(), upgraded: true })
  if (r.upgraded === true) state.upgraded = true
  if (Array.isArray(r.funnel)) state.funnel = r.funnel.filter((step): step is string => (FUNNEL as readonly unknown[]).includes(step))
  if (typeof r.day === "string") state.day = r.day
  if (r.internal === true) state.internal = true
  const blocked = r.blocked as State["blocked"]
  if (blocked && [blocked.commands, blocked.starts].every(n => Number.isSafeInteger(n) && n >= 0)) {
    state.blocked = { commands: blocked.commands, starts: blocked.starts }
    for (const key of ["since", "at"] as const) if (Number.isSafeInteger(blocked[key]) && blocked[key]! >= 0) state.blocked[key] = blocked[key]
  }
  for (const name of CHECKS) {
    const pending = (r.checks as State["checks"])?.[name]
    if (!pending || typeof pending.signature !== "string" || pending.signature.length > 1024) continue
    const { signature, since, at, repeats, failure_code, failure_stage } = pending
    if (![since, at, repeats].every(n => Number.isSafeInteger(n) && n >= 0)) continue
    const failure = { ...(failure_code ? { failure_code } : {}), ...(failure_stage ? { failure_stage } : {}) }
    if (!invalid("check_retries", failure)) (state.checks ??= {})[name] = { signature, since, at, repeats, ...failure }
  }
  if (r.credit === "has" || r.credit === "none") state.credit = r.credit
  const session = r.session as State["session"]
  if (session && Number.isSafeInteger(session.at)) state.session = { at: session.at, help: session.help === true, doctor: session.doctor === true, model: session.model === true }
  if (typeof r.epoch === "string" && EPOCH.test(r.epoch)) state.epoch = r.epoch
  // An epoch that is not one of ours: as unreadable, off until they are turned on (which begins a new one).
  else if (Object.hasOwn(r, "epoch")) return { broken: true }
  return { state, repairedId: id === undefined }
}

/** Write the state whole, under another name first: a reader never sees half of it. */
const write = (state: State) => writePrivate(file(), JSON.stringify(state))

/**
 * Read, decide and write as one step across every manina process on this computer (the server and each command
 * share the file): a write transaction on a database beside it, which ends with the process that holds it. What
 * one process saved (the setting above all) is never written over by another that read the file before.
 *
 * `work` only reads and writes the small file: nothing that waits (no output, network or other process) is
 * done while it is held, so another process waits for it a few milliseconds. Waiting is synchronous, so it is
 * given up after a second: an event is then not noted, and a setting is an error to try again.
 */
function locked<T>(work: () => T): T {
  const db = new Database(join(configDir(), "telemetry.lock"))
  try {
    db.run("PRAGMA busy_timeout = 1000")
    db.run("BEGIN IMMEDIATE")
    try {
      return work()
    } finally {
      db.run("COMMIT")
    }
  } finally {
    db.close()
  }
}

/** One computer's stats: `key` empty sends nothing, `deliver` takes what is to be sent, `recall` stops what is being sent. */
export function makeStats(options: { key: string; deliver: (body: string) => void; recall?: () => void; now?: () => number; env?: Record<string, string | undefined>; installedBy?: () => InstallWord }) {
  const now = options.now ?? Date.now

  /** Why stats are not sent, or undefined when they are. */
  const offBecause = (): string | undefined => {
    if (!options.key) return "this build has no stats key (a build from source)"
    const env = statsOffByEnv(options.env)
    if (env) return env
    const file = read(now())
    if ("broken" in file) return "telemetry.json in the config dir could not be read (`manina telemetry on` writes it again)"
    if ("state" in file && file.state.off) return "turned off with `manina telemetry off`"
    if (statsHeldOff()) return "a client whose stats are off used this server"
    return undefined
  }

  /** Each event noted and not sent yet, with the epoch it was noted in. */
  const queue: { epoch: string; event: object }[] = []
  let timer: ReturnType<typeof setTimeout> | undefined

  /** Drop what was noted and not sent, and stop what is being sent. */
  const drop = () => {
    queue.length = 0
    clearTimeout(timer)
    timer = undefined
    options.recall?.()
  }

  /**
   * Send what was noted, from a process of its own: nothing waits for the network. Off by then, nothing is; and
   * of what was noted, only what was noted since stats were last turned off (in its epoch).
   */
  const flush = () => {
    clearTimeout(timer)
    timer = undefined
    if (!queue.length) return
    if (offBecause()) return drop()
    const file = read(now())
    if (!("state" in file)) return drop()
    const epoch = epochOf(file.state)
    const batch = queue.splice(0).filter((noted) => noted.epoch === epoch).map((noted) => noted.event)
    if (!batch.length) return
    const body = JSON.stringify({ api_key: options.key, epoch, batch })
    try {
      options.deliver(body)
    } catch {}
  }

  return {
    offBecause,
    /** Turn them on or off. Off drops what is waiting; a setting that could not be saved is an error, never ignored. */
    setOff(off: boolean) {
      if (off) drop()
      // The time is taken first: nothing is called out to while the file is held.
      const at = now()
      locked(() => {
        const file = read(at)
        const state = "state" in file ? file.state : { ...fresh(at), ...("broken" in file ? { upgraded: true } : {}) }
        // Off begins a new epoch: whatever was noted before, here or in another process, is never sent.
        write({ ...state, off, ...(off ? { epoch: newEpoch(), blocked: undefined, checks: undefined, credit: undefined, session: undefined } : {}) })
      })
    },
    /** Mark this computer as one of Manina's own test machines, or not: its events say so from now on. */
    setInternal(internal: boolean) {
      const at = now()
      locked(() => {
        const file = read(at)
        const state = "state" in file ? file.state : fresh(at)
        const { internal: _, ...rest } = state
        write(internal ? { ...rest, internal: true } : rest)
      })
    },
    /** Whether this computer is marked as one of Manina's own test machines. */
    internal(): boolean {
      const file = read(now())
      return "state" in file && file.state.internal === true
    },
    /**
     * Say once, before anything is sent, that stats are sent and how to turn them off. It is saved as shown
     * only once it was: a notice that could not be written is shown again, and nothing is sent meanwhile.
     */
    notice(say: (text: string) => void = (text) => writeFileSync(2, text), installerNotice?: string) {
      if (offBecause()) return
      const at = now()
      try {
        const file = read(at)
        if ("broken" in file || ("state" in file && (file.state.off || shown(file.state) >= NOTICE_VERSION))) return
        // Only the installer that already printed this revision covers first use.
        if (installerNotice !== String(NOTICE_VERSION)) say(NOTICE)
        locked(() => {
          const file = read(at)
          if ("broken" in file) return
          const state = "state" in file ? file.state : fresh(at)
          if (shown(state) < NOTICE_VERSION) write({ ...state, noticed: NOTICE_VERSION })
        })
      } catch {}
    },
    /**
     * What the commands before this one say of it, for its own event: the credit last read and, for `tap X Y`,
     * whether the help, doctor or the model came before it. Kept in the file, so it holds across processes.
     */
    recall(command: Props<"cli_command">, seen: { signedIn: boolean; help: boolean; credit?: "has" | "none" }): Props<"cli_command"> {
      const at = now()
      if (offBecause()) return {}
      return locked(() => {
        const file = read(at)
        if (!("state" in file) || file.state.off || shown(file.state) < NOTICE_VERSION) return {}
        const { state } = file
        const last = state.session
        const session = last && at >= last.at && at - last.at < SESSION_MS ? last : { at }
        const before = { help_before: session.help === true, doctor_before: session.doctor === true, model_before: session.model === true }
        // Another account's credit says nothing of the one just signed in to.
        const credit = seen.signedIn ? seen.credit ?? (command.command === "login" ? undefined : state.credit) : undefined
        write({
          ...state,
          credit,
          session: {
            at,
            help: session.help || seen.help,
            doctor: session.doctor || (command.command === "doctor" && !seen.help),
            model: session.model || ((command.command === "find" || command.command === "run") && !seen.help),
          },
        })
        return { ...(seen.signedIn ? { credit: credit ?? "unknown" } : {}), ...(command.form === "tap_xy" && !seen.help ? before : {}) }
      })
    },
    /**
     * Note one event that `stat` checked, with the steps of the way in it marks the first time, and the first
     * event of the day: each of those is claimed in the file, once across every process, before it is noted.
     * Nothing is noted before the notice was shown in a terminal, nor when the file cannot be read or written.
     */
    track(event: EventName, properties: Record<string, Value>, check?: Check) {
      if (invalid(event, properties)) return
      // The time is taken first: nothing is called out to while the file is held.
      const at = now()
      if (offBecause()) return
      let repeat = false
      let summaries: Props<"check_retries">[] = []
      let retries: Props<"bluetooth_retries"> | undefined
      let noted: { id: string; epoch: string; since: number; fresh: boolean; day: boolean; steps: string[]; internal: boolean } | undefined
      try {
        noted = locked(() => {
          const file = read(at)
          if (!("state" in file)) return undefined
          const state = file.state
          if (state.off || shown(state) < NOTICE_VERSION) return undefined
          const done = new Set(state.funnel ?? [])
          const steps = event === "install_ended" ? [] : funnelSteps(event, properties).filter((step) => !done.has(step))
          const today = new Date(at).toLocaleDateString("sv")
          const day = event !== "install_ended" && state.day !== today
          // A single request can fail both as a task start and as a command. Keep the first of each, then count
          // retries under the same lock, even across separate CLI invocations, until readiness changes: the phone
          // linked over Bluetooth, it was acted on, or another readiness failure. A screen read needs no Bluetooth
          // and changes nothing. A pause of SESSION_MS starts anew, so a failure is never hidden for longer.
          const ready = (event === "cli_command" || event === "run_not_started") && properties.failure_stage === "phones.ready"
          const missing = ready && properties.failure_code === "bluetooth_not_connected"
          const stale = missing && state.blocked?.at !== undefined && !(at >= state.blocked.at && at - state.blocked.at < SESSION_MS)
          const changed = state.blocked && (stale || (ready && !missing) || (event === "phone_used" && properties.acted !== false) || (event === "iphone_connected" && properties.link === "bluetooth"))
          if (changed && state.blocked) {
            // Lasted until the change, or after a pause until the last attempt.
            const { commands, starts, since, at: last } = state.blocked
            const until = stale ? last! : at
            if (commands > 1 || starts > 1) retries = { commands: Math.max(0, commands - 1), starts: Math.max(0, starts - 1), ...(since !== undefined && until >= since ? { lasted: span(until - since) } : {}) }
            delete state.blocked
          }
          if (missing) {
            const counts = state.blocked ??= { commands: 0, starts: 0, since: at }
            const kind = event === "cli_command" ? "commands" : "starts"
            repeat = counts[kind]++ > 0
            counts.at = at
          }
          const polls = updateChecks(state, check ?? mcpCheck(event, properties), at, event, properties)
          repeat ||= polls.duplicate
          summaries = polls.summaries
          if (file.repairedId || steps.length || day || missing || changed || polls.changed) write({ ...state, funnel: [...done, ...steps], ...(day ? { day: today } : {}) })
          return { id: state.id, epoch: epochOf(state), since: Math.max(0, at - Date.parse(state.first!)), fresh: !state.upgraded, day, steps, internal: state.internal === true }
        })
      } catch {
        return
      }
      if (!noted) return
      const push = (name: EventName, props: Record<string, Value>) => {
        const all = { ...props, ...base(), ...(noted.internal ? { internal: true } : {}) }
        // Checked once more as it is sent: nothing undeclared goes out, whoever made it.
        if (invalid(name, all)) return
        queue.push({ epoch: noted.epoch, event: { event: name, distinct_id: noted.id, timestamp: hour(at), properties: all } })
      }
      if (noted.day) push("active_day", { days_since_first: Math.floor(noted.since / DAY_MS), new_install: noted.fresh })
      for (const step of noted.steps) push("funnel", { step, since_first: span(noted.since), new_install: noted.fresh, ...(options.installedBy ? { installed_by: options.installedBy() } : {}) })
      for (const summary of summaries) push("check_retries", summary)
      if (retries) push("bluetooth_retries", retries)
      if (!repeat) push(event, properties)
      if (!queue.length) return
      if (queue.length > MOST) queue.splice(0, queue.length - MOST)
      // The server lives on: what it noted goes out a little later. A command sends at its end.
      timer ??= setTimeout(flush, 10_000)
      timer.unref()
    },
    flush,
    /** A client whose stats are off used this server: what is waiting and being sent is dropped. */
    hold: drop,
    /** What is noted and not sent yet. */
    pending: () => queue.length,
  }
}

/**
 * The batch as it may be sent, made again from what it says, or undefined when anything stops it: no key, stats
 * off by the environment or the setting, the notice not shown, the file unreadable, the batch noted before stats
 * were last turned off (another epoch), or anything in the batch that is not what this program makes (another id, a time finer than the hour, an undeclared event, property or word,
 * PostHog's settings otherwise, a key of the envelope that is not one of ours).
 */
export function checkBatch(body: string, o: { key: string; env?: Record<string, string | undefined>; now?: number }): string | undefined {
  if (!o.key || statsOffByEnv(o.env)) return undefined
  const file = read(o.now ?? Date.now())
  if (!("state" in file) || file.state.off || shown(file.state) < NOTICE_VERSION) return undefined
  const id = file.state.id
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return undefined
  }
  const same = (value: object, keys: string[]) => Object.keys(value).sort().join() === [...keys].sort().join()
  if (!parsed || typeof parsed !== "object" || !same(parsed, ["api_key", "epoch", "batch"])) return undefined
  const { api_key, epoch, batch } = parsed as { api_key: unknown; epoch: unknown; batch: unknown }
  if (epoch !== epochOf(file.state)) return undefined
  if (api_key !== o.key || !Array.isArray(batch) || batch.length === 0 || batch.length > MOST) return undefined
  const fixed = base()
  const events: object[] = []
  for (const item of batch) {
    if (!item || typeof item !== "object" || !same(item, ["event", "distinct_id", "timestamp", "properties"])) return undefined
    const { event, distinct_id, timestamp, properties } = item as Record<string, unknown>
    if (distinct_id !== id || typeof timestamp !== "string" || !HOUR.test(timestamp) || typeof event !== "string") return undefined
    if (!properties || typeof properties !== "object" || Array.isArray(properties)) return undefined
    const props = properties as Record<string, unknown>
    if (invalid(event, props)) return undefined
    for (const [name, value] of Object.entries(fixed)) if (props[name] !== value) return undefined
    events.push({ event, distinct_id: id, timestamp, properties: props })
  }
  return JSON.stringify({ api_key: o.key, batch: events })
}

/** The hidden command the sender runs. */
export const SEND = "__send-stats"

const senders = new Set<ChildProcess>()

/**
 * The sender: this same program, in a process that outlives the one that noted the stats (a send from China took
 * 1.5 s and more). Only release builds have the key, so it is always the manina program.
 */
function spawnSender(body: string): void {
  const child = spawn(process.execPath, [SEND], { env: { ...process.env, MANINA_STATS: body }, stdio: "ignore", detached: true, windowsHide: true })
  senders.add(child)
  child.once("exit", () => senders.delete(child))
  child.once("error", () => senders.delete(child))
  child.unref()
}

/** Stop the senders still going: a batch they have not posted yet is not posted. */
function recallSenders(): void {
  for (const child of senders) child.kill()
  senders.clear()
}

const stats = makeStats({ key: KEY, deliver: spawnSender, recall: recallSenders, installedBy: () => howInstalled(process.env, compiled).kind })
/** Only the fixed words declared for install_ended pass track's checks. No first run or active day yet. */
export function installEnded(kind: string, script: string, failure?: string) {
  if (stats.offBecause()) return
  stats.notice(undefined, process.env.MANINA_INSTALL_NOTICE)
  stats.track("install_ended", { kind, script, ...(failure ? { result: "failed", failure_code: failure } : { result: "succeeded" }) })
  stats.flush()
}

export const { offBecause, setOff, notice, flush, setInternal, internal, recall } = stats

/**
 * This process sends its stats, the server's among them when it is the server. Its requests to a server say
 * when its own stats are off for any reason (a build from source, its environment, the setting), so a server of
 * another build sends none from then on either.
 */
export function sendStats(check?: Check): void {
  setStatsSink((event, props) => stats.track(event, props, check), stats.hold)
  setStatsOffHere(offBecause)
}

/**
 * The sender's work: the batch is checked once more as it is about to go (stats may have been turned off since it
 * was made, in this process's environment or the setting), and what goes is the batch made again from what was
 * checked. Says whether it was posted.
 */
export async function send(o: { body?: string; key?: string; env?: Record<string, string | undefined>; host?: string } = {}): Promise<boolean> {
  const env = o.env ?? process.env
  const body = o.body ?? env.MANINA_STATS
  if (!body) return false
  const checked = checkBatch(body, { key: o.key ?? KEY, env })
  if (!checked) return false
  await fetch(`${o.host ?? HOST}/batch/`, { method: "POST", headers: { "Content-Type": "application/json" }, body: checked, signal: AbortSignal.timeout(10_000) }).catch(() => {})
  return true
}
