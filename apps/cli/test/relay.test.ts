import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ServerWebSocket } from "bun"
import { ensureRelayConfig, newKeyPair, newPairing, readRelayConfig, Sealer, viewerHello, writeRelayConfig } from "@manina/server"
import { startRelayHost } from "../../server/src/relay-host.ts"
import { hostAccept, pairMac } from "../../server/src/relay-crypto.ts"
import { relayAllows, scopedRequest } from "../../server/src/relay.ts"
import { RelayViewer } from "../src/relay.ts"

// A relay as small as the real one: forwards bytes between the host (framed with a stream id) and each viewer.
type Data = { role: "host" | "view"; sid: number }
let host: ServerWebSocket<Data> | undefined
const viewers = new Map<number, ServerWebSocket<Data>>()
let nextSid = 1
const relay = Bun.serve<Data, never>({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (req, server) => (server.upgrade(req, { data: { role: new URL(req.url).pathname.includes("/host/") ? "host" : "view", sid: 0 } }) ? undefined : new Response("no", { status: 400 })),
  websocket: {
    open(ws) {
      if (ws.data.role === "host") return void (host = ws)
      ws.data.sid = nextSid++
      viewers.set(ws.data.sid, ws)
      host?.send(Buffer.from([1, 0, 0, 0, ws.data.sid]))
    },
    message(ws, message) {
      const data = Buffer.from(message as Buffer)
      if (ws.data.role === "view") return void host?.send(Buffer.concat([Buffer.from([2, 0, 0, 0, ws.data.sid]), data]))
      const v = viewers.get(data.readUInt32BE(1))
      if (data[0] === 3) return v?.close(4000, "closed by the host")
      v?.send(data.subarray(5))
    },
    close(ws) {
      if (ws.data.role === "view" && viewers.delete(ws.data.sid)) host?.send(Buffer.from([3, 0, 0, 0, ws.data.sid]))
    },
  },
})
const relayUrl = `ws://127.0.0.1:${relay.port}`
const asked: string[] = []
const fakeServer = async (request: Request) => {
  const url = new URL(request.url)
  asked.push(`${request.method} ${url.pathname}${url.search} ${request.method === "POST" ? await request.text() : ""}`.trim())
  if (url.pathname === "/devices") return Response.json({ devices: [{ platform: "iphone", id: "iphone", iphone: { name: "eight" } }, { platform: "android", id: "R5C" }] })
  return Response.json({ ok: true })
}
let stopHost = () => {}
beforeAll(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-relay-"))
  ensureRelayConfig(relayUrl)
  stopHost = startRelayHost(relayUrl, fakeServer, "local-token")
})
afterAll(() => {
  stopHost()
  relay.stop(true)
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await sleep(50)
  expect(ok()).toBe(true)
}

test("pair, wait for the owner, view only, then control, then revoked", async () => {
  await until(() => Boolean(host))
  const cfg = readRelayConfig()!
  const { link, pairing } = newPairing(cfg, ["iphone:eight"])
  expect(link).toStartWith("https://manina.ai/remote#")
  const key = newKeyPair()
  const saved = { name: "test", relay: relayUrl, room: cfg.room, hostPub: cfg.key.pub }
  const viewer = await RelayViewer.open(saved, key, "laptop", { id: pairing.id, secret: pairing.secret })
  expect(viewer.state!.state).toBe("pending")
  const stored = readRelayConfig()!.clients[0]!
  // Both sides show the same code: nobody sits in between.
  expect(stored.code).toBe(viewer.code)
  expect((await viewer.request("GET", "/devices")).status).toBe(403)

  stored.state = "approved"
  writeRelayConfig({ ...readRelayConfig()!, clients: [stored] })
  await until(() => viewer.state!.state === "approved")
  const devices = JSON.parse((await viewer.request("GET", "/devices")).body)
  expect(devices.devices.map((d: { id: string }) => d.id)).toEqual(["iphone"])
  expect((await viewer.request("GET", "/phones/screen")).status).toBe(200)
  expect(asked).toContain("GET /phones/screen?phone=iphone%3Aeight")
  expect((await viewer.request("POST", "/phones/act", { op: "tap", x: 1, y: 2 })).status).toBe(403)
  expect((await viewer.request("POST", "/iphones/forget", {})).status).toBe(403)
  // The token the relay client never sees is the local one; it is added here, on this computer.
  expect(asked.every((line) => !line.includes("local-token"))).toBe(true)

  writeRelayConfig({ ...readRelayConfig()!, clients: [{ ...stored, scope: "control" }] })
  await until(() => viewer.state!.scope === "control")
  expect((await viewer.request("POST", "/phones/act", { op: "tap", x: 1, y: 2 })).status).toBe(200)
  expect(asked).toContain(`POST /phones/act {"op":"tap","x":1,"y":2,"phone":"iphone:eight"}`)
  expect((await viewer.request("POST", "/phones/act", { op: "tap", x: 1, y: 2, phone: "android:R5C" })).status).toBe(403)

  // A later connection needs no pairing: the viewer's key is known.
  const again = await RelayViewer.open(saved, key, "laptop")
  expect(again.state!.state).toBe("approved")
  again.close()

  const ended = viewer.closed
  writeRelayConfig({ ...readRelayConfig()!, clients: [] })
  expect(await ended).toBe("revoked by the owner")
  // A request after that answers at once with why, not a wait that never ends.
  expect(await viewer.request("GET", "/devices")).toEqual({ status: 0, body: JSON.stringify({ error: "revoked by the owner" }) })
  await expect(RelayViewer.open(saved, key, "laptop")).rejects.toThrow()
})

test("a pairing link is used once", async () => {
  const cfg = readRelayConfig()!
  const { pairing } = newPairing(cfg, ["iphone:eight"])
  const saved = { name: "t", relay: relayUrl, room: cfg.room, hostPub: cfg.key.pub }
  ;(await RelayViewer.open(saved, newKeyPair(), "a", { id: pairing.id, secret: pairing.secret })).close()
  await expect(RelayViewer.open(saved, newKeyPair(), "b", { id: pairing.id, secret: pairing.secret })).rejects.toThrow()
})

test("a relay that puts its own key in a pairing is refused, and cannot read the session", () => {
  const hostKey = newKeyPair()
  const viewer = newKeyPair()
  const { hello, finish } = viewerHello(viewer, hostKey.pub, "v", { id: "p1", secret: "c2VjcmV0c2VjcmV0c2VjcmV0" })
  const swapped = { ...hello, s: newKeyPair().pub }
  expect(swapped.mac).not.toBe(pairMac("c2VjcmV0c2VjcmV0c2VjcmV0", swapped, hostKey.pub))
  // Keys agree only between the real host and the viewer; a host key the viewer did not pin gives other keys.
  const real = hostAccept(hostKey, hello)
  const viewerKeys = finish(real.back)
  expect(viewerKeys.toHost.equals(real.keys.toHost)).toBe(true)
  expect(viewerKeys.code).toBe(real.keys.code)
  const fake = hostAccept(newKeyPair(), hello)
  expect(finish(fake.back).toHost.equals(fake.keys.toHost)).toBe(false)
})

test("a sealed message replayed does not open", () => {
  const key = Buffer.alloc(32, 7)
  const a = new Sealer(key)
  const b = new Sealer(key)
  const box = a.seal(Buffer.from("tap"))
  expect(b.open(box).toString()).toBe("tap")
  expect(() => b.open(box)).toThrow()
})

test("scopes: view reads, control also acts, neither reaches what only the owner does", () => {
  expect(relayAllows("read", "GET", "/phones/screen")).toBe(true)
  expect(relayAllows("read", "POST", "/phones/act")).toBe(false)
  expect(relayAllows("control", "POST", "/runs/abc/answer")).toBe(true)
  expect(relayAllows("control", "POST", "/iphones/pair")).toBe(false)
  expect(relayAllows("control", "POST", "/shutdown")).toBe(false)
  expect(relayAllows("control", "GET", "/history")).toBe(false)
  expect(scopedRequest(["iphone:eight"], "GET", "/phones/screen?phone=iphone:other")).toBeUndefined()
  expect(scopedRequest(["iphone:eight"], "POST", "/runs/abc/stop")).toEqual({ path: "/runs/abc/stop", body: undefined })
  expect(scopedRequest(["iphone:eight"], "POST", "/runs", '{"goal":"x"}')).toEqual({ path: "/runs", body: '{"goal":"x","phone":"iphone:eight"}' })
})
