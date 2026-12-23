import { expect, test } from "bun:test"
import { createCipheriv, createHash, createPublicKey, generateKeyPairSync, diffieHellman, sign, verify } from "node:crypto"
import { existsSync, mkdtempSync, statSync } from "node:fs"
import { connect } from "node:net"
import { networkInterfaces, tmpdir } from "node:os"
import { join } from "node:path"
import { AirPlay, type AirPlayEvent } from "../src/device/iphone/airplay.ts"
import { hasNative, iphoneHost, nativePath } from "../src/device/iphone/host.ts"

const program = iphoneHost()?.receiver
const found = program && hasNative(program) ? nativePath(program) : undefined
// A receiver built before its source last changed is the old receiver: its tests wait until it is built again.
const sources = ["receiver.c", "peer.patch", "CMakeLists.txt"].map((name) => join(import.meta.dir, "../../../native/airplay", name))
const stale = found !== undefined && sources.some((source) => existsSync(source) && statSync(source).mtimeMs > statSync(found).mtimeMs)
if (stale) console.warn(`skipping the receiver's tests: ${found} is older than native/airplay; run native/build.sh to test it`)
const built = found !== undefined && !stale

const raw = (key: import("node:crypto").KeyObject) => key.export({ type: "spki", format: "der" }).subarray(-32)
const publicKey = (type: "ed25519" | "x25519", bytes: Uint8Array) =>
  createPublicKey({ key: Buffer.concat([Buffer.from(type === "ed25519" ? "302a300506032b6570032100" : "302a300506032b656e032100", "hex"), bytes]), format: "der", type: "spki" })

/** A receiver on its own identity, and a way to wait for its next event of a kind. */
function receiver(adopt?: { socket: string; pid: number; fallback: () => void }) {
  const events: AirPlayEvent[] = []
  let wake = () => {}
  const air = new AirPlay({
    ...(adopt ? { adopt } : {}),
    program: nativePath(program!),
    name: "Manina Protocol Test",
    identity: "02:00:00:00:AE:01",
    keyFile: join(mkdtempSync(join(tmpdir(), "manina-")), "key"),
    width: 480,
    height: 1040,
    fps: 5,
    onEvent: (event) => (events.push(event), wake()),
  })
  const next = async <T extends AirPlayEvent["type"]>(type: T): Promise<Extract<AirPlayEvent, { type: T }>> => {
    for (const deadline = Date.now() + 5000; Date.now() < deadline; ) {
      const at = events.findIndex((event) => event.type === type)
      if (at >= 0) return events.splice(at, 1)[0] as never
      await Promise.race([new Promise<void>((resolve) => (wake = resolve)), Bun.sleep(100)])
    }
    throw new Error(`no ${type} event`)
  }
  return { air, next }
}

/** One RTSP connection: send a request, get the body of its 200 answer. */
async function rtsp(host: string, port: number) {
  const socket = connect(port, host)
  let buffer = Buffer.alloc(0)
  let wake = () => {}
  socket.on("data", (chunk: Buffer) => ((buffer = Buffer.concat([buffer, chunk])), wake()))
  await new Promise((resolve, reject) => socket.once("connect", resolve).once("error", reject))
  let seq = 0
  const request = async (method: string, path: string, body: Uint8Array = new Uint8Array()) => {
    let head = `${method} ${path} RTSP/1.0\r\nCSeq: ${++seq}\r\n`
    if (body.length) head += `Content-Length: ${body.length}\r\nContent-Type: application/octet-stream\r\n`
    socket.write(Buffer.concat([Buffer.from(head + "\r\n"), body]))
    for (const deadline = Date.now() + 3000; Date.now() < deadline; ) {
      const end = buffer.indexOf("\r\n\r\n")
      const head = end >= 0 ? buffer.subarray(0, end).toString() : ""
      const size = Number(/content-length: (\d+)/i.exec(head)?.[1] ?? 0)
      if (end >= 0 && buffer.length >= end + 4 + size) {
        expect(head.split("\r\n")[0]).toContain("200 OK")
        const out = buffer.subarray(end + 4, end + 4 + size)
        buffer = buffer.subarray(end + 4 + size)
        return out
      }
      await Promise.race([new Promise<void>((resolve) => (wake = resolve)), Bun.sleep(50)])
    }
    throw new Error(`no answer to ${method} ${path}`)
  }
  return { request, close: () => socket.destroy() }
}

