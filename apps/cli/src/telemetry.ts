// Anonymous usage stats from released builds, to PostHog. What may be sent is declared in packages/core/src/stats.ts,
// and only that: booleans, numbers, and words written there. Never goals, steps' text, screens, apps, accounts,
// keys, devices or error messages.
//
// The PostHog project key is put in by the release build (scripts/build.ts reads MANINA_TELEMETRY_KEY, the release
// workflow sets it from the repository variable of that name): a build from source has none and sends nothing.
// Off with `manina telemetry off`, DO_NOT_TRACK=1 or MANINA_TELEMETRY=0, and in CI. The server is this same
// program: what it notes goes out the same way, and a client whose stats are off holds them off in it.

import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { base, configDir, funnelSteps, invalid, setStatsSink, span, statsOffByEnv, type EventName, type Value } from "@manina/core"

declare const MANINA_TELEMETRY_KEY: string
const KEY = typeof MANINA_TELEMETRY_KEY === "string" ? MANINA_TELEMETRY_KEY : ""
const HOST = "https://us.i.posthog.com"
const NOTICE =
  "manina sends anonymous usage stats: which commands and ways in you use, how tasks and the iPhone's connection go,\n" +
  "as counts, times and fixed words; never goals, screens, apps or what you type.\n" +
  "Turn them off with `manina telemetry off` or DO_NOT_TRACK=1.\n"
/** The notice as it was last changed: one seen before that is shown again, since more is sent now. */
const NOTICE_VERSION = 2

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
}

const DAY_MS = 86_400_000

/** One computer's stats: `key` empty sends nothing, `deliver` takes what is to be sent. */
export function makeStats(options: { key: string; deliver: (body: string) => void; now?: () => number; env?: Record<string, string | undefined> }) {
  const now = options.now ?? Date.now
  const file = () => join(configDir(), "telemetry.json")
  const save = (state: State): State => {
    try {
      writeFileSync(file(), JSON.stringify(state), { mode: 0o600 })
    } catch {}
    return state
  }
  const load = (): State => {
    try {
      const state = JSON.parse(readFileSync(file(), "utf8")) as State
      if (typeof state.id === "string" && state.id) {
        // Made by a version that did not count from the first run: an upgrade, counted from now.
        if (typeof state.first !== "string") return save({ ...state, first: new Date(now()).toISOString(), upgraded: true })
        return state
      }
    } catch {}
    return save({ id: randomUUID(), first: new Date(now()).toISOString() })
  }
  const seen = (state: State) => (state.noticed === true ? 1 : typeof state.noticed === "number" ? state.noticed : 0)

  /** Why stats are not sent, or undefined when they are. */
  const offBecause = (): string | undefined => {
    if (!options.key) return "this build has no stats key (a build from source)"
    const env = statsOffByEnv(options.env)
    if (env) return env
    if (load().off) return "turned off with `manina telemetry off`"
    return undefined
  }

  const queue: object[] = []
  let timer: ReturnType<typeof setTimeout> | undefined

  const push = (state: State, event: EventName, properties: Record<string, Value>) => {
    const all = { ...properties, ...base() }
    // Checked once more as it is sent: nothing undeclared goes out, whoever made it.
    if (invalid(event, all)) return
    queue.push({ event, distinct_id: state.id, timestamp: new Date(now()).toISOString(), properties: all })
  }

  /** Send what was noted, from a process of its own: nothing waits for the network. */
  const flush = () => {
    clearTimeout(timer)
    timer = undefined
    if (!queue.length) return
    const body = JSON.stringify({ api_key: options.key, batch: queue.splice(0) })
    try {
      options.deliver(body)
    } catch {}
  }

  return {
    offBecause,
    setOff(off: boolean) {
      save({ ...load(), off })
    },
    /** Say once, before anything is sent, that stats are sent and how to turn them off. */
    notice(write: (text: string) => void) {
      if (offBecause()) return
      const state = load()
      if (seen(state) >= NOTICE_VERSION) return
      write(NOTICE)
      save({ ...state, noticed: NOTICE_VERSION })
    },
    /**
     * Note one event that `stat` checked, with the steps of the way in it marks the first time, and the first
     * event of the day. Nothing is noted before the notice was shown in a terminal.
     */
    track(event: EventName, properties: Record<string, Value>) {
      if (offBecause() || invalid(event, properties)) return
      const state = load()
      if (seen(state) < NOTICE_VERSION) return
      const at = now()
      const since = Math.max(0, at - Date.parse(state.first!))
      const fresh = !state.upgraded
      const done = new Set(state.funnel ?? [])
      const steps = funnelSteps(event, properties).filter((step) => !done.has(step))
      const today = new Date(at).toLocaleDateString("sv")
      if (state.day !== today) push(state, "active_day", { days_since_first: Math.floor(since / DAY_MS), new_install: fresh })
      for (const step of steps) push(state, "funnel", { step, since_first: span(since), new_install: fresh })
      push(state, event, properties)
      if (steps.length || state.day !== today) save({ ...state, funnel: [...done, ...steps], day: today })
      // The server lives on: what it noted goes out a little later. A command sends at its end.
      timer ??= setTimeout(flush, 10_000)
      timer.unref?.()
    },
    flush,
    /** What is noted and not sent yet. */
    pending: () => queue.length,
  }
}

/** The hidden command the sender runs. */
export const SEND = "__send-stats"

/**
 * The sender: this same program, in a process that outlives the one that noted the stats (a send from China took
 * 1.5 s and more). Only release builds have the key, so it is always the manina program.
 */
function spawnSender(body: string): void {
  spawn(process.execPath, [SEND], { env: { ...process.env, MANINA_STATS: body }, stdio: "ignore", detached: true }).unref()
}

const stats = makeStats({ key: KEY, deliver: spawnSender })
export const { offBecause, setOff, notice, flush } = stats

/** This process sends its stats, the server's among them when it is the server. */
export function sendStats(): void {
  setStatsSink(stats.track)
}

export async function send(host = HOST): Promise<void> {
  const body = process.env.MANINA_STATS
  if (!body) return
  await fetch(`${host}/batch/`, { method: "POST", headers: { "Content-Type": "application/json" }, body, signal: AbortSignal.timeout(10_000) }).catch(() => {})
}
