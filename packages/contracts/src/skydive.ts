// A Skydive session: the phone driven by ChatGPT's Skydive, which watches its screen as video and says what to do
// on it. What the server takes to start one, and what it tells of one as it goes.

import { z } from "zod"

/** The longest task Skydive is given, in characters. */
export const MAX_SKYDIVE_TEXT = 600

/** POST /skydive: a task for Skydive on one phone. `most`: the session ends after that many actions. */
export const skydiveBody = z.object({ text: z.string().trim().min(1).max(MAX_SKYDIVE_TEXT), phone: z.string().optional(), most: z.number().int().min(1).max(500).optional() })
export type SkydiveRequest = z.infer<typeof skydiveBody>
export interface SkydiveStarted {
  id: string
  phone: string
}

/** GET /skydive/sign-in: whose ChatGPT sign-in a session would be opened with now (409 with how to sign in when there is none). */
export interface SkydiveSignIn {
  /** `manina`: Manina's own (`manina login openai-codex`); `codex`: the Codex CLI's on this computer, which is only read. */
  from: "manina" | "codex"
}

/** POST /skydive/:id/message: a text sent after the task, which Skydive takes from then on. */
export const skydiveMessageBody = z.object({ text: z.string().trim().min(1).max(MAX_SKYDIVE_TEXT) })

/** What goes on in a session, as it goes. */
export type SkydiveEvent =
  /** The session is open and the task was sent. */
  | { type: "ready" }
  /** Skydive took a text (the task, or one sent after it). */
  | { type: "accepted" }
  /** Where Skydive put its pointer, on the phone's frame. */
  | { type: "move"; x: number; y: number }
  | { type: "acting"; step: number; label: string }
  /** `effect`: whether the screen showed a change after it; `ms`: how long the phone took over it. */
  | { type: "done"; step: number; op: string; effect: boolean; ms: number }
  /** A command made on a screen that has moved on was dropped, and Skydive is to look again. */
  | { type: "refresh" }
  | { type: "notice"; text: string }
  | SkydiveEnd

/**
 * How a session ended. `finished`: Skydive said the task is done; `idle`: it stopped acting after it had acted
 * (or did as many actions as it was allowed); `nothing`: it never acted; `stopped`: it was stopped from here;
 * `failed`: with `error`.
 */
export interface SkydiveEnd {
  type: "end"
  reason: "finished" | "idle" | "nothing" | "stopped" | "failed"
  actions: number
  error?: string
  /** What failed, as the usage stats name it, when known. */
  code?: string
}

/** GET /skydive/:id?after=N&wait=SECONDS: the events from the Nth on (waited for when there are none yet), and the end once it has ended. */
export interface SkydiveProgress {
  id: string
  phone: string
  text: string
  /** When it started, ms since 1970. */
  started: number
  events: SkydiveEvent[]
  /** How many events there are in all: the `after` of the next request. */
  next: number
  end?: SkydiveEnd
}

/** GET /skydive: the sessions going on now. */
export interface SkydiveList {
  sessions: Pick<SkydiveProgress, "id" | "phone" | "text" | "started">[]
}
