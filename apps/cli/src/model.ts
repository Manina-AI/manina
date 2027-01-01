import { autocomplete } from "@clack/prompts"
import type { Connection } from "@manina/client"
import type { AuthState, ModelInfo as Model } from "@manina/contracts"
import { UsageError } from "./args.ts"
import { answered, interactive, roles } from "./auth.ts"
import type { Output } from "./output.ts"

const USAGE = `manina model                                     the actor and the planner now; in a terminal, choose each
manina model actor [manina|PROVIDER/MODEL]         the model that looks at the screen and acts
manina model planner [manina|PROVIDER/MODEL|none]       the model that writes the plan
manina model list [PROVIDER]                     the models to choose from: of Manina and the providers you connected,
                                                 or of one provider, connected or not`

type Role = "actor" | "planner"
const ROLES: Record<Role, string> = { actor: "Actor: the model that looks at the screen and acts", planner: "Planner: the model that writes the plan" }
const KEEP = "\0keep"

/** What can be chosen for a role: Manina when signed in, then the models of the providers that are connected. */
export function choices(role: Role, state: AuthState, models: Model[]): { value: string; label: string; hint?: string }[] {
  const now = state.config[role]
  const hint = (value: string, said?: string) => (value === now ? "now" : said)
  return [
    ...(state.providers.some((p) => p.id === "manina" && p.connected) ? [{ value: "manina", label: "Manina", hint: hint("manina", "your Manina account") }] : []),
    ...models.filter((m) => (role === "actor" ? m.vision : m.chat)).map((m) => ({ value: m.id, label: m.name, hint: hint(m.id, m.id) })),
    ...(role === "planner" ? [{ value: "none", label: "None", hint: hint("none", "no plan: the actor goes by the goal") }] : []),
  ]
}

/** The provider a model's name says, when it is not connected: nothing can be asked of it. */
function notConnected(spec: string, state: AuthState): string | undefined {
  if (spec === "none") return undefined
  const id = spec.split("/")[0]!
  return state.providers.some((p) => p.id === id && p.connected) ? undefined : id
}

/** Which model looks at the screen and which one plans: shown, chosen from what is connected, or set by name. */
export async function model(api: Connection, out: Output, args: string[]): Promise<void> {
  const [word, ...rest] = args
  if (word === "list" || word === "ls") return list(api, out, rest)
  if (word !== undefined && word !== "actor" && word !== "planner") throw new UsageError(USAGE)
  const sub = word as Role | undefined
  if (rest.length > 1 || rest[0]?.startsWith("--")) throw new UsageError(USAGE)
  const state = await api.get<AuthState>("/auth")

  if (sub && rest[0]) {
    if (sub === "actor" && rest[0] === "none") throw new UsageError(USAGE)
    const missing = notConnected(rest[0], state)
    if (missing) throw new Error(`"${missing}" is not connected: manina login ${missing}`)
    if (sub === "actor" && rest[0].includes("/")) {
      const provider = rest[0].split("/")[0]!
      const { models } = await api.get<{ models: Model[] }>(`/models?provider=${encodeURIComponent(provider)}`)
      if (models.find((m) => m.id === rest[0])?.vision === false) throw new Error(`"${rest[0]}" does not take pictures and cannot be the actor: manina model list ${provider} marks the ones that do`)
    }
    const saved = await api.put("/config", { [sub]: rest[0] })
    return out.print(saved, roles({ ...state, config: saved }))
  }
  if (out.json || !interactive()) {
    if (sub) throw new UsageError("Name a model when running without an interactive terminal:\n" + USAGE)
    return out.print(state.config, roles(state))
  }

  const { models } = await api.get<{ models: Model[] }>("/models")
  const chosen: Partial<Record<Role, string>> = {}
  for (const role of sub ? [sub] : (["actor", "planner"] as const)) {
    const options = choices(role, state, models)
    if (options.length === 0) throw new Error(`nothing is connected that can be the ${role}: manina login`)
    const value = answered(await autocomplete({ message: ROLES[role], maxItems: 12, options: [{ value: KEEP, label: "Leave as it is", hint: state.config[role] }, ...options] }))
    if (value !== KEEP) chosen[role] = value
  }
  // Only what was chosen is sent: the rest of the settings is whatever it is by now.
  const saved = Object.keys(chosen).length ? await api.put("/config", chosen) : state.config
  out.print(saved, roles({ ...state, config: saved }))
}

/** The models to choose from: Manina's and every connected provider's, or one provider's. */
async function list(api: Connection, out: Output, args: string[]): Promise<void> {
  if (args.length > 1) throw new UsageError(USAGE)
  const { models } = await api.get<{ models: Model[] }>("/models" + (args[0] ? `?provider=${encodeURIComponent(args[0])}` : ""))
  const lines = models.map((m) => `${m.id.padEnd(48)} ${m.vision ? "sees" : "    "}  ${m.name}`)
  // The Manina account is one choice, not a list of models: it is said with the others when it is signed in.
  const manina = !args[0] && (await api.get<AuthState>("/auth")).providers.some((p) => p.id === "manina" && p.connected)
  if (manina) lines.unshift(`${"manina".padEnd(48)} sees  Manina (your account: it acts and plans)`)
  if (lines.length === 0) lines.push("No models: sign in to Manina with `manina login` or connect a provider with `manina login --other`, or name one: manina model list PROVIDER")
  else lines.push("", '"sees": it takes pictures, so it can be the actor (manina model actor PROVIDER/MODEL).')
  out.print(manina ? [{ id: "manina", name: "Manina", vision: true, chat: true }, ...models] : models, lines.join("\n"))
}
