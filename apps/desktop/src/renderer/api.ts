// The server, as the window reaches it: through the main process. The same shape a Connection has, so the
// session is the one the terminal interface uses.

import { ServerError, type SessionApi } from "@manina/client"
import type { ServerEvent } from "@manina/contracts"
import type { Bridge, Followed, Method } from "../bridge.ts"

export type Api = SessionApi & { delete: SessionApi["get"] }

export function bridgeApi(bridge: Bridge): Api {
  const ask = async (method: Method, path: string, body?: unknown) => {
    const answer = await bridge.request(method, path, body)
    if (!answer.ok) throw new ServerError(answer.error, answer.status)
    return answer.data as any
  }
  return {
    get: (path) => ask("GET", path),
    delete: (path) => ask("DELETE", path),
    post: (path, body = {}) => ask("POST", path, body),
    put: (path, body) => ask("PUT", path, body),
    /** A run's events from its start, until it ends: what the main process sends, in the order it came. */
    async *events(runId: string, signal?: AbortSignal): AsyncGenerator<ServerEvent> {
      const waiting: Followed[] = []
      let wake = () => {}
      const stop = bridge.follow(runId, (said) => {
        waiting.push(said)
        wake()
      })
      const aborted = () => wake()
      signal?.addEventListener("abort", aborted, { once: true })
      try {
        for (;;) {
          while (waiting.length === 0 && !signal?.aborted) await new Promise<void>((resolve) => (wake = resolve))
          if (signal?.aborted) return
          const said = waiting.shift()!
          if ("done" in said) {
            if (said.error) throw new ServerError(said.error, 0)
            return
          }
          yield said.event
        }
      } finally {
        signal?.removeEventListener("abort", aborted)
        stop()
      }
    },
  }
}
