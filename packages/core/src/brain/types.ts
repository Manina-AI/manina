import type { ActResult } from "../act.ts"
import type { Ask, Located } from "../manina/client.ts"
import type { Shot } from "../shot.ts"
import { coded, httpCode } from "../stats.ts"

export type { Ask, Located }

/** Writes the numbered plan, and the text to type or the app to open for one step. "" when it has no answer. */
export interface Planner {
  readonly id: string
  /**
   * It is shown the screen, so it can check the screen against the goal before a run ends as done. A planner
   * that answers from text alone is never asked to check: the actor's word stands, as it did before checks.
   */
  readonly sees?: boolean
  /** It is sent the screen when it writes a plan too, not only when it checks: its plan is for the screen it was shown. */
  readonly plansSeeing?: boolean
  /** `served`: told how long the planner's server says it took over this answer, when the answer says so. */
  plan(input: { goal: string; shot: Shot; runId: string; ask: Ask; signal?: AbortSignal; served?: (ms: number) => void }): Promise<string>
}

/** Looks at the screen: the next action for a goal, and where one named thing is. */
export interface Actor {
  readonly id: string
  /** It writes the plan from the screen with its first action, when asked (`wantPlan`). */
  readonly plans?: boolean
  /** It is told which lines of the plan are done (`done`) and chooses among the others: else it is sent only those. */
  readonly takesDone?: boolean
  /** Its act answers with act-predict's chunks and follow-ups (Manina's /api/playground/act-predict) for now. */
  readonly predicts?: boolean
  readonly adaptive?: boolean
  /**
   * `wantPlan`: the model writes the numbered plan too, with no plan given (ActResult.plan), when it can. `done`: the
   * plan's lines done already, from 1, for an actor that `takesDone`.
   */
  act(input: { goal: string; shot: Shot; plan: string; history: string; runId: string; signal?: AbortSignal; wantPlan?: boolean; done?: number[]; single?: boolean }): Promise<ActResult>
  locate(input: { shot: Shot; text: string; runId?: string; signal?: AbortSignal }): Promise<Located>
  /** Several targets found on one screen in one call, in their order; undefined where it cannot (then `locate` each). */
  locateMany?(input: { shot: Shot; texts: string[]; runId?: string; signal?: AbortSignal }): Promise<Located[] | undefined>
  /** Get ready for a call that comes next (sign-in and connection), while the screen is read: nothing waits on it. */
  warm?(): void
  /** The sign-in made ready now, before a run starts: throws what the run's first call would (a network error too). */
  ready?(signal?: AbortSignal): Promise<void>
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
