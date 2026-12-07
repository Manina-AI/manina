import type { Intent } from "@manina/contracts"
import { formatPlan, planLines, readAct, type ActResult, type Point } from "../act.ts"
import { codeOf, coded, type FailureCode, type Stage } from "../stats.ts"
import { VERSION } from "../version.ts"
import { Session, SignedOutError } from "./session.ts"

type Kind = "signin" | "topup" | "limit" | "busy" | "soon" | "input" | "unavailable"

/** What each kind of refusal is, for the usage stats. */
const CODES: Record<Kind, FailureCode> = {
  signin: "signed_out", topup: "out_of_credit", limit: "plan_limit", busy: "model_rate_limited", soon: "account_not_open", input: "model_refused", unavailable: "account_unavailable",
}

/** A refused call, with what the person can do about it. */
export class ApiError extends Error {
  /** `timedOut`: no answer came in time. `retries`: how many times the call was tried again before it failed. */
  constructor(readonly kind: Kind, readonly status = 0, readonly timedOut = false, retries = 0) {
    super(
      {
        signin: "signed out: run `manina auth login manina`",
        topup: "out of credit: top up at manina.ai/account",
        limit: "the planner is out for today (2,000 plans a day); write the steps with --steps",
        busy: "Manina is getting too many requests right now: try again in a minute",
        soon: "Run a task isn't open on this account yet",
        input: "the request was refused as malformed",
        unavailable: timedOut ? "Manina did not answer in time" : `Manina is unavailable right now${status ? ` (${status})` : ""}`,
      }[kind],
    )
    coded(this, timedOut ? "timeout" : CODES[kind], "manina.api", { ...(status ? { status } : {}), ...(retries ? { retries } : {}) })
  }
}

const KINDS: Record<number, Kind> = { 401: "signin", 402: "topup", 429: "limit", 404: "soon", 400: "input", 413: "input", 409: "limit" }

/** Answers that mean the model is busy or down for a moment: a call that may be tried again is. */
const RETRIED = [502, 503, 504]
/** Tried again at most this many times... */
const RETRIES = 3
/** ...all within this long of the first try, its waits and every try's own time included. */
const RETRY_BUDGET_MS = 45_000

/**
 * How long a Retry-After header asks to wait, in ms: only whole seconds are read. A date, a negative number,
 * several values ("1, 2") or anything else is not, and the call waits as it would with none.
 */
export function retryAfter(header: string | null): number | undefined {
  const value = header?.trim() ?? ""
  return /^\d+$/.test(value) ? Number(value) * 1000 : undefined
}

/** Wait `ms`; stopping the signal ends the wait at once, with its reason. */
function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const stop = () => {
      clearTimeout(timer)
      reject(signal!.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop)
      resolve()
    }, ms)
    signal?.addEventListener("abort", stop, { once: true })
  })
}

/**
 * The error of a call that was tried again says how many times, for the usage stats; one nothing has said more of
 * gets `code` and `stage`. An error that already says what it is keeps it.
 */
function withRetries(error: unknown, retries: number, code: FailureCode, stage: Stage): unknown {
  return retries && !codeOf(error) && !(error instanceof SignedOutError) ? coded(error, code, stage, { retries }) : error
}

/** How a client waits before trying a call again, and what time it is; tests give their own. `random` is in [0, 1), for the jitter. */
export interface Retrying {
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>
  random?: () => number
  now?: () => number
}

/**
 * One planner question: plan, replan, type or open; or check, before a run ends as done: "DONE" when the screen
 * shows the goal done, else the plan for what is left.
 */
export interface Ask {
  kind: "plan" | "replan" | "type" | "open" | "check"
  /**
   * What led to a check: the executor says done (the default), it goes back and forth between two screens, or it
   * did the plan's last step and goes back to an earlier one.
   */
  why?: "done" | "bouncing" | "again"
  plan?: string
  history?: string
  step?: string
}

/** A check, as the account's planner reads it: one more line of the run's actions, in their form. */
export const CHECK =
  '{"action": "done"} -> the executor says the goal is done. Check the screen against the goal: if it shows the whole goal done by the actions above, ' +
  'not something left on the phone from before, answer {"plan": ["DONE"]}; otherwise write the plan for what is left.'
