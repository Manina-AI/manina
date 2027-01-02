import { adaptivePrediction, predictionMode } from "./adaptive.ts"
import { deliveryFailure } from "../feedback.ts"
import { confirmedId, receiptId, OUT_OF_CREDIT, type Intent } from "@manina/contracts"
import { actModel, formatPlan, fromBeta, planLines, readAct, type ActResult, type Point } from "../act.ts"
import { coded, type FailureCode } from "../stats.ts"
import { compareVersions, VERSION } from "../version.ts"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { gzipSync } from "node:zlib"
import { configDir, writePrivate } from "../paths.ts"
import { keep } from "../calls.ts"
import { logLine } from "../log.ts"
import { Session, SignedOutError } from "./session.ts"
import { appName, clip, clipLines, fitImage, goalOf, PLAN_LIMITS, runIdOf } from "./plan-limits.ts"
import { CAPABILITIES, clientCapabilities, keepModelSocket, ModelSocket, modelSocket, SocketLost } from "./socket.ts"
import { baseOf, directPath, endpointName, hostName, keepOnEdge, keepOnPassthrough, lastNetSaid, netSent, noteNet, otherRegion, ping, region, routeOf, type Region } from "./route.ts"

type Kind = "signin" | "topup" | "limit" | "spend" | "soon" | "input" | "unavailable"

/** What each kind of refusal is, for the usage stats. */
const CODES: Record<Kind, FailureCode> = { signin: "signed_out", topup: "out_of_credit", limit: "plan_limit", spend: "out_of_credit", soon: "account_not_open", input: "model_refused", unavailable: "account_unavailable" }

/** A refused call, with what the person can do about it. */
export class ApiError extends Error {
  /**
   * `timedOut`: no answer came in time. `answer`: present when `status` is the direct answer to the request made (not
   * one after a redirect), with its Retry-After header as it came. `waited`: which call it was and how long it was
   * waited for, said with a timeout.
   */
  constructor(readonly kind: Kind, readonly status = 0, readonly timedOut = false, readonly answer?: { retryAfter: string | null }, waited?: string, readonly code?: string) {
    super(
      {
        signin: "signed out: run `manina login`",
        topup: OUT_OF_CREDIT,
        limit: "the planner is out for today (2,000 plans a day); write the steps with --steps",
        spend: "this API key has reached the spend limit set for it: raise the limit or use another key on your Manina account page",
        soon: "Run a task isn't open on this account yet",
        input: "the request was refused as malformed",
        unavailable: timedOut
          ? `Manina did not answer in time${waited ? ` (${waited})` : ""}: its answer was slow or lost, not a problem of the task, and it can be tried again`
          : `Manina is unavailable right now${status ? ` (${status})` : ""}`,
      }[kind],
    )
    coded(this, timedOut ? "timeout" : CODES[kind], "manina.api", status ? { status } : {})
  }
}

export { CAPABILITIES }

/** A planner's NEEDS answer that came as the 422 planner_needs: why the run cannot go on. */
export class PlannerNeeds extends Error {
  constructor(readonly why: string) {
    super(why)
  }
}

/** The reason in a 422 planner_needs answer ({"error": {"code": "planner_needs", "message": why}}), if it is one. */
export function plannerNeeds(text: string): string | undefined {
  try {
    const error = JSON.parse(text)?.error
    return error?.code === "planner_needs" && typeof error.message === "string" && error.message.trim() ? error.message.trim() : undefined
  } catch {
    return undefined
  }
}

/** The 409 code of a key that reached its own spend limit: no planner allowance, and act-predict falls back to /act. */
const SPEND_LIMIT = "api_key_spend_limit_exceeded"

const KINDS: Record<number, Kind> = { 401: "signin", 402: "topup", 429: "limit", 404: "soon", 400: "input", 413: "input", 409: "limit" }

/** No answer came in time, or the connection was lost on the way (reset, refused, cut): no answer of the API's. */
function lost(error: unknown): boolean {
  return error instanceof ApiError ? error.timedOut : !(error instanceof PlannerNeeds || error instanceof SignedOutError)
}

/** The code of an error answer ({"error": {"code": ...}}), if it has one. */
function errorCode(text: string): string | undefined {
  try {
    const code = JSON.parse(text)?.error?.code
    return typeof code === "string" ? code : undefined
  } catch {
    return undefined
  }
}

/**
 * The newest Manina CLI, as the API last said it (X-Manina-CLI-Latest on HTTP, `cliLatest` on the socket): undefined
 * until an answer says it. One newer than the release last noted in update-check.json is noted there, where the line
 * and the hint about a newer release read it (apps/cli update.ts), as when GitHub names it.
 */
let latestSaid: string | undefined
export function cliLatest(): string | undefined {
  return latestSaid
}
function heard(latest: unknown): void {
  if (typeof latest !== "string" || !/^\d+\.\d+\.\d+$/.test(latest.trim()) || latest.trim() === latestSaid) return
  latestSaid = latest.trim()
  try {
    const file = join(configDir(), "update-check.json")
    let noted: Record<string, unknown> = {}
    try {
      noted = JSON.parse(readFileSync(file, "utf8")) ?? {}
    } catch {}
    const before = typeof noted.latest === "string" ? noted.latest : VERSION
    if ((compareVersions(latestSaid, before) ?? 0) > 0) writePrivate(file, JSON.stringify({ ...noted, latest: latestSaid }))
  } catch {}
}

/**
 * Per-API-origin negotiated transport & route support:
 * - `actPredict`: whether `/api/playground/act-predict` is available on this origin (false after 404/405/501 so the
 *   session never probes 404 twice).
 * - `bodyTouchMode`: whether `/api/playground/act-predict` accepts `"touch_mode": "single"` in its JSON body.
 * - `gzip`: whether responses advertised `X-Manina-Accept-Encoding: gzip`, enabling `Content-Encoding: gzip` uploads.
 * - `gzipRefused`: set when an intermediary rejected a gzipped request with 400/415 while plaintext succeeded.
 */
