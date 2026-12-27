// Which providers and models Manina can connect. The list is made here, from pi-ai's parts: its factory for
// each chat provider (which brings that provider's models, API and key variables), Manina's own provider for
// models that look at a screen the way Jev does, and whatever manina.json adds. Nothing about a chat provider's
// endpoint is written here.

import { createModels, createProvider, envApiKeyAuth, type AnyModel, type Api, type ApiKeyAuth, type ClassifierModel, type Credential, type CredentialStore, type Model, type Models, type Provider } from "@earendil-works/pi-ai"
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth"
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
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex"
import { openrouterProvider } from "@earendil-works/pi-ai/providers/openrouter"
import { togetherProvider } from "@earendil-works/pi-ai/providers/together"
import { vercelAIGatewayProvider } from "@earendil-works/pi-ai/providers/vercel-ai-gateway"
import { xaiProvider } from "@earendil-works/pi-ai/providers/xai"
import { zaiProvider } from "@earendil-works/pi-ai/providers/zai"
import type { ModelInfo, ProviderConfig, ProviderInfo } from "@manina/contracts"
import { Database, SQLiteError } from "bun:sqlite"
import { join } from "node:path"
import { credentials, removeCredential, saveCredential } from "./auth.ts"
import { readConfig } from "./config.ts"
import { InputError } from "./device/iphone/hid.ts"
import { configDir } from "./paths.ts"

// pi-ai loads a sign-in flow from its own files by a path worked out when it runs, which is not there in the
// compiled program: this puts the flows into it.
registerBunOAuthFlows()

// pi-ai 1.7.0 reads the account out of ChatGPT's access token with atob, which takes base64 but not the URL-safe
// kind a token is written in: a token whose claims happen to encode to "-" or "_" (a name in Chinese will do it)
// was refused as having no account. atob now reads both kinds, here as everywhere else it is given one.
const strictAtob = globalThis.atob
globalThis.atob = (data: string) => strictAtob(String(data).replaceAll("-", "+").replaceAll("_", "/"))

/** OpenAI as an API key reaches it, named for that: the ChatGPT plan is the other one, "OpenAI Codex". */
const openaiWithKey = (): Provider => ({ ...openaiProvider(), name: "OpenAI API key" })

/**
 * The chat providers Manina connects with a key: the ones one API key reaches. Providers that need a cloud
 * account or more than a key (Bedrock, Vertex, Azure, Copilot and the like) are left out.
 */
const CHAT: (() => Provider)[] = [
  openaiWithKey, anthropicProvider, googleProvider, deepseekProvider, openrouterProvider, xaiProvider, mistralProvider, groqProvider,
  cerebrasProvider, togetherProvider, fireworksProvider, moonshotaiProvider, moonshotaiCnProvider, zaiProvider, minimaxProvider,
  minimaxCnProvider, nvidiaProvider, huggingfaceProvider, basetenProvider, vercelAIGatewayProvider,
]

/**
 * The chat providers reached by signing in through the browser, on a subscription's allowance instead of a key:
 * OpenAI Codex, with a ChatGPT account. pi-ai's key providers can be signed in to as well (OpenAI, Anthropic,
 * OpenRouter, xAI): those sign-ins are not offered here.
 */
const SIGN_IN: (() => Provider)[] = [openaiCodexProvider]
const signedInTo = new Set(SIGN_IN.map((provider) => provider().id))
/** The port on this computer a provider's sign-in page sends the browser back to. */
const CALLBACK_PORT: Record<string, number> = { "openai-codex": 1455 }

/**
 * What went wrong with a sign-in or a renewal, without what the provider answered. pi-ai's errors for these are
 * "what failed (status): the answer's body" or "what is missing: the answer", and the answer can hold tokens
 * of any shape. Only what comes before the first colon is kept, and of that nothing long enough to be a token.
 */
export function scrub(message: string): string {
  return message.split(":")[0]!.replace(/[A-Za-z0-9_\-.]{24,}/g, "…").trim()
}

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
    auth: { apiKey: keyless(envApiKeyAuth(`${name} API key`, env), baseUrl) },
    models: modelIds.map(([modelId, modelName]) => screenModel(id, modelId, baseUrl, modelName)),
    classifiers: { [SCREEN_API]: typesafeSystemOneApi() },
  })
}

