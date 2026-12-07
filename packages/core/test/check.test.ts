import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkProviders, saveKey } from "../src/index.ts"

const KEYS = ["DEEPSEEK_API_KEY", "OPENROUTER_API_KEY", "TYPESAFE_API_KEY"]
beforeEach(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-check-"))
  for (const key of KEYS) delete process.env[key]
})
afterAll(() => void delete process.env.MANINA_CONFIG_DIR)

/** The providers' answers by host, and what each was asked with. */
function providers(answers: Record<string, () => Response | Promise<Response>>) {
  const asked: Record<string, string | null> = {}
  const ask = (async (url: string, init?: RequestInit) => {
    const host = new URL(url).host
    asked[host] = new Headers(init?.headers).get("authorization")
    return answers[host]!()
  }) as unknown as typeof fetch
  return { asked, ask }
}

test("each connected provider that can be asked is, with its own key at its own host, and says what is left", async () => {
  await saveKey("deepseek", "d")
  await saveKey("typesafe", "t")
  const { asked, ask } = providers({
    "api.deepseek.com": () => Response.json({ is_available: true, balance_infos: [{ currency: "CNY", total_balance: "39.96" }] }),
    "api.typesafe.ai": () => Response.json({ models: [] }),
  })
  expect(await checkProviders({ fetch: ask })).toEqual({ deepseek: { state: "ok", balance: { amount: 39.96, currency: "CNY" } }, typesafe: { state: "ok" } })
  // OpenRouter is not connected: it is not asked
  expect(asked).toEqual({ "api.deepseek.com": "Bearer d", "api.typesafe.ai": "Bearer t" })
})

test("only the provider's own no is refused: no answer, a slow one or its own error says nothing about the key", async () => {
  await saveKey("deepseek", "d")
  await saveKey("typesafe", "t")
  await saveKey("openrouter", "o")
  const { ask } = providers({
    "api.deepseek.com": () => Response.json({ is_available: false, balance_infos: [{ currency: "CNY", total_balance: "0.00" }] }),
    "api.typesafe.ai": () => new Response("no", { status: 401 }),
    "openrouter.ai": () => new Response("busy", { status: 503 }),
  })
  expect(await checkProviders({ fetch: ask })).toEqual({
    deepseek: { state: "refused", reason: "nothing left to spend", balance: { amount: 0, currency: "CNY" } },
    typesafe: { state: "refused", reason: "it turned the key away" },
    openrouter: { state: "unknown", reason: "it answered 503" },
  })
  const slow = providers({
    "api.deepseek.com": () => Bun.sleep(200).then(() => Response.json({})),
    "api.typesafe.ai": () => { throw new TypeError("no network") },
    "openrouter.ai": () => Response.json({ data: { total_credits: 10, total_usage: 7.5 } }),
  })
  // a fetch that gives up when its signal says so, as the real one does
  const giving = ((url: string, init: RequestInit) => Promise.race([slow.ask(url, init), new Promise<Response>((_, no) => init.signal!.addEventListener("abort", () => no(init.signal!.reason)))])) as unknown as typeof fetch
  expect(await checkProviders({ fetch: giving, timeout: 20 })).toEqual({
    deepseek: { state: "unknown", reason: "it did not answer in time" },
    typesafe: { state: "unknown", reason: "it could not be reached" },
    openrouter: { state: "ok", balance: { amount: 2.5, currency: "USD" } },
  })
})