interface ApiFeatures {
  actPredict?: boolean
  freeOnly?: { account: string | symbol; until: number }
  bodyTouchMode?: boolean
  gzip?: boolean
  gzipRefused?: boolean
}
const featuresByOrigin = new Map<string, ApiFeatures>()
function apiFeatures(origin: string): ApiFeatures {
  let found = featuresByOrigin.get(origin)
  if (!found) {
    if (featuresByOrigin.size >= 64) featuresByOrigin.delete(featuresByOrigin.keys().next().value!)
    featuresByOrigin.set(origin, (found = {}))
  }
  return found
}
function noteAcceptEncoding(features: ApiFeatures, header: string | null): void {
  if (!features.gzipRefused && header && /\bgzip\b/i.test(header)) features.gzip = true
}

/**
 * Whether the API finds several targets in one call (`targets`): unknown until the first such call, false once one
 * was refused (an API before it), and the lookups go one by one again for as long as this process runs.
 */
let manyLocate: boolean | undefined

/**
 * One planner question: plan, replan, type or open; or check, before a run ends as done: "DONE" when the screen
 * shows the goal done, else the plan for what is left.
 */
export interface Ask {
  kind: "plan" | "replan" | "type" | "open" | "check"
  /**
   * What led to a check: the executor says done (the default), it goes back and forth between two screens, it
   * did the plan's last step and goes back to an earlier one, it keeps doing the same steps of the plan, (next) every
   * step of the plan was done in order and the run asks what comes after them, or (opened) the app was just
   * opened and may hold something from before that the plan, written on the Home Screen, did not see.
   */
  why?: "done" | "bouncing" | "again" | "round" | "next" | "opened" | "reopen" | "blind" | "leaving"
  plan?: string
  history?: string
  step?: string
  /** What the phone does its own way (`Device.ways`): said after a check that may write the plan for what is left. */
  ways?: string
  /** The app the run last opened, which is likely in front. */
  app?: string
}

/** A goal that asks for something to be found out is answered with the DONE: the run ends with it. */
const TELL =
  ' When the goal asks to find out, read or tell something (a number, a name, a price, a title, whether something is so), it is done only once the screen shows that, and the answer goes after DONE, as the screen shows it, in the language of the goal: {"plan": ["DONE: 4.0, 975 ratings"]}.'
/**
 * A page of the name the goal says is not always the page it means: a search's results list other pages of that
 * name too (on our test phone, Settings' search for Bluetooth gave Privacy & Security > Bluetooth first, a list of
 * apps, and a run ended there as done).
 */
const SAME_NAME =
  ' A page with the name the goal says is the one it means only when it shows what that page is for: another page of the same name elsewhere in the app (one a search result opens, under Privacy, Accessibility or another section) is not it, and the plan for what is left goes back and opens the page the goal means from where it lives.'
/** A check, as the account's planner reads it: one more line of the run's actions, in their form. */
export const CHECK =
  '{"action": "done"} -> the executor says the goal is done. Check the screen against the goal: if it shows the whole goal done by the actions above, ' +
  'not something left on the phone from before, answer {"plan": ["DONE"]}; otherwise write the plan for what is left.' +
  SAME_NAME +
  TELL
/** The same, when the executor did the plan's last step and goes back to an earlier one. */
export const CHECK_AGAIN =
  '{"action": "check"} -> the executor did the last step of the plan and goes back to an earlier one. Check the screen against the goal: if it shows the whole goal done ' +
  'by the actions above, answer {"plan": ["DONE"]}; otherwise write the plan for what is left, from this screen.' +
  TELL
/** The same, when the executor goes back and forth between two screens. */
export const CHECK_BOUNCING =
  '{"action": "check"} -> the executor keeps going back and forth between two screens. Check the screen against the goal: if it shows the whole goal done ' +
  'by the actions above, answer {"plan": ["DONE"]}; otherwise write the plan for what is left, from this screen.' +
  TELL

/** The same, when the executor keeps doing the same steps of the plan and gets no further in it. */
export const CHECK_ROUND =
  '{"action": "check"} -> the executor keeps repeating the same steps of the plan and gets no further in it. Check the screen against the goal: if it shows the whole goal done ' +
  'by the actions above, answer {"plan": ["DONE"]}; otherwise write the plan for what is left, from this screen, undoing first what the repeated steps left on it.' +
  TELL
/** The same, when the executor swipes again and again without finding what the step names. */
export const CHECK_BLIND =
  '{"action": "check"} -> the executor keeps swiping and does not see what it looks for: it may have swiped past it, or it is not on this page. Check the screen against the goal: if it shows the whole goal done ' +
  'by the actions above, answer {"plan": ["DONE"]}; otherwise write the plan for what is left, from this screen: say which way to swipe to bring it into view (back the other way when the list went past it), or reach it another way (the search field of the page, another page).' +
  TELL
/** The same, when every step of the plan was done, in order: a task longer than one plan goes on from here. */
export const CHECK_NEXT =
  '{"action": "check"} -> every step of the plan above was done, in order, one by one, and the screen shows what they made. Check the screen against the goal: if it shows the whole goal done, ' +
  'answer {"plan": ["DONE"]}; otherwise the plan above was only the first part: write the steps that come after its last step, going on from this screen. Keep what is on the screen: do not clear it, and do not do any step of the plan above again.' +
  SAME_NAME +
  TELL
/** The plan was written before the app was seen: what the app holds from before is kept when the goal goes on from it, and cleared first only when it would spoil the result. `plan` is what is left of it. */
export const CHECK_OPENED =
  '{"action": "check"} -> the app is open now. The plan above is what is left to do in it, and it was written before this screen was seen. Look at what the app already holds from before (a number or an unfinished expression on a calculator, text in a field, a page it was left on) and decide from the goal. ' +
  'If the goal goes on from it or uses it (it says to continue, to add to it, or names the number, text or page that is there), keep it: write the plan above again exactly as it is, or without the steps the screen shows already done. ' +
  'Only if it has nothing to do with the goal and would change the result (a new calculation asked for while another number or an unfinished expression is there; other text in a field the goal fills) write the plan above again with, as its first lines, the steps that clear just that (the clear button of a field; on a calculator the "AC" key, and where the screen shows "C" instead, first "C", which clears only the last entry and turns into "AC", then "AC"). ' +
  'Where the app shows a page it was left on that is not the page the plan above starts from (a page inside it with a back button, another tab, a sheet over it), write the plan above again with, as its first lines, the steps that leave that page: its back or close button, as many times as it takes to reach the page the plan starts from, or the tab the plan starts from. ' +
  'Clear nothing else, and if the app holds nothing from before, write the plan above again exactly as it is.'
