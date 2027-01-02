import { afterAll, expect, test } from "bun:test"
import { Client, keepModelWarm, Session } from "../src/index.ts"
import { keepModelSocket, modelSocket } from "../src/manina/socket.ts"

const answer = { point: { x: 1, y: 2 }, on_screen: true, present_prob: 1 }
const seen: string[] = []
const server = Bun.serve({
  hostname: "127.0.0.1",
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
const old = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => (seen.push("old " + new URL(req.url).pathname), new URL(req.url).pathname.endsWith("/ws") ? new Response("", { status: 404 }) : Response.json(answer)) })
afterAll(() => (keepModelSocket(false), server.stop(true), old.stop(true)))
const settle = () => Bun.sleep(100)
/** Waits until `done` holds, for up to 10 s: on a busy computer a socket can take longer to open than a moment. */
async function until(done: () => boolean): Promise<void> {
  for (const end = Date.now() + 10_000; !done() && Date.now() < end; ) await Bun.sleep(10)
}

test("a model call goes over the socket once it is open, over HTTP before; an API without it stays on HTTP", async () => {
  keepModelSocket()
  const client = new Client(Session.fake(`http://127.0.0.1:${server.port}`))
  expect(await client.locate("img", "x")).toEqual(answer)
  await until(() => modelSocket(`http://127.0.0.1:${server.port}`)?.ready === true)
  expect(await client.locate("img", "x")).toEqual(answer)
  expect(seen.splice(0)).toEqual(["http /api/playground/locate", "ws locate Bearer test"])
  // A refusal over the socket is the same error as over HTTP.
  await expect(client.locate("img", "missing")).rejects.toMatchObject({ kind: "topup", status: 402 })
  seen.length = 0

  const older = new Client(Session.fake(`http://127.0.0.1:${old.port}`))
  expect(await older.locate("img", "x")).toEqual(answer)
  // Its socket was tried and refused.
  await until(() => seen.includes("old /api/playground/ws"))
  await settle()
  expect(await older.locate("img", "x")).toEqual(answer)
  expect(seen.filter((s) => s.includes("locate"))).toEqual(["old /api/playground/locate", "old /api/playground/locate"])
  expect(modelSocket(`http://127.0.0.1:${old.port}`)?.ready).toBe(false)
}, 30_000)

test("the server's socket is open again by itself after the API closed it: the next call does not wait for a connection", async () => {
  const url = `http://127.0.0.1:${server.port}`
  const stop = keepModelWarm(() => Session.fake(url), 50)
  try {
    await until(() => modelSocket(url)?.ready === true)
    expect(modelSocket(url)?.ready).toBe(true)
    // The API (or the network) drops it while nothing is asked.
    modelSocket(url)!.close()
    expect(modelSocket(url)?.ready).toBe(false)
    await until(() => modelSocket(url)?.ready === true)
    seen.length = 0
    expect(await new Client(Session.fake(url)).locate("img", "x")).toEqual(answer)
    expect(seen).toEqual(["ws locate Bearer test"])
  } finally {
    stop()
  }
}, 30_000)

test("a renewed token is handed over on the open socket, not by opening another", async () => {
  const url = `http://127.0.0.1:${server.port}`
  keepModelSocket()
  const socket = modelSocket(url)!
  // Left open by the test before, it is handed "one"; else it opens with it.
  const handed = socket.ready
  socket.open("one")
  await until(() => socket.ready && (!handed || seen.includes("ws auth Bearer one")))
  expect(socket.ready).toBe(true)
  seen.length = 0
  socket.open("one")
  socket.open("two")
  await until(() => seen.length > 0)
  // Anything else said would come with it.
  await settle()
  expect(seen).toEqual(["ws auth Bearer two"])
  expect(socket.ready).toBe(true)
}, 30_000)
