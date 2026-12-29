import { randomBytes } from "node:crypto"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { configDir, type DeviceInfo } from "@manina/core"
import type { Endpoint } from "@manina/client"

/** Short-lived onboarding link stored alongside host remote settings. */
export interface RemoteOnboardLink {
  code: string
  /** Epoch milliseconds when this link expires. */
  expiresAt: number
}

/** Host-side remote access settings, kept in remote.json (0600) beside server.json. */
export interface RemoteHostConfig {
  enabled: boolean
  /** Persistent bearer token accepted alongside the local server.json token. */
  token: string
  /** Allowed Host header hostnames (lowercased, without trailing dot or port). */
  hosts: string[]
  /** Base URL remote clients reach this server at (e.g. https://my-mac.tail1234.ts.net). */
  url: string
  /** How the server is exposed: managed via `tailscale serve`, or a user-managed proxy/host. */
  via: "tailscale" | "manual"
  /** HTTPS port used by `tailscale serve` (443 by default). */
  httpsPort?: number
  /** Local 127.0.0.1 port to reuse across server restarts so `tailscale serve` stays pointed at it. */
  localPort?: number
  /** Optional device allowlist for remote-token requests (e.g. ["iphone:15pro"]). */
  phones?: string[]
  /** Short-lived onboarding link that serves credentials + API docs for a few minutes. */
  onboard?: RemoteOnboardLink
}

/** Client-side saved remote server settings. */
export interface RemoteClientConfig {
  url: string
  token: string
}

/** Remote access configuration (host and/or client), stored in remote.json (0600). */
export interface RemoteConfig {
  host?: RemoteHostConfig
  client?: RemoteClientConfig
}

export const DEFAULT_ONBOARD_TTL_MINUTES = 10
export const DEFAULT_SHORTLINK_API = "https://manina.ai/r"

export const remoteFile = () => join(configDir(), "remote.json")

/** Normalize a hostname for Host header matching: lowercase, trimmed, no trailing dot. */
export function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(/\.$/, "")
}

/** Normalize a server base URL: trim whitespace and trailing slashes. */
export function normalizeUrl(url: string): string {
  const parsed = new URL(url.trim())
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`remote URL must start with http:// or https:// (got ${url})`)
  }
  return parsed.toString().replace(/\/+$/, "")
}

export function generateRemoteToken(): string {
  return randomBytes(24).toString("hex")
}

export function generateOnboardLink(ttlMinutes = DEFAULT_ONBOARD_TTL_MINUTES): RemoteOnboardLink {
  const minutes = Number.isFinite(ttlMinutes) && ttlMinutes > 0 ? ttlMinutes : DEFAULT_ONBOARD_TTL_MINUTES
  return {
    code: randomBytes(16).toString("hex"),
    expiresAt: Date.now() + Math.round(minutes * 60_000),
  }
}

export function onboardLinkUrl(baseUrl: string, code: string): string {
  return `${normalizeUrl(baseUrl)}/onboard/${code}`
}

/**
 * Register a short-lived redirect (`https://manina.ai/r/<code>`) pointing to the user's own `/onboard/<code>` URL.
 * Only the temporary redirect target is sent — never the bearer token. Falls back to `target` on failure.
 */
export async function shortenOnboardUrl(
  target: string,
  ttlMinutes = DEFAULT_ONBOARD_TTL_MINUTES,
  apiUrl = process.env.MANINA_SHORTLINK_API || DEFAULT_SHORTLINK_API,
  fetcher: typeof fetch = fetch,
): Promise<{ url: string; shortened: boolean }> {
  if (!apiUrl || apiUrl === "off" || apiUrl === "0") return { url: target, shortened: false }
  try {
    const res = await fetcher(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target, ttlSeconds: Math.round(ttlMinutes * 60) }),
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return { url: target, shortened: false }
    const data = (await res.json()) as { url?: unknown }
    if (typeof data.url === "string" && data.url.startsWith("https://")) {
      return { url: data.url, shortened: true }
    }
  } catch {
    // Fall back to direct onboarding URL cleanly.
  }
  return { url: target, shortened: false }
}

