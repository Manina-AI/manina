import type { ActResult } from "../act.ts"
import type { Ask, Located } from "../manina/client.ts"
import type { Shot } from "../shot.ts"
import { coded, httpCode } from "../stats.ts"

export type { Ask, Located }

/**
 * What one model call's answer said of itself, for the run's record: the Manina account's act answer its id and the
 * balance and free credit after it, the account's planner its price, a model of your own its tokens and their cost
 * (as pi-ai reports them). Values are as they came: the run copies each once and keeps only those that pass its
 * check (calls.ts). It is data, from a parsed answer; an object whose reading has effects is not one.
 */
export interface Spent {
  actId?: unknown
  balanceMicroUsd?: unknown
  freeCreditMicroUsd?: unknown
  microUsd?: unknown
  tokens?: { input: unknown; output: unknown; cacheRead: unknown; cacheWrite: unknown; usd: unknown; fromProvider: unknown }
}

/**
 * Tell `spent` what `read` finds in an answer. Called once the call's own handling of the answer is over (in a
 * `finally`): nothing `read` or `spent` does or throws reaches the call, its result or its error.
 */
export function tell(spent: ((spent: Spent) => void) | undefined, read: () => Spent): void {
  if (!spent) return
  try {
    spent(read())
  } catch {}
}

/** Writes the numbered plan, and the text to type or the app to open for one step. "" when it has no answer. */
export interface Planner {
  readonly id: string
  /**
   * It is shown the screen, so it can check the screen against the goal before a run ends as done. A planner
   * that answers from text alone is never asked to check: the actor's word stands, as it did before checks.
   */
  readonly sees?: boolean
  plan(input: { goal: string; shot: Shot; runId: string; ask: Ask; signal?: AbortSignal; spent?: (spent: Spent) => void }): Promise<string>
}

/** Looks at the screen: the next action for a goal, and where one named thing is. */
export interface Actor {
  readonly id: string
  act(input: { goal: string; shot: Shot; plan: string; history: string; runId: string; signal?: AbortSignal; spent?: (spent: Spent) => void }): Promise<ActResult>
  locate(input: { shot: Shot; text: string; runId?: string; signal?: AbortSignal; spent?: (spent: Spent) => void }): Promise<Located>
}

/** What a run thinks with. */
export interface Brain {
  actor: Actor
  planner?: Planner
  /** Answers a question about a run in words, when one of its models can. */
  answerer?: Answerer
}

/** A model that answers a question in words: one question to it, with or without a picture; its answer as text. */
export interface Answerer {
  /** "provider/model". */
  id: string
  say: (system: string, user: string, image?: string, signal?: AbortSignal) => Promise<string>
  /** It may be shown the screen: it takes pictures, and it is the very model the run's screen goes to. */
  vision: boolean
}

/** A call the provider refused or could not take; `timedOut` when no answer came in time. */
export class ProviderError extends Error {
  constructor(message: string, readonly timedOut = false) {
    super(message)
  }
}

/** POST JSON with a bearer key (none when `key` is ""); 429, 503 and 529 are tried again, three times. */
export async function postJson(url: string, key: string, body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    const timeout = AbortSignal.timeout(90_000)
    let res: Response
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { ...(key ? { Authorization: "Bearer " + key } : {}), "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      })
    } catch (error) {
      if (signal?.aborted || attempt === 3) {
        const late = timeout.aborted && !signal?.aborted
        throw coded(new ProviderError(`${url}: ${(error as Error).message}`, late), late ? "timeout" : "model_unreachable", "provider.http", { retries: attempt })
      }
      await Bun.sleep(2000)
      continue
    }
    if (res.ok) return res.json()
    if (![429, 503, 529].includes(res.status) || attempt === 3) {
      throw coded(new ProviderError(`${url}: HTTP ${res.status} ${(await res.text()).slice(0, 300)}`), httpCode(res.status), "provider.http", { status: res.status, retries: attempt })
    }
    await Bun.sleep(2000 * (attempt + 1))
  }
}
