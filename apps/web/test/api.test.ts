import { afterEach, expect, test } from "bun:test"
import { browserApi, takeToken } from "../src/api.ts"

function storage(kept: Record<string, string> = {}) {
  return { kept, getItem: (key: string) => kept[key] ?? null, setItem: (key: string, value: string) => void (kept[key] = value) }
}

test("the token comes with the address, is kept for the tab, and a new address replaces it", () => {
  const tab = storage()
  expect(takeToken("", tab)).toBeUndefined()
  expect(takeToken("#token=abc", tab)).toBe("abc")
  // a reload: the address no longer has it
  expect(takeToken("", tab)).toBe("abc")
  expect(takeToken("#other=1", tab)).toBe("abc")
  // `manina web` after the server was started again
  expect(takeToken("#token=def", tab)).toBe("def")
  expect(takeToken("#token=", tab)).toBe("def")
})

const real = globalThis.fetch
afterEach(() => void (globalThis.fetch = real))
/** A server, scripted: what it answers to each path. */
function answers(by: (path: string, init: RequestInit) => Response | Promise<Response>) {
  const asked: { path: string; token: string | null; method: string }[] = []
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname
    asked.push({ path, token: new Headers(init.headers).get("authorization"), method: init.method ?? "GET" })
    return by(path, init)
  }) as unknown as typeof fetch
  return asked
}

test("the page asks its own origin with the token, like any client", async () => {
  const asked = answers(() => Response.json({ ok: true }))
  let lost = 0
  const api = browserApi("http://127.0.0.1:4096", "abc", () => void lost++)
  expect(await api.get("/runs")).toEqual({ ok: true })
  await api.post("/runs", { goal: "g" })
  await api.put("/config", { mode: "ask" })
  await api.delete("/intents/x")
  expect(asked).toEqual([
    { path: "/runs", token: "Bearer abc", method: "GET" },
    { path: "/runs", token: "Bearer abc", method: "POST" },
    { path: "/config", token: "Bearer abc", method: "PUT" },
    { path: "/intents/x", token: "Bearer abc", method: "DELETE" },
  ])
  expect(lost).toBe(0)
})

test("a refusal is the server's own and the page goes on; a token no longer taken, or no answer at all, is the end of the page", async () => {
  let lost = 0
  const api = browserApi("http://127.0.0.1:4096", "abc", () => void lost++)
  answers(() => Response.json({ error: "no such run" }, { status: 404 }))
  expect(api.get("/runs/x")).rejects.toThrow("no such run")
  await Bun.sleep(1)
  expect(lost).toBe(0)
  answers(() => Response.json({ error: "unauthorized" }, { status: 401 }))
  expect(api.get("/runs")).rejects.toThrow("unauthorized")
  await Bun.sleep(1)
  expect(lost).toBe(1)
  answers(() => {
    throw new TypeError("Failed to fetch")
  })
  expect(api.post("/runs", {})).rejects.toThrow("Failed to fetch")
  await Bun.sleep(1)
  expect(lost).toBe(2)
  // following a run that the page itself stopped following is not the server going away
  const stop = new AbortController()
  answers(() => {
    stop.abort()
    throw new DOMException("aborted", "AbortError")
  })
  const reading = (async () => {
    for await (const _ of api.events("run-1", stop.signal)) void _
  })()
  expect(reading).rejects.toThrow("aborted")
  await Bun.sleep(1)
  expect(lost).toBe(2)
})

test("the phone's screen is a picture the page can show, and no picture is nothing", async () => {
  let lost = 0
  const api = browserApi("http://127.0.0.1:4096", "abc", () => void lost++)
  const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => i % 251)
  answers(() => new Response(bytes))
  const picture = await api.frame()
  expect(picture).toStartWith("data:image/jpeg;base64,")
  expect(Buffer.from(picture!.slice(23), "base64").equals(Buffer.from(bytes))).toBe(true)
  answers(() => Response.json({ error: "no iPhone is mirroring" }, { status: 404 }))
  expect(await api.frame()).toBeUndefined()
  expect(lost).toBe(0)
  answers(() => Response.json({ error: "unauthorized" }, { status: 401 }))
  expect(await api.frame()).toBeUndefined()
  expect(lost).toBe(1)
})
