/**
 * How much a run does without asking. "auto" (the default, safety on): it does everything but pay, place an order or
 * delete what the goal does not ask to delete; before those it stops (a safety stop). "ask": it also asks before a
 * step the actor is unsure of, and before one that publishes, sends or confirms. "always" (safety off): it asks
 * nothing, payments included. With nobody to ask, a step it would ask about is left for the person and the run ends
 * as "needs".
 */
export const MODES = ["ask", "auto", "always"] as const
/** The mode of a run when neither the run nor `manina mode` / `manina safety` says one. */
export const DEFAULT_MODE = "auto"
export type Mode = (typeof MODES)[number]

/** One action, as kept in the run's history. */
export interface Step {
  n: number
  op: string
  text?: string
  confidence?: number
  /** Reading the screen. Before 0.2.15 the first step's also had the first plan's writing in it. */
  capture_ms: number
  /** Writing a plan before the model chose the action (the first plan, or one for a message), when it took any time. */
  plan_ms?: number
  act_ms: number
  /** Asking for the next saved step (optional flows), and any lookups it made, when it took any time. */
  flow_ms?: number
  /** Of `act_ms`, what the model's server says it spent itself, when it says so: the rest is the network and the sign-in. */
  act_server_ms?: number
  /**
   * The phone's part, where it was measured: finding and steering to the place (an iPhone's pointer moved and looked
   * for on the picture), and the action itself (the click, the press, the drag, the swipe, the typing). A phone that
   * taps at the coordinates themselves (Android) has no aim of its own: its whole action is `do_ms`.
   */
  aim_ms?: number
  do_ms?: number
  /** The wait after the action for the screen to stop changing, before the next step reads it. */
  settle_ms?: number
  /** The planner checking the screen, or writing the plan again, during this step. */
  check_ms?: number
  replan_ms?: number
  /** Of the planner's time in this step, what its server says it spent itself, when it says so. */
  planner_server_ms?: number
  /** The beta model's one line of thinking for this step, when it thought (MANINA_ACT_MODEL=beta). */
  think?: string
  /** "you" when the person did it. */
  by?: string
  value?: string
  /** The phone could not do it (the text was not typed, the app not opened). */
  failed?: boolean
  /** Where a tap went: the place on the picture of the screen, each 0 to 1000 of its width and height. */
  at?: { x: number; y: number }
  /**
   * What was done, in words of its own (`tap at 276,168`, `swipe down`, `type "About"`): `text` is the step of the
   * plan it was for, and stays the same over several actions. Given by GET /runs/:id.
   */
  did?: string
  /**
   * A TYPE whose text the phone could not confirm on the screen afterwards, in the phone's words (with what the field
   * reads, when it could read it). An iPhone reads the field back after typing: on its TYPE, none means the text was
   * read back as typed.
   */
  unconfirmed?: string
  /** How many keys of a keypad this tap pressed on the keyboard at once (the plan's next keys went in with it, as no steps of their own). */
  keyed?: number
  /** A DONE the planner checked against the screen and found done (a check that agrees adds no CHECK step). */
  checked?: boolean
}

/** What a run said while it went (a note, or why its plan was written again), after how many of its steps. */
export interface RunNote {
  step: number
  text: string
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
  /** What ended a run that was not done, as the usage stats name it (packages/core/src/stats.ts); runs from before it have none. */
  failure?: string
  /**
   * An error of the network (`text` names the host it could not reach), or Manina's service slow or unavailable for a
   * moment (`text` says which call, and how long it was waited for): the same run may be started again.
   */
  retryable?: boolean
  /** What it said while it went, as it said it: kept on this computer, for `manina feedback`; runs from before it have none. */
  notes?: RunNote[]
  /** The model calls the run made, and what the account's act answers said of themselves. Kept on this computer only; runs from before it have none. */
  calls?: RunCalls
}

/**
 * A run's model calls, each counted once when it is made (answered or not, however many times it is sent), and what
 * the Manina account's act answers that the run was given said of themselves. Each value is read once and kept only
 * when it passes a check (packages/core/src/calls.ts). No model's or provider's name is kept, and no cost of the
 * planner or of a model of your own.
 */
export interface RunCalls {
  /** Optional local accounting for saved steps. Approval requests are free. */
  flow?: { calls: number; approvals: number }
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
  /**
   * The valid id ("act_" or "actp_" and 16 hex digits) of each act answer of the Manina account the run was given, or
   * that it was refused as invalid, in order.
   */
  act_ids: string[]
  /**
   * The Manina account's balance and its free credit, in whole millionths of a US dollar (0 to 2^53 - 1; a reading
   * outside that is left out): the first and the last valid reading of each, from those act answers, each read after
   * that answer was paid for.
   */
  balance_micro_usd?: { first: number; last: number }
  free_credit_micro_usd?: { first: number; last: number }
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
export type ServerEvent =
  | RunEvent
  /**
   * `action`: what a yes does, in words (the step, or that the person does it on the phone). `onPhone`: only someone
   * at the phone can do it, and a yes says it was done there.
   */
  | { type: "ask"; id: number; question: string; final?: boolean; action?: string; onPhone?: boolean }
  | { type: "answered"; id: number; yes: boolean }