/** The executor is about to open another app: what the goal needs from this one is taken into the steps that follow. */
export const CHECK_LEAVING =
  '{"action": "check"} -> the executor is about to leave this app and open another. This screen is the last look at this app. The plan above was written before this screen was seen. ' +
  'If the goal needs something from this app in what comes after (a number, a temperature, a name, a date, a price, a title to write down, send, search for or compare elsewhere) and this screen shows it, write the plan for what is left, from the step that opens the other app on, with that value written out in the step that uses it: the text to type is the value itself as this screen shows it (输入"…" or type "…" with it inside), never a description of it. ' +
  'If the goal needs it and this screen does not show it yet, write the plan for what is left with, as its first lines, the steps that bring it onto this screen. ' +
  'If the goal needs nothing from this app later, write the plan above again exactly as it is. Never answer DONE here.'
/** The app was opened just now and the executor asks to open it again: it shows a page it was left on. */
export const CHECK_REOPEN =
  '{"action": "check"} -> the app the plan opens was opened just now: it is the app on this screen, on the page it was left on, and the executor asks to open it again. It is open; opening it again changes nothing. ' +
  'Check the screen against the goal: if it shows the whole goal done, answer {"plan": ["DONE"]}; otherwise write the plan for what is left, from this screen, with no step that opens the app: where the page shown is not the one the goal needs, its first steps leave this page (its close or back button, the tab of the app the goal starts from).' +
  TELL
const CHECKS = { leaving: CHECK_LEAVING, blind: CHECK_BLIND, reopen: CHECK_REOPEN, done: CHECK, again: CHECK_AGAIN, bouncing: CHECK_BOUNCING, round: CHECK_ROUND, next: CHECK_NEXT, opened: CHECK_OPENED }

export type { Intent, Schedule } from "@manina/contracts"

/** One step of a run record, the shape the account's History shows. */
export interface RunStep {
  op: string
  text: string
  confidence: number | null
  ms: number
  by?: string
}

/** One run's record, synced to the account so its History lists these runs next to browser ones. */
export interface RunRecord {
  id: string
  at: string
  goal: string
  source: string
  planner: string
  plan: string | null
  status: string
  statusText: string
  seconds: number
  steps: RunStep[]
  runner: string
  host?: string
  intentId?: string
}

/** Where one element is on the image sent, and how sure. */
export interface Located {
  point: Point
  on_screen: boolean
  present_prob: number
}

/**
 * How often the server makes the model's connection ready again (`keepModelWarm`), in ms: under the five minutes before
 * its ID token runs out, when `Session.token` renews it, so no call waits for a renewal.
 */
const KEEP_WARM_MS = 4 * 60_000

/**
 * For the server, for as long as it runs: the model's socket kept open (socket.ts) and the ID token renewed before it
 * is due, now and every KEEP_WARM_MS, so the first command after a pause (a voice command, an agent's next call) does
 * not wait for a renewal on its way to the model. On our test iPhone, with the token made due every 90 s to try it,
 * the first `find` after two idle minutes took 0.74-0.87 s in the server when it renewed the token first, and
 * 0.44-0.49 s when the token had been renewed beforehand. A renewal from a new process took 0.9-1.4 s on our test Mac.
 * A socket the network dropped (the Mac asleep, another Wi-Fi) is opened again within KEEP_WARM_MS too. Signed out:
 * nothing, until signed in. Returns what stops it.
 */
export function keepModelWarm(load: () => Session = () => Session.load(), every = KEEP_WARM_MS): () => void {
  keepModelSocket()
  const warm = () => {
    try {
      new Client(load()).warm()
    } catch {}
  }
  warm()
  const timer = setInterval(warm, every)
  timer.unref?.()
  return () => clearInterval(timer)
}

/** When the API last answered this process (`warm`). */
let answeredAt = 0
/** A connection the API answered on this long ago is taken to be still kept, in ms. */
const WARM_MS = 30_000

/**
 * How long one try of a call to Manina's model (act, act/beta, locate) may take, in ms. On a slow network the TLS
 * handshake alone took 6 to 13 s (reproduced on our test PC), and a step's act, given 15 s, ended "Manina did not
 * answer in time". The API's own limits are 30 s for locate and 60 s for act.
 */
export const TRY_MS = 25_000
/** How long one try of a plan may take, sent again after `PLAN_FIRST_TRY_MS`: a plan waits at most 30 s, as before. */
const PLAN_TRY_MS = 20_000
/** How long a plan's first try may go unanswered before the same call is sent alongside it, same Idempotency-Key. */
const PLAN_FIRST_TRY_MS = 10_000
/**
 * How long a saved step's ask may take, in ms. A gateway answers it in 0.4-1 s (2 s through the edge, 25 s when a
 * connection stalled, reproduced on our test PC); past this the saved steps are left and the model decides.
 */
export const FLOW_STEP_MS = 10_000
/**
 * Sent straight to a region, a find or a step's act that is still unanswered after this long is sent to the other
 * region alongside it, same Idempotency-Key: the gateway answers one in about a second, so it is a connection that
 * stalls. The gateways bill a key once across both regions.
 */
const STALL_MS = 4_500
const FAST = new Set(["/api/playground/locate", "/api/playground/act", "/api/playground/act/beta", "/api/playground/act-predict"])
/** A JSON body this long or longer goes to a regional gateway gzipped (a screenshot's base64 is most of it). */
const GZIP_BYTES = 2048
/** The most targets one locate call takes. */
export const LOCATE_TARGETS = 64

export class Client {
  /**
   * `firstTryMs`: how long a find (locate) may go unanswered before the same call is sent once more alongside it. Such
   * an answer comes in about 1.5 s; one lost on the way cost the whole wait before (on our test PC, one `find` in six).
   * The first try is not cut: on a slow network it may be in the middle of its TLS handshake, and answer first. A
   * step's act is not sent early: on the same PC an act often took more than 8 s. `planFirstTryMs`: the same for a
   * plan. `tryMs`: how long each try of an act or a find may take (`TRY_MS`).
   */
  constructor(readonly session: Session, readonly firstTryMs = 8_000, readonly planFirstTryMs = PLAN_FIRST_TRY_MS, readonly tryMs = TRY_MS) {}

