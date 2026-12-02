// Anonymous usage stats from released builds, to PostHog: which commands run, and how runs end (status, number of
// steps, seconds, Android or iPhone, planned or own steps). Never goals, steps' text, screens, apps, accounts,
// keys, devices or error messages.
//
// The PostHog project key is put in by the release build (scripts/build.ts reads MANINA_TELEMETRY_KEY, the release
// workflow sets it from the repository variable of that name): a build from source has none and sends nothing.
// Off with `manina telemetry off`, DO_NOT_TRACK=1 or MANINA_TELEMETRY=0, and in CI.

import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { configDir, VERSION } from "@manina/core"

declare const MANINA_TELEMETRY_KEY: string
const KEY = typeof MANINA_TELEMETRY_KEY === "string" ? MANINA_TELEMETRY_KEY : ""
const HOST = "https://us.i.posthog.com"
const NOTICE =
  "manina sends anonymous usage stats: the commands you run and how runs end, never goals, screens or apps.\n" +
  "Turn them off with `manina telemetry off` or DO_NOT_TRACK=1.\n"

/** telemetry.json in the config dir: a random id that names this computer to PostHog, and the choices made. */
interface State {
  id: string
  off?: boolean
  noticed?: boolean
}

const file = () => join(configDir(), "telemetry.json")

function load(): State {
  try {
    const state = JSON.parse(readFileSync(file(), "utf8")) as State
    if (typeof state.id === "string" && state.id) return state
  } catch {}
  return save({ id: randomUUID() })
}

function save(state: State): State {
  try {
    writeFileSync(file(), JSON.stringify(state), { mode: 0o600 })
  } catch {}
  return state
}

/** Why stats are not sent, or undefined when they are. */
export function offBecause(): string | undefined {
  if (!KEY) return "this build has no stats key (a build from source)"
  const env = process.env
  if (env.DO_NOT_TRACK && env.DO_NOT_TRACK !== "0") return "DO_NOT_TRACK is set"
  if (env.MANINA_TELEMETRY === "0" || env.MANINA_TELEMETRY === "off") return "MANINA_TELEMETRY is off"
  if (env.CI) return "running in CI"
  if (load().off) return "turned off with `manina telemetry off`"
  return undefined
}

export function setOff(off: boolean): void {
  save({ ...load(), off })
}

const queue: object[] = []

type Props = Record<string, string | number | boolean>

/** Note one event; nothing goes out before `flush`. */
export function track(event: string, properties: Props = {}): void {
  if (offBecause()) return
  const state = load()
  if (!state.noticed) {
    process.stderr.write(NOTICE)
    save({ ...state, noticed: true })
  }
  queue.push({
    event,
    distinct_id: state.id,
    timestamp: new Date().toISOString(),
    properties: { ...properties, version: VERSION, os: process.platform, arch: process.arch, $lib: "manina-cli", $process_person_profile: false },
  })
}

/**
 * Send what was noted from a process of its own that outlives this one: the command never waits for the network
 * (a send from China took 1.5 s and more). Only release builds have the key, so this is always the manina program.
 */
export function flush(): void {
  if (!queue.length) return
  const body = JSON.stringify({ api_key: KEY, batch: queue.splice(0) })
  try {
    spawn(process.execPath, [SEND], { env: { ...process.env, MANINA_STATS: body }, stdio: "ignore", detached: true }).unref()
  } catch {}
}

/** The hidden command that sender runs. */
export const SEND = "__send-stats"

export async function send(): Promise<void> {
  const body = process.env.MANINA_STATS
  if (!body) return
  await fetch(`${HOST}/batch/`, { method: "POST", headers: { "Content-Type": "application/json" }, body, signal: AbortSignal.timeout(10_000) }).catch(() => {})
}
