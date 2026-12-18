import { afterAll, expect, test } from "bun:test"
import { Client, keepModelWarm, Session } from "../src/index.ts"
import { keepModelSocket, modelSocket } from "../src/manina/socket.ts"

const answer = { point: { x: 1, y: 2 }, on_screen: true, present_prob: 1 }
const seen: string[] = []
const server = Bun.serve({
  port: 0,
  fetch(req, s) {
    const path = new URL(req.url).pathname
    if (path === "/api/playground/ws") return s.upgrade(req) ? undefined : new Response("", { status: 400 })
    seen.push("http " + path)
    return Response.json(answer)
  },
  websocket: {
    message(ws, data) {
      const frame = JSON.parse(String(data))
      seen.push(`ws ${frame.type} ${frame.authorization}`)
      if (frame.type === "auth") return void ws.send(JSON.stringify({ id: frame.id, type: "auth", ok: true, status: 200, body: { authenticated: true } }))
      ws.send(JSON.stringify({ id: frame.id, ok: true, status: frame.body.text === "missing" ? 402 : 200, body: answer }))
    },
  },
})
const old = Bun.serve({ port: 0, fetch: (req) => (seen.push("old " + new URL(req.url).pathname), new URL(req.url).pathname.endsWith("/ws") ? new Response("", { status: 404 }) : Response.json(answer)) })
afterAll(() => (keepModelSocket(false), server.stop(true), old.stop(true)))
const settle = () => Bun.sleep(100)

test("a model call goes over the socket once it is open, over HTTP before; an API without it stays on HTTP", async () => {
  keepModelSocket()
  const client = new Client(Session.fake(`http://127.0.0.1:${server.port}`))
  expect(await client.locate("img", "x")).toEqual(answer)
  await settle()
  expect(await client.locate("img", "x")).toEqual(answer)
  expect(seen.splice(0)).toEqual(["http /api/playground/locate", "ws locate Bearer test"])
  // A refusal over the socket is the same error as over HTTP.
  expect(client.locate("img", "missing")).rejects.toMatchObject({ kind: "topup", status: 402 })
  await settle()
  seen.length = 0

  const older = new Client(Session.fake(`http://127.0.0.1:${old.port}`))
  expect(await older.locate("img", "x")).toEqual(answer)
  await settle()
  expect(await older.locate("img", "x")).toEqual(answer)
  expect(seen.filter((s) => s.includes("locate"))).toEqual(["old /api/playground/locate", "old /api/playground/locate"])
  expect(modelSocket(`http://127.0.0.1:${old.port}`)?.ready).toBe(false)
})

test("the server's socket is open again by itself after the API closed it: the next call does not wait for a connection", async () => {
  const url = `http://127.0.0.1:${server.port}`
  const stop = keepModelWarm(() => Session.fake(url), 50)
  try {
    await settle()
    expect(modelSocket(url)?.ready).toBe(true)
    // The API (or the network) drops it while nothing is asked.
    modelSocket(url)!.close()
    expect(modelSocket(url)?.ready).toBe(false)
    await settle()
    seen.length = 0
    expect(await new Client(Session.fake(url)).locate("img", "x")).toEqual(answer)
    expect(seen).toEqual(["ws locate Bearer test"])
  } finally {
    stop()
  }
})

test("a renewed token is handed over on the open socket, not by opening another", async () => {
  const url = `http://127.0.0.1:${server.port}`
  keepModelSocket()
  const socket = modelSocket(url)!
  socket.open("one")
  await settle()
  expect(socket.ready).toBe(true)
  seen.length = 0
  socket.open("one")
  socket.open("two")
  await settle()
  expect(seen).toEqual(["ws auth Bearer two"])
  expect(socket.ready).toBe(true)
})