/** The same, when the executor did the plan's last step and goes back to an earlier one. */
export const CHECK_AGAIN =
  '{"action": "check"} -> the executor did the last step of the plan and goes back to an earlier one. Check the screen against the goal: if it shows the whole goal done ' +
  'by the actions above, answer {"plan": ["DONE"]}; otherwise write the plan for what is left, from this screen.'
/** The same, when the executor goes back and forth between two screens. */
export const CHECK_BOUNCING =
  '{"action": "check"} -> the executor keeps going back and forth between two screens. Check the screen against the goal: if it shows the whole goal done ' +
  'by the actions above, answer {"plan": ["DONE"]}; otherwise write the plan for what is left, from this screen.'

export type { Intent, Schedule } from "@manina/contracts"

/** One step of a run record, the shape the account's History shows. */
export interface RunStep {
  op: string
  text: string
  confidence: number | null
  ms: number
  by?: string
}

/** One run's record, synced to the account so its History lists these runs next to browser ones. */
export interface RunRecord {
  id: string
  at: string
  goal: string
  source: string
  planner: string
  plan: string | null
  status: string
  statusText: string
  seconds: number
  steps: RunStep[]
  runner: string
  host?: string
  intentId?: string
}

/** Where one element is on the image sent, and how sure. */
export interface Located {
  point: Point
  on_screen: boolean
  present_prob: number
}

export class Client {
  constructor(readonly session: Session, private readonly retrying: Retrying = {}) {}