  /** The ID token being made ready (`warm`): a call waits for it rather than refreshing it a second time. */
  private warming?: Promise<unknown>

  /**
   * The ID token refreshed when due, and a connection to the API opened, while the caller reads the screen. After a
   * few idle minutes the first `find` waited for each in turn after the picture (on our test Android phone, 4.6 s
   * where the next took 1.2 s; a new connection to the API took 0.9 s of it, a kept one 0.2 s). The connection is
   * opened by a small request of the API's front page, which bills nothing: `fetch.preconnect` refuses port 443. In
   * the server, the model's socket is opened instead (socket.ts).
   */
  warm(): void {
    this.warming = this.session.token().catch(() => undefined)
    // Straight to a region: its connection is opened (or the region picked), no socket to the edge.
    if (routeOf(this.session.env.api) !== "edge") {
      void region(this.session.env.api, false).then((r) => (r ? Date.now() - answeredAt >= WARM_MS && ((answeredAt = Date.now()), ping(r)) : this.warmEdge()))
      return
    }
    this.warmEdge()
  }

  private warmEdge(): void {
    const socket = modelSocket(this.session.env.api)
    if (socket) {
      void this.warming?.then((token) => typeof token === "string" && socket.open(token))
      return
    }
    if (Date.now() - answeredAt < WARM_MS) return
    answeredAt = Date.now()
    const features = apiFeatures(this.session.env.api)
    void fetch(this.session.env.api + "/", { signal: AbortSignal.timeout(10_000), headers: { "User-Agent": "manina-cli/" + VERSION } })
      .then((res) => {
        noteAcceptEncoding(features, res.headers.get("x-manina-accept-encoding"))
        return res.arrayBuffer()
      })
      .catch(() => {})
  }

  /**
   * A call to Manina's model, sent at most twice, both times with one Idempotency-Key: an API that finished the first
   * gives the same answer to the second (X-Idempotency-Replayed), billed once; one still working on it says so (409),
   * and the second waits for that answer. Each try may take `tryMs`. The second is sent when the first got no answer
   * in time or lost its connection (never after an answer, a refusal or a busy model), or, with `earlyMs` below
   * `tryMs`, when the first is still unanswered after `earlyMs`, alongside it. The first answer wins and the other try
   * is let go. All of it waits at most `earlyMs + tryMs` (or twice `tryMs`), and happens before anything is done on the
   * phone: only the question is asked again, never an action. Both tries are in the server's log.
   */
  private async retried(path: string, body: unknown, tryMs: number, signal?: AbortSignal, earlyMs = tryMs): Promise<string> {
    const started = Date.now()
    const key = crypto.randomUUID()
    // The region the first try goes to (none: the edge); a second goes to the other one.
    const first = directPath(path) ? await region(this.session.env.api) : undefined
    if (first && FAST.has(path)) earlyMs = Math.min(earlyMs, STALL_MS)
    let timeouts = 0
    const via = { host: hostName(first ? baseOf(first) : this.session.env.api) }
    const note = (text?: string) => {
      let srvMs: number | undefined
      try {
        const out = text ? JSON.parse(text) : undefined
        const ms = out?.latency_ms ?? out?.latencyMs
        if (typeof ms === "number" && Number.isFinite(ms)) srvMs = ms
      } catch {}
      noteNet({ clientMs: Date.now() - started, srvMs, timeouts, retries: Math.max(0, sent - 1), host: via.host, ep: endpointName(path) })
    }
    let sent = 0
    const over = new AbortController()
    const tries = signal ? AbortSignal.any([signal, over.signal]) : over.signal
    return await new Promise<string>((resolve, reject) => {
      let open = 0
      const early = earlyMs < tryMs ? setTimeout(() => again(`no answer in ${earlyMs / 1000} s`), earlyMs) : undefined
      const send = () => {
        const n = ++sent
        open++
        const where = n === 1 || !first ? first : otherRegion(first)
        const answered = { host: "" }
        this.call("POST", path, body, tryMs, tries, { key, region: where, via: answered }).then(
          (text) => {
            clearTimeout(early)
            over.abort()
            if (n === 2) logLine(`${path}: answered on the second try${where ? ` (${answered.host})` : ""}, ${Date.now() - started} ms after the first`)
            via.host = answered.host || via.host
            note(text)
            resolve(text)
          },
          (error) => {
            open--
            if (error instanceof ApiError && error.timedOut) timeouts++
            if (over.signal.aborted) return
            if (sent === 1 && lost(error) && !signal?.aborted) return again(error instanceof ApiError ? `no answer in ${tryMs / 1000} s` : `${(error as Error)?.message ?? error}`)
            if (open > 0) return
            clearTimeout(early)
            if (sent === 2) logLine(`${path}: the second try failed too: ${(error as Error)?.message ?? error}`)
            const waited = Math.round((Date.now() - started) / 1000)
            note()
            reject(sent === 2 && error instanceof ApiError && error.timedOut ? new ApiError("unavailable", 0, true, undefined, `${path}, waited ${waited} s, sent twice`) : error)
          },
        )
      }
      const again = (why: string) => {
        if (sent > 1) return
        clearTimeout(early)
        logLine(`${path}: ${why}, sent again${first ? ` to ${hostName(baseOf(otherRegion(first)))}` : ""} (${Math.round(tryMs / 100) / 10} s)`)
        send()
      }
      send()
    })
  }

