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
  /**
   * Which of this computer's iPhones it was, as --phone takes it ("iphone:NAME"), when it has several: the name is
   * the person's own, kept here and never sent anywhere (the record synced to the account has no phone at all).
   */
  local?: string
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