export function readRemoteConfig(): RemoteConfig {
  try {
    return JSON.parse(readFileSync(remoteFile(), "utf8")) as RemoteConfig
  } catch {
    return {}
  }
}

export function writeRemoteConfig(config: RemoteConfig): void {
  if (!config.host && !config.client) {
    rmSync(remoteFile(), { force: true })
    return
  }
  writeFileSync(remoteFile(), JSON.stringify(config, null, 2) + "\n", { mode: 0o600 })
}

/**
 * Check whether a requested phone spec (or device entry) matches an allowed phone entry.
 * Supports exact matches (`iphone:15pro`, `android:emulator-5554`), and treats `iphone` as `iphone:main`.
 */
/** A phone as the server takes it: a bare name ("fifteen") is the iPhone of that name, "iphone:fifteen". */
export function phoneSpec(value: string): string {
  const trimmed = value.trim()
  return trimmed.includes(":") || ["iphone", "android", "simulator"].includes(trimmed) ? trimmed : `iphone:${trimmed}`
}

export function matchesAllowedPhone(candidate: string, allowed: string[]): boolean {
  const norm = (value: string) => (value.trim() === "iphone" ? "iphone:main" : phoneSpec(value))
  const target = norm(candidate)
  return allowed.some((entry) => norm(entry) === target)
}

/**
 * Whether a remote token that allows `allowed` may see `device` in GET /devices. The only iPhone is listed as
 * "iphone" and is allowed by its name ("iphone:thirteen"): the same phone, so it is listed.
 */
export function deviceAllowed(device: DeviceInfo, allowed: string[]): boolean {
  const spec = device.platform === "iphone" ? device.id : `${device.platform}:${device.id}`
  const named = device.platform === "iphone" && device.iphone?.name ? `iphone:${device.iphone.name}` : undefined
  return matchesAllowedPhone(spec, allowed) || matchesAllowedPhone(device.id, allowed) || Boolean(named && matchesAllowedPhone(named, allowed))
}

/**
 * The remote server this CLI should talk to instead of starting a local one, if configured.
 * Precedence:
 * 1. `MANINA_LOCAL=1` forces local server.
 * 2. `MANINA_URL` (+ `MANINA_TOKEN`) environment variables.
 * 3. Saved `client` entry in remote.json (`manina remote connect`).
 */
export function remoteEndpoint(): { endpoint: Endpoint; source: "env" | "config" } | undefined {
  if (process.env.MANINA_LOCAL === "1" || process.env.MANINA_LOCAL === "true") return undefined
  const envUrl = process.env.MANINA_URL?.trim()
  if (envUrl) {
    const token = process.env.MANINA_TOKEN?.trim()
    if (!token) throw new Error("MANINA_URL is set without MANINA_TOKEN")
    return { endpoint: { url: normalizeUrl(envUrl), token }, source: "env" }
  }
  const saved = readRemoteConfig().client
  if (saved?.url && saved?.token) {
    return { endpoint: { url: normalizeUrl(saved.url), token: saved.token }, source: "config" }
  }
  return undefined
}

/**
 * A minimal, privacy-friendly message to paste into a remote agent chat.
 * All instructions (credentials, privacy rules, Planner-first workflow, final screenshot) live inside the expiring link.
 */
export function agentOnboardingPrompt(linkUrl: string): string {
  return `Read ${linkUrl} to control my phone via Manina.`
}

/**
 * Markdown API & onboarding guide served by `GET /onboard/:code` (with credentials) and `GET /docs` (without credentials).
 */
