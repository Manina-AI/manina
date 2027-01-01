import { autocomplete, cancel, isCancel, password, select, text } from "@clack/prompts"
import { credit, emailSignInUrl, type Connection } from "@manina/client"
import type { Account, AuthProvider as Provider, AuthState, ModelInfo as Model, Removed, SignIn } from "@manina/contracts"
import { onThisComputer } from "@manina/core"
import { creditRead } from "./command-context.ts"
import { preferEmail } from "./login-route.ts"
import { parse, UsageError } from "./args.ts"
import { openBrowser, type Output } from "./output.ts"

const USAGE = `manina login [--email] [--env live|sandbox] [--no-browser]   the Manina account (--email opens the email form)
manina login PROVIDER [--key KEY] [--no-browser] [--device]   a model provider of your own (--other: choose one from a list)
    (openai-codex signs in with a ChatGPT account and runs on its Codex allowance; --device: type a code on any device)
manina login NEW_ID --api URL --model MODEL [--vision] [--anthropic] [--key KEY]   an API of your own
    (URL: the root with /chat/completions under it; with --anthropic, the one with /v1/messages under it)
manina auth
manina logout [PROVIDER]
    (which model does what: manina model)`

/** Shown first in the picker, in this order. */
const POPULAR = ["manina", "typesafe", "openai-codex", "openai", "anthropic", "google", "deepseek", "openrouter", "moonshotai", "zai", "minimax"]
const OWN = "\0own"

export const interactive = () => Boolean(process.stdin.isTTY && process.stdout.isTTY)

/** Ctrl-C or Esc in a prompt: the command ends (with 130), and an interface it was run from goes on. */
export class Cancelled extends Error {
  constructor() {
    super("Cancelled.")
  }
}

/** What the person chose; Ctrl-C or Esc in a prompt ends the command. */
export function answered(value: unknown): string {
  if (isCancel(value)) {
    cancel("Cancelled.")
    throw new Cancelled()
  }
  return String(value)
}

const required = (value: string | undefined) => (value?.trim() ? undefined : "Required")
/** The models a run uses now: those chosen, else what is connected gives (`resolveBrain` in packages/core). */
export function modelsNow({ config, providers }: Pick<AuthState, "config" | "providers">): { actor?: string; planner: string } {
  const connected = (id: string) => providers.some((p) => p.id === id && p.connected)
  const actor = config.actor ?? ["manina", "typesafe"].find(connected)
  return { actor, planner: config.planner ?? (actor === "manina" ? "manina" : connected("deepseek") ? "deepseek" : "none") }
}
export function roles(state: Pick<AuthState, "config" | "providers">): string {
  const { actor, planner } = modelsNow(state)
  const name = (id: string) => (id === "manina" ? "Manina" : id)
  if (!actor) return "No model looks at the screen yet: `manina login` signs in to Manina"
  if (actor === planner) return `Model: ${name(actor)} (acts and plans)`
  return `Models: ${name(actor)} acts, ${planner === "none" ? "without a planner" : `${name(planner)} plans`}`
}
const describe = (text: string | undefined) => (!text || text === "stored credential" ? "connected" : text === "OAuth" ? "signed in" : `from ${text}`)

