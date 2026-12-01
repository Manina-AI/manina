import { credentials, type Credential } from "../auth.ts"
import { readConfig } from "../config.ts"
import { Client, Session } from "../manina/client.ts"
import { chatActor, chatPlanner } from "./chat.ts"
import { maninaBrain } from "./manina.ts"
import { typesafeActor } from "./typesafe.ts"
import type { Actor, Brain, Planner } from "./types.ts"

export * from "./types.ts"
export { chatActor, chatPlanner, maninaBrain, typesafeActor }

/** A provider that can be connected with `manina auth login`. */
export interface ProviderInfo {
  id: string
  name: string
  /** "browser": the Manina sign-in page. "key": an API key, with these extra fields. */
  method: "browser" | "key"
  fields?: ("baseURL" | "model")[]
  roles: ("planner" | "actor")[]
  /** The environment variable that also supplies the key, ahead of the saved one. */
  env?: string
}

export const PROVIDERS: ProviderInfo[] = [
  { id: "manina", name: "Manina", method: "browser", roles: ["planner", "actor"] },
  { id: "typesafe", name: "TypeSafe (Jev)", method: "key", roles: ["actor"], env: "TYPESAFE_API_KEY" },
  { id: "deepseek", name: "DeepSeek", method: "key", roles: ["planner"], env: "DEEPSEEK_API_KEY" },
  { id: "openai-compatible", name: "OpenAI-compatible", method: "key", fields: ["baseURL", "model"], roles: ["planner", "actor"] },
]

/** Saved credentials, with keys from the environment ahead of them. */
export function connected(): Record<string, Credential> {
  const all = credentials()
  for (const p of PROVIDERS) {
    const key = p.env && process.env[p.env]
    if (key) all[p.id] = { ...(all[p.id]?.type === "key" ? all[p.id] : {}), type: "key", key } as Credential
  }
  return all
}

function build(id: string, saved: Credential | undefined): { actor?: Actor; planner?: Planner } {
  if (!saved) return {}
  if (id === "manina" && saved.type === "account") {
    const brain = maninaBrain(new Client(Session.load()))
    return { actor: brain, planner: brain }
  }
  if (saved.type !== "key") return {}
  if (id === "typesafe") return { actor: typesafeActor(saved.key, saved.baseURL) }
  if (id === "deepseek") {
    return { planner: chatPlanner({ id, key: saved.key, baseURL: saved.baseURL || "https://api.deepseek.com", model: saved.model || "deepseek-chat" }) }
  }
  if (id === "openai-compatible" && saved.baseURL && saved.model) {
    const options = { id, key: saved.key, baseURL: saved.baseURL, model: saved.model }
    return { actor: chatActor(options), planner: chatPlanner(options) }
  }
  return {}
}

/**
 * What a run thinks with, from manina.json and what is connected. The actor: the configured one, else Manina,
 * else the first connected provider that can look at a screen. The planner: the configured one ("none" for
 * none), else the actor's own, else any connected one.
 */
export function resolveBrain(): Brain {
  const config = readConfig()
  const saved = connected()
  const built = Object.fromEntries(PROVIDERS.map((p) => [p.id, build(p.id, saved[p.id])]))
  const pick = (role: "actor" | "planner", wanted?: string) => {
    if (wanted) {
      const found = built[wanted]?.[role]
      if (!found) throw new Error(`manina.json names "${wanted}" as the ${role}, and it is not connected for that: manina auth login ${wanted}`)
      return found
    }
    return PROVIDERS.map((p) => built[p.id]?.[role]).find(Boolean)
  }
  const actor = pick("actor", config.actor) as Actor | undefined
  if (!actor) throw new Error("nothing is connected that can look at the screen: run `manina auth login`")
  if (config.planner === "none") return { actor }
  const planner = (config.planner ? pick("planner", config.planner) : (built[actor.id]?.planner ?? pick("planner"))) as Planner | undefined
  return { actor, planner }
}