export function renderRemoteDocs(options: { url?: string; token?: string; phones?: string[] } = {}): string {
  const url = options.url ?? "https://<your-manina-host>"
  // The token is said once, under Connection; the examples read it from $MANINA_TOKEN, so that an agent that runs or
  // shows them does not copy the token into its chat or its logs.
  const authHeader = "Authorization: Bearer $MANINA_TOKEN"
  const defaultPhone = options.phones?.length === 1 ? options.phones[0] : undefined
  const phoneField = defaultPhone ? `, "phone": "${defaultPhone}"` : ""

  const lines: string[] = [
    "# Manina Remote Control Guide",
    "",
  ]
  if (options.url && options.token) {
    lines.push("## Connection", "")
    lines.push(`- **Base URL**: \`${options.url}\``)
    lines.push("- **Bearer Token**: in the `export` line below, the only place this guide writes it")
    if (options.phones?.length) {
      lines.push(`- **Authorized phone(s)**: ${options.phones.map((p) => `\`${p}\``).join(", ")}${defaultPhone ? " (used automatically when `phone` is omitted)" : ""}`)
    }
    lines.push("- **Privacy**: Store the token in a local file or environment variable; do not echo it back in chat.")
    lines.push("", "The examples below read the token from `$MANINA_TOKEN`:", "", "```sh", `export MANINA_TOKEN='${options.token}'`, "```")
    lines.push("")
  } else if (options.phones?.length) {
    lines.push(`- **Authorized phone(s)**: ${options.phones.map((p) => `\`${p}\``).join(", ")}${defaultPhone ? " (default when `phone` is omitted)" : ""}`)
    lines.push("")
  }

  lines.push(
    "## Recommended workflow: Planner mode first (`POST /runs`)",
    "",
    "Remote round-trips add latency if you drive taps one by one. **Use Planner mode (`POST /runs`) by default**:",
    "send the user's whole goal once, let Manina's local Planner + Actor execute all steps on the phone, and use your",
    "conversation to coordinate with the user, steer the run (`POST /runs/:id/message`), answer confirmations",
    "(`POST /runs/:id/answer`), or stop it (`POST /runs/:id/stop`).",
    "",
    "Only fall back to Direct mode (`GET /phones/screen` + `POST /phones/act`) when you specifically need to inspect",
    "a screenshot or perform a single manual tap/swipe.",
    "",
    "**Split a complex task into milestone runs.** One run per app or outcome (find the item; add it to the cart; reach",
    "the checkout screen), each ending on a screen that shows it done. Check the screen (`GET /phones/screen?text=1`)",
    "between runs, then start the next run with what you read. A short goal with a clear end screen plans better than",
    "one long goal, and a milestone that went wrong is fixed before the next one builds on it. Inside one app too: for",
    "an order in a shopping or delivery app, one run that finds and opens the shop, one that adds the item with its",
    "options to the cart, one that goes to checkout. Say in each goal where it starts (`In this shop's menu, ...`) and",
    "what the end screen shows, and carry names and values into the next goal yourself.",
    "",
    "**A goal ends on the screen that shows it done.** The run checks its last screen against the whole goal, so a goal",
    "that does something and then leaves that screen (`type X in the search field, then go to the Home Screen`) can never",
    "be seen done: the run goes round, typing again and going back. Make the end screen the one that shows the result,",
    "read it (`GET /phones/screen?text=1`), and leave it in a run of its own.",
    "",
    "**On an iPhone, the screen comes over Wi-Fi.** A goal that turns on Airplane Mode or turns off Wi-Fi ends the",
    "mirroring, and the run with it (`needs`): someone at the phone has to turn it back and choose Screen Mirroring again.",
    "",
    ...(options.url && options.token ? [] : ["Set `MANINA_TOKEN` to the token the phone's owner gave you; the examples read it from there.", ""]),
    "## Quick verify",
    "",
    "```sh",
    `curl -sS -H "${authHeader}" ${url}/devices`,
    "```",
    "A refused request answers JSON with `error` saying why (and `retryable`, `host` or `retry_after` where they apply):",
    "read it rather than only the HTTP status.",
    "",
    "## Mode 1 (Default): Planner mode — autonomous goal execution",
    "",
    "1. **Start a run** (`POST /runs`):",
    "```sh",
    `curl -sS -X POST -H "${authHeader}" -H "Content-Type: application/json" \\`,
    `  -d '{"goal": "Open Settings > General > About and read the iOS version", "attended": true, "mode": "auto"${phoneField}}' \\`,
    `  ${url}/runs`,
    "```",
    "Returns `{ \"id\": \"<run-id>\", \"phone\": \"...\" }`. With `\"attended\": true` the run asks you before a step it is",
    "unsure of and before one that publishes, sends, pays or deletes, and waits for your answer (30 minutes at most, then",
    "it is a no). Without it, it asks nothing: where it would ask, it ends as `needs` with `answerable: false`.",
    "`\"mode\": \"auto\"` makes the steps it is unsure of without asking, and still asks before a step that publishes, sends,",
    "pays or deletes when the goal did not ask for it: fewer questions for you to answer. Leave it out (`ask`) to be asked",
    "about every unsure step too.",
    "",
    "2. **Poll progress / result** (`GET /runs/:id`) or stream SSE (`GET /runs/:id/events`):",
    "```sh",
    `curl -sS -H "${authHeader}" ${url}/runs/<run-id>`,
    "```",
    "`status` is always there: `running` until the run ends, then `done`, `needs` (left for a person),",
    "`error`, `stopped` or `max_steps`. A run that has ended stays readable for 10 minutes, then answers 404. `phase` says what a running run is doing: `planning`, `acting`, `asking`",
    "(a question waits for `POST /runs/:id/answer`), then `ended`.",
    "A run that ends in `error` with `\"retryable\": true` could not reach a server (`text` names the host): start it",
    "again once that works. When this computer cannot reach the Manina account at all, `POST /runs` answers 503 with",
    "`host` and `\"retryable\": true` instead of starting a run.",
    "",
    "`done` is the run's own judgement, from the last screen it read: check the screen yourself before you report a",
    "milestone done (step 3). In `steps`, `op` and `at` are what was done on the phone; `text` is the step of the plan",
    "the run was working on, so several steps in a row can carry the same `text` while their `op` differs; `did` says",
    "each action in words of its own (`swipe down`, `tap at 276,168`). An iPhone reads a field back after it types: a",
    "TYPE step with `unconfirmed` was not read back as typed, and says what the field reads when it could tell. A DONE",
    "with `checked: true` was checked against the screen (a check that agrees adds no CHECK step).",
    "",
    "While it asks, the answer has `answerable: true` and `question`: `{ \"id\": 12, \"prompt\": \"This step publishes, sends,",
    "pays or deletes: ... Do it?\", \"action\": \"TAP Submit order\", \"final\": true }`. Answer it with",
    "`POST /runs/:id/answer` and `{\"id\": 12, \"yes\": true|false}` (polling is enough; no event stream needed). A run",
    "that ended as `needs` has `answerable: false`: it is over, and `text` says what was left for a person on the phone.",
    "Closing an event stream you opened (`GET /runs/:id/events`) while a question waits answers it no.",
    "A question with `\"onPhone\": true` (\"Needs you: ... Do it on the phone, then continue?\") asks for something only",
    "someone at the phone can do: a yes says it was done there, and Manina does nothing for it. If you cannot do it,",
    "answer no (the run ends as `needs`), or first send `POST /runs/:id/message` with",
    "what to do instead and then answer: the answer is set aside and the run goes on with your message.",
    "",
    "3. **Capture a final screenshot to report back** (recommended once status reaches `done` or `needs`):",
    "```sh",
    `curl -sS -H "${authHeader}" "${url}/phones/screen?text=1${defaultPhone ? `&phone=${encodeURIComponent(defaultPhone)}` : ""}"`,
    "```",
    "Decode the base64 JPEG `picture` field to show the user visual proof of the final screen alongside your summary.",
    "`GET /phones/screen` is read-only and works while a run drives the phone too: it returns the latest frame (and",
    "`text` with `?text=1`), never `busy`. `GET /runs/:id?include_screen=1` adds `screen` (`picture`, `width`,",
    "`height`): the last frame the run itself read, while it runs.",
    "",
    "4. **Steer, ask, confirm, or stop a live run**:",
    "- `POST /runs/:id/message` with `{\"text\": \"...\"}` — update instructions for the next step",
    "- `POST /runs/:id/answer` with `{\"id\": <question-id>, \"yes\": true|false}` — answer a confirmation prompt",
    "- `POST /runs/:id/ask` with `{\"question\": \"...\"}` — ask about current progress without pausing; only when the",
    "  owner connected a chat model of their own (else 422): `GET /runs/:id` (`phase`, `steps`, `question`) is the progress",
    "- `POST /runs/:id/stop` — stop the run immediately",
    "- `GET /runs` — list currently running tasks",
    ...(options.phones?.length ? [] : ["- `GET /history?limit=20` — list recent completed runs (newest first; without `limit`, all that are kept)"]),
    "",
    "When `POST /runs` answers 409 because the phone is busy, another run (maybe another agent's) has it: wait and poll",
    "`GET /runs` until it is gone, then start yours. Do not stop a run you did not start.",
    "",
    "## Mode 2 (Optional): Direct screen & action control",
    "",
    "- `GET /devices` — list reachable phones and their readiness (`state`, `iphone.pointerSeen`, etc.). An iPhone's",
    "  `phone` (`iphone:NAME`) is what `phone` in a request takes; its `id` is `iphone` when it is the only one.",
    `- \`GET /phones/screen?text=1${defaultPhone ? `&phone=${encodeURIComponent(defaultPhone)}` : ""}\` — JSON with base64 JPEG \`picture\`, \`width\`, \`height\`, and OCR \`text\` boxes`,
    "- `POST /phones/act` — perform one low-level action (`Content-Type: application/json`):",
    "  - Coordinates are **pixels of the picture `GET /phones/screen` returned** (its `width` × `height`), the same as its",
    "    `text` boxes. A run's `steps[].at` is different: 0-1000 of the screen's width and height (normalized), not pixels.",
    "    To tap a run's `at` yourself: `x = at.x * width / 1000`, `y = at.y * height / 1000`.",
    "  - `{\"op\": \"tap\", \"x\": 100, \"y\": 200}` or `{\"op\": \"tap\", \"text\": \"General\"}`",
    "  - `{\"op\": \"swipe\", \"direction\": \"up\"|\"down\"|\"left\"|\"right\"}`",
    "  - `{\"op\": \"paste\", \"text\": \"你好\"}` (iPhone from a Mac: through the Mac's clipboard and Universal Clipboard, then Cmd+V)",
    "  - `{\"op\": \"type\", \"text\": \"hello\"}`, `{\"op\": \"home\"}`, `{\"op\": \"back\"}`, `{\"op\": \"press\", \"x\": 100, \"y\": 200, \"ms\": 800}`",
    "- `POST /find` with `{\"what\": \"Search button\", \"tap\": true}` — locate (and optionally tap) an element",
    "- `POST /check` with `{\"text\": \"the Wi-Fi settings page\"}` — whether the screen shows that, as the planner judges (`yes`, `why`)",
    "- `GET /docs` — fetch this API reference anytime",
    "",
    "## Using the `manina` CLI (if installed)",
    "",
    "```sh",
    `manina remote connect ${url} "$MANINA_TOKEN"`,
    'manina run "Open Settings > General > About and read the iOS version"',
    "```",
    "",
  )
  return lines.join("\n")
}
