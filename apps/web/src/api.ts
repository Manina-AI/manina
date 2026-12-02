// The server, as the page reaches it: the page is one of the server's own files, so the server is the page's
// origin, and the page is one more client with a Connection. What it needs and a program in a terminal does not:
// the token, which comes in the address `manina web` opens, and a word for the person when the server is gone.

import { Connection, ServerError, type SessionApi } from "@manina/client"

export type Api = SessionApi & Pick<Connection, "delete">

const KEPT = "manina.token"

/**
 * The server's token: from the address the page was opened with (`#token=…`, which a browser sends to nobody),
 * else the one this tab was given before. It is kept for the tab only, so that a reload goes on working, and the
 * caller takes it out of the address bar.
 */
export function takeToken(hash: string, kept: Pick<Storage, "getItem" | "setItem">): string | undefined {
  const given = new URLSearchParams(hash.replace(/^#/, "")).get("token")
  if (given) kept.setItem(KEPT, given)
  return given || kept.getItem(KEPT) || undefined
}

/** Whether a failure says this page cannot go on: its token is no longer taken, or nothing answers at all. */
function gone(error: unknown): boolean {
  if (error instanceof ServerError) return error.status === 401
  return error instanceof TypeError
}

/**
 * The server at `origin`, with `lost` called once the server stops taking this page's token or stops answering:
 * it was stopped, or replaced by another one, and only `manina web` knows where that one is.
 */
export function browserApi(origin: string, token: string, lost: () => void): Api & { frame(): Promise<string | undefined> } {
  const server = new Connection({ url: origin, token })
  const watch = <T>(work: Promise<T>): Promise<T> =>
    work.catch((error) => {
      if (gone(error)) lost()
      throw error
    })
  return {
    get: (path, signal) => watch(server.get(path, signal)),
    delete: (path, signal) => watch(server.delete(path, signal)),
    post: (path, body, signal) => watch(server.post(path, body, signal)),
    put: (path, body, signal) => watch(server.put(path, body, signal)),
    async *events(runId, signal) {
      try {
        yield* server.events(runId, signal)
      } catch (error) {
        if (!signal?.aborted && gone(error)) lost()
        throw error
      }
    },
    /** The iPhone's screen as it is now, as a picture a page can show (a data: URL); nothing when there is none. */
    async frame() {
      try {
        const bytes = await watch(server.bytes("/iphone/screen"))
        let text = ""
        for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
        return "data:image/jpeg;base64," + btoa(text)
      } catch {
        return undefined
      }
    },
  }
}
