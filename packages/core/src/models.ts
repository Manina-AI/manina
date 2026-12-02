// Which providers and models Manina can connect. The list is made here, from pi-ai's parts: its factory for
// each chat provider (which brings that provider's models, API and key variables), Manina's own provider for
// models that look at a screen the way Jev does, and whatever manina.json adds. Nothing about a chat provider's
// endpoint is written here.

import { createModels, createProvider, envApiKeyAuth, type AnyModel, type Api, type ClassifierModel, type Credential, type CredentialStore, type Model, type Models, type Provider } from "@earendil-works/pi-ai"
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy"
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy"
import { typesafeSystemOneApi } from "@earendil-works/pi-ai/api/typesafe-system-one.lazy"
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic"
import { basetenProvider } from "@earendil-works/pi-ai/providers/baseten"
import { cerebrasProvider } from "@earendil-works/pi-ai/providers/cerebras"
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek"
import { fireworksProvider } from "@earendil-works/pi-ai/providers/fireworks"
import { googleProvider } from "@earendil-works/pi-ai/providers/google"
import { groqProvider } from "@earendil-works/pi-ai/providers/groq"
import { huggingfaceProvider } from "@earendil-works/pi-ai/providers/huggingface"
import { minimaxProvider } from "@earendil-works/pi-ai/providers/minimax"
import { minimaxCnProvider } from "@earendil-works/pi-ai/providers/minimax-cn"
import { mistralProvider } from "@earendil-works/pi-ai/providers/mistral"
import { moonshotaiProvider } from "@earendil-works/pi-ai/providers/moonshotai"
import { moonshotaiCnProvider } from "@earendil-works/pi-ai/providers/moonshotai-cn"
import { nvidiaProvider } from "@earendil-works/pi-ai/providers/nvidia"
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai"
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter"
import { togetherProvider } from "@earendil-works/pi-ai/providers/together"
import { vercelAIGatewayProvider } from "@earendil-works/pi-ai/providers/vercel-ai-gateway"
import { xaiProvider } from "@earendil-works/pi-ai/providers/xai"
import { zaiProvider } from "@earendil-works/pi-ai/providers/zai"
import { credentials, removeCredential, saveCredential } from "./auth.ts"
import { readConfig } from "./config.ts"
import { configDir } from "./paths.ts"

/**
 * The chat providers Manina connects: the ones one API key reaches. Providers that need a cloud account, a
 * subscription sign-in or more than a key (Bedrock, Vertex, Azure, Copilot and the like) are left out.
 */
const CHAT: (() => Provider)[] = [
  openaiProvider, anthropicProvider, googleProvider, deepseekProvider, openrouterProvider, xaiProvider, mistralProvider, groqProvider,
  cerebrasProvider, togetherProvider, fireworksProvider, moonshotaiProvider, moonshotaiCnProvider, zaiProvider, minimaxProvider,
  minimaxCnProvider, nvidiaProvider, huggingfaceProvider, basetenProvider, vercelAIGatewayProvider,
]

/** The API style of models that answer questions about a screen, a box to tap among them: TypeSafe's System One. */
export const SCREEN_API = "typesafe-system-one"

