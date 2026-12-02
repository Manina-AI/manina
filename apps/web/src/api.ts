// The server, as the page reaches it: the page is one of the server's own files, so the server is the page's
// origin, and the page is one more client with a Connection. What it needs and a program in a terminal does not:
// the token, which comes in the address `manina web` opens, and a word for the person when the server is gone.

import { Connection, ServerError, type SessionApi } from "@manina/client"

export type Api = SessionApi & Pick<Connection, "delete">

const KEPT = "manina.token"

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

/** The server said this page's token is no longer taken. */
const refused = (error: unknown) => error instanceof ServerError && error.status === 401
/** Nothing answered: the request did not reach a server, or what it had started to say broke off. */
const unanswered = (error: unknown) => error instanceof TypeError

/**
 * The server at `origin`, with `lost` called once when this page can no longer use it: the server was stopped,
 * or replaced by another one, and only `manina web` knows where that one is. A refusal of the token says so at
 * once. A request that got no answer does not: one may fail while the server is well, so the server is asked
 * how it is, and only no answer to that, or a refusal, is the end. Then, and on `close`, what the page was
 * waiting for is let go, so the server does not count this page among those following a task.
 */
export function browserApi(origin: string, token: string, lost: () => void): Api & { frame(): Promise<string | undefined>; close(): void } {
  const server = new Connection({ url: origin, token })
  const ended = new AbortController()
  const within = (signal?: AbortSignal) => (signal ? AbortSignal.any([ended.signal, signal]) : ended.signal)
  const end = () => {
    if (ended.signal.aborted) return
    ended.abort()
    lost()
  }
  let asking: Promise<void> | undefined
  /** Ask the server how it is, once for all the requests that failed together. */
  const ask = () =>
    (asking ??= server
      .get("/health", AbortSignal.any([ended.signal, AbortSignal.timeout(5000)]))
      .then(() => {}, (error) => void ((refused(error) || unanswered(error) || (error as Error)?.name === "TimeoutError") && end()))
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
    async frame() {
      try {
        const bytes = await watch(server.bytes("/iphone/screen", ended.signal))
        let text = ""
        for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
        return "data:image/jpeg;base64," + btoa(text)
      } catch {
        return undefined
      }
    },
    /** Leave: nothing more is asked, and nothing is said about it. */
    close: () => ended.abort(),
  }
}
