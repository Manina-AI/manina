// Which server this tab is using, and what the page shows for it: nothing to act on while the server is being
// found, the task once it has answered, and what to run when there is none. Kept apart from the page's drawing
// so that it can be tried without a browser.

import { healthy, HEALTH_MS, timeoutSignal, type browserApi } from "./api.ts"

type Server = ReturnType<typeof browserApi>

export type Shown = { is: "closed" } | { is: "connecting" } | { is: "open"; api: Server; version: string; n: number }

export function tab(connect: (token: string, lost: () => void) => Server, show: (shown: Shown) => void, patience = HEALTH_MS) {
  /** The server this tab is using, or finding, and with which token. Nothing once the page has lost it. */
  let now: { token: string; api: Server } | undefined
  /** Which opening this is: an earlier one that is still finding its server has nothing to say any more. */
  let opening = 0

  /** Show the server the token is for, or that there is none to show. */
  async function open(token: string | undefined): Promise<void> {
    const mine = ++opening
    now?.api.close()
    now = undefined
    let said = false
    const closed = () => {
      if (mine !== opening || said) return
      said = true
      now = undefined
      show({ is: "closed" })
    }
    if (!token) return closed()
    // What was on the page belongs to the server before: it is taken away now, not when the next one has answered.
    show({ is: "connecting" })
    const api = connect(token, closed)
    now = { token, api }
    try {
      // A server that does not say how it is in time is not one to wait for with nothing on the page.
      const health = await api.get("/health", timeoutSignal(patience))
      // An answer that is not a Manina server's is no server to show, though it came.
      if (!healthy(health)) throw new Error("not a Manina server")
      if (mine === opening) show({ is: "open", api, version: health.version, n: mine })
    } catch {
      api.close()
      closed()
    }
  }

  return {
    open,
    /**
     * A token that came with an address while the page was open. The token of the server the tab is already
     * using changes nothing: opening that server again would stop following the task, and a task takes its last
     * follower leaving as a no to its question. A tab that has lost its server tries the token again.
     */
    arrive(token: string | undefined): void {
      if (token && token !== now?.token) void open(token)
    },
  }
}
