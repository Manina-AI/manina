import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { configDir } from "@manina/core"
import {
  ensureRelayConfig,
  keyFingerprint,
  newKeyPair,
  newPairing,
  parsePairingLink,
  phoneSpec,
  readRelayConfig,
  relayUrl,
  Sealer,
  viewerHello,
  writeRelayConfig,
  PAIRING_TTL_MINUTES,
  type HelloBack,
  type KeyPair,
  type RelayScope,
} from "@manina/server"
import { parse, UsageError } from "./args.ts"
import { qrLines } from "./pair-page.ts"
import type { Output } from "./output.ts"

/**
 * `manina relay` (experimental, MANINA_RELAY=<relay URL>): remote access through a Manina relay, end to end encrypted.
 * On the phone's computer: pair, clients, approve, allow, revoke. On the viewer's: join, call, screen, tap, watch.
 */
const USAGE = [
  "manina relay pair --phone PHONE [--ttl MINUTES]   one-time pairing link + QR code (5 minutes)",
  "manina relay clients | status",
  "manina relay approve ID                          after comparing the 6-digit code",
  "manina relay allow ID read|control",
  "manina relay revoke ID",
  "manina relay join LINK [--name NAME]             (viewer) pair with a computer",
  "manina relay call METHOD PATH [JSON]             (viewer) one API request through the relay",
  "manina relay screen [--out FILE] | tap X Y       (viewer)",
  "manina relay watch [--fps 2] [--seconds 600]     (viewer) pull frames, count bytes",
].join("\n  ")

interface SavedHost {
  name: string
  relay: string
  room: string
  hostPub: string
  clientId?: string
}

interface ViewerFile {
  key: KeyPair
  hosts: SavedHost[]
}

const viewerFile = () => join(configDir(), "relay-viewer.json")

function readViewer(): ViewerFile {
  try {
    return JSON.parse(readFileSync(viewerFile(), "utf8")) as ViewerFile
  } catch {
    const fresh = { key: newKeyPair(), hosts: [] }
    writeFileSync(viewerFile(), JSON.stringify(fresh, null, 2) + "\n", { mode: 0o600 })
    return fresh
  }
}

const writeViewer = (v: ViewerFile) => writeFileSync(viewerFile(), JSON.stringify(v, null, 2) + "\n", { mode: 0o600 })

export interface ViewerState {
  t: "state"
  id: string
  state: "pending" | "approved"
  scope: RelayScope
  phones: string[]
  code: string
}

/** One end-to-end encrypted connection from this viewer to a host, through the relay. */
export class RelayViewer {
  private socket!: WebSocket
  private out!: Sealer
  private in!: Sealer
  private waiting = new Map<number, (res: { status: number; body: string }) => void>()
  private next = 1
  private revoked = false
  /** Why the connection ended, once it has. */
  ended?: string
  state?: ViewerState
  code = ""
  /** Bytes in and out on the wire (what the relay carries for this viewer). */
  bytesIn = 0
  bytesOut = 0
  onState?: (state: ViewerState) => void
  closed: Promise<string>

  private constructor(private host: SavedHost, private key: KeyPair) {
    this.closed = new Promise(() => {})
  }

  static async open(host: SavedHost, key: KeyPair, name: string, pairing?: { id: string; secret: string }): Promise<RelayViewer> {
    const v = new RelayViewer(host, key)
    await v.connect(name, pairing)
    return v
  }

  private connect(name: string, pairing?: { id: string; secret: string }): Promise<void> {
    const { hello, finish } = viewerHello(this.key, this.host.hostPub, name, pairing)
    this.socket = new WebSocket(`${this.host.relay}/v1/view/${this.host.room}`)
    this.socket.binaryType = "arraybuffer"
    let closedWith: (why: string) => void = () => {}
    this.closed = new Promise((resolve) => (closedWith = resolve))
    return new Promise((resolve, reject) => {
      let first = true
      this.socket.onopen = () => this.send(Buffer.from(JSON.stringify(hello)))
      this.socket.onclose = (event) => {
        const why = this.revoked ? "revoked by the owner" : event.reason || `closed (${event.code})`
        reject(new Error(why))
        this.ended = why
        closedWith(why)
        for (const done of this.waiting.values()) done({ status: 0, body: JSON.stringify({ error: why }) })
      }
      this.socket.onmessage = (event) => {
        const data = Buffer.from(event.data as ArrayBuffer)
        this.bytesIn += data.length
        if (first) {
          first = false
          const keys = finish(JSON.parse(data.toString("utf8")) as HelloBack)
          this.code = keys.code
          this.out = new Sealer(keys.toHost)
          this.in = new Sealer(keys.toViewer)
          return
        }
        const message = JSON.parse(this.in.open(data).toString("utf8"))
        if (message.t === "state") {
          const had = this.state
          this.state = message
          if (!had) resolve()
          this.onState?.(message)
        } else if (message.t === "res") {
          this.waiting.get(message.id)?.(message)
          this.waiting.delete(message.id)
        } else if (message.t === "revoked") {
          this.revoked = true
          this.socket.close(4001, "revoked by the owner")
        }
      }
    })
  }

