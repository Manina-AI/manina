import { afterAll, expect, test } from "bun:test"
import { Client, Session } from "../src/index.ts"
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
