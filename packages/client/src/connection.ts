// A client of the server on this computer, with nothing but fetch, so that it can be built for Bun or a browser.
// Finding or starting the server is the caller's (apps/server's `connect` in a terminal; in a browser, the page
// is the server's own and came with its token). The server answers no CORS preflight: a page from another origin
// cannot call it.

import { feedbackBody, feedbackJson, feedbackPreview, FeedbackError, localFeedbackId, OUT_OF_CREDIT, type ServerEvent } from "@manina/contracts"

/** The server refused, with its own words; and what failed and where, as words of the usage stats, when it said. */
export class ServerError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly stage?: string, readonly adb?: string) {
    super(message)
  }
}

/** The refusal in a server's answer, with `note` after its words when there is one. */
async function refusal(res: Response, note?: string): Promise<ServerError> {
  const body = (await res.json().catch(() => ({}))) as { error?: unknown; code?: unknown; stage?: unknown; adb?: unknown }
  const word = (value: unknown) => (typeof value === "string" ? value : undefined)
  const said = body.code === "out_of_credit" ? OUT_OF_CREDIT : word(body.error) ?? `the server answered ${res.status}`
  return new ServerError(note ? `${said} (${note})` : said, res.status, word(body.code), word(body.stage), word(body.adb))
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

/** Said when a request names an iPhone and the server running drives one only (`onePhone`). */
const ONE_PHONE_SERVER =
  "the Manina server running is older and drives one iPhone only, whatever name is given: nothing was sent. It is replaced once its task ends, or run `manina serve --stop` and try again"

/**
 * Whether a request names an iPhone (`iphone:NAME`, `iphone:any`) in its query or its JSON body: what a server
 * that drives one iPhone would take for that one.
 */
function namesIphone(path: string, body?: unknown): boolean {
  const named = (value: unknown) => typeof value === "string" && /^iphone:/i.test(value.trim())
  const query = path.indexOf("?")
  if (query >= 0 && new URLSearchParams(path.slice(query + 1)).getAll("phone").some(named)) return true
  if (typeof body !== "string") return false
  try {
    const parsed = JSON.parse(body)
    return Boolean(parsed && typeof parsed === "object" && (named(parsed.phone) || named(parsed.platform)))
  } catch {
    return false
  }
}

/** How long a request whose server refused the connection (it is being replaced) waits for the new one, in ms. */
const REPLACED_WAIT_MS = 15_000

/** Whether fetch failed because nothing listened: the request never reached a server, so sending it again is safe. */
function refused(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code
  return code === "ECONNREFUSED" || code === "ConnectionRefused"
}

/**
 * A connection to a server; `headers` go with every request, and `note` with every refusal. `onePhone`: the server
 * drives one iPhone only (an older one, kept while its task goes on): a request naming an iPhone is refused here,
 * before it could reach that phone.
 */
export class Connection {
  constructor(private endpoint: Endpoint, private headers: Record<string, string> = {}, private note?: string, private onePhone = false) {}

  /**
   * The server on this computer found again (or started), when the one this connection had refused it: it was being
   * replaced (`manina serve --restart`, an update, another version's command), and a request sent meanwhile waits for
   * the new one, REPLACED_WAIT_MS at most, instead of failing. Set where the server is found (apps/server's `connect`).
   */
  reconnect?: () => Promise<Connection>

  private async fetch(path: string, init: RequestInit = {}) {
    if (this.onePhone && namesIphone(path, init.body)) throw new ServerError(ONE_PHONE_SERVER, 409, "server_outdated")
    const send = () => fetch(this.endpoint.url + path, {
      ...init,
      ...(path === "/feedback" ? { redirect: "error" } : {}),
      headers: { ...this.headers, Authorization: "Bearer " + this.endpoint.token, ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers },
    })
    let res: Response
    for (const until = Date.now() + REPLACED_WAIT_MS; ; ) {
      try {
        res = await send()
        break
      } catch (error) {
        if (!this.reconnect || !refused(error) || Date.now() >= until) throw error
        await new Promise((resolve) => setTimeout(resolve, 200))
        const next = await this.reconnect().catch(() => undefined)
        if (next) Object.assign(this, { endpoint: next.endpoint, note: next.note, onePhone: next.onePhone })
      }
    }
    // A refusal of the token says all there is to say: what may follow it is not waited for.
    if (res.status === 401) {
      void res.body?.cancel().catch(() => {})
      throw new ServerError("unauthorized", 401)
    }
    return res
  }

  private async json<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    if (method === "POST" && path === "/feedback") {
      const request = feedbackBody.safeParse(body)
      if (!request.success) throw new FeedbackError()
      const data = request.data
      if (data.send) data.feedback_id ??= crypto.randomUUID()
      let status = 0
      try {
        const response = await this.fetch(path, { method, body: JSON.stringify(data), signal })
        status = response.status
        if (status !== 200) throw new FeedbackError(status)
        const answer = feedbackJson(await response.text())
        if (data.send) localFeedbackId(answer, data.feedback_id!)
        else if (!feedbackPreview.safeParse(answer).success) throw new FeedbackError()
        return answer as T
      } catch (error) {
        if (error instanceof ServerError && error.status === 401) throw error
        throw new FeedbackError(status)
      }
    }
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
    yield* this.sent<ServerEvent>(res)
  }

  /** What a POST answers as server-sent events, one after the other until it ends (a live session's ticks). */
  async *stream<T = any>(path: string, body: unknown, signal?: AbortSignal): AsyncGenerator<T> {
    const res = await this.fetch(path, { method: "POST", body: JSON.stringify(body), signal })
    if (!res.ok || !res.body) throw await refusal(res, this.note)
    yield* this.sent<T>(res)
  }

  private async *sent<T>(res: Response): AsyncGenerator<T> {
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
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