function screenModel(provider: string, id: string, baseUrl: string, name = id): ClassifierModel<typeof SCREEN_API> {
  return { id, name, type: "classifier", api: SCREEN_API, provider, baseUrl, input: ["text", "image"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128_000 }
}

/** A provider of models that look at a screen the way Jev does. */
function screenProvider(id: string, name: string, baseUrl: string, env: string[], modelIds: [id: string, name?: string][]): Provider {
  return createProvider({
    id,
    name,
    baseUrl,
    auth: { apiKey: envApiKeyAuth(`${name} API key`, env) },
    models: modelIds.map(([modelId, modelName]) => screenModel(id, modelId, baseUrl, modelName)),
    classifiers: { [SCREEN_API]: typesafeSystemOneApi() },
  })
}

const TYPESAFE_ROOT = "https://api.typesafe.ai/v1"

/** TypeSafe, whose Jev picks the plan step, the operation and the place to tap. */
const typesafe = () => screenProvider("typesafe", "TypeSafe (Jev)", TYPESAFE_ROOT, ["TYPESAFE_API_KEY"], [["jev-latest", "Jev"]])

/** A provider of your own in manina.json: an API root and its models, the way opencode's config takes one. */
export interface ProviderConfig {
  name?: string
  /** The API root: the one with /chat/completions under it, or for an Anthropic-style API the one with /v1/messages under it. */
  api: string
  /**
   * "@ai-sdk/anthropic" for an Anthropic-style API; "typesafe-system-one" for one that answers questions about
   * a screen the way Jev does (`api` is the root with /systemone under it); anything else is OpenAI-style chat
   * completions.
   */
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

/**
 * The API root of a provider whose models look at a screen: TypeSafe, and those manina.json says are. A chat
 * provider has none, though pi-ai lists such models under some (OpenRouter, Vercel): those are not asked here.
 */
function screenRoot(provider: string, config = readConfig()): string | undefined {
  const own = config.provider?.[provider]
  if (own?.api) return own.npm === SCREEN_API ? own.api : undefined
  return provider === "typesafe" ? TYPESAFE_ROOT : undefined
}

/** Tells the models Manina can use: a chat model, or one that looks at a screen from a provider of those. */
function offered(): (m: AnyModel) => boolean {
  const config = readConfig()
  return (m) => m.type !== "image" && (m.type !== "classifier" || screenRoot(m.provider, config) !== undefined)
}

let held: { key: string; models: Models } | undefined

/** Every provider and model: pi-ai's built-in ones, and those written in manina.json. */
export function models(): Models {
  const own = readConfig().provider ?? {}
  const key = configDir() + "\0" + JSON.stringify(own)
  if (held?.key === key) return held.models
  const all = createModels({ credentials: store })
  for (const provider of [...CHAT, typesafe]) all.setProvider(provider())
  for (const [id, p] of Object.entries(own)) {
    if (!p?.api) continue
    const name = p.name ?? id
    if (p.npm === SCREEN_API) {
      all.setProvider(screenProvider(id, name, p.api, p.env ?? [], Object.entries(p.models ?? {}).map(([modelId, m]) => [modelId, m.name])))
      continue
    }
    const api = p.npm === "@ai-sdk/anthropic" ? "anthropic-messages" : "openai-completions"
    all.setProvider(
      createProvider({
        id,
        name,
        baseUrl: p.api,
        auth: { apiKey: envApiKeyAuth(`${name} API key`, p.env ?? []) },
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
  /** How many models it has. */
  models: number
}

/** The providers a key connects, and which ones are connected. */
export async function listProviders(): Promise<ProviderInfo[]> {
  const all = models()
  const usable = offered()
  return Promise.all(
    all
      .getProviders()
      .filter((p) => p.auth.apiKey)
      .map(async (p) => {
        const auth = await all.checkAuth(p.id).catch(() => undefined)
        return { id: p.id, name: p.name ?? p.id, connected: Boolean(auth), detail: auth?.source, models: all.getAllModels(p.id).filter(usable).length }
      }),
  )
}

export interface ModelInfo {
  /** "provider/model". */
  id: string
  name: string
  /** It takes pictures: it can be the actor. */
  vision: boolean
  /** It answers in words: it can be the planner. */
  chat: boolean
}

/** The models of one provider, or of every connected one: chat models, and models that look at a screen. */
export async function listModels(provider?: string): Promise<ModelInfo[]> {
  const all = models()
  if (provider && !all.getProvider(provider)) throw new Error(`no provider "${provider}"`)
  const list = provider ? all.getAllModels(provider) : await all.getAllAvailable()
  return list.filter(offered()).map((m) => ({ id: `${m.provider}/${m.id}`, name: m.name, vision: m.input.includes("image"), chat: m.type !== "classifier" }))
}

/**
 * The model that looks at a screen which "provider/model" names (the provider's first when no model is named),
 * or undefined when the provider is a chat provider.
 */
export function findScreenModel(provider: string, id: string): { id: string; baseUrl: string } | undefined {
  const root = screenRoot(provider)
  if (!root) return undefined
  const list = models().getModelsOfType("classifier", provider)
  // A model id the provider's list does not have is still asked for by that name, as with chat models.
  return list.find((m) => m.id === id) ?? (id ? screenModel(provider, id, root) : list[0])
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
  if (all.getModelOfType("classifier", provider, id)) throw new Error(`"${provider}/${id}" looks at a screen the way Jev does, and "${provider}" is asked as chat: it cannot be used here`)
  if (all.getModelOfType("image", provider, id)) throw new Error(`"${provider}/${id}" makes pictures: it cannot be used here`)
  const like = all.getModels(provider)[0]
  return like ? { ...like, id, name: id } : undefined
}