const TYPESAFE_ROOT = "https://api.typesafe.ai/v1"

/** TypeSafe, whose Jev picks the plan step, the operation and the place to tap. */
const typesafe = () => screenProvider("typesafe", "TypeSafe (Jev)", TYPESAFE_ROOT, ["TYPESAFE_API_KEY"], [["jev-latest", "Jev"]])

export type { ModelInfo, ProviderConfig, ProviderInfo } from "@manina/contracts"

/** Whose turn it is to change each provider's credential in this program. */
const turns = new Map<string, Promise<unknown>>()

/**
 * One change to a provider's credential at a time, in this program and across the programs that share the
 * config dir (the server, a command run beside it). A token is renewed inside such a turn: two renewals at once
 * would both spend the same refresh token, and a sign-out that ran beside one would be undone when it finished.
 * Across programs the lock is a write transaction on a database in the config dir, which ends with the program
 * that holds it.
 */
async function alone<T>(id: string, work: () => T | Promise<T>): Promise<T> {
  const across = async () => {
    using db = new Database(join(configDir(), "auth.lock"))
    for (;;) {
      try {
        db.run("BEGIN IMMEDIATE")
        break
      } catch (error) {
        if (!(error instanceof SQLiteError) || error.code !== "SQLITE_BUSY") throw error
        await Bun.sleep(50)
      }
    }
    return await work()
  }
  const mine = (turns.get(id) ?? Promise.resolve()).then(across, across)
  turns.set(id, mine.catch(() => {}))
  return mine
}

/** auth.json as pi-ai's credential store: one credential per provider id. */
export const credentialStore: CredentialStore = {
  read: async (id) => credentials()[id],
  list: async () => Object.entries(credentials()).map(([providerId, c]) => ({ providerId, type: c.type })),
  modify: (id, fn, options) =>
    alone(id, async () => {
      // Its turn may come long after it was asked for: nothing is kept for a sign-in that was stopped meanwhile.
      const stopped = () => {
        if (options?.signal?.aborted) throw new Error("stopped")
      }
      stopped()
      const next = await fn(credentials()[id])
      stopped()
      if (next) saveCredential(id, next)
      return next ?? credentials()[id]
    }),
  delete: async (id) => void (await forget(id)),
}

/** Forget what is saved for a provider (a key, or a sign-in); true when there was something to forget. */
export function forget(provider: string): Promise<boolean> {
  return alone(provider, () => removeCredential(provider))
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
  const all = createModels({ credentials: credentialStore })
  for (const provider of [...CHAT, ...SIGN_IN, typesafe]) all.setProvider(provider())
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
        auth: { apiKey: keyless(envApiKeyAuth(`${name} API key`, p.env ?? []), p.api) },
        models: Object.entries(p.models ?? {}).map(([modelId, m]) => custom(id, modelId, p.api, api, m.name, m.vision)),
        api: api === "anthropic-messages" ? anthropicMessagesApi() : openAICompletionsApi(),
      }),
    )
  }
  held = { key, models: all }
  return all
}

/** Whether an API root is on this computer (llama.cpp's llama-server, Ollama, LM Studio on localhost or 127.x). */
export function onThisComputer(api: string): boolean {
  try {
    const host = new URL(api).hostname.replace(/^\[|\]$/g, "")
    return host === "localhost" || host === "::1" || /^127\./.test(host)
  } catch {
    return false
  }
}

/**
 * An API of your own on this computer needs no key: with none saved or in its variables, it is connected and asked
 * with a stand-in one (a server started without a key takes any). A key given still goes, for one that wants it.
 */
function keyless(auth: ApiKeyAuth, api: string): ApiKeyAuth {
  if (!onThisComputer(api)) return auth
  return { ...auth, resolve: async (input) => (await auth.resolve(input)) ?? { auth: { apiKey: "no-key" }, source: "this computer (no key)" } }
}

function custom(provider: string, id: string, baseUrl: string, api: "openai-completions" | "anthropic-messages", name = id, vision = false): Model<Api> {
  return { id, name, api, provider, baseUrl, reasoning: false, input: vision ? ["text", "image"] : ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 128_000, maxTokens: 8192 }
}

