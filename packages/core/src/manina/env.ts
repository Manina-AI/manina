import type { Env } from "../auth.ts"

const envs: Record<string, Env> = {
  live: { name: "live", site: "https://manina.ai", api: "https://api.manina.ai" },
  sandbox: {
    name: "sandbox",
    site: "https://payments-review.handsy-payments-preview.pages.dev",
    api: "https://handsy-ai-payments-sandbox.henry-ee1.workers.dev",
  },
}

/** "live" (default), "sandbox", or MANINA_SITE + MANINA_API for anything else. */
export function envNamed(name = "live"): Env {
  const { MANINA_SITE: site, MANINA_API: api } = process.env
  if (site && api) return { name: "custom", site: site.replace(/\/+$/, ""), api: api.replace(/\/+$/, "") }
  const env = envs[name || "live"]
  if (!env) throw new Error("unknown --env: use live or sandbox")
  return env
}
