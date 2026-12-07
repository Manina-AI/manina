import { autocomplete, cancel, isCancel, password, select, text } from "@clack/prompts"
import type { Connection } from "@manina/client"
import type { Account, AuthProvider as Provider, AuthState, ModelInfo as Model, Removed, SignIn } from "@manina/contracts"
import { parse, UsageError } from "./args.ts"
import { openBrowser, type Output } from "./output.ts"

const USAGE = `manina auth login [PROVIDER] [--key KEY] [--env live|sandbox] [--no-browser] [--device]
    (openai-codex signs in with a ChatGPT account and runs on its Codex allowance; --device: type a code on any device)
manina auth login NEW_ID --api URL --model MODEL [--vision] [--anthropic] [--key KEY]   an API of your own
    (URL: the root with /chat/completions under it; with --anthropic, the one with /v1/messages under it)
manina auth list
manina auth logout [PROVIDER]
manina auth use [--actor manina|typesafe|PROVIDER/MODEL] [--planner manina|PROVIDER/MODEL|none]`

/** Shown first in the picker, in this order. */
const POPULAR = ["manina", "typesafe", "openai-codex", "openai", "anthropic", "google", "deepseek", "openrouter", "moonshotai", "zai", "minimax"]
const OWN = "\0own"

const interactive = () => Boolean(process.stdin.isTTY && process.stdout.isTTY)

/** What the person chose; Ctrl-C or Esc in a prompt ends the command. */
function answered(value: unknown): string {
  if (isCancel(value)) {
    cancel("Cancelled.")
    process.exit(130)
  }
  return String(value)
}

const required = (value: string | undefined) => (value?.trim() ? undefined : "Required")
const usd = (value: unknown) => (typeof value === "number" ? `$${(value / 1e6).toFixed(2)}` : "—")
const roles = (config: AuthState["config"]) => `actor: ${config.actor ?? "(Manina when signed in, else TypeSafe)"} · planner: ${config.planner ?? "(the actor's own, else DeepSeek)"}`
const describe = (text: string | undefined) => (!text || text === "stored credential" ? "connected" : text === "OAuth" ? "signed in" : `from ${text}`)

