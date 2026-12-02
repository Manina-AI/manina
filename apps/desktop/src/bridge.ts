// What the window may ask of the main process, and nothing else: one request to the server, one run's events,
// and the picture of the iPhone's screen.
// The token never reaches the window: the main process holds the connection.

import type { ServerEvent } from "@manina/contracts"

export const CHANNEL = { request: "manina:request", follow: "manina:follow", unfollow: "manina:unfollow", event: "manina:event", info: "manina:info", frame: "manina:frame" } as const

export type Method = "GET" | "POST" | "PUT" | "DELETE"

/** How a request ended: the answer, or the server's refusal with its words and status. */
export type Answer = { ok: true; data: unknown } | { ok: false; error: string; status: number }

/** One thing a followed run said, or that its stream is over (with why, when it broke). */
export type Followed = { event: ServerEvent } | { done: true; error?: string }

/** `window.manina`, as the preload script puts it there. */
export interface Bridge {
  request(method: Method, path: string, body?: unknown): Promise<Answer>
  /** Follow a run from its start; the returned function stops following. */
  follow(runId: string, listener: (said: Followed) => void): () => void
  info(): Promise<{ version: string; platform: string }>
  /** The iPhone's screen as it is now, as a picture a page can show (a data: URL); nothing when there is none. */
  frame(): Promise<string | undefined>
}

/** A path of the server's own API: nothing with a scheme or a host in it can be asked for. */
export function isApiPath(path: unknown): path is string {
  return typeof path === "string" && /^\/[A-Za-z0-9/_\-.~%?=&:]*$/.test(path) && !path.startsWith("//")
}
