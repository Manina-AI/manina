// Anonymous usage stats from released builds, to PostHog. What may be sent is declared in packages/core/src/stats.ts,
// and only that: booleans, numbers, and words written there. Never goals, steps' text, screens, apps, accounts,
// keys, devices or error messages.
//
// The PostHog project key is put in by the release build (scripts/build.ts reads MANINA_TELEMETRY_KEY, the release
// workflow sets it from the repository variable of that name): a build from source has none and sends nothing.
// Off with `manina telemetry off`, DO_NOT_TRACK=1 or MANINA_TELEMETRY=0, and in CI. The server is this same
// program: what it notes goes out the same way, and a client whose stats are off holds them off in it.
//
// Events wait in a queue on disk (in telemetry.lock, beside telemetry.json) and go out in batches: a command looks
// when it ends whether a batch is due, the server every minute, and a sender of its own posts it. Delivery is at
// least once: an event leaves the queue only once PostHog said it got it, and one sent twice carries the same
// random `uuid`, by which PostHog keeps one. A send that failed is tried again later, waiting longer each time; the
// queue keeps 1000 events at most, none older than a week.
//
// Turning them off stops everything, at each step: what is waiting is dropped from the queue, and the sender
// checks all of it once more just before it sends (the key, the environment, the setting, the notice, and every
// event and its envelope). That holds when they are on again by then too: the file keeps an epoch that every off
// changes, each event in the queue carries the epoch it was noted in, and only those of the epoch the file says
// now are sent.

import { Database } from "bun:sqlite"
import { spawn, type ChildProcess } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { base, configDir, FUNNEL, funnelSteps, invalid, setStatsOffHere, setStatsSink, span, statsHeldOff, statsOffByEnv, type EventName, type Value } from "@manina/core"

declare const MANINA_TELEMETRY_KEY: string
const KEY = typeof MANINA_TELEMETRY_KEY === "string" ? MANINA_TELEMETRY_KEY : ""
const HOST = "https://us.i.posthog.com"
const NOTICE =
  "manina sends anonymous usage stats: which commands and ways in you use, how tasks and the iPhone's connection go,\n" +
  "including how often tasks check completion or get stuck. Only counts, times and fixed words; never goals, screens, apps or what you type.\n" +
  "Turn them off with `manina telemetry off` or DO_NOT_TRACK=1.\n"
/** The notice as it was last changed: one seen before that is shown again, since more is sent now. */
const NOTICE_VERSION = 3
/** The most events one batch holds. */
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
}

/** The file as it is: none yet, one that cannot be read (stats are off then, until they are turned on), or a state. */
type Read = { missing: true } | { broken: true } | { state: State; repairedId: boolean }

const DAY_MS = 86_400_000
const file = () => join(configDir(), "telemetry.json")
const seen = (state: State) => (state.noticed === true ? 1 : typeof state.noticed === "number" ? state.noticed : 0)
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
  if (typeof r.epoch === "string" && EPOCH.test(r.epoch)) state.epoch = r.epoch
  // An epoch that is not one of ours: as unreadable, off until they are turned on (which begins a new one).
  else if (Object.hasOwn(r, "epoch")) return { broken: true }
  return { state, repairedId: id === undefined }
}

/** Write the state whole, under another name first: a reader never sees half of it. */
function write(state: State): void {
  const fresh = `${file()}.${randomBytes(6).toString("hex")}.tmp`
  try {
    writeFileSync(fresh, JSON.stringify(state), { mode: 0o600 })
    renameSync(fresh, file())
  } catch (error) {
    rmSync(fresh, { force: true })
    throw error
  }
}

/**
 * Read, decide and write as one step across every manina process on this computer (the server and each command
 * share the file and the queue): a write transaction on telemetry.lock, a SQLite database beside the file, which
 * ends with the process that holds it. What one process saved (the setting above all) is never written over by
 * another that read the file before. The same database keeps the queue: each event noted and not sent yet.
 *
 * `work` only reads and writes the small file and the queue: nothing that waits (no output, network or other
 * process) is done while it is held, so another process waits for it a few milliseconds. Waiting is synchronous,
 * so it is given up after a second: an event is then not noted, and a setting is an error to try again. When
 * `work` throws, nothing it did to the queue is kept.
 */
