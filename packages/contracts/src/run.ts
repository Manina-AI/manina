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
 * A run's model calls, each counted once when it is made (answered or not, however many times it was sent), and
 * what the answers said they cost. Numbers and the act answers' ids only: nothing of the goal or the screen.
 */
export interface RunCalls {
  /** Calls to the actor for the next action. */
  act: number
  /** Calls to find one thing on the screen: an iPhone's back arrow, or an app's icon in Spotlight. */
  locate: number
  /** Calls to the planner, by kind: the first plan, a new one, a check before done, the text to type, the app to open. */
  plan: number
  replan: number
  check: number
  type: number
  open: number
  /** The id of each act answer that had one (the Manina account's, "act_…"), in order. */
  act_ids: string[]
  /**
   * The Manina account's balance and its free credit, in millionths of a US dollar, as the first and the last act
   * answer that said them: after each was paid for, and after whatever the planner was paid in between.
   */
  balance_micro_usd?: { first: number; last: number }
  free_credit_micro_usd?: { first: number; last: number }
  /** What the Manina account's planner said its answers cost, in all, in millionths of a US dollar. */
  planner_micro_usd?: number
  /** A model of your own as the planner or the actor: its tokens and cost in all, as pi-ai reported them. */
  planner_tokens?: Tokens
  actor_tokens?: Tokens
}

/** Tokens a model of your own used, and what they cost in US dollars. */
export interface Tokens {
  input: number
  output: number
  cache_read: number
  cache_write: number
  usd: number
  /** "provider": every call's cost was the one the provider billed; "catalog": none was, it is pi-ai's catalog price; "mixed": some were. */
  usd_from: "provider" | "catalog" | "mixed"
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
