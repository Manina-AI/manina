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
// One sender posts at a time: it holds a lock of its own (telemetry.send) from before it takes a batch until it is
// done with it, and the lock ends with its process. Turning stats off is immediate. Off is saved first, then waits
// for that lock: a sender posting then sees the change within a tenth of a second and ends its process, and one
// starting after it checks everything again inside the lock (the key, the environment, the setting, the notice,
// the epoch, and every event and its envelope). So once `manina telemetry off` returns, nothing more leaves. The
// file keeps an epoch that every off changes and each event carries the epoch it was noted in: nothing noted before
// an off is sent, even when stats are on again by then. A server held off by a client marks what it noted as never
// to be sent, in a file of its own (where a busy queue cannot hide it), and waits for that lock the same way.

import { Database } from "bun:sqlite"
import { spawn } from "node:child_process"
import { randomBytes, randomUUID } from "node:crypto"
import { chmodSync, closeSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { base, configDir, FUNNEL, funnelSteps, invalid, setStatsOffHere, setStatsSink, span, statsHeldOff, statsOffByEnv, type EventName, type Value } from "@manina/core"

declare const MANINA_TELEMETRY_KEY: string
const KEY = typeof MANINA_TELEMETRY_KEY === "string" ? MANINA_TELEMETRY_KEY : ""
const HOST = "https://us.i.posthog.com"
const NOTICE =
  "manina sends anonymous usage stats: which commands and ways in you use, how tasks and the iPhone's connection go,\n" +
  "including how often tasks check completion or get stuck. Only counts, times, random ids and fixed words; never goals, screens, apps or what you type.\n" +
  "Turn them off with `manina telemetry off` or DO_NOT_TRACK=1.\n"
/** The notice as it was last changed: one seen before that is shown again, since more is sent now (4: each event's `uuid`). */
const NOTICE_VERSION = 4
/** The most events one batch holds. */
const MOST = 200

/** The id is a random UUID (version 4) made here, nothing else: anything else in the file is replaced by a new one. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
/** A version of this program, as an event noted by another one (before an upgrade) says. */
const VERSION_SHAPE = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9a-z.]{1,24})?$/

/**
 * When an event happened, to the hour: enough for the counts per day the stats are read as (in any time zone a
 * whole number of hours from UTC), and the spans of the way in are measured here, not from these times.
 */
export const hour = (ms: number) => new Date(Math.floor(ms / 3_600_000) * 3_600_000).toISOString()
const HOUR = /^\d{4}-\d\d-\d\dT\d\d:00:00\.000Z$/

/**
 * telemetry.json in the config dir: a random id that names this computer to PostHog, the choices made, and when
 * the first run was and whether that was before this file said so (an upgrade). What was counted once (the steps of
 * the way in, the last day anything was) is kept with the queue, so an event and its mark are kept or lost together;
 * an older version kept it here, and it is read from here until the queue has its own.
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

/**
 * The file as it is: none yet, one that cannot be read (stats are off then, until they are turned on), or a state,
 * with whether it was made good here (a new id or first run) and is to be written.
 */
type Read = { missing: true } | { broken: true } | { state: State; repaired: boolean }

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
  const first = typeof r.first === "string" && Number.isFinite(Date.parse(r.first))
  if (first) state.first = r.first as string
  // Made by a version that did not count from the first run: an upgrade, counted from now.
  else Object.assign(state, { first: new Date(now).toISOString(), upgraded: true })
  if (r.upgraded === true) state.upgraded = true
  if (Array.isArray(r.funnel)) state.funnel = r.funnel.filter((step): step is string => (FUNNEL as readonly unknown[]).includes(step))
  if (typeof r.day === "string") state.day = r.day
  if (typeof r.epoch === "string" && EPOCH.test(r.epoch)) state.epoch = r.epoch
  // An epoch that is not one of ours: as unreadable, off until they are turned on (which begins a new one).
  else if (Object.hasOwn(r, "epoch")) return { broken: true }
  return { state, repaired: id === undefined || !first }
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
 * A SQLite database in the config dir, waiting `wait` ms at most for another process's lock. Readable by this
 * account only, as telemetry.json is: made so, and made so again before anything is put in it when an older version
 * left it readable by others (SQLite makes its journal files with the same mode).
 */