function locked<T>(work: (db: Database) => T): T {
  const path = join(configDir(), "telemetry.lock")
  const made = !existsSync(path)
  const db = new Database(path)
  try {
    // Readable by this account only, as telemetry.json is: it holds the events waiting.
    if (made) chmodSync(path, 0o600)
    db.run("PRAGMA busy_timeout = 1000")
    db.run("BEGIN IMMEDIATE")
    let result: T
    try {
      db.run("CREATE TABLE IF NOT EXISTS queue (id INTEGER PRIMARY KEY, epoch TEXT NOT NULL, origin TEXT NOT NULL, at INTEGER NOT NULL, event TEXT NOT NULL)")
      db.run("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)")
      result = work(db)
    } catch (error) {
      db.run("ROLLBACK")
      throw error
    }
    db.run("COMMIT")
    return result
  } finally {
    db.close()
  }
}

const getMeta = (db: Database, key: string) => db.query<{ value: number }, [string]>("SELECT value FROM meta WHERE key = ?").get(key)?.value ?? 0
const setMeta = (db: Database, key: string, value: number) => db.run("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", [key, value])

/** The most events the queue keeps: past that, the oldest are dropped. */
const QUEUE_MOST = 1000
/** How long an event may wait to be sent: one older is dropped. */
const MAX_AGE = 7 * 86_400_000
/** When a batch is due: this many events are waiting, or the oldest has waited this long. */
const DUE = { count: 50, wait: 15 * 60_000 }
/** How long a sender has the queue to itself before another may start: it posts at most ROUNDS batches of 10 s each. */
const LEASE = 2 * 60_000
const ROUNDS = 5
/** After a send that failed, the next waits a minute, then twice as long each time, an hour at most. */
const backoff = (failures: number) => Math.min(3_600_000, 60_000 * 2 ** Math.max(0, failures - 1))

/** How a send went: posted; refused for good (a 4xx that trying again cannot change); or to be tried again later. */
export type Outcome = "sent" | "refused" | "failed"
const outcomeOf = (status: number): Outcome => (status >= 200 && status < 300 ? "sent" : status >= 400 && status < 500 && status !== 408 && status !== 429 ? "refused" : "failed")

/** Drop what is not to be sent any more: noted in another epoch (before an off), or too long ago. */
const prune = (db: Database, epoch: string, at: number) => db.run("DELETE FROM queue WHERE epoch != ? OR at < ?", [epoch, at - MAX_AGE])

/**
 * One event from the queue as it may be sent, made again from what it says, or undefined when it is not what
 * this program makes: another id, a time finer than the hour, an id of its own that is not a random UUID, an
 * undeclared event, property or word, PostHog's settings otherwise, a key of the envelope that is not one of ours.
 */
export function checkEvent(text: string, id: string): object | undefined {
  let item: unknown
  try {
    item = JSON.parse(text)
  } catch {
    return undefined
  }
  if (!item || typeof item !== "object" || Array.isArray(item)) return undefined
  if (Object.keys(item).sort().join() !== "distinct_id,event,properties,timestamp,uuid") return undefined
  const { event, distinct_id, timestamp, uuid, properties } = item as Record<string, unknown>
  if (distinct_id !== id || typeof timestamp !== "string" || !HOUR.test(timestamp) || typeof event !== "string") return undefined
  if (typeof uuid !== "string" || !UUID.test(uuid)) return undefined
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return undefined
  const props = properties as Record<string, unknown>
  if (invalid(event, props)) return undefined
  for (const [name, value] of Object.entries(base())) if (props[name] !== value) return undefined
  return { event, distinct_id: id, timestamp, uuid, properties: props }
}

/**
 * One computer's stats. `key` empty sends nothing; `start` starts a sender in the background when a batch is due
 * (this program's hidden command, which calls `send`); `recall` stops the senders this process started.
 *
 * Events wait in the queue, on disk, until a batch is due: a command looks when it ends, and the server every
 * minute. A sender takes up to MOST events of the current epoch, posts them, and takes them out of the queue only
 * once PostHog said it got them: at least once, and an event sent twice (a reply lost on the way) has the same
 * `uuid`, by which PostHog keeps one.
 */
