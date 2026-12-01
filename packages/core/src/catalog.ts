// Which providers and models there are. The list comes from models.dev, the catalogue opencode uses, and is
// kept in the config dir for a day; providers written in manina.json are added to it.

import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { readConfig } from "./config.ts"
import { configDir } from "./paths.ts"

export interface ModelInfo {
  id: string
  name: string
  /** It takes pictures: it can be the actor. */
  vision: boolean
}

export interface ProviderEntry {
  id: string
  name: string
  /** Environment variables that also supply the key, ahead of a saved one (not account ids and the like). */
  env: string[]
  /** The API root: /chat/completions is under it, or /messages for an Anthropic-style API. */
  api: string
  transport: "openai" | "anthropic"
  models: Record<string, ModelInfo>
}

/** A provider written in manina.json, the way opencode's config takes one. */
export interface ProviderConfig {
  name?: string
  api: string
  /** "@ai-sdk/anthropic" for an Anthropic-style API; anything else is OpenAI-style. */
  npm?: string
  env?: string[]
  models?: Record<string, { name?: string; vision?: boolean }>
}

const SOURCE = "https://models.dev/api.json"
const DAY = 24 * 3600_000

/** API roots of the providers models.dev lists without one. */
const ROOTS: Record<string, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  google: "https://generativelanguage.googleapis.com/v1beta/openai",
  groq: "https://api.groq.com/openai/v1",
  xai: "https://api.x.ai/v1",
  mistral: "https://api.mistral.ai/v1",
  perplexity: "https://api.perplexity.ai",
  cerebras: "https://api.cerebras.ai/v1",
  deepinfra: "https://api.deepinfra.com/v1/openai",
  togetherai: "https://api.together.xyz/v1",
}

/** What is known with no network and no cache. */
const BUILTIN: Record<string, ProviderEntry> = {
  deepseek: {
    id: "deepseek",
    name: "DeepSeek",
    env: ["DEEPSEEK_API_KEY"],
    api: "https://api.deepseek.com",
    transport: "openai",
    models: { "deepseek-chat": { id: "deepseek-chat", name: "DeepSeek Chat", vision: false } },
  },
}

/** Keep what is used of models.dev's list: providers reachable with an API key over one of the two API styles. */
export function readCatalog(raw: Record<string, any>): Record<string, ProviderEntry> {
  const out: Record<string, ProviderEntry> = {}
  for (const [id, p] of Object.entries(raw)) {
    const api = p?.api || ROOTS[id]
    if (!api || !p?.models) continue
    const models: Record<string, ModelInfo> = {}
    for (const [modelId, m] of Object.entries<any>(p.models)) {
      // Models that answer in text: not image or speech generators, and not embedding models.
      if (!(m?.modalities?.output ?? ["text"]).includes("text") || /embed/i.test(modelId)) continue
      models[modelId] = { id: modelId, name: m?.name ?? modelId, vision: Boolean(m?.modalities?.input?.includes("image")) }
    }
    out[id] = { id, name: p.name ?? id, env: (Array.isArray(p.env) ? p.env : []).filter((name: string) => /KEY|TOKEN/.test(name)), api, transport: p.npm === "@ai-sdk/anthropic" ? "anthropic" : "openai", models }
  }
  return out
}

const file = () => join(configDir(), "models.json")
let held: { at: number; dir: string; providers: Record<string, ProviderEntry> } | undefined

async function fetched(): Promise<Record<string, ProviderEntry>> {
  const dir = configDir()
  if (held && held.dir === dir && Date.now() - held.at < DAY) return held.providers
  let saved: { at: number; providers: Record<string, ProviderEntry> } | undefined
  try {
    saved = JSON.parse(readFileSync(file(), "utf8"))
  } catch {}
  const source = process.env.MANINA_MODELS_URL ?? SOURCE
  if ((!saved || Date.now() - saved.at >= DAY) && source !== "off") {
    try {
      const res = await fetch(source, { signal: AbortSignal.timeout(10_000) })
      if (res.ok) {
        saved = { at: Date.now(), providers: readCatalog((await res.json()) as Record<string, any>) }
        writeFileSync(file(), JSON.stringify(saved), { mode: 0o600 })
      }
    } catch {}
  }
  // With no list at all, look again on the next call instead of holding nothing for a day.
  if (saved) held = { at: saved.at, dir, providers: saved.providers }
  return saved?.providers ?? {}
}

/** Every provider that can be connected with an API key: models.dev's, and those written in manina.json. */
export async function catalog(): Promise<Record<string, ProviderEntry>> {
  const all = { ...BUILTIN, ...(await fetched()) }
  for (const [id, p] of Object.entries(readConfig().provider ?? {})) {
    if (!p?.api) continue
    const base = all[id]
    const models = { ...base?.models }
    for (const [modelId, m] of Object.entries(p.models ?? {})) models[modelId] = { id: modelId, name: m.name ?? modelId, vision: m.vision ?? models[modelId]?.vision ?? false }
    all[id] = { id, name: p.name ?? base?.name ?? id, env: p.env ?? base?.env ?? [], api: p.api, transport: p.npm === "@ai-sdk/anthropic" ? "anthropic" : "openai", models }
  }
  return all
}
