import { expect, test } from "bun:test"
import { Connection } from "../src/connection.ts"

test("a request whose server is being replaced waits for the new one instead of failing", async () => {
  // A port nothing listens on: the old server, gone.
  const gone = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() })
  const url = `http://127.0.0.1:${gone.port}`
  gone.stop(true)
  const connection = new Connection({ url, token: "t" })
  expect(await connection.get("/health").then(() => "ok", (error) => error.code)).toMatch(/ConnectionRefused|ECONNREFUSED/)

  let found = 0
  const fresh = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ ok: true }) })
  connection.reconnect = async () => {
    // The new server answers from the second look on.
    if (++found < 2) return new Connection({ url, token: "t" })
    return new Connection({ url: `http://127.0.0.1:${fresh.port}`, token: "t" })
  }
  expect(await connection.get("/health")).toEqual({ ok: true })
  expect(found).toBe(2)
  fresh.stop(true)
})
