// Which providers and models there are, and how each is reached: pi-ai's. It carries the catalogue, each
// provider's API and the environment variables that hold its key; nothing about a provider's endpoint is
// written here. Providers in manina.json are added to it.

import { createProvider, envApiKeyAuth, type Api, type Credential, type CredentialStore, type Model, type Models } from "@earendil-works/pi-ai"
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy"
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy"
import { builtinModels } from "@earendil-works/pi-ai/providers/all"
import { credentials, removeCredential, saveCredential } from "./auth.ts"
import { readConfig } from "./config.ts"
import { configDir } from "./paths.ts"

/** A provider of your own in manina.json: an API root and its models, the way opencode's config takes one. */
export interface ProviderConfig {
  name?: string
  /** The API root: the one with /chat/completions under it, or for an Anthropic-style API the one with /v1/messages under it. */
  api: string
  /** "@ai-sdk/anthropic" for an Anthropic-style API; anything else is OpenAI-style chat completions. */
  npm?: string
  /** Environment variables that hold its key when none is saved. */
  env?: string[]
  models?: Record<string, { name?: string; vision?: boolean }>
}

/** auth.json as pi-ai's credential store: one credential per provider id. */
const store: CredentialStore = {
  read: async (id) => credentials()[id],
  list: async () => Object.entries(credentials()).map(([providerId, c]) => ({ providerId, type: c.type })),
  async modify(id, fn) {
    const next = await fn(credentials()[id])
    if (next) saveCredential(id, next)
    return next ?? credentials()[id]
  },
  delete: async (id) => void removeCredential(id),
}

let held: { key: string; models: Models } | undefined

/** Every provider and model: pi-ai's built-in ones, and those written in manina.json. */
export function models(): Models {
  const own = readConfig().provider ?? {}
  const key = configDir() + "\0" + JSON.stringify(own)
  if (held?.key === key) return held.models
  const all = builtinModels({ credentials: store })
  for (const [id, p] of Object.entries(own)) {
    if (!p?.api) continue
    const api = p.npm === "@ai-sdk/anthropic" ? "anthropic-messages" : "openai-completions"
    all.setProvider(
      createProvider({
        id,
        name: p.name ?? id,
        baseUrl: p.api,
        auth: { apiKey: envApiKeyAuth(`${p.name ?? id} API key`, p.env ?? []) },
        models: Object.entries(p.models ?? {}).map(([modelId, m]) => custom(id, modelId, p.api, api, m.name, m.vision)),
        api: api === "anthropic-messages" ? anthropicMessagesApi() : openAICompletionsApi(),
      }),
    )
  }
  held = { key, models: all }
  return all
}

function custom(provider: string, id: string, baseUrl: string, api: "openai-completions" | "anthropic-messages", name = id, vision = false): Model<Api> {
  return { id, name, api, provider, baseUrl, reasoning: false, input: vision ? ["text", "image"] : ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128_000, maxTokens: 8192 }
}

export interface ProviderInfo {
  id: string
  name: string
  connected: boolean
  /** Where its key comes from: "stored credential", or the environment variable's name. */
  detail?: string
  /** How many chat models it has. */
  models: number
}

/** The providers a key connects, and which ones are connected. */
export async function listProviders(): Promise<ProviderInfo[]> {
  const all = models()
  return Promise.all(
    all
      .getProviders()
      .filter((p) => p.auth.apiKey)
      .map(async (p) => {
        const auth = await all.checkAuth(p.id).catch(() => undefined)
        return { id: p.id, name: p.name ?? p.id, connected: Boolean(auth), detail: auth?.source, models: all.getModels(p.id).length }
      }),
  )
}

export interface ModelInfo {
  /** "provider/model". */
  id: string
  name: string
  /** It takes pictures: it can be the actor. */
  vision: boolean
}

/** The chat models of one provider, or of every connected one. */
export async function listModels(provider?: string): Promise<ModelInfo[]> {
  const all = models()
  if (provider && !all.getProvider(provider)) throw new Error(`no provider "${provider}"`)
  const list = provider ? all.getModels(provider) : await all.getAvailable()
  return list.map((m) => ({ id: `${m.provider}/${m.id}`, name: m.name, vision: m.input.includes("image") }))
}

/** Save an API key for a provider. */
export async function saveKey(provider: string, key: string): Promise<void> {
  if (!models().getProvider(provider)) throw new Error(`no provider "${provider}"`)
  saveCredential(provider, { type: "api_key", key } satisfies Credential)
}

/**
 * The model "provider/model" names. A model id the catalogue does not have is taken as one of that provider's
 * anyway (providers add models faster than catalogues do), with the settings of its first model.
 */
export function findModel(provider: string, id: string): Model<Api> | undefined {
  const all = models()
  const known = all.getModel(provider, id)
  if (known) return known
  const like = all.getModels(provider)[0]
  return like ? { ...like, id, name: id } : undefined
}