  private send(method: string, path: string, body: unknown, token: string, signal: AbortSignal): Promise<Response> {
    return fetch(this.session.env.api + path, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        "User-Agent": "manina-cli/" + VERSION,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    })
  }

  /** One request; the time it may take includes refreshing the ID token first and reading the whole answer. */
  private async call(method: string, path: string, body?: unknown, timeoutMs = 30_000, signal?: AbortSignal): Promise<string> {
    const timeout = AbortSignal.timeout(timeoutMs)
    const both = signal ? AbortSignal.any([signal, timeout]) : timeout
    try {
      const token = await this.session.token(both)
      const res = await this.send(method, path, body, token, both)
      if (res.status >= 300) throw new ApiError(KINDS[res.status] ?? "unavailable", res.status)
      return await res.text()
    } catch (error) {
      if (timeout.aborted && !signal?.aborted) throw new ApiError("unavailable", 0, true)
      throw error
    }
  }

  /**
   * A POST of the model's for one of a run's own steps, tried again when the API answers 502, 503 or 504 or cannot
   * be reached: after the whole seconds its Retry-After asks for, else about 1, 2 and 4 s; at most 3 more times, and
   * all within 45 s of the first try, each try's own `timeoutMs` included. An answer that does not come in time, one
   * whose body stops coming, and a refusal are not tried again; a 429 is too many requests. Stopping ends a wait at once.
   */
  private async retried(path: string, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<{ text: string; retries: number }> {
    const { wait = sleep, random = Math.random, now = Date.now } = this.retrying
    const deadline = now() + RETRY_BUDGET_MS
    for (let retries = 0; ; retries++) {
      const tried = await this.attempt(path, body, Math.max(1, Math.min(timeoutMs, deadline - now())), signal, retries)
      if ("text" in tried) return { text: tried.text, retries }
      const ms = tried.after ?? Math.round(1000 * 2 ** retries * (1 + 0.25 * random()))
      if (retries === RETRIES || now() + ms >= deadline) throw withRetries(tried.error, retries, "model_unreachable", "manina.api")
      await wait(ms, signal)
    }
  }

  /** One try of `retried`: its answer, or what failed in a way that may be tried again, with the wait asked for. */
  private async attempt(path: string, body: unknown, timeoutMs: number, signal: AbortSignal | undefined, retries: number): Promise<{ text: string } | { error: unknown; after?: number }> {
    const timeout = AbortSignal.timeout(timeoutMs)
    const both = signal ? AbortSignal.any([signal, timeout]) : timeout
    try {
      const token = await this.session.token(both)
      let res: Response
      try {
        res = await this.send("POST", path, body, token, both)
      } catch (error) {
        // Not reached, or the connection dropped before an answer. Stopped or out of time: not tried again.
        if (!both.aborted) return { error }
        throw error
      }
      if (RETRIED.includes(res.status)) {
        res.body?.cancel().catch(() => {})
        return { error: new ApiError("unavailable", res.status, false, retries), after: retryAfter(res.headers.get("retry-after")) }
      }
      if (res.status >= 300) throw new ApiError(res.status === 429 ? "busy" : (KINDS[res.status] ?? "unavailable"), res.status, false, retries)
      return { text: await res.text() }
    } catch (error) {
      if (timeout.aborted && !signal?.aborted) throw new ApiError("unavailable", 0, true, retries)
      throw signal?.aborted ? error : withRetries(error, retries, "model_unreachable", "manina.api")
    }
  }

  /** The part of GET /api/account that is shown. */
  async account(signal?: AbortSignal): Promise<Record<string, unknown>> {
    return JSON.parse(await this.call("GET", "/api/account", undefined, 30_000, signal))
  }

  /**
   * Ask the planner: numbered steps for plan/replan/check, the text to type, or the app to open. The account's
   * planner has no question of its own for a check: it is a replan, with the check as the last of the actions.
   */
  async plan(goal: string, image: string, runId: string, ask: Ask, signal?: AbortSignal): Promise<string> {
    const check = ask.kind === "check"
    const body: Record<string, unknown> = { image, goal, kind: check ? "replan" : ask.kind, run_id: runId }
    const history = check ? [ask.history, ask.why === "bouncing" ? CHECK_BOUNCING : ask.why === "again" ? CHECK_AGAIN : CHECK].filter(Boolean).join("\n") : ask.history
    if (ask.kind !== "plan") Object.assign(body, { plan: ask.plan ?? "", history: history || null })
    if (ask.kind === "type" || ask.kind === "open") body.step = ask.step || null
    const out = JSON.parse(await this.call("POST", "/api/playground/plan", body, 30_000, signal))
    if (ask.kind === "type") return out.text ?? ""
    if (ask.kind === "open") return out.app ?? ""
    const lines = (Array.isArray(out.plan) ? out.plan : []).filter((line: unknown) => typeof line === "string")
    const plan = formatPlan(planLines(lines.join("\n")))
    if (!plan) throw new ApiError("unavailable")
    return plan
  }

  /** Ask Manina for the next action on this screen; `retry`: a busy model is tried again (see `retried`). */
  async act(goal: string, image: string, plan: string, history: string, runId: string, signal?: AbortSignal, retry = false): Promise<ActResult> {
    const body = { image, goal, plan: plan || null, history: history || null, run_id: runId }
    if (!retry) return readAct(await this.call("POST", "/api/playground/act", body, 15_000, signal))
    const { text, retries } = await this.retried("/api/playground/act", body, 15_000, signal)
    try {
      return readAct(text)
    } catch (error) {
      throw withRetries(error, retries, "model_output_unreadable", "provider.answer")
    }
  }

  /** Find one element on a screen (billed as one call). */
  async locate(image: string, text: string, runId = "", signal?: AbortSignal): Promise<Located> {
    const body = { image, text, ...(runId ? { run_id: runId } : {}) }
    return JSON.parse(await this.call("POST", "/api/playground/locate", body, 30_000, signal))
  }

  async intents(signal?: AbortSignal): Promise<Intent[]> {
    return JSON.parse(await this.call("GET", "/api/intents", undefined, 30_000, signal)).intents ?? []
  }

  /** Create (no id) or replace an intent. */
  async saveIntent(intent: Intent, signal?: AbortSignal): Promise<Intent> {
    const id = intent.id || crypto.randomUUID().replaceAll("-", "")
    const { title, goal, steps, schedule, enabled } = intent
    const body = { title, goal, steps, platform: intent.platform || "any", schedule, enabled }
    return JSON.parse(await this.call("PUT", "/api/intents/" + encodeURIComponent(id), body, 30_000, signal)).intent
  }

  async deleteIntent(id: string, signal?: AbortSignal): Promise<void> {
    await this.call("DELETE", "/api/intents/" + encodeURIComponent(id), undefined, 30_000, signal)
  }

  /** Create or replace a run record. */
  async saveRun(run: RunRecord, signal?: AbortSignal): Promise<void> {
    await this.call("PUT", "/api/runs/" + encodeURIComponent(run.id), run, 30_000, signal)
  }
}

export { Session, SignedOutError }
