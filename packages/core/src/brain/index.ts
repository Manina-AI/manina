import { account } from "../auth.ts"
import { readConfig } from "../config.ts"
import { Client, Session } from "../manina/client.ts"
import { findModel, findScreenModel, models } from "../models.ts"
import { coded } from "../stats.ts"
import { answerAbout, chatActor, chatPlanner, sayWith } from "./chat.ts"
import { maninaBrain } from "./manina.ts"
import { typesafeActor } from "./typesafe.ts"
import type { Actor, Answerer, Brain, Planner } from "./types.ts"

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
 * at a screen the way Jev does; one that does neither is refused); with
 * none named, Manina when signed in, else TypeSafe when connected. The planner: the one named ("none" for
 * none); with none named, the Manina account's when it is the actor, else DeepSeek's first model when
 * DeepSeek is connected.
 */
export async function resolveBrain(): Promise<Brain> {
  const config = readConfig()
  const all = models()
  const login = (id: string) => coded(new Error(`"${id}" is not connected: manina login ${id}`), "model_not_connected", "brain.resolve")
  const key = async (id: string) => (await all.getAuth(id).catch(() => undefined))?.auth.apiKey

  const maninaAccount = () => {
    if (!account()) throw login("manina")
    return maninaBrain(new Client(Session.load()))
  }
  const chat = async (spec: string, role: "actor" | "planner") => {
    const [id, modelId] = splitModel(spec)
    if (!all.getProvider(id)) throw coded(new Error(`manina.json names "${spec}" as the ${role}: there is no provider "${id}" (manina model list)`), "model_misconfigured", "brain.resolve")
    if (!modelId) throw coded(new Error(`manina.json names "${spec}" as the ${role}: say which model, as ${id}/MODEL (manina model list ${id})`), "model_misconfigured", "brain.resolve")
    const model = findModel(id, modelId)
    if (!model) throw coded(new Error(`manina.json names "${spec}" as the ${role}: "${id}" has no chat models`), "model_misconfigured", "brain.resolve")
    const connected = await all.checkAuth(id).catch(() => undefined)
    if (!connected) throw login(id)
    // A key is taken now, with the address: the two stay a pair for as long as this brain is used. What a
    // sign-in handed over is renewed as it goes, and its address is the provider's own.
    const pinned = connected.type === "api_key" ? await key(id) : undefined
    // A key that was there a moment ago and is gone now (changed while this was put together): not connected,
    // rather than a brain that would take whichever key is saved later to the address it has now.
    if (connected.type === "api_key" && !pinned) throw login(id)
    return { say: sayWith(all, model, pinned), vision: model.input.includes("image") }
  }

  let actor: Actor
  let answerer: Answerer | undefined
  const wanted = config.actor ?? (account() ? "manina" : (await key("typesafe")) ? "typesafe" : undefined)
  if (!wanted) throw coded(new Error("nothing is connected that can look at the screen: run `manina login`, then `manina model`"), "no_model", "brain.resolve")
  const [id, modelId] = splitModel(wanted)
  const screen = findScreenModel(id, modelId)
  if (wanted === "manina") actor = maninaAccount()
  else if (screen) {
    // Asked directly: these models are asked for a box to tap, which pi-ai's classifier contract does not have.
    const auth = (await all.getAuth(id).catch(() => undefined))?.auth
    if (!auth?.apiKey) throw login(id)
    const root = (auth.baseUrl ?? screen.baseUrl).replace(/\/+$/, "")
    actor = typesafeActor(auth.apiKey, root + "/systemone", (wanted === "typesafe" && process.env.MANINA_JEV_MODEL) || screen.id, wanted)
  } else {
    const model = await chat(wanted, "actor")
    // pi-ai would send it the words and leave the screenshot out: every step a guess, with no error.
    if (!model.vision) {
      const how = config.provider?.[id] ? `when it does: manina login ${id} --api URL --model ${modelId} --vision` : `manina model list ${id} marks the ones that do`
      throw coded(new Error(`"${wanted}" does not take pictures and cannot be the actor (${how})`), "model_misconfigured", "brain.resolve")
    }
    actor = chatActor(wanted, model.say)
    // The model the screen already goes to: a question about the run can show it the screen too.
    answerer = { id: wanted, say: model.say, vision: model.vision }
  }

  let planner: Planner | undefined
  const deepseek = async () => ((await all.checkAuth("deepseek").catch(() => undefined)) && all.getModels("deepseek")[0] ? `deepseek/${all.getModels("deepseek")[0]!.id}` : "none")
  const planning = config.planner ?? (actor.id === "manina" ? "manina" : await deepseek())
  if (planning === "manina") planner = maninaAccount()
  else if (answerer && planning === answerer.id) {
    // Keep the exact connection the actor uses, even if the provider is reconfigured while resolving this brain.
    planner = chatPlanner(planning, answerer.say, answerer.vision)
  } else if (planning !== "none") {
    const model = await chat(planning, "planner")
    planner = chatPlanner(planning, model.say)
    answerer ??= { id: planning, say: model.say, vision: false }
  }
  // The Manina account and Jev answer about a screen in their own fixed forms, not in words: DeepSeek, when
  // connected, answers from the steps.
  const spare = answerer ? "none" : await deepseek()
  if (spare !== "none") answerer = { id: spare, say: (await chat(spare, "planner")).say, vision: false }
  return { actor, planner, answerer }
}

