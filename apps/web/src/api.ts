// The server, as the page reaches it: the page is one of the server's own files, so the server is the page's
// origin, and the page is one more client with a Connection. What it needs and a program in a terminal does not:
// the token, which comes in the address `manina web` opens, and a word for the person when the server is gone.

import { Connection, ServerError, STATS_HEADERS, type SessionApi } from "@manina/client"

export type Api = SessionApi & Pick<Connection, "delete">

const KEPT = "manina.token"
/** How long the server has to say how it is. */
export const HEALTH_MS = 5000

/** The token an address carries after its # (`#token=…`), if it carries one. */
export function tokenIn(hash: string): string | undefined {
  return new URLSearchParams(hash.replace(/^#/, "")).get("token") || undefined
}

/**
 * The server's token: the one in the address the page was opened with, else the one this tab was given before.
 * The address is cleared first (`scrub`), whatever happens next, so the token does not stay in the address bar.
 * It is kept for the tab only, so that a reload goes on working; where a browser allows a page no storage
 * (reaching for it throws there), the token is used as given and a reload needs `manina web` again.
 */
export function takeToken(hash: string, scrub: () => void, storage: () => Pick<Storage, "getItem" | "setItem">): string | undefined {
  const given = tokenIn(hash)
  if (hash) scrub()
  try {
    const kept = storage()
    if (given) kept.setItem(KEPT, given)
    return given ?? kept.getItem(KEPT) ?? undefined
  } catch {
    return given
  }
}

/**
 * A signal that is given when any of `signals` is. A browser from before `AbortSignal.any` (Safari before 17.4)
 * has it done by hand.
 */
export function anySignal(signals: AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === "function") return AbortSignal.any(signals)
  const all = new AbortController()
  const give = (signal: AbortSignal) => all.abort(signal.reason)
  for (const signal of signals) {
    if (signal.aborted) {
      give(signal)
      break
    }
    signal.addEventListener("abort", () => give(signal), { once: true, signal: all.signal })
  }
  return all.signal
}

/** A signal given after `ms`, as a TimeoutError, the way `AbortSignal.timeout` gives it where there is one. */
export function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms)
  const late = new AbortController()
  setTimeout(() => late.abort(new DOMException("timed out", "TimeoutError")), ms)
  return late.signal
}

/** The server's answer to "how are you": anything else that comes back from that address is not the server. */
export const healthy = (answer: unknown): answer is { version: string } => typeof (answer as { version?: unknown } | null)?.version === "string" && Boolean((answer as { version: string }).version)

/** The server said this page's token is no longer taken. */
const refused = (error: unknown) => error instanceof ServerError && error.status === 401
/** Nothing answered: the request did not reach a server, or what it had started to say broke off. */
const unanswered = (error: unknown) => error instanceof TypeError

/**
 * The server at `origin`, with `lost` called once when this page can no longer use it: the server was stopped,
 * or replaced by another one, and only `manina web` knows where that one is. A refusal of the token says so at
 * once. A request that got no answer does not: one may fail while the server is well, so the server is asked
 * how it is, and only a good answer to that, in five seconds, keeps the page. At the end, and on `close`, what
 * the page was waiting for is let go, so the server does not count this page among those following a task.
 */
export function browserApi(origin: string, token: string, lost: () => void): Api & { frame(path?: string): Promise<string | undefined>; stopOnLeave(path: string): void; close(): void } {
  // The page is a way in of its own, for the usage stats.
  const server = new Connection({ url: origin, token }, { [STATS_HEADERS.way]: "web" })
  const ended = new AbortController()
  const within = (signal?: AbortSignal) => (signal ? anySignal([ended.signal, signal]) : ended.signal)
  const end = () => {
    if (ended.signal.aborted) return
    ended.abort()
    lost()
  }
  let asking: Promise<void> | undefined
  /** Ask the server how it is, once for all the requests that failed together. */
  const ask = () =>
    (asking ??= server
      .get("/health", anySignal([ended.signal, timeoutSignal(HEALTH_MS)]))
      // Anything but the server's own good answer is the end: a refusal, silence, an answer that breaks off.
      .then((answer) => void (healthy(answer) || end()), () => end())
      .finally(() => (asking = undefined)))
  const failed = (error: unknown) => {
    if (ended.signal.aborted) return
    if (refused(error)) end()
    else if (unanswered(error)) void ask()
  }
  const watch = <T>(work: Promise<T>): Promise<T> =>
    work.catch((error) => {
      failed(error)
      throw error
    })
  return {
    get: (path, signal) => watch(server.get(path, within(signal))),
    delete: (path, signal) => watch(server.delete(path, within(signal))),
    post: (path, body, signal) => watch(server.post(path, body, within(signal))),
    put: (path, body, signal) => watch(server.put(path, body, within(signal))),
    async *events(runId, signal) {
      try {
        yield* server.events(runId, within(signal))
      } catch (error) {
        if (!signal?.aborted) failed(error)
        throw error
      }
    },
    /** The iPhone's screen as it is now, as a picture a page can show (a data: URL); nothing when there is none. */
    async frame(path = "/iphone/screen") {
      try {
        const bytes = await watch(server.bytes(path, ended.signal))
        let text = ""
        for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
        return "data:image/jpeg;base64," + btoa(text)
      } catch {
        return undefined
      }
    },
    /** A normal fetch may be cancelled while closing the tab. */
    stopOnLeave(path) {
      void fetch(origin + path + "/stop", { method: "POST", keepalive: true, headers: { Authorization: "Bearer " + token } }).catch(() => {})
    },
    /** Leave: nothing more is asked, and nothing is said about it. */
    close: () => ended.abort(),
  }
}