  private send(data: Buffer) {
    this.bytesOut += data.length
    this.socket.send(data)
  }

  request(method: string, path: string, body?: unknown): Promise<{ status: number; body: string }> {
    if (this.ended) return Promise.resolve({ status: 0, body: JSON.stringify({ error: this.ended }) })
    const id = this.next++
    const message = { t: "req", id, method, path, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) }
    this.send(this.out.seal(Buffer.from(JSON.stringify(message))))
    return new Promise((resolve) => this.waiting.set(id, resolve))
  }

  close() {
    this.socket.close()
  }
}

async function openSaved(nameFlag?: string): Promise<{ viewer: RelayViewer; host: SavedHost }> {
  const file = readViewer()
  const host = nameFlag ? file.hosts.find((h) => h.name === nameFlag) : file.hosts[0]
  if (!host) throw new UsageError("no computer paired here yet: manina relay join LINK")
  return { viewer: await RelayViewer.open(host, file.key, "viewer"), host }
}

function hostSide() {
  const relay = relayUrl()
  if (!relay) throw new UsageError("remote access through a relay is experimental: set MANINA_RELAY to the relay's URL first")
  return ensureRelayConfig(relay)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export async function relayCommand(out: Output, args: string[]): Promise<number> {
  const [sub = "status", ...rest] = args
  switch (sub) {
    case "status":
    case "clients": {
      const cfg = hostSide()
      const clients = cfg.clients.map(({ pub, ...c }) => ({ ...c, fingerprint: keyFingerprint(pub) }))
      out.print(
        { relay: cfg.relay, room: cfg.room, fingerprint: keyFingerprint(cfg.key.pub), clients },
        [`relay ${cfg.relay}, this computer's fingerprint ${keyFingerprint(cfg.key.pub)}`, ...clients.map((c) => `  ${c.id}  ${c.name}  ${c.state}  ${c.scope}  ${c.phones.join(",")}  code ${c.code}`)].join("\n") + (clients.length ? "" : "\n  no viewers yet: manina relay pair --phone PHONE"),
      )
      return 0
    }
    case "pair": {
      const usage = "manina relay pair --phone PHONE [--ttl MINUTES]"
      const a = parse(rest, { phone: "value", ttl: "value" }, usage)
      const phone = a.value("phone")
      if (!phone) throw new UsageError(`a relay client reaches the phones it is given only: name one\n${usage}`)
      const cfg = hostSide()
      const ttl = Number(a.value("ttl") ?? PAIRING_TTL_MINUTES)
      const { pairing, link } = newPairing(cfg, phone.split(",").map(phoneSpec), ttl)
      out.print({ link, expiresAt: new Date(pairing.expiresAt).toISOString(), fingerprint: keyFingerprint(cfg.key.pub) }, [
        ...qrLines(link),
        "",
        `Scan or open on the viewer (one use, ${ttl} minutes): ${link}`,
        `This computer's fingerprint: ${keyFingerprint(cfg.key.pub)}`,
      ].join("\n"))
      const had = new Set(cfg.clients.map((c) => c.id))
      while (Date.now() < pairing.expiresAt) {
        const fresh = readRelayConfig()?.clients.find((c) => !had.has(c.id) && c.state === "pending" && c.code)
        if (fresh) {
          out.say(`A viewer asks to pair: ${fresh.name} (${fresh.id}), code ${fresh.code}. Check the viewer shows the same code, then: manina relay approve ${fresh.id}`)
          return 0
        }
        await sleep(1000)
      }
      out.say("the pairing link expired unused")
      return 1
    }
    case "approve":
    case "allow":
    case "revoke": {
      const [id, scope] = rest
      if (!id) throw new UsageError(USAGE)
      const cfg = hostSide()
      const client = cfg.clients.find((c) => c.id === id)
      if (!client) throw new UsageError(`no relay client ${id} (manina relay clients)`)
      if (sub === "revoke") cfg.clients = cfg.clients.filter((c) => c !== client)
      else if (sub === "approve") client.state = "approved"
      else if (scope === "read" || scope === "control") client.scope = scope
      else throw new UsageError("manina relay allow ID read|control")
      writeRelayConfig(cfg)
      out.print({ id, done: sub, scope: client.scope }, `${client.name} (${id}): ${sub === "revoke" ? "revoked, its connection ends now" : sub === "approve" ? `approved (${client.scope})` : `now ${client.scope}`}`)
      return 0
    }
    case "join": {
      const a = parse(rest, { name: "value" }, "manina relay join LINK [--name NAME]")
      const invite = parsePairingLink(a.rest[0] ?? "")
      if (invite.x < Date.now()) throw new UsageError("this pairing link has expired: ask for a new one (manina relay pair)")
      const file = readViewer()
      const host: SavedHost = { name: a.value("name") ?? invite.room.slice(0, 6), relay: invite.r, room: invite.room, hostPub: invite.k }
      const viewer = await RelayViewer.open(host, file.key, a.value("name") ?? "viewer", { id: invite.p, secret: invite.s })
      out.say(`Paired through the relay. Code ${viewer.code}, computer fingerprint ${keyFingerprint(invite.k)}: the owner approves once the codes match.`)
      host.clientId = viewer.state!.id
      file.hosts = [host, ...file.hosts.filter((h) => h.room !== host.room)]
      writeViewer(file)
      while (viewer.state!.state !== "approved" && Date.now() < invite.x + 10 * 60_000) await sleep(500)
      out.print(viewer.state, `approved: ${viewer.state!.scope} on ${viewer.state!.phones.join(", ")}`)
      viewer.close()
      return 0
    }
    case "call": {
      const [method = "GET", path = "/devices", body] = rest
      const { viewer } = await openSaved()
      const res = await viewer.request(method, path, body)
      viewer.close()
      out.print({ status: res.status, body: safeJson(res.body) }, `${res.status} ${res.body.slice(0, 2000)}`)
      return res.status >= 200 && res.status < 300 ? 0 : 1
    }
    case "screen": {
      const a = parse(rest, { out: "value" }, "manina relay screen [--out FILE]")
      const { viewer } = await openSaved()
      const res = await viewer.request("GET", "/phones/screen")
      viewer.close()
      if (res.status !== 200) return out.fail(new Error(`${res.status} ${res.body}`))
      const shot = JSON.parse(res.body) as { picture: string; width: number; height: number }
      const file = a.value("out") ?? "relay-screen.jpg"
      writeFileSync(file, Buffer.from(shot.picture, "base64"))
      out.print({ file, width: shot.width, height: shot.height }, `${file} (${shot.width}x${shot.height})`)
      return 0
    }
    case "tap": {
      const [x, y] = rest.map(Number)
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new UsageError("manina relay tap X Y")
      const { viewer } = await openSaved()
      const res = await viewer.request("POST", "/phones/act", { op: "tap", x, y })
      viewer.close()
      out.print({ status: res.status, body: safeJson(res.body) }, `${res.status} ${res.body.slice(0, 500)}`)
      return res.status === 200 ? 0 : 1
    }
    case "watch": {
      const a = parse(rest, { fps: "value", seconds: "value" }, "manina relay watch [--fps 2] [--seconds 600]")
      const fps = Number(a.value("fps") ?? 2)
      const seconds = Number(a.value("seconds") ?? 600)
      const { viewer } = await openSaved()
      const started = Date.now()
      let frames = 0
      let refused = 0
      while (Date.now() - started < seconds * 1000) {
        const tick = Date.now()
        const res = await viewer.request("GET", "/phones/screen")
        if (viewer.ended) break
        if (res.status === 200) frames++
        else refused++
        await sleep(Math.max(0, 1000 / fps - (Date.now() - tick)))
      }
      viewer.close()
      const total = viewer.bytesIn + viewer.bytesOut
      out.print(
        { seconds: Math.round((Date.now() - started) / 1000), fps, frames, refused, ended: viewer.ended ?? null, bytesIn: viewer.bytesIn, bytesOut: viewer.bytesOut, mbPerFrame: viewer.bytesIn / Math.max(frames, 1) / 1e6 },
        `${frames} frames (${refused} refused) in ${Math.round((Date.now() - started) / 1000)} s${viewer.ended ? ` (ended: ${viewer.ended})` : ""}: ${(viewer.bytesIn / 1e6).toFixed(1)} MB in, ${(viewer.bytesOut / 1e6).toFixed(2)} MB out, ${(total / 1e6).toFixed(1)} MB through the relay`,
      )
      return 0
    }
    default:
      throw new UsageError(`manina relay (experimental):\n  ${USAGE}`)
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}
