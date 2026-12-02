import { account } from "../auth.ts"
import { readConfig } from "../config.ts"
import { Client, Session } from "../manina/client.ts"
import { findModel, findScreenModel, models } from "../models.ts"
import { answerAbout, chatActor, chatPlanner, sayWith, type Say } from "./chat.ts"
import { maninaBrain } from "./manina.ts"
import { typesafeActor } from "./typesafe.ts"
import type { Actor, Brain, Planner } from "./types.ts"

export * from "./types.ts"
export { answerAbout, chatActor, chatPlanner, maninaBrain, sayWith, typesafeActor }
export type { Say } from "./chat.ts"

/** "provider/model" split at the first slash: a model's own name may have more. */
export function splitModel(spec: string): [provider: string, model: string] {
  const at = spec.indexOf("/")
  return at < 0 ? [spec, ""] : [spec.slice(0, at), spec.slice(at + 1)]
}

/**
 * What a run thinks with, from manina.json and what is connected.
 *
 * The actor: the one named ("manina", "typesafe", or "provider/model" of a model that takes pictures or looks
 * at a screen the way Jev does); with
 * none named, Manina when signed in, else TypeSafe when connected. The planner: the one named ("none" for
 * none); with none named, the Manina account's when it is the actor, else DeepSeek's first model when
 * DeepSeek is connected.
 */
export async function resolveBrain(): Promise<Brain> {
  const config = readConfig()
  const all = models()
  const login = (id: string) => new Error(`"${id}" is not connected: manina auth login ${id}`)
  const key = async (id: string) => (await all.getAuth(id).catch(() => undefined))?.auth.apiKey

  const maninaAccount = () => {
    if (!account()) throw login("manina")
    return maninaBrain(new Client(Session.load()))
  }
  const chat = async (spec: string, role: "actor" | "planner") => {
    const [id, modelId] = splitModel(spec)
    if (!all.getProvider(id)) throw new Error(`manina.json names "${spec}" as the ${role}: there is no provider "${id}" (manina models)`)
    if (!modelId) throw new Error(`manina.json names "${spec}" as the ${role}: say which model, as ${id}/MODEL (manina models ${id})`)
    const model = findModel(id, modelId)
    if (!model) throw new Error(`manina.json names "${spec}" as the ${role}: "${id}" has no chat models`)
    if (!(await all.checkAuth(id).catch(() => undefined))) throw login(id)
    return sayWith(all, model)
  }

  let actor: Actor
  const wanted = config.actor ?? (account() ? "manina" : (await key("typesafe")) ? "typesafe" : undefined)
  if (!wanted) throw new Error("nothing is connected that can look at the screen: run `manina auth login`, then `manina auth use --actor PROVIDER/MODEL`")
  const [id, modelId] = splitModel(wanted)
  const screen = findScreenModel(id, modelId)
  if (wanted === "manina") actor = maninaAccount()
  else if (screen) {
    // Asked directly: these models are asked for a box to tap, which pi-ai's classifier contract does not have.
    const auth = (await all.getAuth(id).catch(() => undefined))?.auth
    if (!auth?.apiKey) throw login(id)
    const root = (auth.baseUrl ?? screen.baseUrl).replace(/\/+$/, "")
    actor = typesafeActor(auth.apiKey, root + "/systemone", (wanted === "typesafe" && process.env.MANINA_JEV_MODEL) || screen.id, wanted)
  } else actor = chatActor(wanted, await chat(wanted, "actor"))

  let planner: Planner | undefined
  const deepseek = async () => ((await all.checkAuth("deepseek").catch(() => undefined)) && all.getModels("deepseek")[0] ? `deepseek/${all.getModels("deepseek")[0]!.id}` : "none")
  const planning = config.planner ?? (actor.id === "manina" ? "manina" : await deepseek())
  if (planning === "manina") planner = maninaAccount()
  else if (planning !== "none") planner = chatPlanner(planning, await chat(planning, "planner"))
  return { actor, planner }
}

/** A model that answers a question in words. */
export interface Answerer {
  /** "provider/model". */
  id: string
  say: Say
  /** It may be shown the screen: it takes pictures, and it is the model the screen already goes to. */
  vision: boolean
}

/**
 * The model that answers a question about a run: the first connected chat model among the actor, the planner
 * and DeepSeek's first model. Only the actor is shown the screen: pictures of the phone go to no provider that
 * did not already get them. The Manina account and Jev answer about a screen in their own fixed forms, not in
 * words: with only those, there is none.
 */
export async function resolveAnswerer(): Promise<Answerer | undefined> {
  const config = readConfig()
  const all = models()
  const deepseek = all.getModels("deepseek")[0]
  for (const spec of [config.actor, config.planner, deepseek && `deepseek/${deepseek.id}`]) {
    if (!spec) continue
    const [id, modelId] = splitModel(spec)
    if (!modelId || !all.getProvider(id) || findScreenModel(id, modelId)) continue
    let model: ReturnType<typeof findModel>
    try {
      model = findModel(id, modelId)
    } catch {
      continue // a model that looks at a screen or makes pictures: not one to ask in words
    }
    if (!model || !(await all.checkAuth(id).catch(() => undefined))) continue
    return { id: spec, say: sayWith(all, model), vision: spec === config.actor && model.input.includes("image") }
  }
  return undefined
}
