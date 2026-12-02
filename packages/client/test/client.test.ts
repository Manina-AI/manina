import { afterAll, beforeAll, expect, test } from "bun:test"
import { Connection, ServerError } from "../src/index.ts"

let server: ReturnType<typeof Bun.serve>
let api: Connection

beforeAll(() => {
  const encoder = new TextEncoder()
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      if (req.headers.get("authorization") !== "Bearer secret") return Response.json({ error: "unauthorized" }, { status: 401 })
      const path = new URL(req.url).pathname
      if (path === "/runs/1/events") {
        // one event cut in two, then two in one piece
        const pieces = ['event: note\ndata: {"type":"no', 'te","text":"a"}\n\n', 'data: {"type":"planning"}\n\ndata: {"type":"note","text":"b"}\n\n']
        return new Response(
          new ReadableStream({
            async start(controller) {
              for (const piece of pieces) {
                controller.enqueue(encoder.encode(piece))
                await Bun.sleep(5)
              }
              controller.close()
            },
          }),
        )
      }
      if (path === "/picture") return new Response(new Uint8Array([1, 2, 3]))
      return Response.json({ error: "no such thing" }, { status: 404 })
    },
  })
  api = new Connection({ url: `http://127.0.0.1:${server.port}`, token: "secret" })
})
afterAll(() => server.stop(true))

test("events come whole, however the stream is cut", async () => {
  const seen = []
  for await (const event of api.events("1")) seen.push(event)
  expect(seen).toEqual([{ type: "note", text: "a" }, { type: "planning" }, { type: "note", text: "b" }])
})

test("a refusal is thrown with the server's words and status", async () => {
  const error = await api.get("/nothing").catch((e) => e)
  expect(error).toBeInstanceOf(ServerError)
  expect(error.message).toBe("no such thing")
  expect(error.status).toBe(404)
  expect((await new Connection({ url: `http://127.0.0.1:${server.port}`, token: "wrong" }).get("/picture").catch((e) => e)).status).toBe(401)
})

test("it builds for a browser: nothing of Bun or Node in it", async () => {
  const built = await Bun.build({ entrypoints: [import.meta.dir + "/../src/index.ts"], target: "browser" })
  expect(built.logs.filter((log) => log.level === "error")).toEqual([])
  expect(built.success).toBe(true)
  expect(await built.outputs[0]!.text()).not.toMatch(/\bBun\.|node:/)
})

test("bytes", async () => {
  expect([...(await api.bytes("/picture"))]).toEqual([1, 2, 3])
})

test("a refusal of the token is said at once, and an answer that breaks off is not taken for an empty one", async () => {
  const encoder = new TextEncoder()
  /** An answer whose body starts and never ends. */
  const stalled = (status: number, start: string) => new Response(new ReadableStream({ start: (stream) => void stream.enqueue(encoder.encode(start)) }), { status, headers: { "Content-Type": "application/json" } })
  const odd = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 0,
    fetch(req) {
      const path = new URL(req.url).pathname
      if (path === "/refused") return stalled(401, '{"error":')
      if (path === "/stalled") return stalled(200, '{"version":')
      return new Response('{"version":', { headers: { "Content-Type": "application/json" } })
    },
  })
  try {
    const there = new Connection({ url: `http://127.0.0.1:${odd.port}`, token: "secret" })
    const refused = await there.get("/refused").catch((error) => error)
    expect(refused).toBeInstanceOf(ServerError)
    expect(refused).toMatchObject({ status: 401, message: "unauthorized" })
    const deadline = AbortSignal.timeout(1000)
    const picture = await there.bytes("/refused", deadline).catch((error) => error)
    expect(deadline.aborted).toBe(false)
    expect(picture).toMatchObject({ status: 401, message: "unauthorized" })
    // given up on while its body is still coming: the giving up is what the caller sees
    const late = await there.get("/stalled", AbortSignal.timeout(100)).catch((error) => error)
    expect(late.name).toBe("TimeoutError")
    // cut short
    expect(there.get("/cut")).rejects.toThrow()
  } finally {
    odd.stop(true)
  }
})
