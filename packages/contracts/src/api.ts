// The HTTP API of the server on this computer: every request carries the token of server.json as a bearer
// token. For each call, what is sent (a schema the server checks) and what comes back.

import { z } from "zod"
import { MODES, type RunResult } from "./run.ts"
import type { Config, DeviceInfo, Intent, ModelInfo, ProviderInfo, Schedule } from "./things.ts"

/** GET /health */
export interface Health {
  version: string
  pid: number
  /** Whether this server runs scheduled intents. */
  schedules: boolean
}

/** A refusal, with any status that is not 2xx. */
export interface Refusal {
  error: string
}

/** The answer of a call that only does something. */
export interface Ok {
  ok: true
}

/** POST /runs: start a task. */
export const runBody = z.object({
  goal: z.string().min(1),
  /** The person's own steps, one per line; empty: the planner writes them. */
  steps: z.string().optional(),
  phone: z.string().optional(),
  maxSteps: z.number().int().min(0).optional(),
  /** Someone is following the run and can answer questions. */
  attended: z.boolean().optional(),
  /** How much the run does without asking. Default: manina.json's, else "ask". */
  mode: z.enum(MODES).optional(),
  /** The saved intent this run is of, for the synced record. */
  intentId: z.string().optional(),
})
export type RunRequest = z.infer<typeof runBody>
export interface RunStarted {
  id: string
  /** The phone's name. */
  phone: string
}

/** POST /runs/:id/answer: yes or no to the question with this id. */
export const answerBody = z.object({ id: z.number(), yes: z.boolean() })
export type Answer = z.infer<typeof answerBody>

/** PUT /auth/:id: a provider's key. */
export const keyBody = z.object({ key: z.string().min(1) })

/** DELETE /auth/:id: whether a credential was there to remove. */
export interface Removed {
  removed: boolean
}

/** PUT /config; the answer is the whole manina.json. */
export const configBody = z.object({ planner: z.string().optional(), actor: z.string().optional(), mode: z.enum(MODES).optional() })

/** PUT /providers/:id: a provider of your own. */
export const providerBody = z.object({
  name: z.string().optional(),
  api: z.string().url(),
  npm: z.string().optional(),
  models: z.record(z.string(), z.object({ name: z.string().optional(), vision: z.boolean().optional() })).optional(),
})

/**
 * POST /auth/:id/login: start a sign-in through the browser, for the Manina account (`env` says which one) or a
 * provider that is signed in to. `device`: the person types a short code on any device instead of being sent
 * back to this computer, for a computer with no browser.
 */
export const loginBody = z.object({ env: z.string().optional(), device: z.boolean().optional() })

/**
 * A sign-in through the browser that is under way, or how it ended: GET /auth/:id/login?attempt=N, with the
 * number its start gave, so that the client that started one is not told about another's. While it waits: the
 * page to open, and with `device` the code to type there. DELETE /auth/:id/login?attempt=N stops it.
 */
export type SignIn = { state: "waiting"; attempt: number; url: string; code?: string } | { state: "done"; email?: string } | { state: "error"; error: string }

/** One provider in GET /auth: Manina signs in through the browser, the others take a key. */
export interface AuthProvider extends Omit<ProviderInfo, "models"> {
  method: "browser" | "key"
  models?: number
}
/** GET /auth */
export interface AuthState {
  providers: AuthProvider[]
  config: Config
}

/** GET /account: the Manina account that is signed in. The amounts are passed on as the account's API gave them. */
export interface Account {
  email?: string
  env: string
  balanceMicroUsd: number | null
  freeCredit: { remainingMicroUsd?: number } | null
}

/** GET /models */
export interface ModelList {
  models: ModelInfo[]
}

/** GET /devices */
export interface DeviceList {
  devices: DeviceInfo[]
  /** Why a kind of phone could not be listed. */
  problems: string[]
}

/** POST /iphone/input: one keyboard or pointer command. */
export const inputBody = z.object({ line: z.string().min(1) })

/** POST /find: where one thing is on the phone's screen now; with `tap`, it is tapped. */
export const findBody = z.object({ what: z.string().min(1), tap: z.boolean().optional(), phone: z.string().optional() })
export interface Found {
  x: number
  y: number
  on_screen: boolean
  present_prob: number
  tapped: boolean
}

/** GET /history */
export interface History {
  runs: RunResult[]
}

/** PUT /intents: create (no id) or replace. */
export const intentBody = z.object({
  id: z.string().optional(),
  title: z.string().min(1),
  goal: z.string().min(1),
  steps: z.string().nullable().default(null),
  platform: z.string().default("any"),
  schedule: z
    .object({ kind: z.enum(["daily", "weekly", "interval"]), time: z.string().optional(), days: z.array(z.number().int().min(0).max(6)).optional(), minutes: z.number().int().min(5).optional() })
    .nullable()
    .default(null),
  enabled: z.boolean().default(true),
})
/** The answer of PUT /intents: the intent as it is kept. */
export interface IntentSaved {
  intent: Intent
}
/** GET /intents */
export interface IntentList {
  /** "account": shared with the Manina account. "local": on this computer only. */
  kind: "account" | "local"
  intents: Intent[]
}

/** GET /schedule */
export interface ScheduleState {
  /** Whether this server runs schedules. */
  running: boolean
  schedules: { id?: string; title: string; schedule: Schedule | null; describes: string; enabled: boolean; next: string | null }[]
}