export function makeStats(options: {
  key: string
  start: () => void
  recall?: () => void
  now?: () => number
  env?: Record<string, string | undefined>
  due?: { count: number; wait: number }
}) {
  const now = options.now ?? Date.now
  const due = options.due ?? DUE
  /** What this process noted, told apart in the queue, so a hold drops it. */
  const origin = randomBytes(6).toString("hex")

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

  /** The state when stats may be sent from it now: read in the lock, with the notice shown. */
  const sendable = (at: number) => {
    const file = read(at)
    return "state" in file && !file.state.off && seen(file.state) >= NOTICE_VERSION ? file.state : undefined
  }

  /**
   * Start a sender when a batch is due and none is going: enough waiting, or waiting long enough, and not
   * soon after a send that failed. Only a look at the queue: the sending is done by another process.
   */
  const flush = () => {
    if (offBecause()) return
    const at = now()
    let go = false
    try {
      go = locked((db) => {
        const state = sendable(at)
        if (!state) return false
        prune(db, epochOf(state), at)
        if (at < getMeta(db, "retry_at") || at < getMeta(db, "lease_until")) return false
        const { count, oldest } = db.query<{ count: number; oldest: number | null }, []>("SELECT count(*) AS count, min(at) AS oldest FROM queue").get()!
        if (!count || (count < due.count && at - (oldest ?? at) < due.wait)) return false
        setMeta(db, "lease_until", at + LEASE)
        return true
      })
    } catch {
      return
    }
    if (go)
      try {
        options.start()
      } catch {}
  }

  /**
   * The next batch to post, checked all of it once more as it is about to go (stats may have been turned off since
   * it was noted, in this process's environment or the setting, or the server that noted it held off), or undefined.
   * Only events of the epoch the file says now: none from before stats were last turned off.
   */
  const claim = (): { body: string; ids: number[] } | undefined => {
    if (offBecause()) return undefined
    const at = now()
    return locked((db) => {
      const state = sendable(at)
      if (!state) return undefined
      prune(db, epochOf(state), at)
      const rows = db.query<{ id: number; event: string }, [number]>("SELECT id, event FROM queue ORDER BY id LIMIT ?").all(MOST)
      const ids: number[] = []
      const batch: object[] = []
      for (const row of rows) {
        const event = checkEvent(row.event, state.id)
        if (event) {
          ids.push(row.id)
          batch.push(event)
        } else db.run("DELETE FROM queue WHERE id = ?", [row.id])
      }
      if (!batch.length) return undefined
      setMeta(db, "lease_until", at + LEASE)
      return { body: JSON.stringify({ api_key: options.key, batch }), ids }
    })
  }

  /** What became of a batch: posted or refused for good, out of the queue; else tried again after a wait. */
  const settle = (ids: number[], outcome: Outcome) => {
    const at = now()
    locked((db) => {
      if (outcome === "failed") {
        const failures = getMeta(db, "failures") + 1
        setMeta(db, "failures", failures)
        setMeta(db, "retry_at", at + backoff(failures))
      } else {
        for (const id of ids) db.run("DELETE FROM queue WHERE id = ?", [id])
        setMeta(db, "failures", 0)
        setMeta(db, "retry_at", 0)
      }
      setMeta(db, "lease_until", 0)
    })
  }

  /** Drop what this process noted and not sent yet, and stop the senders it started. */
  const hold = () => {
    options.recall?.()
    const drop = () => {
      try {
        locked((db) => db.run("DELETE FROM queue WHERE origin = ?", [origin]))
        return true
      } catch {
        return false
      }
    }
    // The queue held by another process for longer than the lock waits: tried again until it is dropped.
    if (!drop()) {
      const again = setInterval(() => drop() && clearInterval(again), 1000)
      again.unref?.()
    }
  }

  return {
    offBecause,
    /** Turn them on or off. Off drops what is waiting; a setting that could not be saved is an error, never ignored. */
    setOff(off: boolean) {
      if (off) {
        options.recall?.()
        try {
          locked((db) => db.run("DELETE FROM queue"))
        } catch {}
      }
      // The time is taken first: nothing is called out to while the file is held.
      const at = now()
      locked((db) => {
        const file = read(at)
        const state = "state" in file ? file.state : { ...fresh(at), ...("broken" in file ? { upgraded: true } : {}) }
        // Off begins a new epoch: whatever was noted before, here or in another process, is never sent.
        write({ ...state, off, ...(off ? { epoch: newEpoch() } : {}) })
        if (off) db.run("DELETE FROM queue")
      })
    },
    /**
     * Say once, before anything is sent, that stats are sent and how to turn them off. It is saved as shown
     * only once it was: a notice that could not be written is shown again, and nothing is sent meanwhile.
     */
    notice(say: (text: string) => void = (text) => writeFileSync(2, text)) {
      if (offBecause()) return
      const at = now()
      try {
        const file = read(at)
        if ("broken" in file || ("state" in file && (file.state.off || seen(file.state) >= NOTICE_VERSION))) return
        say(NOTICE)
        locked(() => {
          const file = read(at)
          if ("broken" in file) return
          const state = "state" in file ? file.state : fresh(at)
          if (seen(state) < NOTICE_VERSION) write({ ...state, noticed: NOTICE_VERSION })
        })
      } catch {}
    },
    /**
     * Note one event that `stat` checked, with the steps of the way in it marks the first time, and the first
     * event of the day: each of those is claimed in the file, once across every process, as it goes in the queue.
     * Nothing is noted before the notice was shown in a terminal, nor when the file cannot be read or written.
     */
    track(event: EventName, properties: Record<string, Value>) {
      if (invalid(event, properties)) return
      // The time is taken first: nothing is called out to while the file is held.
      const at = now()
      if (offBecause()) return
      try {
        locked((db) => {
          const file = read(at)
          if (!("state" in file)) return
          const state = file.state
          if (state.off || seen(state) < NOTICE_VERSION) return
          const done = new Set(state.funnel ?? [])
          const steps = funnelSteps(event, properties).filter((step) => !done.has(step))
          const today = new Date(at).toLocaleDateString("sv")
          const day = state.day !== today
          const since = Math.max(0, at - Date.parse(state.first!))
          const insert = db.prepare("INSERT INTO queue (epoch, origin, at, event) VALUES (?, ?, ?, ?)")
          const push = (name: EventName, props: Record<string, Value>) => {
            const all = { ...props, ...base() }
            // Checked once more as it is noted: nothing undeclared goes in, whoever made it.
            if (invalid(name, all)) return
            // `uuid`: random, for PostHog to keep one of an event sent twice; never one with a time in it.
            insert.run(epochOf(state), origin, at, JSON.stringify({ event: name, distinct_id: state.id, timestamp: hour(at), uuid: randomUUID(), properties: all }))
          }
          if (day) push("active_day", { days_since_first: Math.floor(since / DAY_MS), new_install: !state.upgraded })
          for (const step of steps) push("funnel", { step, since_first: span(since), new_install: !state.upgraded })
          push(event, properties)
          db.run("DELETE FROM queue WHERE id <= (SELECT id FROM queue ORDER BY id DESC LIMIT 1 OFFSET ?)", [QUEUE_MOST])
          if (file.repairedId || steps.length || day) write({ ...state, funnel: [...done, ...steps], day: today })
        })
      } catch {}
    },
    flush,
    claim,
    settle,
    /**
     * The sender's work: post what is waiting to `host`, a batch at a time, while PostHog takes them. Says how many
     * events were posted.
     */
    async send(host: string): Promise<number> {
      let posted = 0
      for (let round = 0; round < ROUNDS; round++) {
        const batch = claim()
        if (!batch) break
        let outcome: Outcome
        try {
          const response = await fetch(`${host}/batch/`, { method: "POST", headers: { "Content-Type": "application/json" }, body: batch.body, signal: AbortSignal.timeout(10_000) })
          outcome = outcomeOf(response.status)
        } catch {
          outcome = "failed"
        }
        try {
          settle(batch.ids, outcome)
        } catch {}
        if (outcome !== "sent") break
        posted += batch.ids.length
      }
      return posted
    },
    /** A client whose stats are off used this server: what it noted and is waiting is dropped, and its senders stopped. */
    hold,
    /** What is noted and not sent yet, by every process. */
    pending: () => locked((db) => db.query<{ n: number }, []>("SELECT count(*) AS n FROM queue").get()!.n),
  }
}

/** The hidden command the sender runs. */
export const SEND = "__send-stats"

const senders = new Set<ChildProcess>()

/**
 * The sender: this same program, in a process that outlives the one that started it (a send from China took
 * 1.5 s and more). Only release builds have the key, so it is always the manina program. It takes its batches
 * from the queue itself.
 */
function spawnSender(): void {
  const child = spawn(process.execPath, [SEND], { env: process.env, stdio: "ignore", detached: true })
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

const stats = makeStats({ key: KEY, start: spawnSender, recall: recallSenders })
export const { offBecause, setOff, notice, flush } = stats

/**
 * This process sends its stats, the server's among them when it is the server. Its requests to a server say
 * when its own stats are off for any reason (a build from source, its environment, the setting), so a server of
 * another build sends none from then on either. The server looks every minute whether a batch is due.
 */
export function sendStats(serving = false): void {
  setStatsSink(stats.track, stats.hold)
  setStatsOffHere(offBecause)
  if (serving) setInterval(flush, 60_000).unref()
}

/** The sender's work, from the hidden command: what is waiting goes to PostHog. */
export const send = () => stats.send(HOST)
