import type { DeviceList } from "@manina/contracts"
import { logTime } from "@manina/core"
import { hostAccept, macMatches, pairMac, Sealer, randomId, type Hello } from "./relay-crypto.ts"
import { ensureRelayConfig, readRelayConfig, relayAllows, scopedRequest, writeRelayConfig, type RelayClient, type RelayHostConfig } from "./relay.ts"
import { deviceAllowed } from "./remote.ts"

/** Frames between this computer and the relay: 1 byte kind, 4 bytes stream id, then the stream's bytes. */
export const FRAME = { open: 1, data: 2, close: 3 } as const

export function frame(kind: number, sid: number, payload: Uint8Array = new Uint8Array()): Buffer {
  const head = Buffer.alloc(5)
  head.writeUInt8(kind, 0)
  head.writeUInt32BE(sid, 1)
  return Buffer.concat([head, payload])
}

export function unframe(data: Buffer): { kind: number; sid: number; payload: Buffer } {
  return { kind: data.readUInt8(0), sid: data.readUInt32BE(1), payload: data.subarray(5) }
}

interface Stream {
  clientId?: string
  in?: Sealer
  out?: Sealer
  /** What the viewer was last told: sent again when the owner changes it. */
  told?: string
}

type Fetch = (request: Request) => Response | Promise<Response>

/**
 * Keep this computer in its room at the relay while the server runs: reconnect when the link drops (1 s, doubling to
 * 30 s), answer each viewer in its own stream, and apply what the owner changes in relay.json within a second.
 */
export function startRelayHost(relay: string, fetch: Fetch, token: string): () => void {
  const streams = new Map<number, Stream>()
  let socket: WebSocket | undefined
  let stopped = false
  let wait = 1000
  const config = () => readRelayConfig() ?? ensureRelayConfig(relay)

  const send = (kind: number, sid: number, payload?: Uint8Array) => socket?.readyState === WebSocket.OPEN && socket.send(frame(kind, sid, payload))
  const sendSealed = (sid: number, message: unknown) => {
    const s = streams.get(sid)
    if (s?.out) send(FRAME.data, sid, s.out.seal(Buffer.from(JSON.stringify(message))))
  }
  const close = (sid: number) => {
    streams.delete(sid)
    send(FRAME.close, sid)
  }
  const stateOf = (c: RelayClient) => ({ t: "state", id: c.id, state: c.state, scope: c.scope, phones: c.phones, code: c.code })

  const onHello = (sid: number, hello: Hello) => {
    const cfg = config()
    let client = cfg.clients.find((c) => c.pub === hello.s)
    if (!client) {
      const pairing = cfg.pairings.find((p) => p.id === hello.pair && p.expiresAt > Date.now())
      if (!pairing || !macMatches(hello.mac, pairMac(pairing.secret, hello, cfg.key.pub))) return close(sid)
      cfg.pairings = cfg.pairings.filter((p) => p !== pairing)
      client = { id: randomId(6), name: String(hello.name || "viewer").slice(0, 60), pub: hello.s, scope: "read", phones: pairing.phones, state: "pending", code: "", createdAt: Date.now(), via: "relay" }
      cfg.clients.push(client)
    }
    const { back, keys } = hostAccept(cfg.key, hello)
    if (client.state === "pending") client.code = keys.code
    client.lastSeen = Date.now()
    writeRelayConfig(cfg)
    streams.set(sid, { clientId: client.id, in: new Sealer(keys.toHost), out: new Sealer(keys.toViewer) })
    send(FRAME.data, sid, Buffer.from(JSON.stringify(back)))
    const state = stateOf(client)
    streams.get(sid)!.told = JSON.stringify(state)
    sendSealed(sid, state)
    console.error(`${logTime()} manina: relay: ${client.state === "pending" ? "a new viewer asks to pair" : "viewer connected"}: ${client.name} (${client.id})${client.state === "pending" ? `, code ${keys.code}: manina relay approve ${client.id}` : ""}`)
  }

  const onRequest = async (sid: number, req: { id: number; method: string; path: string; body?: string }) => {
    const client = config().clients.find((c) => c.id === streams.get(sid)?.clientId)
    const answer = (status: number, body: string) => sendSealed(sid, { t: "res", id: req.id, status, body })
    if (!client) return close(sid)
    if (client.state !== "approved") return answer(403, JSON.stringify({ error: "waiting for the owner to approve this viewer (manina relay approve)" }))
    const path = new URL(req.path, "http://127.0.0.1").pathname
    if (!relayAllows(client.scope, req.method, path)) return answer(403, JSON.stringify({ error: `not allowed for a ${client.scope} relay client` }))
    const scoped = scopedRequest(client.phones, req.method, req.path, req.body)
    if (!scoped) return answer(403, JSON.stringify({ error: `phone not allowed for this relay client (allowed: ${client.phones.join(", ")})` }))
    const res = await fetch(new Request(`http://127.0.0.1${scoped.path}`, {
      method: req.method,
      headers: { authorization: `Bearer ${token}`, ...(scoped.body ? { "content-type": "application/json" } : {}) },
      body: scoped.body,
    }))
    let body = await res.text()
    if (path === "/devices" && res.ok) {
      const list = JSON.parse(body) as DeviceList
      body = JSON.stringify({ ...list, devices: list.devices.filter((d) => deviceAllowed(d, client.phones)) })
    }
    answer(res.status, body)
  }

  const onMessage = (data: Buffer) => {
    const { kind, sid, payload } = unframe(data)
    if (kind === FRAME.open) return void streams.set(sid, {})
    if (kind === FRAME.close) return void streams.delete(sid)
    const s = streams.get(sid)
    if (!s) return
    try {
      if (!s.in) return onHello(sid, JSON.parse(payload.toString("utf8")) as Hello)
      const message = JSON.parse(s.in.open(payload).toString("utf8"))
      if (message.t === "req") void onRequest(sid, message).catch((error) => sendSealed(sid, { t: "res", id: message.id, status: 500, body: JSON.stringify({ error: String(error?.message ?? error) }) }))
    } catch {
      // A frame that does not open was not sealed by this stream's viewer: the stream ends.
      close(sid)
    }
  }

  const connect = () => {
    if (stopped) return
    const cfg: RelayHostConfig = config()
    socket = new WebSocket(`${cfg.relay}/v1/host/${cfg.room}`, { headers: { "x-room-key": cfg.roomKey } } as never)
    socket.binaryType = "arraybuffer"
    socket.onopen = () => {
      wait = 1000
      console.error(`${logTime()} manina: relay: waiting for viewers at ${cfg.relay}`)
    }
    socket.onmessage = (event) => onMessage(Buffer.from(event.data as ArrayBuffer))
    socket.onclose = () => {
      streams.clear()
      if (stopped) return
      setTimeout(connect, wait)
      wait = Math.min(wait * 2, 30_000)
    }
    socket.onerror = () => {}
  }

  // The owner's changes (approve, allow, revoke) reach open streams within a second.
  const watch = setInterval(() => {
    const clients = config().clients
    for (const [sid, s] of streams) {
      if (!s.out) continue
      const client = clients.find((c) => c.id === s.clientId)
      if (!client) {
        sendSealed(sid, { t: "revoked" })
        close(sid)
        continue
      }
      const state = JSON.stringify(stateOf(client))
      if (state !== s.told) {
        s.told = state
        sendSealed(sid, stateOf(client))
      }
    }
  }, 1000)

  connect()
  return () => {
    stopped = true
    clearInterval(watch)
    socket?.close()
  }
}