test.skipIf(!built)("a receiver kept by a server that goes is taken over by the next one, still listening on its port", async () => {
  const first = receiver()
  const { port } = await first.next("ready")
  const pid = first.air.pid!
  const socket = process.platform === "win32" ? `\\\\.\\pipe\\manina-test-${process.pid}` : join(mkdtempSync(join(tmpdir(), "manina-")), "r.sock")
  await first.air.stop({ seconds: 5, socket })
  let fell = false
  const second = receiver({ socket, pid, fallback: () => (fell = true) })
  try {
    expect((await second.next("ready")).port).toBe(port)
    expect([fell, second.air.kept, second.air.pid]).toEqual([false, true, pid])
  } finally {
    await second.air.stop()
  }
  // Ended with the server that took it over: nothing is left to take over.
  expect(() => process.kill(pid, 0)).toThrow()
})

test.skipIf(!built)("the receiver pairs with a sender over RTSP", async () => {
  const { air, next } = receiver()
  try {
    const { port } = await next("ready")
    air.admit("127.0.0.1")
    const link = await rtsp("127.0.0.1", port)
    await next("connected")
    const info = await link.request("GET", "/info")
    expect(info.subarray(0, 6).toString()).toBe("bplist")
    expect(info.includes("Manina Protocol Test")).toBe(true)

    const signing = generateKeyPairSync("ed25519")
    const identity = raw(signing.publicKey)
    const deviceKey = await link.request("POST", "/pair-setup", identity)
    expect(deviceKey.length).toBe(32)
    expect(info.includes(deviceKey)).toBe(true)
    const exchange = generateKeyPairSync("x25519")
    const mine = raw(exchange.publicKey)
    const reply = await link.request("POST", "/pair-verify", Buffer.concat([Buffer.from([1, 0, 0, 0]), mine, identity]))
    expect(reply.length).toBe(96)
    const theirs = reply.subarray(0, 32)
    const shared = diffieHellman({ privateKey: exchange.privateKey, publicKey: publicKey("x25519", theirs) })
    const derive = (label: string) => createHash("sha512").update(label).update(shared).digest().subarray(0, 16)
    const ctr = createCipheriv("aes-128-ctr", derive("Pair-Verify-AES-Key"), derive("Pair-Verify-AES-IV"))
    expect(verify(null, Buffer.concat([theirs, mine]), publicKey("ed25519", deviceKey), ctr.update(reply.subarray(32)))).toBe(true)
    const signature = ctr.update(sign(null, Buffer.concat([mine, theirs]), signing.privateKey))
    await link.request("POST", "/pair-verify", Buffer.concat([Buffer.alloc(4), signature]))
    link.close()
  } finally {
    await air.stop()
  }
  expect((await next("exit")).code).toBe(0)
}, 20_000)

const lan = Object.values(networkInterfaces()).flat().find((a) => a && a.family === "IPv4" && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(a.address))?.address

test.skipIf(!built || !lan)("nobody is admitted until told; the first sender then owns the receiver", async () => {
  const { air, next } = receiver()
  try {
    const { port } = await next("ready")
    // Not admitted: the connection is closed before any answer.
    const refused = await rtsp(lan!, port)
    expect(refused.request("GET", "/info")).rejects.toThrow("no answer")
    air.admit("any")
    await Bun.sleep(200)
    const link = await rtsp(lan!, port)
    expect((await next("owner")).ip).toBe(lan!)
    expect((await link.request("GET", "/info")).subarray(0, 6).toString()).toBe("bplist")
    link.close()
    refused.close()
  } finally {
    await air.stop()
  }
}, 20_000)
