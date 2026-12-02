import { expect, test } from "bun:test"
import { ServerError } from "@manina/client"
import type { ServerEvent } from "@manina/contracts"
import { isApiPath, type Bridge, type Followed } from "../src/bridge.ts"
import { bridgeApi } from "../src/renderer/api.ts"

test("only a path of the server's own API can be asked for", () => {
  for (const path of ["/runs", "/runs/abc-123/events", "/models?provider=mine", "/auth/openai-codex/login?attempt=3", "/intents/a%20b"]) expect(isApiPath(path)).toBe(true)
  for (const path of ["runs", "//evil.test/x", "http://evil.test/", "/runs\n/x", "/a b", "/x#y", "/x@evil.test", "", undefined, 3]) expect(isApiPath(path)).toBe(false)
})

/** A main process, scripted: what it answers, and what a followed run says. */
function bridge() {
  const asked: unknown[][] = []
  let tell: ((said: Followed) => void) | undefined
  let stopped = 0
  const made: Bridge = {
    async request(method, path, body) {
      asked.push([method, path, body])
      return path === "/nothing" ? { ok: false, error: "no such thing", status: 404 } : { ok: true, data: { path } }
    },
    follow(_runId, listener) {
      tell = listener
      return () => void stopped++
    },
    info: async () => ({ version: "1", platform: "test" }),
    frame: async () => undefined,
  }
  return { made, asked, tell: (said: Followed) => tell!(said), stopped: () => stopped }
}

test("the window's requests go through the main process, and a refusal is thrown as a connection throws it", async () => {
  const { made, asked } = bridge()
  const api = bridgeApi(made)
  expect(await api.get("/runs")).toEqual({ path: "/runs" })
  await api.post("/runs", { goal: "g" })
  await api.put("/config", { mode: "ask" })
  expect(asked).toEqual([["GET", "/runs", undefined], ["POST", "/runs", { goal: "g" }], ["PUT", "/config", { mode: "ask" }]])
  const refused = await api.get("/nothing").catch((error) => error)
  expect(refused).toBeInstanceOf(ServerError)
  expect(refused).toMatchObject({ message: "no such thing", status: 404 })
})

test("a run's events come in order until its stream is over, a broken stream is thrown, and leaving stops the following", async () => {
  const note = (text: string) => ({ type: "note", text }) as ServerEvent
  {
    const { made, tell, stopped } = bridge()
    const seen: ServerEvent[] = []
    const reading = (async () => {
      for await (const event of bridgeApi(made).events("run-1")) seen.push(event)
    })()
    await Bun.sleep(5)
    tell({ event: note("a") })
    tell({ event: note("b") })
    await Bun.sleep(5)
    tell({ event: note("c") })
    tell({ done: true })
    await reading
    expect(seen).toEqual([note("a"), note("b"), note("c")])
    expect(stopped()).toBe(1)
  }
  {
    const { made, tell } = bridge()
    const reading = (async () => {
      for await (const _ of bridgeApi(made).events("run-1")) void _
    })()
    await Bun.sleep(5)
    tell({ done: true, error: "the server went away" })
    expect(reading).rejects.toThrow("the server went away")
  }
  {
    const { made, stopped } = bridge()
    const stop = new AbortController()
    const reading = (async () => {
      for await (const _ of bridgeApi(made).events("run-1", stop.signal)) void _
    })()
    await Bun.sleep(5)
    stop.abort()
    await reading
    expect(stopped()).toBe(1)
  }
})
