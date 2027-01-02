import { afterAll, afterEach, expect, test } from "bun:test"
import net from "node:net"
import { keepModelSocket, modelSocket, socketProxy } from "../src/manina/socket.ts"

test("the socket's proxy: HTTPS_PROXY for wss, HTTP_PROXY for ws, none without one or when NO_PROXY names the host", () => {
  const url = "wss://api.example.test/api/playground/ws"
  expect(socketProxy(url, {})).toBeUndefined()
  expect(socketProxy(url, { HTTP_PROXY: "http://p:1" })).toBeUndefined()
  expect(socketProxy(url, { HTTPS_PROXY: "http://p:1" })).toBe("http://p:1")
  expect(socketProxy(url, { https_proxy: "http://p:2" })).toBe("http://p:2")
  expect(socketProxy("ws://api.example.test/x", { HTTP_PROXY: "http://p:3", HTTPS_PROXY: "http://p:1" })).toBe("http://p:3")
  for (const NO_PROXY of ["api.example.test", "example.test", ".example.test", "*.example.test", "other.test, API.example.test", "*", "api.example.test:443"])
    expect(socketProxy(url, { HTTPS_PROXY: "http://p:1", NO_PROXY })).toBeUndefined()
  for (const NO_PROXY of ["other.test", "sg.example.test", "xexample.test", "api.example.test:8443", "::1"])
    expect(socketProxy(url, { HTTPS_PROXY: "http://p:1", NO_PROXY })).toBe("http://p:1")
  expect(socketProxy(url, { HTTPS_PROXY: "http://p:1", no_proxy: "example.test" })).toBeUndefined()
  expect(socketProxy("ws://[::1]:8080/x", { HTTP_PROXY: "http://p:1", NO_PROXY: "[::1]:8080" })).toBeUndefined()
})

// The API under a name that does not resolve: only a proxy that tunnels it to this computer reaches it.
const api = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req, s) => (s.upgrade(req) ? undefined : new Response("", { status: 400 })), websocket: { message() {} } })
const connects: string[] = []
const proxy = net
  .createServer((client) =>
    client.once("data", (head) => {
      const target = head.toString().split("\r\n")[0]!
      connects.push(target)
      const up = net.connect(api.port!, "127.0.0.1", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n")
        up.pipe(client)
        client.pipe(up)
      })
      up.on("error", () => client.destroy())
    }),
  )
  .listen(0, "127.0.0.1")
await new Promise((ok) => proxy.once("listening", ok))
const saved = { HTTP_PROXY: process.env.HTTP_PROXY, http_proxy: process.env.http_proxy, NO_PROXY: process.env.NO_PROXY, no_proxy: process.env.no_proxy }
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v)
  keepModelSocket(false)
})
afterAll(() => (api.stop(true), proxy.close()))

async function opened(url: string, env: Record<string, string>, wait = 5_000): Promise<boolean> {
  for (const k of Object.keys(saved)) delete process.env[k]
  Object.assign(process.env, env)
  keepModelSocket()
  const socket = modelSocket(url)!
  socket.open("t")
  for (const end = Date.now() + wait; !socket.ready && Date.now() < end; ) await Bun.sleep(10)
  return socket.ready
}

test("with a proxy set the socket goes through it; without one, or with NO_PROXY naming the host, it connects directly", async () => {
  const proxyUrl = `http://127.0.0.1:${(proxy.address() as net.AddressInfo).port}`
  expect(await opened(`http://manina.invalid:${api.port}`, { HTTP_PROXY: proxyUrl })).toBe(true)
  expect(connects.splice(0)).toEqual([`CONNECT manina.invalid:${api.port} HTTP/1.1`])
  // Directly, the name does not resolve.
  expect(await opened(`http://direct.manina.invalid:${api.port}`, {}, 1_500)).toBe(false)
  expect(await opened(`http://skip.manina.invalid:${api.port}`, { HTTP_PROXY: proxyUrl, NO_PROXY: "skip.manina.invalid" }, 1_500)).toBe(false)
  expect(connects).toEqual([])
}, 30_000)