  /**
   * One request; the time it may take includes refreshing the ID token first and reading the whole answer. `region`:
   * sent straight to that regional gateway (route.ts); `via.host` is set to the host that answered.
   */
  private async call(method: string, path: string, body?: unknown, timeoutMs = 30_000, signal?: AbortSignal, to: { key?: string; region?: Region; via?: { host: string } } = {}): Promise<string> {
    const { key } = to
    const timeout = AbortSignal.timeout(timeoutMs)
    const both = signal ? AbortSignal.any([signal, timeout]) : timeout
    try {
      const warming = this.warming
      this.warming = undefined
      await warming
      const token = await this.session.token(both)
      let res = await this.send(method, path, body, token, both, key, to.region, to.via)
      // The same call, sent again while the first is still answered (a plan's second try): the API says when to ask again.
      // A 409's body is read once here and kept: it is read again below for its code (an answer's body reads only once).
      let refused: string | undefined
      while (res.status === 409 && key && !both.aborted) {
        refused = await res.text().catch(() => "")
        const code = errorCode(refused)
        if (code !== "idempotency_in_progress") {
          if (code === "idempotency_conflict") throw new ApiError("unavailable", 409)
          break
        }
        const after = Math.min(Math.max(Number(res.retryAfter) || 1, 0.2), 5)
        // Within this try's time: the wait ends with it.
        await new Promise((done) => {
          const timer = setTimeout(done, after * 1000)
          both.addEventListener("abort", () => (clearTimeout(timer), done(undefined)), { once: true })
        })
        refused = undefined
        res = await this.send(method, path, body, token, both, key, to.region, to.via)
      }
      // A 401 on a token that was fine a moment ago: renewed once and sent again, so a stale token is not a failed call.
      if (res.status === 401 && !both.aborted) {
        const renewed = await this.session.renewed(both)
        if (renewed) {
          await res.text().catch(() => "")
          res = await this.send(method, path, body, renewed, both, key, to.region, to.via)
        }
      }
      if (path === "/api/reports" && res.status !== 201) throw new ApiError("unavailable", res.status)
      if (res.status === 422) {
        const why = plannerNeeds(await res.text().catch(() => ""))
        if (why) throw new PlannerNeeds(why)
      }
      if (res.status >= 300) {
        const errCode = errorCode(refused ?? (await res.text().catch(() => "")))
        const kind = res.status === 409 && errCode === SPEND_LIMIT ? "spend" : (KINDS[res.status] ?? "unavailable")
        throw new ApiError(kind, res.status, false, res.direct ? { retryAfter: res.retryAfter } : undefined, undefined, errCode)
      }
      const text = await res.text()
      answeredAt = Date.now()
      return text
    } catch (error) {
      if (timeout.aborted && !signal?.aborted) throw new ApiError("unavailable", 0, true, undefined, `${path}, waited ${Math.round(timeoutMs / 1000)} s`)
      throw error
    }
  }

  /**
   * One request over the model's socket when it is open (socket.ts), else over HTTP, which also opens the socket for
   * the calls after it. A call the socket could not send goes over HTTP; one the socket lost on the way fails as a
   * reset HTTP connection does (ECONNRESET), since the model may have answered (and billed) it already.
   */
  private async send(method: string, path: string, body: unknown, token: string, signal: AbortSignal, key?: string, to?: Region, via?: { host: string }): Promise<{ status: number; text: () => Promise<string>; retryAfter: string | null; direct: boolean }> {
    const caps = clientCapabilities()
    const direct = to && method === "POST" ? directPath(path) : undefined
    if (direct) return this.sendDirect(path, direct, to!, body, token, signal, key, via)
    if (via) via.host = hostName(this.session.env.api)
    const socket = method === "POST" && ModelSocket.carries(path) ? modelSocket(this.session.env.api) : undefined
    if (socket?.ready) {
      try {
        const answer = await socket.call(path, body, token, caps, signal, key)
        heard(answer.cliLatest)
        return { status: answer.status, text: async () => answer.text, retryAfter: answer.retryAfter, direct: true }
      } catch (error) {
        if (!(error instanceof SocketLost) || error.sent) throw error
      }
    }
    socket?.open(token)
    const features = apiFeatures(this.session.env.api)
    const net = method === "POST" && directPath(path) !== undefined ? lastNetSaid() : undefined
    const json = body === undefined ? undefined : JSON.stringify(body)
    const post = (gzip: boolean) =>
      fetch(this.session.env.api + path, {
        ...(path === "/api/reports" ? { redirect: "manual" } : {}),
        method,
        headers: {
          Authorization: "Bearer " + token,
          "User-Agent": "manina-cli/" + VERSION,
          "X-Manina-Capabilities": caps,
          ...(key ? { "Idempotency-Key": key } : {}),
          ...(net ? { "X-Manina-Prev-Step-Net": net } : {}),
          ...(json === undefined ? {} : { "Content-Type": "application/json", ...(gzip ? { "Content-Encoding": "gzip" } : {}) }),
        },
        body: json === undefined ? undefined : gzip ? gzipSync(Buffer.from(json)) : json,
        signal,
      })
    const useGzip = Boolean(json !== undefined && features.gzip && !features.gzipRefused)
    let res = await post(useGzip)
    if (useGzip && (res.status === 400 || res.status === 415)) {
      features.gzip = false
      const plain = await post(false)
      if (plain.status !== res.status) features.gzipRefused = true
      res = plain
    }
    if (net) netSent(net)
    noteAcceptEncoding(features, res.headers.get("x-manina-accept-encoding"))
    heard(res.headers.get("x-manina-cli-latest"))
    return { status: res.status, text: () => res.text(), retryAfter: res.headers.get("retry-after"), direct: !res.redirected }
  }

