import { VERSION } from "../version.ts"
import { logLine } from "../log.ts"

/**
 * Where the model's calls go. Live, they go straight to the nearer of Manina's two regional gateways
 * (sg.llm.manina.ai, us.llm.manina.ai), not through api.manina.ai's edge: from our test PC on a home line in China,
 * a call through the edge took 1.5-12.9 s, one to the Singapore gateway 0.27-0.31 s. The region is the one whose
 * /v1/status answered first, and it is kept while calls keep coming; after IDLE_MS without one, both are asked again.
 * Neither answering: the edge, as before. `MANINA_API_ROUTE=edge` keeps every call on the edge; `sg` or `us` fixes
 * the region. Any other API (MANINA_API, --env sandbox) is called as it is.
 */

export type Region = "sg" | "us"
const REGIONS: Region[] = ["sg", "us"]

/** The live edge: the only API that has regional gateways. */
const LIVE = "https://api.manina.ai"
let bases: Record<Region, string> = { sg: "https://sg.llm.manina.ai", us: "https://us.llm.manina.ai" }
/** For tests: the gateways' addresses, and the API taken as live. */
let live = LIVE
export function useRegions(next: Record<Region, string>, api = LIVE): void {
  bases = next
  live = api
  forget()
}

/** How long one /v1/status may take. */
const PROBE_MS = 2_500
/** A region is kept this long after the last call or pick; then both are asked again. */
export const IDLE_MS = 10 * 60_000
/** Neither region answered: the edge for this long, then both are asked again. */
const EDGE_MS = 60_000

/** The region picked (null: neither answered), and when it was last used or picked. */
let picked: Region | null | undefined
let pickedAt = 0
let usedAt = 0
/** The regions that answered the last pick. */
let alive = new Set<Region>()
let picking: Promise<Region | undefined> | undefined
/**
 * Routes a gateway refused for good (404, 400 invalid_request), which go straight to the edge, and `/v1/*` routes
 * that answered 402, which use the regional gateway's `/api/playground/*` passthrough for IDLE_MS so a new account's
 * free credit is paid over the gateway's link without falling back to the edge (and comes back to `/v1/*` after top-up).
 */
const edgeOnly = new Set<string>()
const passthroughUntil = new Map<string, number>()

function forget(): void {
  picked = undefined
  pickedAt = usedAt = 0
  alive = new Set()
  picking = undefined
  edgeOnly.clear()
  passthroughUntil.clear()
  lastNet = undefined
}

/** The edge (`api` itself), the regions picked from, or one region fixed. */
export function routeOf(api: string): "edge" | "pick" | Region {
  const asked = (process.env.MANINA_API_ROUTE ?? "").trim().toLowerCase()
  if (api !== live || asked === "edge") return "edge"
  return asked === "sg" || asked === "us" ? asked : "pick"
}

/** The gateway's path for an API path, when the gateways take it. */
const PATHS: Record<string, string> = {
  "/api/playground/locate": "/v1/locate",
  "/api/playground/act": "/v1/act",
  "/api/playground/act/beta": "/v1/act/beta",
  "/api/playground/act-predict": "/v1/act-predict",
  "/api/playground/plan": "/api/playground/plan",
  // A saved step asks once per step: through the edge that took 1.5-12.9 s from our test PC (a gateway: 0.4-0.7 s).
  "/api/playground/flow/step": "/api/playground/flow/step",
  "/api/playground/diagnose": "/api/playground/diagnose",
}
export function directPath(path: string): string | undefined {
  if (edgeOnly.has(path)) return undefined
  const mapped = PATHS[path]
  if (!mapped) return undefined
  return (passthroughUntil.get(path) ?? 0) > Date.now() ? path : mapped
}
/** A gateway refused this route with `status` (404 or 400): it goes to the edge from now on. */
export function keepOnEdge(path: string, status: number): void {
  if (!edgeOnly.has(path)) logLine(`${path}: the regional gateway answered ${status}, sent through ${live} from now on`)
  edgeOnly.add(path)
}
/** A gateway's `/v1/*` route answered 402: send `path` through the gateway's own `/api/playground/*` passthrough for IDLE_MS. */
export function keepOnPassthrough(path: string): void {
  const now = Date.now()
  if ((passthroughUntil.get(path) ?? 0) <= now) logLine(`${path}: the regional gateway answered 402 on ${PATHS[path]}, sent through its ${path} passthrough for ${IDLE_MS / 60_000} min`)
  passthroughUntil.set(path, now + IDLE_MS)
}