export async function auth(api: Connection, out: Output, args: string[]): Promise<void> {
  const [sub = "list", ...rest] = args
  const state = await api.get<AuthState>("/auth")
  const find = (name: string) => state.providers.find((p) => p.id === name.toLowerCase() || p.name.toLowerCase() === name.toLowerCase())

  if (sub === "list" || sub === "ls") {
    const saved = state.providers.filter((p) => p.connected)
    // The Manina account's balance, when it is signed in and reachable.
    const account = saved.some((p) => p.id === "manina") ? await api.get<Account>("/account").catch(() => undefined) : undefined
    const lines = saved.map((p) => {
      let detail = p.id === "manina" ? (p.detail ?? "connected") : describe(p.detail)
      if (p.id === "manina" && account) detail += ` · balance ${usd(account.balanceMicroUsd)} · free credit ${usd(account.freeCredit?.remainingMicroUsd)}`
      return `● ${p.name.padEnd(20)} ${p.id.padEnd(16)} ${detail}`
    })
    if (lines.length === 0) lines.push("Nothing is connected: manina auth login")
    lines.push("", roles(state.config))
    out.print({ connected: saved, config: state.config, account }, lines.join("\n"))
    return
  }

  if (sub === "login") {
    const a = parse(rest, { key: "value", api: "value", model: "value", vision: true, anthropic: true, env: "value", "no-browser": true, device: true }, USAGE)
    let id = a.rest[0]?.toLowerCase()
    if (!id) {
      if (!interactive()) throw new UsageError("Pass a provider when running without an interactive terminal:\n" + USAGE)
      const order = (p: Provider) => (POPULAR.indexOf(p.id) + 1 || POPULAR.length + 1)
      const sorted = state.providers.toSorted((x, y) => order(x) - order(y) || x.name.localeCompare(y.name))
      id = answered(
        await autocomplete({
          message: "Connect a provider",
          maxItems: 12,
          options: [
            ...sorted.map((p) => ({ value: p.id, label: p.name, hint: p.connected ? "connected" : undefined })),
            { value: OWN, label: "Other", hint: "an OpenAI-compatible API of your own" },
          ],
        }),
      )
    }
    let provider = id === OWN ? undefined : find(id)

    if (provider?.method === "browser") {
      const manina = provider.id === "manina"
      // A code typed on another device is the provider's way; the Manina account has its own page only.
      const device = a.flag("device") && !manina
      const path = `/auth/${encodeURIComponent(provider.id)}/login`
      const started = await api.post<SignIn & { state: "waiting" }>(path, { env: a.value("env"), device })
      if (started.code) out.need(`On any device, open\n  ${started.url}\nand type the code ${started.code}`)
      else out.need(`${manina ? "Sign in and allow this computer" : "Sign in"} at:\n  ${started.url}`)
      if (!a.flag("no-browser") && !device) openBrowser(started.url)
      out.say(started.code ? "Waiting for the code…" : "Waiting for the browser…")
      // Ctrl-C: the server stops waiting too, and lets go of the port the browser was to come back to.
      const stop = () => void api.delete(`${path}?attempt=${started.attempt}`).catch(() => {}).finally(() => process.exit(130))
      process.once("SIGINT", stop)
      try {
        for (;;) {
          await Bun.sleep(1000)
          const now = await api.get<SignIn>(`${path}?attempt=${started.attempt}`)
          if (now.state === "error") throw new Error(now.error)
          if (now.state === "done") {
            if (!manina) break
            out.print({ provider: provider.id, email: now.email }, `Signed in as ${now.email ?? "your account"}`)
            return
          }
        }
      } finally {
        process.off("SIGINT", stop)
      }
    }

    const ask = async (flag: "key" | "api" | "model", message: string, secret = false) => {
      const given = a.value(flag)
      if (given) return given
      if (!interactive()) throw new UsageError(`Pass --${flag} when running without an interactive terminal`)
      return answered(secret ? await password({ message, validate: required }) : await text({ message, validate: required })).trim()
    }
    let own: string | undefined
    if (!provider) {
      // Not in the catalogue: an API of your own, kept in manina.json.
      if (id === OWN) id = answered(await text({ message: "A short id for it (letters, digits, dashes)", validate: (v) => required(v) ?? (find(v!.trim()) ? "That id is taken" : undefined) })).trim().toLowerCase()
      const root = await ask("api", a.flag("anthropic") ? "API root (the URL with /v1/messages under it)" : "API root (the URL with /chat/completions under it)")
      own = await ask("model", "Model")
      const vision = a.flag("vision") || (interactive() && !a.value("model") && answered(await select({ message: "Does it take pictures?", options: [{ value: "yes", label: "Yes: it can look at the screen" }, { value: "no", label: "No: it can only plan" }] })) === "yes")
      await api.put(`/providers/${encodeURIComponent(id)}`, { api: root, npm: a.flag("anthropic") ? "@ai-sdk/anthropic" : undefined, models: { [own]: { vision } } })
      provider = { id, name: id, method: "key", connected: false }
    }
    if (provider.method !== "browser") await api.put(`/auth/${encodeURIComponent(provider.id)}`, { key: await ask("key", `${provider.name.replace(/ API key$/, "")} API key`, true) })
    const lines = [`${provider.name} is connected.`]
    if (provider.id !== "typesafe") {
      const { models } = await api.get<{ models: Model[] }>(`/models?provider=${encodeURIComponent(provider.id)}`)
      if (interactive() && !a.value("key") && models.length > 0) {
        // Choose what its models do, the way opencode asks for a model after connecting.
        const config = { ...state.config }
        const pick = async (message: string, list: Model[]) =>
          answered(await autocomplete({ message, maxItems: 10, options: [{ value: "", label: "Leave as it is" }, ...list.map((m) => ({ value: m.id, label: m.name, hint: m.id }))] }))
        const seeing = models.filter((m) => m.vision)
        const actor = seeing.length ? await pick("Model that looks at the screen (the actor)", seeing) : ""
        const writing = models.filter((m) => m.chat)
        const planner = writing.length ? await pick("Model that writes the plan (the planner)", writing) : ""
        if (actor) config.actor = actor
        if (planner) config.planner = planner
        if (actor || planner) lines.push(roles(await api.put("/config", config)))
      } else {
        const example = models.find((m) => m.vision)?.id ?? own ?? `${provider.id}/MODEL`
        lines.push(`Choose what it does: manina auth use --actor ${example.includes("/") ? example : `${provider.id}/${example}`}   (manina models ${provider.id} lists its models)`)
      }
    }
    out.print({ provider: provider.id }, lines.join("\n"))
    return
  }

  if (sub === "logout") {
    const saved = state.providers.filter((p) => p.connected)
    const remove = async (id: string) => (await api.delete<Removed>(`/auth/${encodeURIComponent(id)}`)).removed
    let provider: Provider | undefined
    if (rest[0]) {
      const id = rest[0]
      provider = state.providers.find((p) => p.id === id)
      // An id that is not offered, spelled as it was saved, may still have a key that an earlier version saved.
      if (!provider && (await remove(id).catch(() => false))) return out.print({ provider: id, removed: true }, `Removed the saved key for ${id}.`)
      provider ??= find(id)
      if (!provider) throw new Error(`no provider "${rest[0]}"`)
    } else if (saved.length === 1) provider = saved[0]!
    else if (saved.length === 0) throw new Error("nothing is connected")
    else {
      if (!interactive()) throw new UsageError("Pass a provider: " + saved.map((p) => p.id).join(", "))
      const id = answered(await select({ message: "Disconnect", options: saved.map((p) => ({ value: p.id, label: p.name })) }))
      provider = saved.find((p) => p.id === id)!
    }
    const removed = await remove(provider.id)
    if (!removed && provider.connected) throw new Error(`${provider.name} comes ${describe(provider.detail)}: unset it there`)
    out.print({ provider: provider.id, removed }, removed ? (provider.method === "browser" ? `Signed out of ${provider.name}.` : `Removed the saved key for ${provider.name}.`) : `${provider.name} was not connected.`)
    return
  }

  if (sub === "use") {
    const a = parse(rest, { actor: "value", planner: "value" }, USAGE)
    if (!a.value("actor") && !a.value("planner")) throw new UsageError(USAGE)
    const saved = await api.put("/config", { ...state.config, ...(a.value("actor") ? { actor: a.value("actor") } : {}), ...(a.value("planner") ? { planner: a.value("planner") } : {}) })
    out.print(saved, roles(saved))
    return
  }

  throw new UsageError(USAGE)
}

/** The models of one provider, or of every connected one. */
export async function models(api: Connection, out: Output, args: string[]): Promise<void> {
  const { models: list } = await api.get<{ models: Model[] }>("/models" + (args[0] ? `?provider=${encodeURIComponent(args[0])}` : ""))
  const lines = list.map((m) => `${m.id.padEnd(48)} ${m.vision ? "sees" : "    "}  ${m.name}`)
  if (lines.length === 0) lines.push("No models: connect a provider with `manina auth login`, or name one: manina models PROVIDER")
  else lines.push("", '"sees": it takes pictures, so it can be the actor (manina auth use --actor PROVIDER/MODEL).')
  out.print(list, lines.join("\n"))
}
