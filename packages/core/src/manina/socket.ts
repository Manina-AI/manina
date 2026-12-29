import { predictionMode } from "./adaptive.ts"
import { VERSION } from "../version.ts"

/**
 * The model's calls (locate, act, plan, diagnose) over one WebSocket kept open to the API (`/api/playground/ws`):
 * the same JSON bodies and answers as over HTTP, each frame with its own id, so no call waits for a connection or a
 * TLS handshake. On our test Mac a new connection to the API took 0.7-3.4 s, and up to 15 s, before the model's
 * 0.25 s. Only a long-lived process (the server) keeps one: an open socket keeps a process from ending. The server
 * keeps it for as long as it runs (`keepModelWarm`), however long nothing is asked.
 *
 * Whatever goes wrong with it, the call goes over HTTP: a socket that is not open yet, an API without the entry
 * (an older one answers 404), an upgrade refused, a socket that closed. A socket that failed to open is tried again
 * after RETRY_MS, never in the way of a call.
 */

/** The answer of one call, as HTTP gives it: its status, its body as text, its Retry-After. */
/**
 * What this client can make beyond tap, type, swipe, Back, Home and open, said to the account's side with every call
 * (X-Manina-Capabilities): "gestures", a plan line that long presses or drags (run.ts gestureOf), so the planner may
 * write one (an iPhone Home Screen folder is made by them); "act-v2", the model's Action Space V2 ops (act.ts V2_OPS) as
 * they are, which a client that does not say it gets turned into the ops before them; "predict-v1" and "chunk-1f",
 * single-finger trajectory prediction and same-screen deterministic chunking (/api/playground/act-predict);
 * "goal-only-no-step-text", an act with no plan may answer with no step text, where an API before it named the goal
 * itself as the step (client.ts act).
 */
export function clientCapabilities(env: Record<string, string | undefined> = process.env): string {
  return [
    "gestures",
    ...(env.MANINA_ACT_V2 === "0" ? [] : ["act-v2"]),
    ...(["1", "adaptive"].includes(predictionMode(env)) ? ["predict-v1", "chunk-1f"] : []),
    "goal-only-no-step-text",
    // Experiments, off unless asked for: the next tap's place to move the pointer to while the screen settles, and up
    // to two actions after the first on the same screen (run.ts fromQueue).
    ...(env.MANINA_PREAIM === "1" ? ["preaim"] : []),
    ...(env.MANINA_ACTION_CHUNK === "1" ? ["action-chunk-v1"] : []),
  ].join(", ")
}

export const CAPABILITIES = clientCapabilities()

export interface SocketAnswer {
  status: number
  text: string
  retryAfter: string | null
  /** The newest CLI, when the API says it with the answer. */
  cliLatest?: unknown
}

/** The socket was not open for a call (`sent` false: it goes over HTTP), or closed with it on the way (`sent`). */
export class SocketLost extends Error {
  readonly code = "ECONNRESET"
  constructor(readonly sent: boolean) {
    super("ECONNRESET: the connection to Manina closed")
  }
}

/** The routes the socket carries, by the frame type the API names them. */
const TYPES: Record<string, string> = {
  "/api/playground/locate": "locate",
  "/api/playground/act": "act",
  "/api/playground/act/beta": "act_beta",
  "/api/playground/act-predict": "act_predict",
  "/api/playground/plan": "plan",
  "/api/playground/diagnose": "diagnose",
}

/**
 * The proxy the socket to `url` goes through, as the HTTP calls do: HTTPS_PROXY (https_proxy) for wss:, HTTP_PROXY
 * (http_proxy) for ws:, unless NO_PROXY (no_proxy) names its host. Bun's fetch reads them itself, its WebSocket does not:
 * without this, behind a proxy the socket connected directly while every HTTP call went through the proxy.
 */
export function socketProxy(url: string, env: Record<string, string | undefined> = process.env): string | undefined {
  const { protocol, hostname, port } = new URL(url)
  const proxy = protocol === "wss:" ? env.HTTPS_PROXY || env.https_proxy : env.HTTP_PROXY || env.http_proxy
  if (!proxy) return
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase()
  const at = port || (protocol === "wss:" ? "443" : "80")
  for (let entry of (env.NO_PROXY ?? env.no_proxy ?? "").toLowerCase().split(/[\s,]+/).filter(Boolean)) {
    if (entry === "*") return
    // "host:port" (an IPv6 address only in brackets) is that port alone.
    const withPort = entry.match(/^\[?([^\]]*?)\]?:(\d+)$/)
    if (withPort && (entry.startsWith("[") || !withPort[1]!.includes(":"))) {
      if (withPort[2] !== at) continue
      entry = withPort[1]!
    }
    entry = entry.replace(/^\[|\]$/g, "").replace(/^\*?\./, "")
    if (host === entry || host.endsWith("." + entry)) return
  }
  return proxy
}

/** How often an open socket is pinged: Cloudflare closes one that carried nothing for 100 s. */
const PING_MS = 30_000
/** A socket that failed to open is not tried again for this long, in ms: the calls go over HTTP meanwhile. */
const RETRY_MS = 5 * 60_000

let allowed = false

