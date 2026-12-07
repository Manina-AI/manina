// A client of the server on this computer, with nothing but fetch, so that it can be built for Bun or a browser.
// Finding or starting the server is the caller's (apps/server's `connect` in a terminal; in a browser, the page
// is the server's own and came with its token). The server answers no CORS preflight: a page from another origin
// cannot call it.

import type { ServerEvent } from "@manina/contracts"

/** The server refused, with its own words; and what failed and where, as words of the usage stats, when it said. */
export class ServerError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly stage?: string) {
    super(message)
  }
}

/** The refusal in a server's answer, with `note` after its words when there is one. */
async function refusal(res: Response, note?: string): Promise<ServerError> {
  const body = (await res.json().catch(() => ({}))) as { error?: unknown; code?: unknown; stage?: unknown }
  const word = (value: unknown) => (typeof value === "string" ? value : undefined)
  const said = word(body.error) ?? `the server answered ${res.status}`
  return new ServerError(note ? `${said} (${note})` : said, res.status, word(body.code), word(body.stage))
}

/** Where a server is and the token it takes. */
export interface Endpoint {
  /** Its root, like "http://127.0.0.1:4096". */
  url: string
  token: string
}

/**
 * What a client tells the server for the usage stats, each with every request: the way in it uses the phone from,
 * the coding agent it runs under, and that its stats are off. Only words the server knows are taken.
 */
export const STATS_HEADERS = { way: "X-Manina-Way", agent: "X-Manina-Agent", off: "X-Manina-Stats-Off" } as const

/** A connection to a server; `headers` go with every request, and `note` with every refusal. */
export class Connection {
  constructor(private endpoint: Endpoint, private headers: Record<string, string> = {}, private note?: string) {}

  private async fetch(path: string, init: RequestInit = {}) {
    const res = await fetch(this.endpoint.url + path, {
      ...init,
      headers: { ...this.headers, Authorization: "Bearer " + this.endpoint.token, ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers },
    })
    // A refusal of the token says all there is to say: what may follow it is not waited for.
    if (res.status === 401) {
      void res.body?.cancel().catch(() => {})
      throw new ServerError("unauthorized", 401)
    }
    return res
  }

  private async json<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const res = await this.fetch(path, { method, body: body === undefined ? undefined : JSON.stringify(body), signal })
    if (!res.ok) throw await refusal(res, this.note)
    // An answer that breaks off, or is given up on, is no answer: the failure is the caller's to see.
    return (await res.json()) as T
  }

  get = <T = any>(path: string, signal?: AbortSignal) => this.json<T>("GET", path, undefined, signal)
  post = <T = any>(path: string, body: unknown = {}, signal?: AbortSignal) => this.json<T>("POST", path, body, signal)
  put = <T = any>(path: string, body: unknown, signal?: AbortSignal) => this.json<T>("PUT", path, body, signal)
  delete = <T = any>(path: string, signal?: AbortSignal) => this.json<T>("DELETE", path, undefined, signal)

  /** The body of a GET as bytes (a picture). */
  async bytes(path: string, signal?: AbortSignal): Promise<Uint8Array> {
    const res = await this.fetch(path, { signal })
    if (!res.ok) throw await refusal(res, this.note)
    return new Uint8Array(await res.arrayBuffer())
  }

  /** A run's events from its start, until it ends. */
  async *events(runId: string, signal?: AbortSignal): AsyncGenerator<ServerEvent> {
    const res = await this.fetch(`/runs/${runId}/events`, { signal })
    if (!res.ok || !res.body) throw new ServerError(this.note ? `couldn't follow the run (${this.note})` : "couldn't follow the run", res.status)
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ""
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        buffer += value
        for (let end; (end = buffer.indexOf("\n\n")) >= 0; buffer = buffer.slice(end + 2)) {
          const data = buffer.slice(0, end).split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n")
          if (data) yield JSON.parse(data)
        }
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
  }
}