export function baseOf(region: Region): string {
  return bases[region]
}

/** The region a second try goes to: the other one when it answered the pick, else the same. */
export function otherRegion(region: Region): Region {
  const other = REGIONS.find((r) => r !== region)!
  return alive.size === 0 || alive.has(other) ? other : region
}

/**
 * The region for a call made now (`use`), or for keeping the connection warm (not a use: a server warming every
 * few minutes would never be idle). Undefined: the edge.
 */
export async function region(api: string, use = true): Promise<Region | undefined> {
  const route = routeOf(api)
  if (route === "edge") return undefined
  if (route !== "pick") return route
  const now = Date.now()
  const fresh = picked === null ? now - pickedAt < EDGE_MS : picked !== undefined && now - Math.max(usedAt, pickedAt) < IDLE_MS
  if (!fresh) picking ??= pick().finally(() => (picking = undefined))
  const chosen = fresh ? (picked ?? undefined) : await picking
  if (use) usedAt = Date.now()
  return chosen
}

/** Both regions' /v1/status at once; the first to answer ok wins. Its connection is kept for the calls. */
async function pick(): Promise<Region | undefined> {
  const started = Date.now()
  const answered = new Set<Region>()
  const ask = async (r: Region): Promise<Region> => {
    const res = await fetch(bases[r] + "/v1/status", { signal: AbortSignal.timeout(PROBE_MS), headers: { "User-Agent": "manina-cli/" + VERSION } })
    const out = (await res.json().catch(() => null)) as { ok?: unknown } | null
    if (!res.ok || out?.ok !== true) throw new Error(`${r}: ${res.status}`)
    answered.add(r)
    return r
  }
  const asks = REGIONS.map(ask)
  const winner = await Promise.any(asks).catch(() => undefined)
  // The loser is waited for too (within PROBE_MS), so a second try knows whether it can go there.
  await Promise.allSettled(asks)
  alive = answered
  picked = winner ?? null
  pickedAt = Date.now()
  logLine(winner ? `model calls go to ${bases[winner]} (answered in ${pickedAt - started} ms)` : `neither regional gateway answered in ${PROBE_MS / 1000} s: model calls go through ${live}`)
  return winner
}

/** A small request of the picked region, so the connection is open when a call comes. Bills nothing. */
export function ping(r: Region): void {
  void fetch(bases[r] + "/v1/status", { signal: AbortSignal.timeout(10_000), headers: { "User-Agent": "manina-cli/" + VERSION } })
    .then((res) => res.arrayBuffer())
    .catch(() => {})
}

/** A host as X-Manina-Prev-Step-Net names it: sg.llm, us.llm, llm or api. */
export function hostName(base: string): string {
  const host = new URL(base).hostname
  return host.endsWith(".manina.ai") ? host.slice(0, -".manina.ai".length) : host
}

/** A route as X-Manina-Prev-Step-Net names it: locate, act, act_beta, act_predict, plan. */
export function endpointName(path: string): string {
  return path.replace(/^\/api\/playground\//, "").replace(/[/-]/g, "_")
}

/**
 * The numbers of the last model call (X-Manina-Prev-Step-Net), a failed one too: sent with the next request and
 * kept until one carried it.
 */
let lastNet: string | undefined
export function noteNet(n: { clientMs: number; srvMs?: number; timeouts: number; retries: number; host: string; ep: string }): void {
  lastNet = `client_ms=${Math.round(n.clientMs)},srv_ms=${n.srvMs === undefined ? -1 : Math.round(n.srvMs)},timeouts=${n.timeouts},retries=${n.retries},host=${n.host},ep=${n.ep}`
}
export function lastNetSaid(): string | undefined {
  return lastNet
}
/** The request carrying `said` was answered: it is sent no more, unless a newer call has noted its own. */
export function netSent(said: string): void {
  if (lastNet === said) lastNet = undefined
}
