/**
 * How much a run does without asking. "ask": it asks before a step the actor is unsure of, and before one that
 * publishes, sends, pays or deletes. "auto": it does the unsure ones, and a step that sends, publishes or deletes
 * when the goal says that verb, nothing that says not to, and nothing that reads, views or looks for something; it
 * always asks before a step that spends money.
 * "always": it asks nothing, payments included. With nobody to ask, a step it would ask about is left for
 * the person and the run ends as "needs".
 */
export const MODES = ["ask", "auto", "always"] as const
export type Mode = (typeof MODES)[number]

/** One action, as kept in the run's history. */
export interface Step {
  n: number
  op: string
  text?: string
  confidence?: number
  capture_ms: number
  act_ms: number
  /** "you" when the person did it. */
  by?: string
  value?: string
}

export const RUN_STATUSES = ["done", "needs", "error", "stopped", "max_steps"] as const
export type RunStatus = (typeof RUN_STATUSES)[number]

/** How a run ended. */
export interface RunResult {
  id: string
  at: string
  goal: string
  phone: string
  /** "auto": a planner wrote the steps. "own": the person did. */
  planner: "auto" | "own"
  plan: string
  status: RunStatus
  text?: string
  seconds: number
  steps: Step[]
  /** What the person sent while it ran, in the order the run took it up. */
  messages?: string[]
  /** What the person sent too late: the run ended before its next step, and did nothing with these. */
  late?: string[]
  /** The model calls the run made and what their answers said they cost. Kept on this computer only; runs from before it have none. */
  calls?: RunCalls
}

/**
 * A run's model calls, each counted once when it is made (answered or not, however many times it is sent), and what
 * their answers said of themselves. Each value is read once and kept only when it passes a check (packages/core/src/
 * calls.ts): amounts within bounds, act ids in the service's own form, a cost source of pi-ai's two.
 */
export interface RunCalls {
  /** Calls to the actor for the next action. */
  act: number
  /** Calls to a model to find one thing on an iPhone's screen: its back arrow, or an app's icon in Spotlight. */
  locate: number
  /** Calls to the planner, by kind: the first plan, a new one, a check before done, the text to type, the app to open. */
  plan: number
  replan: number
  check: number
  type: number
  open: number
  /** The id of each act answer that had a valid one (the Manina account's, "act_" and 16 hex digits), in order. */
  act_ids: string[]
  /**
   * The Manina account's balance and its free credit, in millionths of a US dollar: the first and the last valid
   * reading of each, from the act answers. Each was read after that answer was paid for.
   */
  balance_micro_usd?: { first: number; last: number }
  free_credit_micro_usd?: { first: number; last: number }
  /** What the Manina account's planner said its answers cost, in all, in millionths of a US dollar, as an exact decimal. */
  planner_micro_usd?: string
  /**
   * Models other than the Manina account's, by "provider/model" as the call named it: as the planner, and as the
   * actor (an iPhone's lookups included). Each model's calls and what their answers said they used.
   */
  planner_tokens?: Record<string, Tokens>
  actor_tokens?: Record<string, Tokens>
}

/**
 * What one model's calls said they used. Counts are numbers (a decimal string only past 2^53); `usd` is an exact
 * decimal string of US dollars.
 */
export interface Tokens {
  /** Calls made to it, and of them those whose answers said no valid usage: not in the sums. */
  calls: number
  without_usage: number
  input: number | string
  output: number | string
  cache_read: number | string
  cache_write: number | string
  usd: string
  /**
   * "provider": every call said its cost, as the provider billed it. "catalog": every call said its cost, none as
   * billed (pi-ai's catalog price). "mixed": every call said its cost, some as billed. "partial": some calls said no
   * valid usage (`without_usage` > 0), so the sums leave them out.
   */
  usd_from: "provider" | "catalog" | "mixed" | "partial"
}

/** What happens during a run, as it happens: for the terminal, and for any other client of the server. */
export type RunEvent =
  | { type: "planning" }
  | { type: "plan"; plan: string; why?: string }
  | { type: "step"; step: Step }
  | { type: "note"; text: string }
  /** The run took up a message sent to it: from its next step on, the message counts with the goal. */
  | { type: "message"; text: string }
  /**
   * The server adds, for a run that is not done, what ended it as the usage stats say it (codes from
   * packages/core/src/stats.ts): a command that ran it counts its own failure the same.
   */
  | { type: "end"; result: RunResult; failure?: { code: string; stage: string; error_class: string; http_status?: number } }

/**
 * A run's events as clients follow them: the run's own, a question for the person, and what that question was
 * answered (by any client, or with a no when nobody is left to answer or the run is stopped).
 */
export type ServerEvent = RunEvent | { type: "ask"; id: number; question: string; final?: boolean } | { type: "answered"; id: number; yes: boolean }
