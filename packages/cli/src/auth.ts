import { cancel, isCancel, password, select, text } from "@clack/prompts"
import type { Connection } from "@manina/server"
import { parse, UsageError } from "./args.ts"
import { openBrowser, type Output } from "./output.ts"

interface Provider {
  id: string
  name: string
  method: "browser" | "key"
  fields?: ("baseURL" | "model")[]
  roles: string[]
  env?: string
  connected: boolean
  detail?: string
}
interface AuthState {
  providers: Provider[]
  config: { planner?: string; actor?: string }
}

const USAGE = `manina auth login [PROVIDER] [--key KEY] [--base-url URL] [--model MODEL] [--env live|sandbox] [--no-browser]
manina auth list
manina auth logout [PROVIDER]
manina auth use [--actor PROVIDER] [--planner PROVIDER|none]`

const interactive = () => Boolean(process.stdin.isTTY && process.stdout.isTTY)

/** What the person chose; Ctrl-C or Esc in a prompt ends the command. */
function answered(value: unknown): string {
  if (isCancel(value)) {
    cancel("Cancelled.")
    process.exit(130)
  }
  return String(value)
}

function find(providers: Provider[], name: string): Provider {
  const wanted = name.toLowerCase()
  const hit = providers.find((p) => p.id === wanted || p.name.toLowerCase() === wanted)
  if (!hit) throw new Error(`no provider "${name}": ${providers.map((p) => p.id).join(", ")}`)
  return hit
}

const usd = (value: unknown) => (typeof value === "number" ? `$${(value / 1e6).toFixed(2)}` : "—")

export async function auth(api: Connection, out: Output, args: string[]): Promise<void> {
  const [sub = "list", ...rest] = args
  const state = await api.get<AuthState>("/auth")

  if (sub === "list" || sub === "ls") {
    // The Manina account's balance, when it is signed in and reachable.
    const account = state.providers[0]?.connected ? await api.get("/account").catch(() => undefined) : undefined
    const lines = state.providers.map((p) => {
      const mark = p.connected ? "●" : "○"
      const does = p.roles.join(" + ")
      let detail = p.connected ? (p.detail ?? "connected") : "not connected"
      if (p.id === "manina" && account) detail += ` · balance ${usd(account.balanceMicroUsd)} · free credit ${usd(account.freeCredit?.remainingMicroUsd)}`
      return `${mark} ${p.name.padEnd(18)} ${does.padEnd(16)} ${detail}`
    })
    const { actor, planner } = state.config
    if (actor || planner) lines.push("", `actor: ${actor ?? "(first connected)"} · planner: ${planner ?? "(the actor's, else first connected)"}`)
    out.print({ ...state, account }, lines.join("\n"))
    return
  }

  if (sub === "login") {
    const a = parse(rest, { key: "value", "base-url": "value", model: "value", env: "value", "no-browser": true }, USAGE)
    let provider: Provider
    if (a.rest[0]) provider = find(state.providers, a.rest[0])
    else {
      if (!interactive()) throw new UsageError("Pass a provider when running without an interactive terminal:\n" + USAGE)
      const id = answered(
        await select({
          message: "Connect a provider",
          options: state.providers.map((p) => ({ value: p.id, label: p.name, hint: (p.connected ? "connected · " : "") + p.roles.join(" + ") })),
        }),
      )
      provider = find(state.providers, id)
    }

    if (provider.method === "browser") {
      const started = await api.post<{ url: string }>("/auth/manina/login", { env: a.value("env") })
      out.say(`Sign in and allow this computer at:\n  ${started.url}`)
      if (!a.flag("no-browser")) openBrowser(started.url)
      out.say("Waiting for the browser…")
      for (;;) {
        await Bun.sleep(1000)
        const now = await api.get<{ state: string; email?: string; error?: string }>("/auth/manina/login")
        if (now.state === "error") throw new Error(now.error)
        if (now.state === "done") {
          out.print({ provider: provider.id, email: now.email }, `Signed in as ${now.email ?? "your account"}`)
          return
        }
      }
    }

    const ask = async (flag: "key" | "base-url" | "model", message: string, secret = false) => {
      const given = a.value(flag)
      if (given) return given
      if (!interactive()) throw new UsageError(`Pass --${flag} when running without an interactive terminal`)
      const required = (value: string | undefined) => (value?.trim() ? undefined : "Required")
      return answered(secret ? await password({ message, validate: required }) : await text({ message, validate: required })).trim()
    }
    const body: Record<string, string> = {}
    if (provider.fields?.includes("baseURL")) body.baseURL = await ask("base-url", "API base URL (the one with /chat/completions under it)")
    if (provider.fields?.includes("model")) body.model = await ask("model", "Model")
    else if (a.value("model")) body.model = a.value("model")!
    body.key = await ask("key", `${provider.name} API key`, true)
    await api.put(`/auth/${provider.id}`, body)
    out.print({ provider: provider.id }, `${provider.name} is connected (${provider.roles.join(" + ")}).`)
    return
  }

  if (sub === "logout") {
    const saved = state.providers.filter((p) => p.connected)
    let provider: Provider
    if (rest[0]) provider = find(state.providers, rest[0])
    else if (saved.length === 1) provider = saved[0]!
    else if (saved.length === 0) throw new Error("nothing is connected")
    else {
      if (!interactive()) throw new UsageError("Pass a provider: " + saved.map((p) => p.id).join(", "))
      provider = find(state.providers, answered(await select({ message: "Disconnect", options: saved.map((p) => ({ value: p.id, label: p.name })) })))
    }
    const { removed } = await api.delete<{ removed: boolean }>(`/auth/${provider.id}`)
    if (!removed && provider.connected && provider.env) throw new Error(`${provider.name} comes from ${provider.env} in the environment; unset it there`)
    out.print({ provider: provider.id, removed }, removed ? `${provider.name} is disconnected on this computer.` : `${provider.name} was not connected.`)
    return
  }

  if (sub === "use") {
    const a = parse(rest, { actor: "value", planner: "value" }, USAGE)
    if (!a.value("actor") && !a.value("planner")) throw new UsageError(USAGE)
    const config = { ...state.config }
    if (a.value("actor")) config.actor = find(state.providers, a.value("actor")!).id
    if (a.value("planner")) config.planner = a.value("planner") === "none" ? "none" : find(state.providers, a.value("planner")!).id
    const saved = await api.put("/config", config)
    out.print(saved, `actor: ${saved.actor ?? "(first connected)"} · planner: ${saved.planner ?? "(the actor's, else first connected)"}`)
    return
  }

  throw new UsageError(USAGE)
}
