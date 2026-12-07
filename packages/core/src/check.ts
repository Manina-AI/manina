// Whether a connected provider takes its key now, and what is left to spend there, asked of the provider itself.
// Only the providers below have a way to ask that costs nothing; the others are not asked.

import type { ProviderCheck } from "@manina/contracts"
import { models } from "./models.ts"

type Ask = { url: string; read?: (body: any) => Partial<ProviderCheck> }

const number = (value: unknown) => (typeof value === "number" || (typeof value === "string" && value.trim() !== "") ? Number(value) : NaN)

const ASKED: Record<string, Ask> = {
  deepseek: {
    url: "https://api.deepseek.com/user/balance",
    read(body) {
      const infos: { currency?: unknown; total_balance?: unknown }[] = Array.isArray(body?.balance_infos) ? body.balance_infos : []
      const amounts = infos.map((i) => ({ amount: number(i.total_balance), currency: String(i.currency ?? "") })).filter((b) => Number.isFinite(b.amount) && b.currency)
      const balance = amounts.find((b) => b.amount > 0) ?? amounts[0]
      return { ...(body?.is_available === false ? { state: "refused" as const, reason: "nothing left to spend" } : {}), ...(balance ? { balance } : {}) }
    },
  },
  openrouter: {
    url: "https://openrouter.ai/api/v1/credits",
    read(body) {
      const [bought, used] = [number(body?.data?.total_credits), number(body?.data?.total_usage)]
      return Number.isFinite(bought) && Number.isFinite(used) ? { balance: { amount: bought - used, currency: "USD" } } : {}
    },
  },
  typesafe: { url: "https://api.typesafe.ai/v1/models" },
}

/**
 * What each connected provider that can be asked says about its key now. A provider is asked only at the host its
 * key is used at: a key that goes to an address of your own is never sent to the provider's.
 * "refused" is the provider saying no (401, or nothing left to spend); anything that is not an answer (no network,
 * too slow, an error of its own) is "unknown", which says nothing about the key.
 */
export async function checkProviders(options: { fetch?: typeof fetch; timeout?: number } = {}): Promise<Record<string, ProviderCheck>> {
  const all = models()
  const ask = options.fetch ?? fetch
  const checks: Record<string, ProviderCheck> = {}
  await Promise.all(
    Object.entries(ASKED).map(async ([id, { url, read }]) => {
      if (!all.getProvider(id)) return
      const auth = (await all.getAuth(id).catch(() => undefined))?.auth
      if (!auth?.apiKey) return
      const root = auth.baseUrl ?? all.getAllModels(id)[0]?.baseUrl
      if (!root || !URL.canParse(root) || new URL(root).host !== new URL(url).host) return
      let res: Response
      try {
        res = await ask(url, { headers: { Authorization: `Bearer ${auth.apiKey}` }, redirect: "error", signal: AbortSignal.timeout(options.timeout ?? 3000) })
      } catch (error) {
        checks[id] = { state: "unknown", reason: (error as Error)?.name === "TimeoutError" ? "it did not answer in time" : "it could not be reached" }
        return
      }
      if (res.status === 401) checks[id] = { state: "refused", reason: "it turned the key away" }
      else if (!res.ok) checks[id] = { state: "unknown", reason: `it answered ${res.status}` }
      else checks[id] = { state: "ok", ...read?.(await res.json().catch(() => undefined)) }
    }),
  )
  return checks
}
