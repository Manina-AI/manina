// A Skydive session: the phone driven by ChatGPT's Skydive, which watches its screen as video and says what to do
// on it. What the server takes to start one, and what it tells of one as it goes.

import { z } from "zod"

/** The longest task Skydive is given, in characters. */
export const MAX_SKYDIVE_TEXT = 600

/**
 * POST /skydive: a task for Skydive on one phone. `most`: the session ends after that many actions. `voice`: a
 * session that listens (Skydive answers in labels it draws, `drawing`), and goes on from one spoken task to the
 * next until it is stopped; it needs no `text`, and its microphone and speaker are connected with
 * POST /skydive/:id/audio. `confirm`: each action waits
 * for the person to confirm it (POST /skydive/:id/confirm with the code of its `confirm` event), 14 s at most.
 */
export const skydiveBody = z
  .object({ text: z.string().trim().max(MAX_SKYDIVE_TEXT).optional(), voice: z.boolean().optional(), phone: z.string().optional(), most: z.number().int().min(1).max(500).optional(), confirm: z.boolean().optional() })
  .refine((body) => Boolean(body.text) || body.voice === true, "a task (text) is needed unless it is a voice session")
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

/**
 * POST /skydive/:id/audio, for a voice session: a browser's WebRTC offer for its microphone and speaker (made once
 * its addresses are in it), answered with the server's. 409 for a session that takes no voice.
 */
export const skydiveAudioBody = z.object({ sdp: z.string().min(1).max(20_000) })

/** POST /skydive/:id/confirm: the action a `confirm` event asked about, by its `code`, is made. */
export const skydiveConfirmBody = z.object({ code: z.string().min(1).max(40) })

/**
 * A mark Skydive draws on the screen for the person to see (a circle, a box, a line, a label), on the phone's frame
 * in its pixels. `clear` takes every mark away.
 */
export interface SkydiveDrawing {
  shape: string
  x: number
  y: number
  width: number
  height: number
  radius: number
  /** An arc's ends, in degrees. */
  start: number
  end: number
  points: [number, number][]
  text: string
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
  /** A drag's or a swipe's way on the phone's frame, as it is about to be made. */
  | { type: "path"; points: [number, number][] }
  /** A session with `confirm`: this action waits for POST /skydive/:id/confirm with this `code`, 14 s at most. */
  | { type: "confirm"; step: number; label: string; code: string }
  | { type: "drawing"; drawing: SkydiveDrawing }
  /**
   * `seen`, after the first action: when the frame the command was decided on was taken, in seconds after the action
   * before it was over (below 0: before it was over, so it did not show that action's effect yet).
   */
  | { type: "acting"; step: number; label: string; seen?: number }
  /** `effect`: whether the screen showed a change after it; `ms`: how long the phone took over it. */
  | { type: "done"; step: number; op: string; effect: boolean; ms: number }
  /** A command made on a screen that has moved on was dropped, and Skydive is to look again. */
  | { type: "refresh" }
  /** A voice session: Skydive is done with what it was told, and listens for the next thing. */
  | { type: "listening" }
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
  /** Whether it listens to a voice. */
  voice?: boolean
  /** When it started, ms since 1970. */
  started: number
  events: SkydiveEvent[]
  /** How many events there are in all: the `after` of the next request. */
  next: number
  end?: SkydiveEnd
}

/** GET /skydive: the sessions going on now. */
export interface SkydiveList {
  sessions: Pick<SkydiveProgress, "id" | "phone" | "text" | "started" | "voice">[]
}