  /**
   * One request straight to a regional gateway, its body gzipped from GZIP_BYTES on. A 402 on `/v1/locate`, `/v1/act`
   * or `/v1/act/beta` switches that route to the regional gateway's `/api/playground/*` passthrough for ten minutes
   * (where a new account's free credit is paid over the gateway's backbone link); a 402 on `/api/playground/*` (which
   * already asked the ledger) or `/v1/act-predict` (paid-only) is returned at once. Only a route the gateway does not
   * know (404, or 400 invalid_request on `/v1/*`) falls back to the edge.
   */
  private async sendDirect(path: string, direct: string, to: Region, body: unknown, token: string, signal: AbortSignal, key?: string, via?: { host: string }): Promise<{ status: number; text: () => Promise<string>; retryAfter: string | null; direct: boolean }> {
    const json = body === undefined ? undefined : JSON.stringify(body)
    const zipped = json !== undefined && json.length >= GZIP_BYTES
    const net = lastNetSaid()
    const res = await fetch(baseOf(to) + direct, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "User-Agent": "manina-cli/" + VERSION,
        "X-Manina-Capabilities": clientCapabilities(),
        ...(key ? { "Idempotency-Key": key } : {}),
        ...(net ? { "X-Manina-Prev-Step-Net": net } : {}),
        ...(json === undefined ? {} : { "Content-Type": "application/json" }),
        ...(zipped ? { "Content-Encoding": "gzip" } : {}),
      },
      body: zipped ? gzipSync(json) : json,
      signal,
    })
    if (net) netSent(net)
    if (via) via.host = hostName(baseOf(to))
    heard(res.headers.get("x-manina-cli-latest"))
    if (res.status === 402 && direct !== path && path !== "/api/playground/act-predict") {
      await res.arrayBuffer().catch(() => {})
      keepOnPassthrough(path)
      return this.sendDirect(path, path, to, body, token, signal, key, via)
    }
    const refused = res.status === 404 || (direct !== path && res.status === 400 && errorCode(await res.clone().text().catch(() => "")) === "invalid_request")
    if (refused) {
      await res.arrayBuffer().catch(() => {})
      keepOnEdge(path, res.status)
      return this.send("POST", path, body, token, signal, key, undefined, via)
    }
    return { status: res.status, text: () => res.text(), retryAfter: res.headers.get("retry-after"), direct: !res.redirected }
  }

  /** The part of GET /api/account that is shown. */
  async account(signal?: AbortSignal): Promise<Record<string, unknown>> {
    const account = JSON.parse(await this.call("GET", "/api/account", undefined, 30_000, signal))
    this.noteCredit(account.balance)
    return account
  }

  private readonly anonymousAccount = Symbol()

  /** A recent zero balance can save a paid-only probe. Never fetch it just for routing. */
  private noteCredit(balance: unknown): void {
    if (typeof balance !== "number") return
    const features = apiFeatures(this.session.env.api)
    const account = this.session.email ?? this.anonymousAccount
    if (balance === 0) {
      features.freeOnly = { account, until: Date.now() + 60_000 }
    } else if (features.freeOnly?.account === account) {
      delete features.freeOnly
    }
  }

  /**
   * One turn of finding out why the phone does not connect: the account's model names the next check to run here
   * (`turns` holds those run so far, with what they found), or gives the answer for the person.
   */
  async diagnose(problem: string | undefined, turns: { tool: string; result: string }[], signal?: AbortSignal): Promise<{ tool: string } | { answer: string }> {
    try {
      const out = JSON.parse(await this.call("POST", "/api/playground/diagnose", { ...(problem ? { problem } : {}), turns }, 45_000, signal))
      return typeof out.answer === "string" ? { answer: out.answer } : { tool: String(out.tool) }
    } catch (error) {
      // The account's side has no such route yet.
      if (error instanceof ApiError && error.kind === "soon") throw coded(new Error("Manina's model does not answer questions about the connection yet: `manina doctor` lists what it finds"), "account_not_open", "manina.api")
      // It answered, and not in a form that can be read: not an outage.
      if (error instanceof ApiError && error.status === 502) throw coded(new Error("the model gave no usable answer: ask again"), "model_refused", "manina.api")
      throw error
    }
  }

  /**
   * Ask the planner: numbered steps for plan/replan/check, the text to type, or the app to open. The account's
   * planner has no question of its own for a check: it is a replan, with the check as the last of the actions.
   */
  async plan(goal: string, image: string, runId: string, ask: Ask, signal?: AbortSignal, served?: (ms: number) => void): Promise<string> {
    const check = ask.kind === "check"
    // Every field within what the planner takes (plan-limits.ts): a request beyond one is refused whole.
    const runIdSent = runIdOf(runId)
    const body: Record<string, unknown> = { image: await fitImage(image), goal: goalOf(goal), kind: check ? "replan" : ask.kind, ...(runIdSent ? { run_id: runIdSent } : {}) }
    const why = ask.why ?? "done"
    // The phone's own ways go after every check that may write steps in the app in front: not where the run only
    // goes back and forth, nor where it leaves the app.
    const ways = why === "bouncing" || why === "leaving" ? "" : clip(ask.ways ?? "", PLAN_LIMITS.ways)
    // A replan can include three earlier plans. Keep whole recent lines and the final check
    // within the planner's 8,000 UTF-16 unit limit, including the instructions added above.
    const told = (text: string | undefined) => {
      if (!text || text.length <= PLAN_LIMITS.history) return text || null
      const newline = text.indexOf("\n", text.length - PLAN_LIMITS.history - 1)
      return newline < 0 ? null : text.slice(newline + 1)
    }
    const historyWith = (extra: string) => (check ? told([ask.history, CHECKS[why] + extra].filter(Boolean).join("\n")) : told(ask.history))
    if (ask.kind !== "plan") Object.assign(body, { plan: clipLines(ask.plan ?? "", PLAN_LIMITS.plan), history: historyWith("") })
    if (ask.kind === "type" || ask.kind === "open") body.step = ask.step ? clip(ask.step, PLAN_LIMITS.step) : null
    // The phone's ways and the app in front go as their own fields.
    const app = appName(ask.app)
    const fields = { ...(ways ? { ways } : {}), ...(app ? { app } : {}) }
    let out: any
    try {
      try {
        out = JSON.parse(await this.retried("/api/playground/plan", { ...body, ...fields }, PLAN_TRY_MS, signal, this.planFirstTryMs))
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 400)) throw error
        // Refused as malformed. Ask once more with what can be the cause taken out: an API from before the ways
        // and the app (they go in the history, as before), a frame still too large for it (sent smaller), a run id.
        const smaller = await fitImage(body.image as string, Math.floor(PLAN_LIMITS.image / 3))
        const retry: Record<string, unknown> = { ...body, image: smaller }
        delete retry.run_id
        if (Object.keys(fields).length && ask.kind !== "plan") retry.history = historyWith(ways)
        if (!Object.keys(fields).length && smaller === body.image && !runIdSent) throw error
        logLine(`planner: the request was refused (400); asking again without the ${Object.keys(fields).join("/") || "run id"} and with a smaller picture`)
        out = JSON.parse(await this.retried("/api/playground/plan", retry, PLAN_TRY_MS, signal, this.planFirstTryMs))
      }
    } catch (error) {
      if (error instanceof PlannerNeeds && ask.kind !== "type" && ask.kind !== "open") return `1. NEEDS: ${error.why}`
      throw error
    }
    // `latencyMs`: the time the planner's server says the model took on this answer, so that a slow step can be told
    // apart into the network and the model. Answers without it are read as before.
    if (typeof out?.latencyMs === "number" && Number.isFinite(out.latencyMs) && out.latencyMs >= 0) served?.(Math.round(out.latencyMs))
    if (ask.kind === "type") return out.text ?? ""
    if (ask.kind === "open") return out.app ?? ""
    const lines = (Array.isArray(out.plan) ? out.plan : []).filter((line: unknown) => typeof line === "string")
    const plan = formatPlan(planLines(lines.join("\n")))
    if (!plan) throw new ApiError("unavailable")
    return plan
  }

  /** Whether prediction is enabled and available for this step. */
  predicts(goal?: string, plan = "", done: number[] = []): boolean {
    const features = apiFeatures(this.session.env.api)
    if (actModel() || features.actPredict === false) return false
    const credit = features.freeOnly
    if (credit && credit.until > Date.now() && credit.account === (this.session.email ?? this.anonymousAccount)) return false
    const mode = predictionMode()
    return mode === "1" || (mode === "adaptive" && (goal === undefined || adaptivePrediction(goal, plan, done)))
  }

  /**
   * Ask Manina for the next action on this screen. With MANINA_ACT_PREDICT=1, uses `/api/playground/act-predict` when
   * available, falling back seamlessly to `/api/playground/act` on older servers (404/405/501) and remembering for the
   * session so 404 is never probed twice. What the answer says of itself (its id, the balance after it) is kept for the
   * very answer returned, or the error thrown, for the run that gets it (calls.ts).
   */
  async act(goal: string, image: string, plan: string, history: string, runId: string, signal?: AbortSignal, wantPlan = false, done: number[] = [], single = false): Promise<ActResult> {
    const model = actModel()
    const features = apiFeatures(this.session.env.api)
    // The beta model with no plan (MANINA_ACT_MODEL=beta-goal) plans for itself: whatever plan a check wrote since is not sent.
    const body: Record<string, unknown> = { image, goal, plan: (model !== "beta-goal" && plan) || null, history: history || null, run_id: runId, ...(wantPlan ? { want_plan: true } : {}) }
    // The lines done already (done_steps): it chooses among the others. An API from before done_steps (400) is sent
    // the lines after them alone, and its "step N" is counted back on the whole plan.
    const doneSteps = !model && body.plan && done.length ? done : []
    let skipped = 0
    const callLegacy = async () => {
      const path = model ? "/api/playground/act/beta" : "/api/playground/act"
      try {
        return await this.retried(path, doneSteps.length ? { ...body, done_steps: doneSteps } : body, this.tryMs, signal)
      } catch (error) {
        if (!(doneSteps.length && error instanceof ApiError && error.status === 400)) throw error
        const lines = planLines(plan)
        skipped = Math.min(Math.max(...doneSteps), lines.length - 1)
        return await this.retried(path, { ...body, plan: formatPlan(lines.slice(skipped)) }, this.tryMs, signal)
      }
    }
    const usePredict = !wantPlan && !single && this.predicts(goal, plan, doneSteps)
    // Too many asks of the model that acts is not the planner's allowance for the day: steps of one's own are no way round it.
    let text = ""
    let usedPredict = false
    try {
      if (usePredict) {
        const predictPath = "/api/playground/act-predict"
        const withTouch = features.bodyTouchMode !== false
        const firstBody: Record<string, unknown> = {
          ...body,
          ...(withTouch ? { touch_mode: "single" } : {}),
          ...(doneSteps.length ? { done_steps: doneSteps } : {}),
        }
        try {
          text = await this.retried(predictPath, firstBody, this.tryMs, signal)
          usedPredict = true
        } catch (error) {
          const unsupportedRoute =
            error instanceof ApiError &&
            ([404, 405, 501].includes(error.status) ||
              (error.status === 400 && error.code === "unknown_type") ||
              ((error.status === 402 || error.status === 403) && error.code === "paid_account_required") ||
              (error.status === 409 && error.code === SPEND_LIMIT))
          if (unsupportedRoute) {
            features.actPredict = false
            text = await callLegacy()
          } else if (error instanceof ApiError && error.status === 400 && (withTouch || doneSteps.length)) {
            const lines = doneSteps.length ? planLines(plan) : []
            const nextSkipped = doneSteps.length ? Math.min(Math.max(...doneSteps), Math.max(0, lines.length - 1)) : 0
            const strippedBody: Record<string, unknown> = nextSkipped
              ? { ...body, plan: formatPlan(lines.slice(nextSkipped)) }
              : { ...body }
            text = await this.retried(predictPath, strippedBody, this.tryMs, signal)
            if (withTouch && !doneSteps.length) features.bodyTouchMode = false
            skipped = nextSkipped
            usedPredict = true
          } else {
            throw error
          }
        }
      } else {
        text = await callLegacy()
      }
      if (usedPredict) {
        let probe: unknown
        try {
          probe = JSON.parse(text)
        } catch {}
        const unimplementedStub =
          probe !== null &&
          typeof probe === "object" &&
          !Array.isArray(probe) &&
          !("now" in probe) &&
          !("op" in probe) &&
          !("id" in probe)
        if (unimplementedStub) {
          features.actPredict = false
          skipped = 0
          text = await callLegacy()
        } else {
          features.actPredict = true
        }
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) error.message = "Manina's model is being asked too often right now (429): wait a minute, then give the task again; it goes on from the screen as it is"
      throw error
    }
    // Parsed once, here; readAct judges it as before. What is not JSON, or is a JSON string, is no answer: readAct
    // is given nothing to read, and says so as it did.
    let out: unknown
    try {
      out = JSON.parse(text)
    } catch {}
    const said = () => (out ?? {}) as { id?: unknown; balanceMicroUsd?: unknown; freeCreditMicroUsd?: unknown }
    let answer: ActResult
    try {
      // With no plan, the beta's step_text is the goal itself, no step of a plan: read as one (on our test 13 Pro), "Clock and show the
      // Timer tab" was taken for the app to open.
      const beta = model && out && typeof out === "object" ? { ...fromBeta(out), ...(model === "beta-goal" ? { step_text: null } : {}) } : out
      answer = readAct(out === undefined || typeof out === "string" ? {} : (beta as object))
      // Sent no plan, an actor can name the goal itself as the step it does (on our test 13 Pro, "Open Settings and go
      // to General" taken for the app to open, reopened step after step): the goal is no step of a plan.
      if (!body.plan && answer.stepText && answer.stepText.trim() === goal.trim()) answer = { ...answer, stepText: null }
      const counted = skipped ? /^step (\d+)$/i.exec(answer.step) : null
      if (counted) answer = { ...answer, step: `step ${Math.min(Number(counted[1]) + skipped, planLines(plan).length)}` }
    } catch (error) {
      keep(error, said)
      throw error
    }
    this.noteCredit(answer.balanceMicroUsd)
    keep(answer, said)
    return answer
  }

  async flow(method: "compile" | "step", body: object, signal?: AbortSignal): Promise<unknown> {
    if (this.session.env.api !== "https://api.manina.ai") throw new Error("Flows need the live Manina service.")
    const path = "/api/playground/flow/" + method
    // A step goes to a regional gateway like an act (not the edge); one try, never sent twice: a miss goes to the model.
    const to = method === "step" && directPath(path) ? await region(this.session.env.api) : undefined
    return JSON.parse(await this.call("POST", path, body, method === "compile" ? 45_000 : Math.min(this.tryMs, FLOW_STEP_MS), signal, { region: to }))
  }

  async anchor(image: string, text: string, signal?: AbortSignal): Promise<Located> {
    return JSON.parse(await this.call("POST", "/api/playground/locate", { image, text, zoom: "auto" }, this.tryMs, signal))
  }

  /** Find one element on a screen (billed as one call). */
  async locate(image: string, text: string, runId = "", signal?: AbortSignal): Promise<Located> {
    const body = { image, text, ...(runId ? { run_id: runId } : {}) }
    // A connection kept from minutes before and closed by the other end meanwhile (ECONNRESET on our test Mac after a
    // pause) is a lost connection: the find is sent again on a new one (retried).
    return JSON.parse(await this.retried("/api/playground/locate", body, this.tryMs, signal, this.firstTryMs))
  }

  /**
   * Find several elements on one screen in one call (`targets`, billed as that many finds), in the order given.
   * Undefined from an API that does not take `targets` yet: then they are found one by one.
   */
  async locateMany(image: string, targets: string[], runId = "", signal?: AbortSignal): Promise<Located[] | undefined> {
    if (manyLocate === false || targets.length === 0 || targets.length > LOCATE_TARGETS) return undefined
    const body = { image, targets, ...(runId ? { run_id: runId } : {}) }
    let out: any
    try {
      out = JSON.parse(await this.retried("/api/playground/locate", body, this.tryMs, signal, this.firstTryMs))
    } catch (error) {
      if (error instanceof ApiError && error.status === 400) {
        manyLocate = false
        return undefined
      }
      throw error
    }
    const results = Array.isArray(out?.results) ? out.results : undefined
    if (!results || results.length !== targets.length) {
      manyLocate = false
      return undefined
    }
    manyLocate = true
    return results as Located[]
  }

  async intents(signal?: AbortSignal): Promise<Intent[]> {
    return JSON.parse(await this.call("GET", "/api/intents", undefined, 30_000, signal)).intents ?? []
  }

  /**
   * Create (no id) or replace an intent. A save with no answer in time, or lost on the way, is sent once more with
   * the same id: the account replaces by id, so a first try it finished after all does not leave a second intent.
   */
  async saveIntent(intent: Intent, signal?: AbortSignal, timeoutMs = 15_000): Promise<Intent> {
    const id = intent.id || crypto.randomUUID().replaceAll("-", "")
    const { title, goal, steps, schedule, enabled } = intent
    const body = { title, goal, steps, platform: platformKind(intent.platform), schedule, enabled }
    const put = () => this.call("PUT", "/api/intents/" + encodeURIComponent(id), body, timeoutMs, signal)
    const lost = (error: unknown) => !signal?.aborted && (error instanceof ApiError ? error.timedOut : !(error instanceof PlannerNeeds))
    return JSON.parse(await put().catch((error) => (lost(error) ? put() : Promise.reject(error)))).intent
  }

  async deleteIntent(id: string, signal?: AbortSignal): Promise<void> {
    await this.call("DELETE", "/api/intents/" + encodeURIComponent(id), undefined, 30_000, signal)
  }

  /** Send a report about a run to the developers (POST /api/reports); its id. */
  async report(report: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    const expected = report.report_id
    if (!receiptId.safeParse(expected).success) throw deliveryFailure("report")
    let status = 0
    try {
      const text = await this.call("POST", "/api/reports", { ...report, report_id: expected }, 60_000, signal)
      status = 201
      const id = confirmedId(JSON.parse(text), expected)
      if (id) return id
    } catch (error) {
      if (error instanceof ApiError) status = error.status
    }
    throw deliveryFailure("report", status)
  }

  /** Create or replace a run record. */
  async saveRun(run: RunRecord, signal?: AbortSignal): Promise<void> {
    await this.call("PUT", "/api/runs/" + encodeURIComponent(run.id), run, 30_000, signal)
  }
}

/**
 * The account keeps only a phone's kind (android, iphone or any), not which phone: `iphone:work`, `iphone:any` and a
 * bare name ("work", the iPhone of that name) are iphone, `android:SERIAL` is android, anything else any.
 */
export function platformKind(phone = "any"): "android" | "iphone" | "any" {
  const [kind = "", id] = phone.toLowerCase().split(":")
  if (kind === "android" || kind === "iphone") return kind
  return id === undefined && kind && !["any", "auto", "simulator"].includes(kind) ? "iphone" : "any"
}

export { Session, SignedOutError }