function open(name: string, wait: number): Database {
  const path = join(configDir(), name)
  closeSync(openSync(path, "a", 0o600))
  if (process.platform !== "win32" && (statSync(path).mode & 0o077) !== 0) chmodSync(path, 0o600)
  const db = new Database(path)
  try {
    db.run(`PRAGMA busy_timeout = ${wait}`)
  } catch (error) {
    db.close()
    throw error
  }
  return db
}

/**
 * Read, decide and write as one step across every manina process on this computer (the server and each command
 * share the file and the queue): a write transaction on telemetry.lock, a SQLite database beside the file, which
 * ends with the process that holds it. What one process saved (the setting above all) is never written over by
 * another that read the file before. The same database keeps the queue and what was counted once.
 *
 * `work` only reads and writes the small file and the queue: nothing that waits (no output, network or other
 * process) is done while it is held, so another process waits for it a few milliseconds. Waiting is synchronous,
 * so it is given up after a second: an event is then not noted, and a setting is an error to try again. When
 * `work` or the commit fails, nothing it did to the queue is kept; the database is closed either way, its statements
 * with it, so no file stays open.
 */
function locked<T>(work: (db: Database) => T): T {
  const db = open("telemetry.lock", 1000)
  try {
    // A commit writes a few lines to a log beside it and waits for no disk; one that a crash cuts short is not kept.
    // Several processes making the file at once: SQLite refuses the switch at once rather than waiting for it.
    for (let tries = 0; ; tries++)
      try {
        db.run("PRAGMA journal_mode = WAL")
        break
      } catch (error) {
        if ((error as { code?: string }).code !== "SQLITE_BUSY" || tries >= 100) throw error
        Bun.sleepSync(10)
      }
    db.run("PRAGMA synchronous = NORMAL")
    db.run("BEGIN IMMEDIATE")
    try {
      db.run("CREATE TABLE IF NOT EXISTS events (uuid TEXT PRIMARY KEY, epoch TEXT NOT NULL, origin TEXT NOT NULL, at INTEGER NOT NULL, event TEXT NOT NULL)")
      db.run("CREATE TABLE IF NOT EXISTS marks (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
      const result = work(db)
      db.run("COMMIT")
      return result
    } catch (error) {
      try {
        db.run("ROLLBACK")
      } catch {}
      throw error
    }
  } finally {
    db.close()
  }
}

/**
 * The sender's lock: a write transaction on telemetry.send, an empty SQLite database, held by the one process that
 * posts for as long as it posts, and ended with that process. Throws when another holds it after `wait` ms.
 */
function sending(wait: number): Database {
  const db = open("telemetry.send", wait)
  try {
    db.run("BEGIN IMMEDIATE")
  } catch (error) {
    db.close()
    throw error
  }
  return db
}

/** Whether a sender is posting now. */
function posting(): boolean {
  try {
    sending(0).close()
    return false
  } catch {
    return true
  }
}

/**
 * The servers held off by a client: a file each, named for what that server noted (its origin), made at once where
 * no busy queue can stop it. What they noted is never sent; each file goes once the queue had none of it left.
 */
const heldDir = () => join(configDir(), "telemetry.held")
const held = (): string[] => {
  try {
    return readdirSync(heldDir())
  } catch {
    return []
  }
}

const mark = <T>(db: Database, key: string): T | undefined => {
  const row = db.query<{ value: string }, [string]>("SELECT value FROM marks WHERE key = ?").get(key)
  return row ? (JSON.parse(row.value) as T) : undefined
}
const setMark = (db: Database, key: string, value: unknown) => db.run("INSERT OR REPLACE INTO marks (key, value) VALUES (?, ?)", [key, JSON.stringify(value)])

/** The most events the queue keeps: past that, the oldest are dropped. */
const QUEUE_MOST = 1000
/** How long an event may wait to be sent: one older is dropped. */
const MAX_AGE = 7 * 86_400_000
/** When a batch is due: this many events are waiting, or the oldest has waited this long. */
const DUE = { count: 50, wait: 15 * 60_000 }
/** A sender posts at most ROUNDS batches, of TIMEOUT ms each at most, and its process ends after LIFE ms whatever it does. */
const ROUNDS = 5
const TIMEOUT = 10_000
const LIFE = 60_000
/** How often a sender looks, while a batch is on its way, whether stats were turned off or held off meanwhile. */
const WATCH = 100
/** How long off and a hold wait for a sender to see them and stop: a tenth of a second, unless its process hangs. */
const STOP_WAIT = { off: 15_000, hold: 3_000 }
/** After a send that failed, the next waits a minute, then twice as long each time, an hour at most. */
const backoff = (failures: number) => Math.min(3_600_000, 60_000 * 2 ** Math.max(0, failures - 1))

/** How a send went: posted; refused for good (a 4xx that trying again cannot change); or to be tried again later. */
export type Outcome = "sent" | "refused" | "failed"
const outcomeOf = (status: number): Outcome => (status >= 200 && status < 300 ? "sent" : status >= 400 && status < 500 && status !== 408 && status !== 429 ? "refused" : "failed")

/**
 * Drop what is not to be sent any more: noted in another epoch (before an off), too long ago, or by a server that
 * was held off. A server's mark goes once none of what it noted can be left (older than any event kept).
 */
function prune(db: Database, epoch: string, at: number, marks = held()): void {
  db.run("DELETE FROM events WHERE epoch != ? OR at < ?", [epoch, at - MAX_AGE])
  for (const origin of marks) {
    db.run("DELETE FROM events WHERE origin = ?", [origin])
    try {
      const path = join(heldDir(), origin)
      if (statSync(path).mtimeMs < Date.now() - MAX_AGE) rmSync(path, { force: true })
    } catch {}
  }
}

/**
 * One event from the queue as it may be sent, made again from what it says, or undefined when it is not what
 * this program makes: another id, a time finer than the hour, an id of its own that is not a random UUID, an
 * undeclared event, property or word, PostHog's settings otherwise, a key of the envelope that is not one of ours.
 * An event noted by another version of this program (before an upgrade) is sent with the version it says, when
 * that has a version's shape and the rest is declared in this one.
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
  if (typeof props.version !== "string" || !VERSION_SHAPE.test(props.version)) return undefined
  const here: Record<string, unknown> = { ...props, version: base().version }
  if (invalid(event, here)) return undefined
  for (const [name, value] of Object.entries(base())) if (here[name] !== value) return undefined
  return { event, distinct_id: id, timestamp, uuid, properties: props }
}

/** A batch a sender took: what it posts, each event's uuid, and what it was checked against. */
export interface Batch {
  body: string
  uuids: string[]
  id: string
  epoch: string
  held: string[]
}

/**
 * One computer's stats. `key` empty sends nothing; `start` starts a sender in the background when a batch is due
 * (this program's hidden command, which calls `send`).
 *
 * Events wait in the queue, on disk, until a batch is due: a command looks when it ends, and the server every
 * minute. A sender takes up to MOST events of the current epoch, posts them, and takes them out of the queue only
 * once PostHog said it got them: at least once, and an event sent twice (a reply lost on the way) has the same
 * `uuid`, by which PostHog keeps one.
 */
export function makeStats(options: { key: string; start: () => void; now?: () => number; env?: Record<string, string | undefined>; due?: { count: number; wait: number } }) {
  const now = options.now ?? Date.now
  const env = options.env ?? process.env
  const due = options.due ?? DUE
  /** What this process noted, told apart in the queue, so a hold drops it. */
  const origin = randomBytes(6).toString("hex")
  /** This process was held off and has marked what it noted. */
  let holding = false

  /** Why stats are not sent, or undefined when they are. */
  const offBecause = (): string | undefined => {
    if (!options.key) return "this build has no stats key (a build from source)"
    const off = statsOffByEnv(env)
    if (off) return off
    const file = read(now())
    if ("broken" in file) return "telemetry.json in the config dir could not be read (`manina telemetry on` writes it again)"
    if ("state" in file && file.state.off) return "turned off with `manina telemetry off`"
    if (statsHeldOff()) return "a client whose stats are off used this server"
    return undefined
  }

  /** The state when stats may be sent from it now, with the notice shown. */
  const sendable = (at: number) => {
    if (!options.key || statsOffByEnv(env) || statsHeldOff()) return undefined
    const file = read(at)
    return "state" in file && !file.state.off && seen(file.state) >= NOTICE_VERSION ? file.state : undefined
  }

  /** Whether a batch is due: enough waiting, or waiting long enough, and not soon after a send that failed. */
  const isDue = (db: Database, at: number) => {
    if (at < (mark<number>(db, "retry_at") ?? 0)) return false
    const { count, oldest } = db.query<{ count: number; oldest: number | null }, []>("SELECT count(*) AS count, min(at) AS oldest FROM events").get()!
    return count > 0 && (count >= due.count || at - (oldest ?? at) >= due.wait)
  }

  /** Start a sender when a batch is due and none is posting. Only a look at the queue: the sending is done by another process. */
  const flush = () => {
    if (offBecause()) return
    const at = now()
    let go = false
    try {
      go = locked((db) => {
        const state = sendable(at)
        if (!state) return false
        prune(db, epochOf(state), at)
        return isDue(db, at)
      })
    } catch {
      return
    }
    if (go && !posting())
      try {
        options.start()
      } catch {}
  }

  /**
   * The next batch to post, checked all of it once more as it is about to go, or undefined: only by the sender,
   * holding its lock. The first of a sender's batches only when one is due (`due`): a sender started by anything
   * else (an older server) posts nothing early. Only events of the epoch the file says now: none from before stats
   * were last turned off, nor any a held server noted.
   */
  const claim = (due: boolean): Batch | undefined => {
    const at = now()
    return locked((db) => {
      const state = sendable(at)
      if (!state) return undefined
      // The marks as they are now, both to drop what they cover and for the sender to stop at any made after.
      const marks = held()
      prune(db, epochOf(state), at, marks)
      if (due && !isDue(db, at)) return undefined
      const rows = db.query<{ uuid: string; event: string }, [number]>("SELECT uuid, event FROM events ORDER BY at, rowid LIMIT ?").all(MOST)
      const uuids: string[] = []
      const batch: object[] = []
      for (const row of rows) {
        const event = checkEvent(row.event, state.id)
        if (event && (event as { uuid: string }).uuid === row.uuid) {
          uuids.push(row.uuid)
          batch.push(event)
        } else db.run("DELETE FROM events WHERE uuid = ?", [row.uuid])
      }
      if (!batch.length) return undefined
      return { body: JSON.stringify({ api_key: options.key, batch }), uuids, id: state.id, epoch: epochOf(state), held: marks }
    })
  }

  /**
   * Whether a batch may no longer go: stats were turned off (here, in the file, or off and on again: another
   * epoch), or a server was held off since it was taken (any, not only one whose events it holds: the hold waits
   * for this sender, so it stops at once).
   */
  const revoked = (batch: Batch) => {
    const state = sendable(now())
    return !state || state.id !== batch.id || epochOf(state) !== batch.epoch || held().some((origin) => !batch.held.includes(origin))
  }

  /**
   * What became of a batch: posted or refused for good, out of the queue, each event by its uuid and only in the
   * epoch it was taken in; else tried again after a wait. Only by the sender that took it, still holding its lock.
   */
  const settle = (batch: Batch, outcome: Outcome) => {
    const at = now()
    locked((db) => {
      if (outcome === "failed") {
        const failures = (mark<number>(db, "failures") ?? 0) + 1
        setMark(db, "failures", failures)
        setMark(db, "retry_at", at + backoff(failures))
        return
      }
      for (const uuid of batch.uuids) db.run("DELETE FROM events WHERE uuid = ? AND epoch = ?", [uuid, batch.epoch])
      setMark(db, "failures", 0)
      setMark(db, "retry_at", 0)
    })
  }

  /**
   * Post one batch, looking every WATCH ms while it is on its way whether it may still go: when not, `stop` (the
   * sender's process ends, and its connection with it) and the request is given up. A redirect is not followed.
   */
  const post = async (host: string, batch: Batch, stop: () => void): Promise<Outcome | "revoked"> => {
    const given = new AbortController()
    const watch = setInterval(() => {
      if (!revoked(batch)) return
      stop()
      given.abort()
    }, WATCH)
    try {
      const response = await fetch(`${host}/batch/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: batch.body,
        redirect: "manual",
        signal: AbortSignal.any([given.signal, AbortSignal.timeout(TIMEOUT)]),
      })
      return given.signal.aborted ? "revoked" : outcomeOf(response.status)
    } catch {
      return given.signal.aborted ? "revoked" : "failed"
    } finally {
      clearInterval(watch)
    }
  }

  /** Drop what this process noted and not sent yet, from now on and after it ends, whichever process would send it. */
  const hold = () => {
    // Nothing was noted here when stats were off from the start.
    if (holding || !options.key || statsOffByEnv(env)) return
    holding = true
    const path = join(heldDir(), origin)
    try {
      mkdirSync(heldDir(), { recursive: true, mode: 0o700 })
      writeFileSync(path, "")
    } catch {}
    // A sender posting now sees the mark and stops; then what this process noted goes from the queue, and the mark
    // with it. When the queue is busy, the mark stays and the next sender drops it all.
    let lock: Database | undefined
    try {
      lock = sending(STOP_WAIT.hold)
      locked((db) => db.run("DELETE FROM events WHERE origin = ?", [origin]))
      rmSync(path, { force: true })
    } catch {
    } finally {
      lock?.close()
    }
  }

  return {
    offBecause,
    /**
     * Turn them on or off. Off is saved first, whatever the queue is like (when the lock cannot be had, the file is
     * written all the same); then it waits for a sender posting now to stop, and drops what is waiting. A setting
     * that could not be saved is an error, never ignored.
     */
    setOff(off: boolean) {
      // The time is taken first: nothing is called out to while the file is held.
      const at = now()
      const save = () => {
        const file = read(at)
        const state = "state" in file ? file.state : { ...fresh(at), ...("broken" in file ? { upgraded: true } : {}) }
        // Off begins a new epoch: whatever was noted before, here or in another process, is never sent.
        write({ ...state, off, ...(off ? { epoch: newEpoch() } : {}) })
      }
      try {
        locked(save)
      } catch (error) {
        if (!off) throw error
        save()
      }
      if (!off) return
      // A lock that cannot be had for another reason (the file unreadable) is one no sender has either.
      let lock: Database | undefined
      try {
        lock = sending(STOP_WAIT.off)
      } catch (error) {
        if ((error as { code?: string }).code === "SQLITE_BUSY") throw new Error("stats are off, but a sender that was posting has not stopped yet")
      }
      try {
        locked((db) => db.run("DELETE FROM events"))
      } catch {
      } finally {
        lock?.close()
      }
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
     * event of the day: each of those is marked in the queue's database in the same transaction that queues it,
     * once across every process. Nothing is noted before the notice was shown in a terminal, nor when the file
     * cannot be read or written.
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
          // Counted in telemetry.json by an older version until the queue has marks of its own.
          const done = new Set(mark<string[]>(db, "funnel") ?? state.funnel ?? [])
          const steps = funnelSteps(event, properties).filter((step) => !done.has(step))
          const today = new Date(at).toLocaleDateString("sv")
          const day = (mark<string>(db, "day") ?? state.day) !== today
          const since = Math.max(0, at - Date.parse(state.first!))
          const push = (name: EventName, props: Record<string, Value>) => {
            const all = { ...props, ...base() }
            // Checked once more as it is noted: nothing undeclared goes in, whoever made it.
            if (invalid(name, all)) return
            // `uuid`: random, for PostHog to keep one of an event sent twice; never one with a time in it.
            const uuid = randomUUID()
            const text = JSON.stringify({ event: name, distinct_id: state.id, timestamp: hour(at), uuid, properties: all })
            db.run("INSERT INTO events (uuid, epoch, origin, at, event) VALUES (?, ?, ?, ?, ?)", [uuid, epochOf(state), origin, at, text])
          }
          if (day) push("active_day", { days_since_first: Math.floor(since / DAY_MS), new_install: !state.upgraded })
          for (const step of steps) push("funnel", { step, since_first: span(since), new_install: !state.upgraded })
          push(event, properties)
          db.run("DELETE FROM events WHERE rowid IN (SELECT rowid FROM events ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET ?)", [QUEUE_MOST])
          if (day) setMark(db, "day", today)
          if (steps.length) setMark(db, "funnel", [...done, ...steps])
          if (file.repaired) write(state)
        })
        holding = false
      } catch {}
    },
    flush,
    claim,
    settle,
    /**
     * The sender's work: post what is waiting to `host`, a batch at a time, while PostHog takes them, holding the
     * sender's lock throughout (another sender started meanwhile finds it held and ends). `stop` is called when
     * stats were turned off or held off while a batch was on its way. Says how many events were posted.
     */
    async send(host: string, stop: () => void = () => {}): Promise<number> {
      // Started by an older server, with a batch of its own made the old way: that batch is not sent, nor the queue.
      if (env.MANINA_STATS !== undefined) return 0
      let lock: Database
      try {
        lock = sending(0)
      } catch {
        return 0
      }
      let posted = 0
      try {
        for (let round = 0; round < ROUNDS; round++) {
          const batch = claim(round === 0)
          if (!batch) break
          const outcome = await post(host, batch, stop)
          if (outcome === "revoked") break
          settle(batch, outcome)
          if (outcome !== "sent") break
          posted += batch.uuids.length
        }
      } catch {
      } finally {
        lock.close()
      }
      return posted
    },
    /** A client whose stats are off used this server: what it noted is never sent, and a sender posting now stops. */
    hold,
    /** What is noted and not sent yet, by every process. */
    pending: () => locked((db) => db.query<{ n: number }, []>("SELECT count(*) AS n FROM events").get()!.n),
  }
}

/** The hidden command the sender runs. */
export const SEND = "__send-stats"

/**
 * The sender: this same program, in a process that outlives the one that started it (a send from China took
 * 1.5 s and more). Only release builds have the key, so it is always the manina program. It takes its batches
 * from the queue itself.
 */
function spawnSender(): void {
  const child = spawn(process.execPath, [SEND], { env: process.env, stdio: "ignore", detached: true })
  child.once("error", () => {})
  child.unref()
}

const stats = makeStats({ key: KEY, start: spawnSender })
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

/**
 * The sender's work, from the hidden command: what is waiting goes to PostHog. Turned off or held off while a batch
 * is on its way, its process ends there and then, the connection with it.
 */
export async function send(): Promise<void> {
  setTimeout(() => process.exit(0), LIFE)
  await stats.send(HOST, () => process.exit(0))
}
