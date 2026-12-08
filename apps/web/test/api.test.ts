import { afterEach, expect, test } from "bun:test"
import { browserApi, takeToken, tokenIn } from "../src/api.ts"
import { tab, type Shown } from "../src/tab.ts"

function storage(kept: Record<string, string> = {}) {
  return { kept, getItem: (key: string) => kept[key] ?? null, setItem: (key: string, value: string) => void (kept[key] = value) }
}

test("the token comes with the address, is kept for the tab, and a new address replaces it", () => {
  const tab = storage()
  let scrubbed = 0
  const take = (hash: string) => takeToken(hash, () => void scrubbed++, () => tab)
  expect(take("")).toBeUndefined()
  expect(scrubbed).toBe(0)
  expect(take("#token=abc")).toBe("abc")
  expect(scrubbed).toBe(1)
  // a reload: the address no longer has it
  expect(take("")).toBe("abc")
  expect(take("#other=1")).toBe("abc")
  // `manina web` after the server was started again
  expect(take("#token=def")).toBe("def")
  expect(take("#token=")).toBe("def")
  expect(tokenIn("#token=abc")).toBe("abc")
  expect(tokenIn("#token=")).toBeUndefined()
  expect(tokenIn("")).toBeUndefined()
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

test("a refusal is the server's own and the page goes on; a token no longer taken is the end of the page", async () => {
  let lost = 0
  const api = browserApi("http://127.0.0.1:4096", "abc", () => void lost++)
  answers(() => Response.json({ error: "no such run" }, { status: 404 }))
  expect(api.get("/runs/x")).rejects.toThrow("no such run")
  await Bun.sleep(5)
  expect(lost).toBe(0)
  answers(() => Response.json({ error: "unauthorized" }, { status: 401 }))
  expect(api.get("/runs")).rejects.toThrow("unauthorized")
  await Bun.sleep(5)
  expect(lost).toBe(1)
  // it is said once, and nothing more is asked of the server
  const asked = answers(() => Response.json({ error: "unauthorized" }, { status: 401 }))
  await api.get("/runs").catch(() => {})
  await Bun.sleep(5)
  expect(lost).toBe(1)
  expect(asked.length).toBeLessThanOrEqual(1)
})

function aTab(patience?: number) {
  const shown: Shown["is"][] = []
  const made: { token: string; closed: number; lost: () => void }[] = []
  const here = tab(
    (token, lost) => {
      const api = browserApi("http://127.0.0.1:4096", token, lost)
      const entry = { token, closed: 0, lost }
      made.push(entry)
      return { ...api, close: () => (entry.closed++, api.close()) }
    },
    (now) => void shown.push(now.is),
    patience,
  )
  return { here, shown, made }
}

test("a tab shows nothing to act on while it finds its server, then the task, and what to run when there is none", async () => {
  {
    const { here, shown } = aTab()
    await here.open(undefined)
    expect(shown).toEqual(["closed"])
  }
  {
    const { here, shown } = aTab()
    answers(() => Response.json({ version: "0.2.0", pid: 1, schedules: false }))
    await here.open("abc")
    expect(shown).toEqual(["connecting", "open"])
  }
  // an answer that is not a server's, a refusal, and a server that takes too long to say
  for (const health of [() => Response.json({}), () => Response.json({ error: "unauthorized" }, { status: 401 }), (init: RequestInit) => new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)))]) {
    const { here, shown, made } = aTab(50)
    answers((_path, init) => health(init))
    await here.open("abc")
    expect(shown).toEqual(["connecting", "closed"])
    expect(made[0]!.closed).toBeGreaterThan(0)
  }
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