/** The providers a key or a sign-in connects, and which ones are connected. */
export async function listProviders(): Promise<ProviderInfo[]> {
  const all = models()
  const usable = offered()
  return Promise.all(
    all.getProviders().map(async (p) => {
      const auth = await all.checkAuth(p.id).catch(() => undefined)
      return {
        id: p.id,
        name: p.name ?? p.id,
        connected: Boolean(auth),
        detail: auth?.source,
        models: all.getAllModels(p.id).filter(usable).length,
        ...(signedInTo.has(p.id) ? { signIn: true } : {}),
      }
    }),
  )
}

/** A provider id that names none: the server answers it with 404. */
export class NoProviderError extends Error {}

/** What a sign-in needs from the person, as it goes: a page to open, and sometimes a code to type there. */
export type SignInStep = { url: string; code?: string }

/**
 * Sign in to a provider through the browser and keep what it hands back in auth.json; pi-ai renews it from then
 * on. `show` gets the page to open: it sends the person back to a port on this computer. With `device`, the
 * person types a short code on any device instead, for a computer with no browser.
 */
export async function signIn(provider: string, show: (step: SignInStep) => void, options: { device?: boolean; signal?: AbortSignal } = {}): Promise<void> {
  const all = models()
  if (!all.getProvider(provider)) throw new NoProviderError(`no provider "${provider}"`)
  if (!signedInTo.has(provider)) throw new Error(`"${provider}" is connected with a key: manina login ${provider} --key KEY`)
  const port = CALLBACK_PORT[provider]
  // When the port is taken the flow would show its page all the same and then wait for an address typed by
  // hand, which nobody is asked for here: said now instead.
  if (port && !options.device && !(await free(port))) {
    throw new Error(`port ${port} on this computer is in use, and the sign-in page sends the browser back to it (is the Codex CLI signing in?): close what holds it, or sign in with --device`)
  }
  try {
    await all.login(provider, "oauth", {
      signal: options.signal,
      async prompt(prompt) {
        if (prompt.type === "select") {
          const wanted = options.device ? /device/ : /browser/
          return (prompt.options.find((option) => wanted.test(option.id)) ?? prompt.options[0]!).id
        }
        // The flow also offers to take the address the browser ended on, typed by hand, beside its wait for the
        // browser. Nobody is asked that here: it waits until the browser comes back or the sign-in is stopped.
        return new Promise<string>((_, reject) => {
          for (const signal of [prompt.signal, options.signal]) {
            if (signal?.aborted) return reject(new Error("stopped"))
            signal?.addEventListener("abort", () => reject(new Error("stopped")), { once: true })
          }
        })
      },
      notify(event) {
        if (event.type === "auth_url") show({ url: event.url })
        else if (event.type === "device_code") show({ url: event.verificationUri, code: event.userCode })
      },
    })
  } catch (error) {
    // The flow's own errors quote what the provider answered, tokens and all.
    throw new Error(scrub((error as Error).message) || "the sign-in did not complete")
  }
  // Stopped just as it finished: what it kept is taken back.
  if (options.signal?.aborted) {
    await forget(provider)
    throw new Error("stopped")
  }
}

/** Whether a port on this computer can be listened on now. */
async function free(port: number): Promise<boolean> {
  try {
    Bun.listen({ hostname: "127.0.0.1", port, socket: { data() {} } }).stop(true)
    return true
  } catch {
    return false
  }
}

/** The models of one provider, or of every connected one: chat models, and models that look at a screen. */
export async function listModels(provider?: string): Promise<ModelInfo[]> {
  const all = models()
  if (provider && !all.getProvider(provider)) throw new NoProviderError(`no provider "${provider}"`)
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
  const found = models().getProvider(provider)
  if (!found) throw new NoProviderError(`no provider "${provider}"`)
  // A key saved for it would replace the sign-in and connect nothing.
  if (!found.auth.apiKey) throw new InputError(`"${provider}" takes no key: sign in with \`manina login ${provider}\``)
  await alone(provider, () => saveCredential(provider, { type: "api_key", key } satisfies Credential))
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