/**
 * Let this process keep a socket to the API: called by the server, which runs until it is stopped. Not called by a
 * command that ends when it is done, which an open socket would keep running. MANINA_MODEL_SOCKET=0 keeps it off.
 */
export function keepModelSocket(on = true): void {
  allowed = on && process.env.MANINA_MODEL_SOCKET !== "0"
  if (!allowed) for (const socket of sockets.values()) socket.close()
}

const sockets = new Map<string, ModelSocket>()

/** The socket to this API, when this process keeps one. */
export function modelSocket(api: string): ModelSocket | undefined {
  if (!allowed) return undefined
  let socket = sockets.get(api)
  if (!socket) sockets.set(api, (socket = new ModelSocket(api)))
  return socket
}

export class ModelSocket {
  private ws?: WebSocket
  private opening = false
  private failedAt = 0
  /** The token the socket was opened with, or last handed over on it. */
  private token = ""
  private ping?: ReturnType<typeof setInterval>
  private next = 0
  private waiting = new Map<string, { resolve: (a: SocketAnswer) => void; reject: (e: Error) => void }>()

  constructor(readonly api: string) {}

  /** Whether a call made now goes over the socket. */
  get ready(): boolean {
    return this.ws?.readyState === WebSocket.OPEN
  }

  /** Whether the socket carries this route. */
  static carries(path: string): boolean {
    return path in TYPES
  }

  /**
   * Open the socket, in the background, unless it is open, opening, or failed a moment ago. Open already, with a token
   * other than the one it holds: the new one is handed over on it (an "auth" frame), so the socket the API keeps is
   * never one of an old token. Each call carries its own token as well.
   */
  open(token: string): void {
    if (this.ws?.readyState === WebSocket.OPEN && token !== this.token) {
      try {
        this.ws.send(JSON.stringify({ id: "auth", type: "auth", authorization: "Bearer " + token }))
        this.token = token
      } catch {}
    }
    if (this.ws || this.opening || Date.now() - this.failedAt < RETRY_MS) return
    this.token = token
    this.opening = true
    const url = this.api.replace(/^http/, "ws") + "/api/playground/ws"
    let ws: WebSocket
    try {
      const proxy = socketProxy(url)
      ws = new WebSocket(url, { headers: { Authorization: "Bearer " + token, "User-Agent": "manina-cli/" + VERSION, "X-Manina-Capabilities": clientCapabilities() }, ...(proxy ? { proxy } : {}) } as never)
    } catch {
      this.opening = false
      this.failedAt = Date.now()
      return
    }
    this.ws = ws
    ws.onopen = () => {
      this.opening = false
      this.ping = setInterval(() => {
        try {
          ws.send(JSON.stringify({ id: "ping", type: "ping" }))
        } catch {}
      }, PING_MS)
    }
    ws.onmessage = (event) => {
      let frame: { id?: unknown; status?: unknown; body?: unknown; retryAfter?: unknown; cliLatest?: unknown }
      try {
        frame = JSON.parse(String(event.data))
      } catch {
        return
      }
      const call = this.waiting.get(String(frame.id))
      if (!call) return
      this.waiting.delete(String(frame.id))
      const status = typeof frame.status === "number" ? frame.status : 502
      call.resolve({ status, text: JSON.stringify(frame.body ?? {}), retryAfter: typeof frame.retryAfter === "string" ? frame.retryAfter : null, cliLatest: frame.cliLatest })
    }
    ws.onerror = () => {
      if (this.opening) this.failedAt = Date.now()
    }
    ws.onclose = () => {
      if (this.opening) this.failedAt = Date.now()
      if (this.ws === ws) this.drop()
    }
  }

  /**
   * One call over the socket, its body exactly the HTTP one. `capabilities` is X-Manina-Capabilities, said with every
   * frame as with every HTTP request; `key`, its Idempotency-Key. Throws SocketLost when the socket is not open or closes before the answer; `signal` ends the wait (the answer, if it comes, is let go).
   */
  call(path: string, body: unknown, token: string, capabilities: string, signal: AbortSignal, key?: string): Promise<SocketAnswer> {
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new SocketLost(false))
    const id = String(++this.next)
    return new Promise<SocketAnswer>((resolve, reject) => {
      const done = () => signal.removeEventListener("abort", stop)
      const stop = () => {
        this.waiting.delete(id)
        reject(signal.reason ?? new Error("stopped"))
      }
      signal.addEventListener("abort", stop, { once: true })
      this.waiting.set(id, { resolve: (a) => (done(), resolve(a)), reject: (e) => (done(), reject(e)) })
      try {
        ws.send(JSON.stringify({ id, type: TYPES[path], authorization: "Bearer " + token, capabilities, ...(key ? { idempotency_key: key } : {}), body }))
      } catch {
        this.waiting.delete(id)
        done()
        reject(new SocketLost(false))
      }
    })
  }

  close(): void {
    const ws = this.ws
    this.drop()
    try {
      ws?.close()
    } catch {}
  }

  private drop(): void {
    this.ws = undefined
    this.opening = false
    clearInterval(this.ping)
    for (const call of this.waiting.values()) call.reject(new SocketLost(true))
    this.waiting.clear()
  }
}
