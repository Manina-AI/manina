import { credentials, type Credential } from "../auth.ts"
import { catalog, type ProviderEntry } from "../catalog.ts"
import { readConfig } from "../config.ts"
import { Client, Session } from "../manina/client.ts"
import { chatActor, chatPlanner } from "./chat.ts"
import { maninaBrain } from "./manina.ts"
import { typesafeActor } from "./typesafe.ts"
import type { Actor, Brain, Planner } from "./types.ts"

export * from "./types.ts"
export { chatActor, chatPlanner, maninaBrain, typesafeActor }

/** The two providers that are not chat models: the Manina account, and TypeSafe's Jev. */
export const MANINA = { id: "manina", name: "Manina", env: [] as string[] }
export const TYPESAFE = { id: "typesafe", name: "TypeSafe (Jev)", env: ["TYPESAFE_API_KEY"] }

/** Saved credentials, with keys from the environment ahead of them: each provider's own variables. */
export async function connected(): Promise<Record<string, Credential>> {
  const all = credentials()
  for (const p of [TYPESAFE, ...Object.values(await catalog())]) {
    const key = p.env.map((name) => process.env[name]).find(Boolean)
    if (key) all[p.id] = { type: "api", key }
  }
  return all
}

/** "provider/model" split at the first slash: a model's own name may have more. */
export function splitModel(spec: string): [provider: string, model: string] {
  const at = spec.indexOf("/")
  return at < 0 ? [spec, ""] : [spec.slice(0, at), spec.slice(at + 1)]
}

/**
 * What a run thinks with, from manina.json and what is connected.
 *
 * The actor: the one named ("manina", "typesafe", or "provider/model" of a model that takes pictures); with
 * none named, Manina when signed in, else TypeSafe when connected. The planner: the one named ("none" for
 * none); with none named, the Manina account's when it is the actor, else DeepSeek when connected.
 */
export async function resolveBrain(): Promise<Brain> {
  const config = readConfig()
  const [saved, providers] = await Promise.all([connected(), catalog()])
  const login = (id: string) => new Error(`"${id}" is not connected: manina auth login ${id}`)

  const account = () => {
    if (saved.manina?.type !== "oauth") throw login("manina")
    return maninaBrain(new Client(Session.load()))
  }
  const chat = (spec: string, role: "actor" | "planner") => {
    const [id, model] = splitModel(spec)
    const provider: ProviderEntry | undefined = providers[id]
    if (!provider) throw new Error(`manina.json names "${spec}" as the ${role}: there is no provider "${id}" (manina models)`)
    if (!model) throw new Error(`manina.json names "${spec}" as the ${role}: say which model, as ${id}/MODEL (manina models ${id})`)
    const mine = saved[id]
    if (mine?.type !== "api") throw login(id)
    return { id: spec, key: mine.key, baseURL: provider.api, model, transport: provider.transport }
  }

  let actor: Actor
  const wanted = config.actor ?? (saved.manina?.type === "oauth" ? "manina" : saved.typesafe ? "typesafe" : undefined)
  if (!wanted) throw new Error("nothing is connected that can look at the screen: run `manina auth login`, then `manina auth use --actor PROVIDER/MODEL`")
  if (wanted === "manina") actor = account()
  else if (splitModel(wanted)[0] === "typesafe") {
    if (saved.typesafe?.type !== "api") throw login("typesafe")
    actor = typesafeActor(saved.typesafe.key, undefined, splitModel(wanted)[1] || undefined)
  } else actor = chatActor(chat(wanted, "actor"))

  let planner: Planner | undefined
  const planning = config.planner ?? (actor.id === "manina" ? "manina" : saved.deepseek ? "deepseek/deepseek-chat" : "none")
  if (planning === "manina") planner = account()
  else if (planning !== "none") planner = chatPlanner(chat(planning, "planner"))
  return { actor, planner }
}
