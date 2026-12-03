import { afterEach, expect, test } from "bun:test"
import { anySignal, browserApi, healthy, takeToken, timeoutSignal, tokenIn } from "../src/api.ts"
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

test("where a page is allowed no storage, the address is still cleared and the token still used", () => {
  for (const storage of [
    () => {
      throw new DOMException("denied", "SecurityError")
    },
    () => ({
      getItem: () => null,
      setItem: () => {
        throw new DOMException("full", "QuotaExceededError")
      },
    }),
  ]) {
    let scrubbed = 0
    expect(takeToken("#token=abc", () => void scrubbed++, storage)).toBe("abc")
    expect(scrubbed).toBe(1)
    expect(takeToken("", () => void scrubbed++, storage)).toBeUndefined()
  }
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

test("one request that got no answer is not the end: the server is asked how it is, and only its silence is", async () => {
  {
    let lost = 0
    const api = browserApi("http://127.0.0.1:4096", "abc", () => void lost++)
    // the picture fails once; the server is well
    const asked = answers((path) => {
      if (path === "/iphone/screen") throw new TypeError("Failed to fetch")
      return Response.json({ version: "1" })
    })
    expect(await api.frame()).toBeUndefined()
    await Bun.sleep(5)
    expect(asked.map((a) => a.path)).toEqual(["/iphone/screen", "/health"])
    expect(lost).toBe(0)
    // and the page goes on working
    expect(await api.get("/runs")).toEqual({ version: "1" })
  }
  {
    let lost = 0
    const api = browserApi("http://127.0.0.1:4096", "abc", () => void lost++)
    // nothing answers: several requests fail together, the server is asked once, and the page ends once
    const asked = answers(() => {
      throw new TypeError("Failed to fetch")
    })
    await Promise.allSettled([api.post("/runs", {}), api.get("/devices"), api.frame()])
    await Bun.sleep(5)
    expect(asked.filter((a) => a.path === "/health").length).toBe(1)
    expect(lost).toBe(1)
  }
  {
    let lost = 0
    const api = browserApi("http://127.0.0.1:4096", "abc", () => void lost++)
    // another server is there now: it does not take this page's token
    answers((path) => {
      if (path === "/health") return Response.json({ error: "unauthorized" }, { status: 401 })
      throw new TypeError("Failed to fetch")
    })
    await api.get("/devices").catch(() => {})
    await Bun.sleep(5)
    expect(lost).toBe(1)
  }
})

test("when the server is asked how it is, only its own good answer keeps the page", async () => {
  for (const health of [() => Response.json({}), () => new Response('{"version":'), () => Response.json({ error: "boom" }, { status: 500 }), () => new Response("<html>")]) {
    let lost = 0
    const api = browserApi("http://127.0.0.1:4096", "abc", () => void lost++)
    answers((path) => {
      if (path === "/health") return health()
      throw new TypeError("Failed to fetch")
    })
    await api.get("/devices").catch(() => {})
    await Bun.sleep(5)
    expect(lost).toBe(1)
  }
  expect(healthy({ version: "0.2.0" })).toBe(true)
  for (const not of [{}, { version: "" }, { version: 2 }, null, undefined, "0.2.0"]) expect(healthy(not)).toBe(false)
})

test("a browser without the newer signal helpers still gives up when it should", async () => {
  const any = AbortSignal.any
  const timeout = AbortSignal.timeout
  try {
    // @ts-expect-error a browser from before it
    AbortSignal.any = undefined
    // @ts-expect-error
    AbortSignal.timeout = undefined
    const a = new AbortController()
    const b = new AbortController()
    const either = anySignal([a.signal, b.signal])
    expect(either.aborted).toBe(false)
    b.abort(new Error("b"))
    expect(either.aborted).toBe(true)
    expect(either.reason.message).toBe("b")
    expect(anySignal([b.signal, a.signal]).aborted).toBe(true)
    const late = timeoutSignal(10)
    expect(late.aborted).toBe(false)
    await Bun.sleep(30)
    expect(late.aborted).toBe(true)
    expect(late.reason.name).toBe("TimeoutError")
    // and following a task, which brings a signal of its own, works there
    answers(() => new Response('data: {"type":"planning"}\n\n'))
    const api = browserApi("http://127.0.0.1:4096", "abc", () => {})
    const seen: unknown[] = []
    for await (const event of api.events("run-1", new AbortController().signal)) seen.push(event)
    expect(seen).toEqual([{ type: "planning" }])
  } finally {
    AbortSignal.any = any
    AbortSignal.timeout = timeout
  }
})

/** A tab, with what it showed and the servers it connected to. */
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

test("the address of the server a tab is using, pasted again, changes nothing; another one replaces it at once", async () => {
  const { here, shown, made } = aTab()
  answers(() => Response.json({ version: "0.2.0" }))
  await here.open("abc")
  // the same link again: the task goes on being followed
  here.arrive("abc")
  here.arrive(undefined)
  await Bun.sleep(5)
  expect(made.length).toBe(1)
  expect(made[0]!.closed).toBe(0)
  expect(shown).toEqual(["connecting", "open"])
  // another server's: the old controls go before the new server has answered
  let answer!: (response: Response) => void
  answers(() => new Promise<Response>((resolve) => (answer = resolve)))
  here.arrive("def")
  await Bun.sleep(5)
  expect(made[0]!.closed).toBe(1)
  expect(shown).toEqual(["connecting", "open", "connecting"])
  // and a third while the second is still being found: the last one is the one shown
  const second = answer
  here.arrive("ghi")
  await Bun.sleep(5)
  second(Response.json({ version: "0.2.0" }))
  answer(Response.json({ version: "0.2.1" }))
  await Bun.sleep(5)
  expect(made.map((m) => m.token)).toEqual(["abc", "def", "ghi"])
  expect(shown).toEqual(["connecting", "open", "connecting", "connecting", "open"])
  // the server goes: the tab says so, and the same link is then tried again
  answers(() => Response.json({ error: "unauthorized" }, { status: 401 }))
  made[2]!.lost()
  expect(shown.at(-1)).toBe("closed")
  answers(() => Response.json({ version: "0.2.1" }))
  here.arrive("ghi")
  await Bun.sleep(5)
  expect(made.length).toBe(4)
  expect(shown.at(-1)).toBe("open")
})

test("what the page itself stopped waiting for is not the server going away, and leaving lets go of everything", async () => {
  let lost = 0
  const api = browserApi("http://127.0.0.1:4096", "abc", () => void lost++)
  const stop = new AbortController()
  answers(() => {
    stop.abort()
    throw new DOMException("aborted", "AbortError")
  })
  const reading = (async () => {
    for await (const _ of api.events("run-1", stop.signal)) void _
  })()
  expect(reading).rejects.toThrow("aborted")
  await Bun.sleep(5)
  expect(lost).toBe(0)
  // a request that is waiting when the page leaves is given up, and nobody is told the server is gone
  const signals: AbortSignal[] = []
  answers((_path, init) => {
    signals.push(init.signal!)
    return new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))
  })
  const waiting = api.get("/runs").catch((error) => error)
  await Bun.sleep(5)
  api.close()
  expect((await waiting).name).toBe("AbortError")
  expect(signals[0]!.aborted).toBe(true)
  await Bun.sleep(5)
  expect(lost).toBe(0)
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