export async function auth(api: Connection, out: Output, args: string[]): Promise<void> {
  const [sub = "list", ...rest] = args
  const state = await api.get<AuthState>("/auth")
  const find = (name: string) => state.providers.find((p) => p.id === name.toLowerCase() || p.name.toLowerCase() === name.toLowerCase())

  if (sub === "list" || sub === "ls") {
    const saved = state.providers.filter((p) => p.connected)
    // The Manina account's balance, when it is signed in and reachable.
    const manina = saved.some((p) => p.id === "manina")
    const account = manina ? await api.get<Account>("/account").catch(() => undefined) : undefined
    creditRead(account)
    const balance = manina ? credit(account) : undefined
    const lines = saved.map((p) => {
      let detail = p.id === "manina" ? (p.detail ?? "connected") : describe(p.detail)
      if (p.id === "manina" && balance) detail = `${account?.email ?? detail} · ${balance.summary}`
      return `● ${p.name.padEnd(20)} ${p.id.padEnd(16)} ${detail}`
    })
    if (lines.length === 0) lines.push("Nothing is connected: manina login signs in to Manina")
    if (saved.length) lines.push("", roles(state))
    out.print({ connected: saved, config: state.config, account, creditStatus: balance?.status }, lines.join("\n"))
    return
  }

  if (sub === "login") {
    const a = parse(rest, { key: "value", api: "value", model: "value", vision: true, anthropic: true, env: "value", email: true, "no-browser": true, device: true, other: true }, USAGE)
    // With no provider named it is the Manina account; --other, or a flag only other providers take, asks which one instead.
    const other = a.flag("other") || (["key", "api", "model"] as const).some((f) => a.value(f)) || a.flag("vision") || a.flag("anthropic") || a.flag("device")
    let id = a.rest[0]?.toLowerCase() ?? (other ? undefined : "manina")
    if (a.flag("email") && (other || id !== "manina" || a.rest.length > 1)) throw new UsageError("--email takes no value and only works with the Manina account")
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
      if (manina && a.flag("no-browser") && !process.stderr.isTTY) throw new UsageError("Run manina login --no-browser in a terminal on this computer to see the private link")
      const path = `/auth/${encodeURIComponent(provider.id)}/login`
      const started = await api.post<SignIn & { state: "waiting" }>(path, { env: a.value("env"), device })
      // Ctrl-C: the server stops waiting too, and lets go of the port the browser was to come back to.
      const poll = `${path}?attempt=${started.attempt}`
      const stopped = new AbortController()
      const stop = () => stopped.abort()
      process.once("SIGINT", stop)
      try {
        const automatic = manina && !a.flag("email") && await preferEmail(started.url, stopped.signal)
        if (stopped.signal.aborted) {
          await api.delete(poll, AbortSignal.timeout(3000)).catch(() => {})
          throw new Cancelled()
        }
        const email = automatic || a.flag("email")
        const url = email ? emailSignInUrl(started.url) : started.url
        if (automatic) out.say("Switched to email sign-in automatically. You can choose Google on the page.")
        if (started.code) out.need(`On any device, open\n  ${started.url}\nand type the code ${started.code}`)
        else if (!manina) out.need(`Sign in at:\n  ${url}`)
        else if (process.stderr.isTTY) out.need(`Choose Allow in the browser on the computer running Manina. Keep this link private:\n  ${url}`)
        if (!a.flag("no-browser") && !device) openBrowser(url)
        if (manina) out.status(`Waiting for the browser…${email ? "" : " (by email instead: manina login --email)"}`)
        else out.status(started.code ? "Waiting for the code…" : "Waiting for the browser…")
        for (;;) {
          await Bun.sleep(1000)
          let now: SignIn
          try {
            stopped.signal.throwIfAborted()
            const signal = manina ? AbortSignal.any([stopped.signal, AbortSignal.timeout(20_000)]) : stopped.signal
            now = await api.get<SignIn>(poll, signal)
          } catch (error) {
            await api.delete(poll, AbortSignal.timeout(3000)).catch(() => {})
            if (stopped.signal.aborted) throw new Cancelled()
            if (!manina) throw error
            throw new Error("Lost contact with the Manina server. Run manina auth before trying manina login again.")
          }
          if (now.state === "error") throw new Error(now.error)
          if (now.state === "done") {
            if (!manina) break
            const account = await api.get<Account>("/account", AbortSignal.timeout(10_000)).catch(() => undefined)
            creditRead(account)
            const balance = credit(account)
            out.print({ provider: provider.id, email: now.email, account, creditStatus: balance.status }, `Signed in as ${now.email ?? "your account"} · ${balance.summary}`)
            return
          }
        }
      } finally {
        process.off("SIGINT", stop)
        out.clear()
      }
    }

    const ask = async (flag: "key" | "api" | "model", message: string, secret = false) => {
      const given = a.value(flag)
      if (given) return given
      if (!interactive()) throw new UsageError(`Pass --${flag} when running without an interactive terminal`)
      return answered(secret ? await password({ message, validate: required }) : await text({ message, validate: required })).trim()
    }
    let own: string | undefined
    let root: string | undefined = state.config?.provider?.[provider?.id ?? ""]?.api
    if (!provider) {
      // Not in the catalogue: an API of your own, kept in manina.json.
      if (id === OWN) id = answered(await text({ message: "A short id for it (letters, digits, dashes)", validate: (v) => required(v) ?? (find(v!.trim()) ? "That id is taken" : undefined) })).trim().toLowerCase()
      root = await ask("api", a.flag("anthropic") ? "API root (the URL with /v1/messages under it)" : "API root (the URL with /chat/completions under it)")
      own = await ask("model", "Model")
      const vision = a.flag("vision") || (interactive() && !a.value("model") && answered(await select({ message: "Does it take pictures?", options: [{ value: "yes", label: "Yes: it can look at the screen" }, { value: "no", label: "No: it can only plan" }] })) === "yes")
      await api.put(`/providers/${encodeURIComponent(id)}`, { api: root, npm: a.flag("anthropic") ? "@ai-sdk/anthropic" : undefined, models: { [own]: { vision } } })
      provider = { id, name: id, method: "key", connected: false }
    }
    // An API on this computer (llama.cpp's llama-server and the like) is asked with no key unless one is given.
    const keyless = !a.value("key") && root !== undefined && onThisComputer(root)
    if (provider.method !== "browser" && !keyless) await api.put(`/auth/${encodeURIComponent(provider.id)}`, { key: await ask("key", `${provider.name.replace(/ API key$/, "")} API key`, true) })
    const lines = [`${provider.name} is connected.`]
    if (provider.id !== "typesafe") {
      const { models } = await api.get<{ models: Model[] }>(`/models?provider=${encodeURIComponent(provider.id)}`)
      if (interactive() && !a.value("key") && models.length > 0) {
        // Choose what its models do, asked right after connecting.
        const config = { ...state.config }
        const pick = async (message: string, list: Model[]) =>
          answered(await autocomplete({ message, maxItems: 10, options: [{ value: "", label: "Leave as it is" }, ...list.map((m) => ({ value: m.id, label: m.name, hint: m.id }))] }))
        const seeing = models.filter((m) => m.vision)
        const actor = seeing.length ? await pick("Model that looks at the screen (the actor)", seeing) : ""
        const writing = models.filter((m) => m.chat)
        const planner = writing.length ? await pick("Model that writes the plan (the planner)", writing) : ""
        if (actor) config.actor = actor
        if (planner) config.planner = planner
        if (actor || planner) lines.push(roles({ providers: (await api.get<AuthState>("/auth")).providers, config: await api.put("/config", config) }))
      } else {
        // A model that takes pictures can be the actor; one that cannot only plans.
        const seeing = models.find((m) => m.vision)?.id
        const role = seeing || !(own || models.length) ? "actor" : "planner"
        const example = seeing ?? (own ? `${provider.id}/${own}` : models[0]?.id) ?? `${provider.id}/MODEL`
        lines.push(`Choose what it does: manina model ${role} ${example}   (manina model list ${provider.id} lists its models)`)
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
    const { removed, unset } = await api.delete<Removed>(`/auth/${encodeURIComponent(provider.id)}`)
    if (!removed && provider.connected) throw new Error(`${provider.name} comes ${describe(provider.detail)}: unset it there`)
    const said = removed ? (provider.method === "browser" ? `Signed out of ${provider.name}.` : `Removed the saved key for ${provider.name}.`) : `${provider.name} was not connected.`
    const back = unset?.length ? `\nIt was the ${unset.join(" and the ")}: ${unset.length > 1 ? "they are" : "it is"} back to the default (manina model).` : ""
    out.print({ provider: provider.id, removed, ...(unset ? { unset } : {}) }, said + back)
    return
  }

  throw new UsageError(USAGE)
}
