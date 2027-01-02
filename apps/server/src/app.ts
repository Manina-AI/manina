import { timingSafeEqual } from "node:crypto"
import { Hono, type Context } from "hono"
import { streamSSE } from "hono/streaming"
import { z } from "zod"
import { liveBody, actBody, answerBody, checkBody, feedbackBody, feedbackJson, FeedbackError, type FeedbackAnswer, messageBody, questionBody, configBody, diagnoseBody, findBody, inputBody, touchBody, recordBody, recordPictureBody, intentBody, settingsBody, keyBody, loginBody, pairHoldBody, phoneBody, pointerBody, providerBody, renameBody, awakeBody, runBody, skydiveAudioBody, skydiveBody, skydiveConfirmBody, skydiveMessageBody, type DeviceList, type SignIn, type UpdateHint } from "@manina/contracts"
import {
  isFinalStep, live,
  account, AGENTS, Client, codexSignIn, grayFromPng, coded, isDonePlan, stat, describeFailure, UnreachableError, InputError, NoEffectError, describeSchedule, envNamed, holdStatsOff, intentStore, listModels, listProviders, listRuns, login, makeShot, makeView, NoProviderError, oneOf, readConfig,
  readView, codeOf, forget, frameThumb, screenMoved, screenChanged, viewChanged, playing, learnLive, guidePoint, guideContext, openAround, logLine, LEARN, type LearnLook, type LiveAim, askReason, askState, judgeUntil, isAndroid, resolveBrain, type Seen, type View, saveKey, Session, signIn, toDevice, toFrame, VERSION, viewSize, WAYS, writeConfig, type DirectDevice, iphoneId, firstIphone, describeOthers, stopCommand, THIS_COMPUTER, writePrivate,
} from "@manina/core"
import { STATS_HEADERS } from "@manina/client"
import { draftFeedback, phonesSummary, sendFeedback } from "./feedback.ts"
import { iphoneOf, NotReadyError, Phones, SeveralError } from "./phones.ts"
import { claimOnboard, deviceAllowed, fingerprintOfHash, hashToken, matchesAllowedPhone, normalizeHost, phoneSpec, readAllows, readRemoteConfig, readSeen, renderRemoteDocs, seenFile, type RemoteClient, type RemoteHostConfig } from "./remote.ts"
import { BusyError, calibrated, EndedError, phoneSpecsOf, REFUSALS, Runs, SERVER_ERRORS, TooLongError, TooManyError, type RunDeps } from "./runs.ts"
import { nextRuns } from "./scheduler.ts"
import { NoSkydiveError, Skydives, type SkydiveDeps } from "./skydive.ts"
import { webFile } from "./web.ts"
import { labelWords, offScreen } from "./found.ts"

/** The names this computer has for itself. The server listens on 127.0.0.1 alone. */
const HERE = new Set(["127.0.0.1", "localhost"])

/** A run id this server has no run for. */
class NoRunError extends Error {}

/**
 * No phone to be had (none plugged in or paired, or not ready) is a refusal the person can see to, whatever the
 * picker threw: a code it gave says more, where it was given.
 */
const noPhone = (error: unknown): never => {
  throw coded(error, "no_phone", "phones.pick")
}

export interface AppOptions extends Partial<RunDeps> {
  /** Every API request carries it as a bearer token. */
  token: string
  /** Whether this server runs scheduled intents. */
  schedules?: boolean
  /**
   * Called when a client asks the server to end; `keep`: the receivers of iPhones that mirror stay for the next one.
   * `by`: which program asked, as the client said it (its pid, version, command and parent), for server.log.
   */
  shutdown?: (keep?: boolean, by?: string) => void
  /** When the server started (ms), and after how many unused minutes it ends itself now (0: it does not). */
  started?: number
  idle?: () => number
  /** The phone to act on by hand, and its --phone value (tests give their own). */
  pickOne?: (spec?: string) => Promise<{ phone: string; device: DirectDevice }>
  /** Where a raw keyboard or pointer command for the iPhone goes (tests give their own). */
  iphoneInput?: (line: string) => Promise<void>
  /** What reads the text on a picture (tests give their own). */
  readText?: (view: View, signal?: AbortSignal, phone?: DirectDevice) => Promise<Seen[]>
  /** What a Skydive session is opened with (tests give their own). */
  skydive?: SkydiveDeps
  /** A newer release than this one, while one is out, for GET /devices (the CLI's check every four hours); none by default. */
  update?: () => UpdateHint | undefined
  /** Called when an intent is saved or deleted (the scheduler reads them again). */
  intentsChanged?: () => void
  /**
   * Optional remote access configuration (extra allowed Host headers, persistent bearer token, optional phone
   * allowlist, and short-lived onboarding link). Read dynamically on each request by default so `manina remote`
   * changes take effect without restarting.
   */
  remote?: () => Pick<RemoteHostConfig, "hosts"> & Partial<Pick<RemoteHostConfig, "token" | "clients" | "url" | "phones" | "onboard">> | undefined
}

/** `list` with the newer release `update` gives, when it gives one: never a failure, never a wait. */
export function withUpdate(list: DeviceList, update?: () => UpdateHint | undefined): DeviceList {
  try {
    const newer = update?.()
    return newer ? { ...list, update: newer } : list
  } catch {
    return list
  }
}

/** How many looks a label gets to stand still before a tap on it, and the time between them. */
export const STILL = { looks: 4, gap: 250 }

/** A sign-in that is under way, or how it ended: which attempt it is, and how to stop it. */
interface Going {
  attempt: number
  state: SignIn
  stop: AbortController
  /** Settled when the sign-in is over, however it ended. */
  ended: Promise<void>
}

/**
 * What the token check leaves on a request: a remote token's, the client it is when it has a token of its own (not
 * the shared one), and the phones it is limited to (set only when it is).
 */
type Env = { Variables: { isRemote?: boolean; client?: RemoteClient; allowedPhones?: string[] } }
type Ctx = Context<Env>

/** A request body that is not JSON: refused (400) before anything is chosen or done for it. */
class BadBody extends Error {}

/** A remote-authenticated request targeting a phone outside the configured allowlist (403). */
class ForbiddenPhoneError extends Error {}
/** What a remote token limited to some phones is refused: it is about every phone, or this computer. */
const OWNER_ONLY = ["/shutdown", "/history", "/feedback", "/iphone/pair", "/iphone/confirm-zoom", "/iphone/pair/hold", "/iphone/forget", "/iphone/forget/prepare", "/iphone/forget/commit", "/iphone/rename"]
/**
 * Also the owner's own: the saved tasks and their schedule (they name any phone, and run on it), and any change to
 * this computer's sign-ins, models and settings (signing the owner out stops their runs on every phone). Reading
 * what is signed in (GET /auth) stays open: a run asks it first.
 */
const ownerOnly = (method: string, path: string) =>
  OWNER_ONLY.includes(path) ||
  /^\/(intents|schedule)(\/|$)/.test(path) ||
  (method !== "GET" && /^\/(auth|providers|config)(\/|$)/.test(path))

/**
 * The JSON body of a request; with `empty`, none at all is `{}`. A body that is not JSON is refused (400): taken
 * for an empty one, a request naming one phone would act on another.
 */
async function jsonBody(c: Context, empty = false): Promise<unknown> {
  const text = await c.req.text()
  if (empty && !text.trim()) return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new BadBody("bad request: the body is not JSON")
  }
}

/**
 * Whether a label's box (in the pictures' pixels) shows the same on both pictures where the pointer (a disc at
 * `pointer`, `radius` across half) does not cover it, and enough of it is left uncovered to tell: two fifths of the
 * box, outside the disc and the blur the video's compression leaves round it. Another label in its place shows there.
 * And the screen as a whole is the same, but for the pointer and the clock: a sheet, an alert's dimming or another
 * page shows on it.
 */
async function sameLabel(before: Uint8Array, after: Uint8Array, box: { left: number; top: number; right: number; bottom: number }, pointer: [number, number], radius: number): Promise<boolean> {
  const gray = async (picture: Uint8Array) => grayFromPng(await new Bun.Image(picture).png().bytes())
  const small = async (picture: Uint8Array) => grayFromPng(await new Bun.Image(picture).resize(90, 195, { fit: "fill" }).png().bytes())
  const [a, b, wholeA, wholeB] = await Promise.all([gray(before), gray(after), small(before), small(after)])
  if (a.width !== b.width || a.height !== b.height) return false
  // On the small copies: the pointer, the clock and the AssistiveTouch button lighting up are about 1% of them.
  let moved = 0
  for (let i = 0; i < wholeA.data.length; i++) if (Math.abs(wholeA.data[i]! - wholeB.data[i]!) > 24) moved++
  if (moved > 0.02 * wholeA.data.length) return false
  const [x0, y0] = [Math.max(0, Math.floor(box.left)), Math.max(0, Math.floor(box.top))]
  const [x1, y1] = [Math.min(a.width, Math.ceil(box.right)), Math.min(a.height, Math.ceil(box.bottom))]
  let [seen, changed] = [0, 0]
  for (let y = y0; y < y1; y++)
    for (let x = x0; x < x1; x++) {
      if (Math.hypot(x - pointer[0], y - pointer[1]) <= radius * 1.5) continue
      seen++
      if (Math.abs(a.data[y * a.width + x]! - b.data[y * a.width + x]!) > 30) changed++
    }
  return seen > 0 && seen >= 0.4 * (x1 - x0) * (y1 - y0) && changed <= 0.03 * seen
}

/**
 * Whether a text read where a label is may be that label misread under the pointer: at most half its letters off,
 * or, with marks the label does not have (digits, "!"), anything short of all of them. While at least half of its
 * letters are read, one not read at all counts half: the pointer hides letters ("Bage" for Battery). A one-letter
 * label never passes for another letter, and a clean other word ("Cancel" for "Confirm", "Close" for "Clear") never
 * for the label.
 */
function misread(text: string, label: string): boolean {
  // Accents the label has none of are the recognition's ("Bäféry" for Battery): compared without them, and a sign
  // of a misreading like a digit or a "!".
  const bare = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "")
  const [t, l] = [bare(text), bare(label)]
  const n = edits(t, l, 2 * t.length >= l.length ? 0.5 : 1)
  if (n >= label.length) return false
  const marks = [...text.normalize("NFC")].some((ch) => (!/[\p{L}\s]/u.test(ch) || bare(ch) !== ch) && !label.includes(ch))
  return n <= Math.floor(label.length / 2) || marks
}

/** How many letters to change, add or drop to make one text the other (Levenshtein); a letter of `b` missing from `a` costs `missing`. */
function edits(a: string, b: string, missing = 1): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j * missing)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + missing, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]!
}

/** The server's HTTP API: what the CLI calls, and what any other client can; and the page for a browser, which is one. */
export function createApp(options: AppOptions) {
  const brain = options.resolveBrain ?? resolveBrain
  const phones = new Phones(brain)
  const pick = options.pickDevice ?? ((spec) => phones.pick(spec))
  const deps: RunDeps = { pickDevice: (spec) => pick(spec).catch(noPhone), anyIphones: options.anyIphones ?? (() => phones.anyIphones()), resolveBrain: brain, pauses: options.pauses }
  const runs = new Runs(deps)
  // A check an iPhone makes by itself while it pairs takes it as any use does.
  phones.holdFor = (device) => runs.hold(device)
  phones.holding = (id) => runs.holding(id)
  /** The sign-in under way for each provider, or how its last one ended. */
  const signIns = new Map<string, Going>()
  /** The start that is under way for each provider: the next one waits for it. */
  const starting = new Map<string, Promise<void>>()
  let attempts = 0
  const app = new Hono<Env>()

  const remoteAccess =
    options.remote ??
    (() => {
      const host = readRemoteConfig().host
      return host?.enabled ? host : undefined
    })

  const tokenMatches = (given: Buffer, wanted: string) => {
    const target = Buffer.from(wanted)
    return given.length === target.length && timingSafeEqual(given, target)
  }

  /** Enforce the remote token's phone allowlist and fill in the sole allowed phone when none is specified. */
  const resolvePhoneFor = (c: Ctx, requested?: string): string | undefined => {
    const allowed = c.get("allowedPhones")
    if (!allowed) return requested
    // "auto" (the interface's choice) is no choice here: among the phones the token allows, none is guessed.
    if (!requested || requested === "auto") {
      if (allowed.length === 1) return phoneSpec(allowed[0]!)
      throw new SeveralError(allowed.map(phoneSpec))
    }
    // "iphone" or "android" alone, as GET /devices lists the first of each: the one of that kind the token allows.
    if (requested === "iphone" || requested === "android") {
      const mine = allowed.map(phoneSpec).filter((spec) => spec === requested || spec.startsWith(requested + ":"))
      if (requested === "iphone" && mine.includes(`iphone:${firstIphone()}`)) return requested
      if (mine.length === 1) return mine[0]!
    }
    if (!matchesAllowedPhone(requested, allowed)) {
      throw new ForbiddenPhoneError(`phone "${requested}" is not allowed for this remote token (allowed: ${allowed.join(", ")})`)
    }
    return phoneSpec(requested)
  }
  /** Whether the caller may reach a session on `phone`: a remote token with a list of phones reaches those only. */
  const maySee = (c: Ctx, phone: string) => {
    const allowed = c.get("allowedPhones")
    return !allowed || matchesAllowedPhone(phone, allowed)
  }
  /** Whether the caller may reach the run `live`, by the phone it holds ("iphone" is the first iPhone, "android-SERIAL" android:SERIAL). */
  const maySeeRun = (c: Ctx, live: { device: string }) => phoneSpecsOf(live.device).some((phone) => maySee(c, phone))
  /** The run a request names in its path, for a caller that may reach its phone (else 403). */
  const liveRun = (c: Ctx) => {
    const live = runs.get(c.req.param("id")!)
    if (!live) throw new NoRunError("no such run")
    if (!maySeeRun(c, live)) throw new ForbiddenPhoneError("this run is on a phone this remote token is not allowed")
    return live
  }

  // Asked for by another name, the request came from a page that had that name pointed at this computer (the
  // browser then takes that page and this server for one site). Nothing is answered to it unless that host is
  // explicitly allowed by `manina remote`.
  app.use(async (c, next) => {
    const hostname = normalizeHost(new URL(c.req.url).hostname)
    const remote = remoteAccess()
    const allowed = HERE.has(hostname) || Boolean(remote?.hosts.some((h) => normalizeHost(h) === hostname))
    if (!allowed) return c.json({ error: "this server answers on 127.0.0.1 only" }, 403, { "Cache-Control": "no-store" })
    await next()
    // A browser is a client now, and keeps what it is sent unless told not to: nothing this server says (a
    // picture of the phone's screen, the history, a refusal) is to stay in a browser's cache.
    c.res.headers.set("Cache-Control", "no-store")
  })
  // The page for a browser (`manina web` opens it). Its files are the same for everyone and say nothing about
  // this computer, so they need no token. The page authenticates its API requests like any other client.
  app.get("/", (c) => c.redirect("/web/"))
  app.get("/web", (c) => c.redirect("/web/"))
  app.get("/web/", async () => (await webFile("index.html"))!)
  app.get("/web/:file", async (c) => (await webFile(c.req.param("file"))) ?? c.json({ error: "no such thing: " + c.req.path }, 404))
  // Short-lived onboarding link: hands a remote agent its connection credentials and API guide without exposing
  // the raw bearer token in chat history. Expires after a few minutes (`manina remote link` mints a fresh one).
  // The link is read once: that read makes a client of its own, read-only until the owner allows it control
  // (`manina remote allow`). A link that was read answers 404 like one that never was.
  app.get("/onboard/:code", (c) => {
    const given = Buffer.from(c.req.param("code"))
    const claimed = remoteAccess() ? claimOnboard(c.req.param("code"), (code) => tokenMatches(given, code)) : "missing"
    if (claimed === "missing") {
      return c.json({ error: "invalid onboarding link (a link works once): ask the owner to run `manina remote link`" }, 404)
    }
    if (claimed === "expired") {
      return c.json({ error: "onboarding link expired: ask the owner to run `manina remote link`" }, 410)
    }
    const baseUrl = claimed.host.url ?? new URL(c.req.url).origin
    console.log(`remote: client ${claimed.client.id} (fingerprint ${fingerprintOfHash(claimed.client.tokenHash)}) took an onboarding link, read-only`)
    return c.text(renderRemoteDocs({ url: baseUrl, token: claimed.token, phones: claimed.host.phones, client: claimed.client }), 200, {
      "Content-Type": "text/markdown; charset=utf-8",
    })
  })

  /** When each client was last seen, written to remote-seen.json at most once a minute (`manina remote list` reads it). */
  const seen = readSeen()
  let seenWritten = 0
  const noteSeen = (id: string) => {
    const now = Date.now()
    seen[id] = now
    if (now - seenWritten < 60_000) return
    seenWritten = now
    try {
      writePrivate(seenFile(), JSON.stringify(seen))
    } catch {}
  }
  let sharedLogged = false

  app.use(async (c, next) => {
    const given = Buffer.from(c.req.header("authorization")?.replace(/^Bearer /, "") ?? "")
    const remote = remoteAccess()
    const isLocal = tokenMatches(given, options.token)
    const isShared = !isLocal && Boolean(remote?.token && tokenMatches(given, remote.token))
    const hash = !isLocal && !isShared && given.length ? Buffer.from(hashToken(given.toString())) : undefined
    const client = hash ? remote?.clients?.find((one) => tokenMatches(hash, one.tokenHash)) : undefined
    if (!isLocal && !isShared && !client) return c.json({ error: "unauthorized" }, 401)
    if (client) {
      c.set("isRemote", true)
      c.set("client", client)
      noteSeen(client.id)
      if (client.scope === "read" && !readAllows(c.req.method, c.req.path)) {
        const error = `this client is read-only (client ${client.id}, fingerprint ${fingerprintOfHash(client.tokenHash)}): it can see the phones, not tap, type or start runs. The owner gives it control with \`manina remote allow ${client.id}\` on the computer the phones are on`
        return c.json({ error, code: "read_only" }, 403)
      }
      if (ownerOnly(c.req.method, c.req.path)) return c.json({ error: "not allowed for a remote client: only the owner, on this computer, can do this", code: "owner_only" }, 403)
      if (remote?.phones?.length) c.set("allowedPhones", remote.phones)
    } else if (isShared) {
      c.set("isRemote", true)
      if (!sharedLogged) console.log("remote: a client used the shared remote token of an older version: `manina remote rotate` gives each client a token of its own")
      sharedLogged = true
      // A token limited to some phones reaches only them: not every phone's history, nor pairing, renaming or
      // forgetting the iPhones, nor stopping the server.
      if (remote?.phones?.length) {
        if (ownerOnly(c.req.method, c.req.path)) return c.json({ error: "not allowed for a remote token limited to some phones" }, 403)
        c.set("allowedPhones", remote.phones)
      }
    }
    // A client whose stats are off by its environment: this server sends none from now on.
    if (c.req.header(STATS_HEADERS.off)) holdStatsOff()
    await next()
    if (isShared) c.res.headers.set("Manina-Warning", "shared remote token: ask the owner for a link of your own (`manina remote rotate`); it stops working then")
  })
  // A refusal is JSON with its reason, for a path that is not there too.
  app.notFound((c) => c.json({ error: "no such thing: " + c.req.path }, 404))
  app.onError((error, c) => {
    if (error instanceof FeedbackError) return c.json({ error: error.message }, error.status === 429 ? 429 : error.status === 404 ? 503 : 502)
    if (error instanceof z.ZodError) return c.json({ error: "bad request: " + error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ") }, 400)
    if (error instanceof BadBody) return c.json({ error: error.message }, 400)
    if (error instanceof ForbiddenPhoneError) return c.json({ error: error.message }, 403)
    // This computer could not reach a service it needs: the host, and that the request can be sent again.
    const net = error instanceof UnreachableError ? error : undefined
    if (net) {
      const { code, stage } = describeFailure(error, { code: "model_unreachable", stage: "server" }, SERVER_ERRORS)
      return c.json({ error: net.message, code, stage, host: net.host, retryable: true }, 503)
    }
    // What failed and where, as words a client can count in its usage stats.
    const { code, stage, adb } = describeFailure(error, { code: "other", stage: "server" }, SERVER_ERRORS)
    // A refusal that is the person's to see to (busy, no model, no phone ready, signed out) is not the server's fault: never 500.
    const status = error instanceof NoRunError || error instanceof NoSkydiveError || error instanceof NoProviderError ? 404 : error instanceof EndedError || REFUSALS.includes(code) ? 409 : error instanceof TooManyError ? 429 : error instanceof InputError || error instanceof NoEffectError || error instanceof TooLongError ? 422 : 500
    // A phone not ready says when asking again is worth it (Bluetooth not connected), as a field and as Retry-After.
    const retryAfter = error instanceof NotReadyError ? error.retryAfter : undefined
    return c.json({ error: error.message, code, stage, ...(adb ? { adb } : {}), ...(retryAfter ? { retry_after: retryAfter } : {}) }, status, retryAfter ? { "Retry-After": String(retryAfter) } : {})
  })

  app.get("/health", (c) => c.json({ version: VERSION, pid: process.pid, schedules: Boolean(options.schedules), tasks: runs.tasks(), iphones: true, started: options.started, idle: options.idle?.() }))
  const sendDocs = (c: Ctx) => {
    const remote = remoteAccess()
    const baseUrl = remote?.url ?? new URL(c.req.url).origin
    return c.text(renderRemoteDocs({ url: baseUrl, phones: c.get("isRemote") ? remote?.phones : undefined, client: c.get("client") }), 200, {
      "Content-Type": "text/markdown; charset=utf-8",
    })
  }
  app.get("/docs", sendDocs)
  app.get("/llms.txt", sendDocs)
  // With {"keep": true} (`manina serve --restart`), the receiver of an iPhone that mirrors is left running for the next
  // server to take over, so the mirroring goes on.
  app.post("/shutdown", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { keep?: unknown; by?: unknown }
    const by = typeof body.by === "string" ? body.by.slice(0, 200) : undefined
    setTimeout(() => options.shutdown?.(Boolean(body.keep), by), 50)
    return c.json({ ok: true })
  })

  // Every provider that can be connected, which ones are, and which models do what.
  app.get("/auth", async (c) => {
    const signedIn = account()
    return c.json({
      providers: [
        { id: "manina", name: "Manina", method: "browser", connected: Boolean(signedIn), detail: signedIn?.email },
        ...(await listProviders()).map(({ signIn, ...p }) => ({ ...p, method: signIn ? "browser" : "key" })),
      ],
      config: readConfig(),
    })
  })
  app.put("/auth/:id", async (c) => {
    await saveKey(c.req.param("id"), keyBody.parse(await jsonBody(c)).key)
    return c.json({ ok: true })
  })
  app.delete("/auth/:id", async (c) => {
    const id = c.req.param("id")
    const removed = await forget(id)
    // An actor or planner that names it would fail every run: they go back to what applies with none named.
    const config = readConfig()
    const unset = removed ? (["actor", "planner"] as const).filter((role) => config[role] === id || config[role]?.startsWith(id + "/")) : []
    if (unset.length) writeConfig({ ...config, ...Object.fromEntries(unset.map((role) => [role, undefined])) })
    return c.json({ removed, ...(unset.length ? { unset } : {}) })
  })
  // A provider of your own: an API root and its models, kept in manina.json.
  app.put("/providers/:id", async (c) => {
    const id = c.req.param("id")
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(id) || id === "manina") return c.json({ error: "a provider id is lower-case letters, digits, dots and dashes" }, 400)
    // Read after the body has come, so that two changes at once both stay.
    const body = providerBody.parse(await jsonBody(c))
    const config = readConfig()
    writeConfig({ ...config, provider: { ...config.provider, [id]: body } })
    return c.json({ ok: true })
  })
  app.get("/models", async (c) => c.json({ models: await listModels(c.req.query("provider") || undefined) }))
  app.put("/config", async (c) => {
    const body = configBody.parse(await jsonBody(c))
    writeConfig({ ...readConfig(), ...body })
    return c.json(readConfig())
  })
  // A sign-in through the browser: the page is opened by the client. Manina's posts the session back to this
  // computer; a provider's sends the browser back to a port here, and pi-ai keeps and renews what it gets.
  app.post("/auth/:id/login", async (c) => {
    const id = c.req.param("id")
    const body = loginBody.parse(await jsonBody(c, true))
    // Refused before the sign-in that waits is touched.
    const env = id === "manina" ? envNamed(body.env) : undefined
    // One start at a time for a provider: two at once would each stop the same one and then both go on.
    const turn = (starting.get(id) ?? Promise.resolve()).then(() => begin(id, body, env))
    starting.set(id, turn.then(() => {}, () => {}))
    return c.json(await turn)
  })
  const begin = async (id: string, body: z.infer<typeof loginBody>, env: ReturnType<typeof envNamed> | undefined): Promise<SignIn> => {
    // The one that waits is stopped, and has let go of what it held (a port on this computer) before this one starts.
    const before = signIns.get(id)
    before?.stop.abort()
    await before?.ended
    const stop = new AbortController()
    const timer = setTimeout(() => stop.abort(), 15 * 60_000)
    timer.unref()
    let ended!: () => void
    const going: Going = { attempt: ++attempts, stop, state: { state: "error", error: "no sign-in was started" }, ended: new Promise((resolve) => (ended = resolve)) }
    signIns.set(id, going)
    return new Promise<SignIn>((resolve, reject) => {
      const show = (step: { url: string; code?: string }) => resolve((going.state = { state: "waiting", attempt: going.attempt, ...step }))
      const done = env ? login(env, (url) => show({ url }), stop.signal).then((session) => ({ email: session.email })) : signIn(id, show, { device: body.device, signal: stop.signal }).then(() => ({}))
      done
        .then(
          (who) => {
            going.state = { state: "done", ...who }
            if (env) stat("signed_in", {})
          },
          (error) => {
            going.state = { state: "error", error: stop.signal.aborted ? "the sign-in was stopped, or took too long" : (error as Error).message }
            reject(error)
          },
        )
        .finally(() => {
          clearTimeout(timer)
          ended()
        })
    })
  }
  /** The sign-in a client asks about: its own attempt, or the latest when it names none. */
  const attempt = (c: Ctx) => {
    const going = signIns.get(c.req.param("id")!)
    const wanted = c.req.query("attempt")
    return going && (wanted === undefined || Number(wanted) === going.attempt) ? going : undefined
  }
  app.get("/auth/:id/login", (c) => {
    const going = attempt(c)
    if (going) return c.json(going.state)
    return c.json({ state: "error", error: signIns.has(c.req.param("id")) ? "another sign-in was started for it" : "no sign-in was started" })
  })
  app.delete("/auth/:id/login", (c) => {
    const going = attempt(c)
    going?.stop.abort()
    return c.json({ ok: true })
  })
  // One turn of asking the account's model why the phone does not connect: the client runs the checks it names.
  app.post("/diagnose", async (c) => {
    const body = diagnoseBody.parse(await jsonBody(c))
    return c.json(await new Client(Session.load()).diagnose(body.problem, body.turns, c.req.raw.signal))
  })
  // Whether the sign-in can be renewed from here, looked at once a minute at most: a run started without it works only
  // until the token in hand runs out, so this is said up front (GET /account, GET /devices, doctor).
  let renewalSeen: { at: number; problem?: string } | undefined
  const renewal = async (): Promise<string | undefined> => {
    if (renewalSeen && Date.now() - renewalSeen.at < 60_000) return renewalSeen.problem
    let problem: string | undefined
    try {
      problem = await Session.load().renewal()
    } catch {} // not signed in: GET /account says so
    renewalSeen = { at: Date.now(), problem }
    return problem
  }

  app.get("/account", async (c) => {
    const session = Session.load()
    const problem = await renewal()
    // With no route to where the sign-in is renewed, the account cannot be read either: that is what to say.
    const account = await new Client(session).account().catch((error: unknown) => {
      throw problem ? new Error(problem, { cause: error }) : error
    })
    const price = (account.locate as { pricePerCallMicroUsd?: unknown } | undefined)?.pricePerCallMicroUsd
    return c.json({
      email: session.email, env: session.env.name, balanceMicroUsd: account.balance ?? null, freeCredit: account.freeCredit ?? null,
      ...(account.freeCreditDeclined ? { freeCreditDeclined: true } : {}),
      ...(typeof price === "number" && Number.isSafeInteger(price) && price >= 0 ? { pricePerCallMicroUsd: price } : {}),
      ...(problem ? { renewal: problem } : {}),
    })
  })

  app.get("/devices", async (c) => {
    const [listed, problem] = await Promise.all([phones.list(), renewal()])
    const list = withUpdate(problem ? { ...listed, problems: [...listed.problems, problem] } : listed, options.update)
    const allowed = c.get("allowedPhones")
    if (allowed) {
      const devices = list.devices.filter((d) => deviceAllowed(d, allowed))
      // An allowed phone that is not here is said, not left out: the remote agent cannot see the computer.
      const missing = allowed.filter((a) => !devices.some((d) => deviceAllowed(d, [a]))).map(phoneSpec)
      const problems = missing.map(
        (p) => `${p} is not connected to this computer now (not paired, or not mirroring): on the computer, \`manina devices\` says which`,
      )
      return c.json({ ...list, defaultPhone: undefined, devices, problems: [...list.problems, ...problems] })
    }
    return c.json(list)
  })

  // The iPhones this Mac holds: their screens come over AirPlay, and this Mac is their Bluetooth keyboard and
  // pointer. Each request is for the one its `phone` names ("iphone:NAME", in the query or the body), else for the
  // only one.
  const iphoneFor = (c: Ctx, phone?: string) => iphoneOf(resolvePhoneFor(c, phone))
  const named = async (c: Ctx) => iphoneFor(c, c.req.method === "GET" ? c.req.query("phone") : phoneBody.parse(await jsonBody(c, true)).phone)
  app.get("/iphone", async (c) => c.json(phones.iphone(await named(c)).status()))
  // A remote token limited to some phones is shown those iPhones only.
  app.get("/iphones", (c) => c.json({ phones: phones.statuses().filter((p) => maySee(c, `iphone:${p.name}`)) }))
  /**
   * Hold the iPhone `name` while its pairing or name is changed: while a run or a command has it, it is refused,
   * saying which, so that what a run holds never starts going to another phone.
   */
  const changing = async (name: string, what: string): Promise<Disposable> => {
    const id = iphoneId(name)
    try {
      return await runs.hold({ id })
    } catch (error) {
      if (error instanceof BusyError) throw new BusyError(error.owner, "server", `iphone:${name} is not ${what}: ${runs.holder(id) ?? error.message}`)
      throw error
    }
  }
  // Another Manina running on this computer (another version or config): what doctor and pairing warn about.
  app.get("/others", async (c) => {
    const others = await phones.othersRunning()
    return c.json({ others, ...(others.length ? { said: describeOthers(others, THIS_COMPUTER), stop: stopCommand(others) } : {}) })
  })
  app.post("/iphone/pair", async (c) => {
    const name = phones.pairTarget(await named(c))
    using _ = await changing(name, "paired again")
    return c.json(await phones.openPairing(name))
  })
  // `manina iphone pair` still waits: the window stays open (up to 30 minutes), with what it found on its computer.
  app.post("/iphone/pair/hold", async (c) => {
    const { phone, ...facts } = pairHoldBody.parse(await jsonBody(c, true))
    phones.holdPairing(phones.pairTarget(iphoneOf(phone)), facts)
    return c.json({ ok: true })
  })
  // A pane of System Settings, opened for the person to turn on or allow what an iPhone needs there.
  app.post("/mac/settings", async (c) => {
    phones.openSettings(settingsBody.parse(await jsonBody(c)).pane)
    return c.json({ ok: true })
  })
  app.post("/iphone/confirm-zoom", async (c) => {
    const name = phones.named(await named(c))
    using _ = await runs.hold({ id: iphoneId(name) })
    await phones.iphone(name).confirmZoom()
    return c.json({ ok: true })
  })
  // The legacy endpoint must never treat a name as proof of a pairing. Older servers return
  // 404 on the two new paths, so a confirmation cannot become a direct forget after reconnect.
  app.post("/iphone/forget", (c) => c.json({ error: "Update the CLI to confirm the iPhone pairing before forgetting it." }, 409))
  let prepared: (ReturnType<Phones["prepareForget"]> & { id: string; expires: number }) | undefined
  app.post("/iphone/forget/prepare", async (c) => {
    const body = phoneBody.strict().parse(await jsonBody(c))
    const name = iphoneOf(body.phone)
    if (body.phone !== undefined && !name) throw new InputError("Specify iphone:NAME.")
    const target = phones.prepareForget(name)
    const id = crypto.randomUUID()
    prepared = { ...target, id, expires: performance.now() + 60_000 }
    return c.json({ name: target.name, id })
  })
  app.post("/iphone/forget/commit", async (c) => {
    const body = z.object({ name: z.string(), id: z.string() }).strict().parse(await jsonBody(c))
    const target = prepared
    if (!target || target.id !== body.id || target.name !== body.name) throw new InputError("Request a new iPhone pairing confirmation.")
    prepared = undefined
    using _ = await changing(target.name, "forgotten")
    if (performance.now() >= target.expires) throw new InputError("Pairing confirmation expired.")
    return c.json(phones.forget(target.name, target.verify))
  })
  // Renamed only while nothing uses it: a run on it keeps the name it started under.
  app.post("/iphone/rename", async (c) => {
    const body = renameBody.parse(await jsonBody(c))
    const from = phones.named(iphoneOf(body.phone))
    using _ = await changing(from, "renamed")
    return c.json(phones.rename(from, body.name))
  })
  app.post("/iphone/awake", async (c) => {
    const { phone, minutes } = awakeBody.parse(await jsonBody(c))
    const iphone = phones.iphone(phones.named(iphoneFor(c, phone)))
    iphone.setAwake(minutes)
    return c.json(iphone.status())
  })
  app.post("/iphone/pointer", async (c) => {
    const { phone, travel } = pointerBody.parse(await jsonBody(c))
    const asked = iphoneFor(c, phone)
    if (travel !== "measure" && travel !== "settle") return c.json(phones.pointer(asked, travel))
    // Measured now: the pointer moves, so the phone is held as for any command (its keyboard is checked by it).
    const name = phones.named(asked)
    using _ = await runs.hold({ id: iphoneId(name) })
    const iphone = phones.iphone(name)
    if (travel === "settle") {
      const settled = await iphone.settleAfterPairing()
      return c.json({ ...iphone.status(), ...settled })
    }
    const measured = await iphone.remeasure()
    return c.json({ ...iphone.status(), measured })
  })
  app.get("/iphone/frame", async (c) => new Response(await phones.iphone(await named(c)).frame(), { headers: { "Content-Type": "image/jpeg" } }))
  // The same picture for a client that only shows it (the page in a browser): it never makes this server hold an iPhone.
  app.get("/iphone/screen", async (c) => {
    const picture = await phones.screen(await named(c))
    return picture ? new Response(picture, { headers: { "Content-Type": "image/jpeg" } }) : c.json({ error: "no iPhone is mirroring" }, 404)
  })
  // Held like any other use of the iPhone, so it waits for a run or a command on it (409). It is not verified:
  // setup and pairing scripts send it to see whether the keyboard reaches the phone at all.
  app.post("/iphone/record", async (c) => {
    const { op, phone, pauseMirroring, usb } = recordBody.parse(await jsonBody(c))
    const name = phones.named(iphoneFor(c, phone))
    using _ = await runs.hold({ id: iphoneId(name) })
    const iphone = phones.iphone(name)
    const warning = op === "status" ? undefined : await iphone.setRecording(op === "start", c.req.raw.signal, pauseMirroring, usb)
    return c.json({ ok: true, recording: await iphone.recordingNow(), ...(warning && { warning }) })
  })
  // Not held: it comes while the stop above holds the phone, and only passes pictures.
  app.post("/iphone/record/picture", async (c) => {
    const { phone, png } = recordPictureBody.parse(await jsonBody(c))
    const iphone = phones.iphone(phones.named(iphoneFor(c, phone)))
    return c.json(await iphone.usbPicture(png ? new Uint8Array(Buffer.from(png, "base64")) : undefined, c.req.raw.signal))
  })
  app.post("/iphone/input", async (c) => {
    const { line, phone } = inputBody.parse(await jsonBody(c))
    const name = phones.named(iphoneFor(c, phone))
    using _ = await runs.hold({ id: iphoneId(name) })
    // A line the keyboard and pointer do not take ("unknown command", a number out of range) is the caller's.
    await (options.iphoneInput ?? ((line) => phones.iphone(name).rawInput(line)))(line).catch((error) => {
      throw error instanceof InputError ? coded(error, "input_invalid", "iphone.input") : error
    })
    return c.json({ ok: true })
  })

  // Live touch for a client that decides itself many times a second (a game): no model, no history, not verified.
  // Held for the request only, like input; fingers left down are lifted by the phone after a few seconds alone.
  app.post("/iphone/touch", async (c) => {
    const { fingers, phone, side } = touchBody.parse(await jsonBody(c))
    const name = phones.named(iphoneFor(c, phone))
    using _ = await runs.hold({ id: iphoneId(name) })
    const started = performance.now()
    const { down, turn } = await phones.iphone(name).liveTouch(fingers, side).catch((error) => {
      throw error instanceof InputError ? coded(error, "input_invalid", "iphone.input") : error
    })
    return c.json({ ok: true, down, turn, ms: Math.round(performance.now() - started) })
  })

  /**
   * One look of a live session: the picture now, and where the model puts each named thing on it (0..1 of it).
   */
  const liveLook = async (iphone: ReturnType<Phones["iphone"]>, brain: Awaited<ReturnType<RunDeps["resolveBrain"]>>, things: Record<string, string>, signal?: AbortSignal) => {
    const shot = await makeShot(await iphone.frame())
    const names = Object.keys(things)
    const texts = names.map(n => things[n]!)
    const locateMany = brain.actor.locateMany?.bind(brain.actor)
    if (!locateMany) throw coded(new InputError("live mode needs Manina's model as the actor (`manina model actor manina`)"), "model_not_connected", "server")
    const found = await locateMany({ shot, texts, signal })
    if (!found || found.length !== names.length) throw new Error("the model did not answer for several things at once")
    const points = Object.fromEntries(names.map((n, i) => {
      const hit = found![i]!
      return [n, { x: hit.point.x / shot.width, y: hit.point.y / shot.height, confidence: hit.present_prob, sure: hit.on_screen }]
    }))
    return { shot, points }
  }

  // Live mode (packages/core/src/live.ts): the model asked where the recipe's targets are again and again, two
  // pointers kept on them in between. Ticks and the end are server-sent events; the phone is held meanwhile.
  app.post("/live", async (c) => {
    const { recipe, phone, seconds, side } = liveBody.parse(await jsonBody(c))
    const name = phones.named(iphoneFor(c, phone))
    const iphone = phones.iphone(name)
    const brain = await deps.resolveBrain()
    const held = await runs.hold({ id: iphoneId(name) })
    // Where the planner says to go (the recipe's `ask`): asked beside the calls, never waited for, again when its
    // last answer is GUIDE_MS old and none is on the way. An answer stands until the next one, GUIDE_TTL_MS at most.
    const GUIDE_MS = 1000
    // The planner is asked only when there is a reason (askReason in live.ts: each question is a planner call), or
    // when its last answer is ASK_EVERY_MS old (the recipe's `askEvery`). An answer stands twice that long at most.
    const ASK_EVERY_MS = (recipe.askEvery ?? 10) * 1000
    const GUIDE_TTL_MS = Math.max(20_000, 2 * ASK_EVERY_MS)
    const why = askState()
    // What the pointers were given to do for the answer before (the session's last tick).
    let lastAims: LiveAim[] | undefined
    // A planner call that has not answered after GUIDE_WAIT_MS is given up and the planner is asked again on the
    // next look: one call that hangs must not be the last one (answers take 3-17 s; this is five times the usual).
    const GUIDE_WAIT_MS = 25_000
    const guide = { calls: 0, asking: false, askedAt: 0, points: {} as Record<string, { x: number; y: number; dx?: number; dy?: number; thing?: string; at: number }>, said: {} as Record<string, string[]>, moved: [] as number[] }
    // How much of the picture changes from one look to the next, since the planner's last answer: under STILL of
    // it on average, the pointers are getting nowhere, and the planner is told so with its next question.
    const STILL = 0.05
    // Between two looks: under LOOK_STILL of the picture changed means nothing on it moved (measured on our test
    // phone, on a scrolling screen: 0 to 0.01 standing, 0.05 and more moving).
    const LOOK_STILL = 0.02
    let lastShot: Awaited<ReturnType<typeof makeShot>> | undefined
    let untilShot: Awaited<ReturnType<typeof makeShot>> | undefined
    const untilState = { settled: false }
    let lookMoved = 1
    // A view that scrolls (a camera that follows): pushed against something, it keeps showing the same place while
    // things on it still flicker, fly and shake, so the picture is not still. The look is set against the one
    // PLACE_MS before: under SAME_PLACE the view has not gone anywhere (measured on our test phone, looks 1.0-1.4 s apart:
    // 0.05-0.40 standing or stuck, 0.39-0.80 walking). Only on a screen whose view has been seen to change place.
    const PLACE_MS = 1200
    const SAME_PLACE = 0.38
    const views: { at: number; thumb: Awaited<ReturnType<typeof makeShot>>["thumb"] }[] = []
    let [scrolls, samePlace] = [false, false]
    // Things the planner may name as where to go: asked for on every look, and not what a lever is pushed from.
    const levers = new Set(recipe.pointers.flatMap(p => ("drag" in p && p.drag.from ? [p.drag.from] : [])))
    const nameable = Object.keys(recipe.targets).filter(name => !levers.has(name))
    // The planner says twice in a row that the screen is not the task's (another app, the Home Screen): the session
    // ends and every pointer lifts, so nothing is pressed on a screen the recipe was not written for.
    // The same when it answers OFF_ANSWERS times in a row with something that is no answer to the recipe's question
    // (steps for another screen: a window came up over the app): the recipe has nothing to say about that screen.
    const OFF_ANSWERS = 3
    // Counted for each question of the recipe on its own: two questions answered on one look are one look.
    const lost: Record<string, number> = {}
    const off: Record<string, number> = {}
    let stop: (() => void) | undefined
    // Why the session was ended from here, said with its end.
    let ended: string | undefined
    // The account refuses the planner (no credit, signed out, a limit): it will refuse the next call too, and the
    // pointers would stay down with nowhere to go. The session ends with that reason, as when a look is refused.
    const REFUSALS = new Set(["out_of_credit", "signed_out", "plan_limit", "account_not_open", "account_unavailable"])
    let refused: unknown
    const askPlanner = (shot: Awaited<ReturnType<typeof makeShot>>, sight: string, signal?: AbortSignal) => {
      lookMoved = lastShot ? screenMoved(lastShot, shot) : 1
      const now = Date.now()
      const earlier = views.findLast(v => now - v.at >= PLACE_MS)
      const place = earlier ? viewChanged(earlier.thumb, shot.thumb) : undefined
      views.push({ at: now, thumb: shot.thumb })
      while (views.length > 1 && now - views[1]!.at >= PLACE_MS) views.shift()
      if (place !== undefined && place >= 0.5) scrolls = true
      samePlace = scrolls && place !== undefined && place < SAME_PLACE
      if (recipe.ask && lastShot) guide.moved.push(lookMoved)
      lastShot = shot
      if (!recipe.ask || !brain.planner?.sees || guide.asking || Date.now() - guide.askedAt < GUIDE_MS) return
      const reason = askReason(why, { still: lookMoved < LOOK_STILL || samePlace, sight, aims: lastAims }, ASK_EVERY_MS, now)
      if (!reason) return
      guide.asking = true
      guide.askedAt = Date.now()
      const moved = guide.moved.length < 3 || guide.moved.reduce((a, b) => a + b, 0) / guide.moved.length >= STILL
      guide.moved = []
      void Promise.all(Object.entries(recipe.ask).map(async ([thing, words]) => {
        guide.calls++
        const asked = Date.now()
        const waited = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(GUIDE_WAIT_MS)])
        const goal = `The screen shows: a live screen${recipe.goal ? ` (the task: ${recipe.goal})` : ""}. Question: ${words}${guideContext(guide.said[thing] ?? [], moved)} Answer DONE: and one of up, down, left, right, up-left, up-right, down-left, down-right, or none${nameable.length ? `, or one of these names when you see that thing and it is where to go: ${nameable.join(", ")}` : ""}; then NOTE: and one short line to yourself for the next look (what you are heading for, where you have already been)`
        const answer = await brain.planner!.plan({ goal, shot, runId: crypto.randomUUID(), ask: { kind: "check", why: "done" }, signal: waited })
        lost[thing] = /^\s*(?:\d+\.\s*)?NEEDS\b/i.test(answer) ? (lost[thing] ?? 0) + 1 : 0
        if (lost[thing]! >= 2) {
          ended = "the planner says the screen is not the task's"
          logLine(`live: ended, ${ended}: ${answer.trim().replace(/\s+/g, " ").slice(0, 120)}`)
          return stop?.()
        }
        off[thing] = lost[thing] || /DONE\s*[:：]/i.test(answer) ? 0 : (off[thing] ?? 0) + 1
        if (off[thing]! >= OFF_ANSWERS) {
          ended = "the planner has no answer to the recipe's question on this screen"
          logLine(`live: ended, ${ended}: ${answer.trim().replace(/\s+/g, " ").slice(0, 120)}`)
          return stop?.()
        }
        guide.said[thing] = [...(guide.said[thing] ?? []), answer].slice(-6)
        why.answeredAt = Date.now()
        const point = guidePoint(answer, shot.frameWidth / shot.frameHeight, nameable)
        if (point) guide.points[thing] = { ...point, at: Date.now() }
        else delete guide.points[thing]
        logLine(`live: the planner on "${thing}" (${Date.now() - asked} ms, asked because ${reason}${moved ? "" : ", picture still"}): ${answer.trim().replace(/\s+/g, " ").slice(0, 200)}`)
      })).catch(error => {
        if (REFUSALS.has(codeOf(error)?.code ?? "")) refused = error
        logLine(`live: the planner did not answer (${error instanceof Error ? error.message.slice(0, 80) : "error"})${refused ? ": the session ends" : "; asked again on the next look"}`)
      }).finally(() => (guide.asking = false))
    }
    return streamSSE(c, async (stream) => {
      const controller = new AbortController()
      stream.onAbort(() => controller.abort())
      stop = () => controller.abort()
      const say = (event: string, data: unknown) => stream.writeSSE({ event, data: JSON.stringify(data) }).catch(() => {})
      try {
        const end = await live(recipe, {
          see: async (recipe, signal) => {
            if (refused) throw refused
            const { shot, points } = await liveLook(iphone, brain, recipe.targets, signal)
            askPlanner(shot, Object.keys(points).filter(n => points[n]!.sure).sort().join(","), signal)
            // A thing the planner named is where the model sees it on this look; not seen, there is no way this look.
            const guided = Object.entries(guide.points).filter(([, p]) => Date.now() - p.at < GUIDE_TTL_MS).flatMap(([n, p]) => {
              if (!p.thing) return [[n, { x: p.x, y: p.y, confidence: 1, ...(p.dx === undefined ? {} : { dx: p.dx, dy: p.dy }) }] as const]
              const found = points[p.thing]
              return found?.sure ? [[n, { x: found.x, y: found.y, confidence: found.confidence }] as const] : []
            })
            const seen = { ...Object.fromEntries(Object.entries(points).map(([n, p]) => [n, p.sure ? p : undefined])), ...Object.fromEntries(guided) }
            // For a lever that keeps clear of where its ground ends: how far the ground reaches around its `from`.
            const aspect = shot.frameWidth / shot.frameHeight
            const open: Record<string, number[]> = {}
            for (const pointer of recipe.pointers) {
              if (!("drag" in pointer) || pointer.drag.clear === undefined || !pointer.drag.from || open[pointer.drag.from]) continue
              const from = seen[pointer.drag.from] ?? (recipe.at?.[pointer.drag.from] ? { x: recipe.at[pointer.drag.from]![0], y: recipe.at[pointer.drag.from]![1] } : undefined)
              if (from) open[pointer.drag.from] = openAround(shot.thumb, from.x, from.y, aspect)
            }
            return {
              points: seen, still: lookMoved < LOOK_STILL || samePlace, ...(Object.keys(open).length ? { open } : {}),
              width: shot.frameWidth, height: shot.frameHeight, ...(recipe.ask ? { planner: guide.calls } : {}),
            }
          },
          touch: async (pointers) => void (await iphone.liveTouch(pointers, side ?? recipe.side)),
          // Beside the calls: the planner that sees the screen says whether it shows the recipe's `until`.
          // Each look for it is a planner call, so a picture that stands still is judged once as it stands and not
          // again: the "no" before it may have been said of a picture still on its way there (a banner coming in).
          done: brain.planner?.sees
            ? async (until, signal) => {
                const shot = await makeShot(await iphone.frame())
                if (!judgeUntil(untilState, untilShot !== undefined && !screenChanged(untilShot, shot))) return false
                untilShot = shot
                return isDonePlan(await brain.planner!.plan({ goal: `The screen shows: ${until}`, shot, runId: crypto.randomUUID(), ask: { kind: "check", why: "done" }, signal }).catch((error) => {
                  // The account refuses the planner: said with the session's end, as for an `ask` question.
                  if (REFUSALS.has(codeOf(error)?.code ?? "")) refused = error
                  // No answer: a picture that stands still is asked about again.
                  untilState.settled = false
                  throw error
                }))
              }
            : undefined,
        }, { seconds, signal: controller.signal, onTick: (tick) => ((lastAims = tick.aims), void say("tick", { type: "tick", ...tick })) })
        await say("end", { type: "end", ...end, ...(ended && end.why === "aborted" ? { why: "lost", error: ended } : {}) })
      } catch (error) {
        await say("end", { type: "end", why: "error", error: error instanceof Error ? error.message : String(error) })
      } finally {
        // Whatever ended it: no look, planner call or pointer of this session goes on after it.
        controller.abort()
        held[Symbol.dispose]()
      }
    })
  })

  // Learning a live recipe (live-learn.ts): a few pictures in a row with nothing done, the model asked on each where
  // the draft's things are. Nothing is touched.
  app.post("/live/learn", async (c) => {
    const { recipe: draft, phone } = liveBody.parse(await jsonBody(c))
    const name = phones.named(iphoneFor(c, phone))
    const iphone = phones.iphone(name)
    const brain = await deps.resolveBrain()
    using _ = await runs.hold({ id: iphoneId(name) })
    const looks: LearnLook[] = []
    let before: Awaited<ReturnType<typeof makeShot>> | undefined
    const started = Date.now()
    for (let n = 0; n < LEARN.frames; n++) {
      if (n) await Bun.sleep(LEARN.apartMs)
      const { shot, points } = await liveLook(iphone, brain, draft.targets, c.req.raw.signal)
      looks.push({ points, moved: before !== undefined && playing(before.thumb, shot.thumb), aspect: shot.frameWidth / shot.frameHeight })
      before = shot
    }
    return c.json({ ...learnLive(draft, looks), calls: looks.length, ms: Date.now() - started })
  })

  // The phone for whoever looks at its screen and decides themselves: a picture, and one thing done at a time.
  // No model is asked anything, nothing is written to the history, and a phone a run is driving is left alone.
  const pickOne = (c: Ctx, spec?: string, fallback?: string) => (options.pickOne ?? ((spec) => phones.one(spec)))(resolvePhoneFor(c, spec) ?? fallback).catch(noPhone)
  /** The size of each phone's frame when it was last seen: places on the picture shown are turned into places on it. */
  const frames = new Map<string, [width: number, height: number]>()
  app.get("/phones/screen", async (c) => {
    const { phone, device } = await pickOne(c, c.req.query("phone"))
    const signal = c.req.raw.signal
    signal.throwIfAborted()
    // Only a look: it moves nothing, so it never waits for a run or a command on the phone, and reads the latest
    // frame under them. An iPhone nothing has is held while it is read, and checked first as any use of it is (its
    // keyboard may be on another device); a phone with nothing to check is not held, so a look never makes a run,
    // a command or a Skydive session that starts meanwhile refused as busy.
    using _ = runs.holding(device.id) || !device.verify ? undefined : await runs.hold(device)
    signal.throwIfAborted()
    device.used?.()
    let view = await makeView(await device.frame(signal))
    // How old the picture is, taken with it: a script compares it with the time since its last action.
    let age = device.pictureAge?.()
    let text: Seen[] | undefined
    // Right after the pointer was measured or an app opened, the text reader can fail on one picture and read the
    // next: three tries, 0.5 s and 1 s apart, each on a new picture. A reader that timed out is not asked again.
    for (let attempt = 1; c.req.query("text"); attempt++) {
      try {
        text = await readText(view, signal, device)
        break
      } catch (error) {
        if (attempt >= 3 || codeOf(error)?.code !== "ocr_failed" || /took more than/.test(String(error))) throw error
        await Bun.sleep(500 * attempt)
        signal.throwIfAborted()
        view = await makeView(await device.frame(signal))
        age = device.pictureAge?.()
      }
    }
    frames.set(device.id, [view.frameWidth, view.frameHeight])
    const stale = age?.quiet ? { stale: true as const, warning: `no new picture and no heartbeat from the phone for ${Math.round(age.ms / 1000)} s: this picture may be from before the last action. Look again in a few seconds; if it stays so, \`manina doctor\`` } : {}
    return c.json({ phone, name: device.name, width: view.width, height: view.height, picture: Buffer.from(view.picture).toString("base64"), text, frameAgeMs: age?.ms, ...stale })
  })
  // How an Android phone is driven: whether it takes input from here, and the stream or screenshots (`manina android`, doctor).
  app.get("/android", async (c) => {
    const { device } = await pickOne(c, c.req.query("phone"), "android")
    if (!isAndroid(device)) throw coded(new InputError("not an Android phone: use --phone android[:SERIAL]"), "no_phone", "server")
    using _ = await runs.hold(device)
    return c.json(await device.report(c.req.raw.signal))
  })
  const readText = options.readText ?? readView
  /**
   * Tap the one piece of text on the screen that is `label`, on a phone the caller holds. The screen may still be
   * moving (a page sliding in, a list loading): the label must be in the same place in two looks in a row, and
   * once more right before the tap. On an iPhone that last look is the picture that shows the pointer on the
   * place, and the label must be there under it. Nothing is tapped when it is missing, there more than once, or
   * moving; on an iPhone, nor when the pointer is not seen on it.
   */
  async function tapText(device: DirectDevice, label: string, signal: AbortSignal): Promise<Seen> {
    const wanted = label.trim().normalize("NFC")
    // Windows' text recognition reads a small l as a capital I now and then ("CeIIuIar"): the two count as one.
    const letters = (text: string) => text.trim().normalize("NFC").replaceAll("I", "l")
    const quoted = JSON.stringify(label)
    let size: [number, number] | undefined
    const read = async (frame: Uint8Array) => {
      const view = await makeView(frame)
      if (size && (size[0] !== view.frameWidth || size[1] !== view.frameHeight)) {
        throw coded(new InputError(`the screen turned while ${quoted} was read, and nothing was tapped: look with \`manina screen FILE --text\` and try again`), "text_moving", "server")
      }
      size = [view.frameWidth, view.frameHeight]
      const all = await readText(view, signal, device)
      return { view, all, hits: all.filter((piece) => letters(piece.text) === letters(wanted)) }
    }
    const look = async () => {
      signal.throwIfAborted()
      const frame = await device.frame(signal)
      return { ...(await read(frame)), frame }
    }
    const several = (hits: Seen[], when = "") => {
      const places = hits.map((hit) => `${hit.x} ${hit.y}`).join(", ")
      return coded(new InputError(`${quoted} is on the screen ${hits.length} times${when} (at ${places}), and nothing was tapped: say which one to Manina's model (\`manina find "the first ${label} from the top" --tap\`); only without the model, \`manina tap X Y\` on the one you mean`), "text_ambiguous", "server")
    }
    const same = (a: Seen[], b: Seen[]) => a.length === 1 && b.length === 1 && a[0]!.x === b[0]!.x && a[0]!.y === b[0]!.y
    const covers = (piece: Seen, x: number, y: number) => piece.left <= x && x <= piece.right && piece.top <= y && y <= piece.bottom
    /** The label is still the one piece of text that reads it, and `on` holds for it: that one is given back. */
    const stillThere = (last: Seen[], on: (piece: Seen) => boolean): Seen => {
      if (last.length > 1) throw several(last, " right before the tap")
      if (last.length === 1 && on(last[0]!)) return last[0]!
      const gone = last.length === 0
      throw coded(
        new InputError(`${quoted} ${gone ? "left the screen" : "moved"} right before the tap, and nothing was tapped: look with \`manina screen FILE --text\` to see what the screen shows now`),
        gone ? "text_not_found" : "text_moving",
        "server",
      )
    }
    type Look = Awaited<ReturnType<typeof look>>
    /**
     * On an iPhone the click lands where the pointer is, a few pixels from the place at most. It is made only on
     * one picture that shows both, of the size the label was read on (`read` refuses another): the label still the
     * one there (the pointer on it may shift what is read by a pixel or two), and the pointer inside its box. A
     * pointer just off the text is refused too: the text is what was asked for, and a miss of a pixel cannot be told
     * from a miss of the control. `final` is the last look before the pointer moved, the one that found the label
     * standing still; it may still be being read while the pointer moves, and nothing is clicked before it agrees.
     */
    const pointAndClick = async (hit: Seen, view: View, final: () => Promise<Look>) => {
      const at = toFrame(hit.x, hit.y, view.frameWidth, view.frameHeight)
      // A pointer that stopped inside the label's box is on it, as the check below takes it: not corrected.
      const [sx, sy] = [view.frameWidth / view.width, view.frameHeight / view.height]
      const inside = { left: hit.left * sx, top: hit.top * sy, right: hit.right * sx, bottom: hit.bottom * sy }
      await device.tapConfirmed!(...at, [view.frameWidth, view.frameHeight], signal, async (frame, pointer) => {
        const [before, last] = await Promise.all([final(), read(frame)])
        // Windows' text recognition misreads a word the pointer sits on ("Bat!Éry", "ué30th" for Bluetooth), or loses
        // it. Read nowhere, the label is still the one there when what is read at its middle, if anything, is a misreading
        // of it (`misread`), and its box, where the pointer leaves it to be seen, is unchanged since the last look read it.
        // The pointer can also cut it in pieces ("B", "tt", "ry" for Battery): read inside its box left to right, one
        // after the other, they are a misreading of it as well.
        const [fx, fy] = [last.view.frameWidth / last.view.width, last.view.frameHeight / last.view.height]
        const box = { left: hit.left * fx, top: hit.top * fy, right: hit.right * fx, bottom: hit.bottom * fy }
        const text = (piece: Seen) => piece.text.normalize("NFC").trim()
        const pieces = last.all.filter((piece) => piece.right > hit.left && piece.left < hit.right && piece.y >= hit.top && piece.y <= hit.bottom)
        const joined = pieces.sort((a, b) => a.left - b.left).map(text).join("")
        const partly = last.all.filter((piece) => covers(piece, hit.x, hit.y)).every((piece) => misread(text(piece), wanted)) || (joined !== "" && misread(joined, wanted))
        const hidden = !last.hits.length && partly && (await sameLabel(before.frame, frame, box, pointer, last.view.frameWidth * 0.0225))
        const label = hidden ? hit : stillThere(last.hits, (piece) => covers(piece, hit.x, hit.y))
        const [x, y] = [(pointer[0] * last.view.width) / last.view.frameWidth, (pointer[1] * last.view.height) / last.view.frameHeight]
        // A quarter of the label's height above or below it is still on it, on the row it lit up (on our test 13 Pro,
        // the pointer stopped 1.5 pixels below "Bluetooth" after three corrections, and nothing was tapped).
        const slack = (label.bottom - label.top) / 4
        if (covers({ ...label, top: label.top - slack, bottom: label.bottom + slack }, x, y)) return
        throw coded(
          new InputError(
            `the pointer stopped at ${x.toFixed(1)} ${y.toFixed(1)}, off ${quoted} (${label.left} to ${label.right} across, ${label.top} to ${label.bottom} down), and nothing was tapped: tap it with \`manina find ${quoted} --tap\` (Manina's model aims at it); only without the model, \`manina tap X Y\` inside it`,
          ),
          "pointer_unseen",
          "server",
        )
      }, inside)
      return hit
    }
    // On an iPhone the pointer is made ready to aim (`homeFrame`) while the first look is read (about 0.2 s).
    const ready = device.homeFrame && device.tapConfirmed ? device.homeFrame : undefined
    let homeFrame: Uint8Array | undefined
    let latest: Look
    if (ready) {
      const frame = await device.frame(signal)
      ;[latest, homeFrame] = await Promise.all([read(frame).then((r) => ({ ...r, frame })), ready(signal)])
    } else latest = await look()
    let { view, hits } = latest
    let still = false
    // On an iPhone the second look is that picture of the pointer made ready, and the pointer is sent on to the label
    // at once, while that picture is read: it is clicked only once that look found the label where the first did
    // (about 0.5 s). Found elsewhere, nothing is clicked, and the looks go on as below.
    if (homeFrame && hits.length === 1) {
      const [first, firstView] = [hits[0]!, view]
      const second = read(homeFrame).then((r) => ({ ...r, frame: homeFrame }))
      second.catch(() => {})
      const moving = new Error("moving")
      const agreed = async () => {
        const look = await second
        if (!same([first], look.hits)) throw moving
        return look
      }
      try {
        return await pointAndClick(first, firstView, agreed)
      } catch (error) {
        // Not clicked: when the label had moved meanwhile, whatever stopped it, it is looked for again.
        if (error !== moving && same([first], (await second.catch(() => Promise.reject(error))).hits)) throw error
      }
      latest = await second
      ;({ view, hits } = latest)
      still = same([first], hits)
    }
    for (let n = 1; n < STILL.looks && hits.length === 1 && !still; n++) {
      await Bun.sleep(STILL.gap)
      const again = await look()
      still = same(hits, again.hits)
      latest = again
      ;({ view, hits } = latest)
    }
    if (hits.length === 0) {
      throw coded(new InputError(`${quoted} is not on the screen as text, and nothing was tapped: it may be an icon without a label (describe it to Manina's model: \`manina find "the gear icon at the top right" --tap\`), or further down (\`manina swipe up\`); only without the model, look with \`manina screen FILE\` and \`manina tap X Y\``), "text_not_found", "server")
    }
    if (hits.length > 1) throw several(hits)
    if (!still) throw coded(new InputError(`${quoted} is still moving on the screen, and nothing was tapped: \`manina wait ${quoted}\`, then tap it again`), "text_moving", "server")
    const [hit] = hits as [Seen]
    // On an iPhone the look that found the label standing still is the last before the pointer moves: the picture
    // with the pointer on the label is read again before the click. A phone that taps at the place (Android) looks
    // once more right before the tap: what was read may have gone since.
    if (device.tapConfirmed) {
      const final = latest
      return pointAndClick(hit, view, async () => final)
    }
    stillThere((await look()).hits, (piece) => same([hit], [piece]))
    signal.throwIfAborted()
    await device.tap(...toFrame(hit.x, hit.y, view.frameWidth, view.frameHeight), signal)
    return hit
  }
  /** For the usage stats: a command that moves an iPhone's pointer with no travel of its own (`uncalibrated`). */
  const aimedUncalibrated = (device: DirectDevice) => {
    // The phone held for a direct command is `IPhone.unaided()`, no IPhone itself: asked, not told by its class.
    const calibration = device.calibration?.()
    if (calibration === "failed" || calibration === "default") stat("uncalibrated", { when: "tap", calibration })
  }
  // Whether the phone can be used now, made ready as any command that uses it makes it (Bluetooth linked again, the
  // picture chosen again): its --phone value, or the error that says what it still lacks (`manina wait --ready`).
  app.post("/phones/ready", async (c) => {
    const body = phoneBody.parse(await jsonBody(c, true))
    const { phone } = await pickOne(c, body.phone)
    return c.json({ phone, ready: true })
  })

  app.post("/phones/act", async (c) => {
    const body = actBody.parse(await jsonBody(c))
    const { phone, device } = await pickOne(c, body.phone)
    using _ = await runs.hold(device)
    if (["tap", "press", "drag", "swipe"].includes(body.op)) aimedUncalibrated(device)
    const size = async () => {
      const { width, height } = await new Bun.Image(await device.frame()).metadata()
      const shown = frames.get(device.id)
      if (body.op !== "swipe" && shown && (shown[0] !== width || shown[1] !== height)) {
        throw new InputError("the screen size changed: run `manina screen` again before tapping")
      }
      return [width, height] as const
    }
    if (body.op === "tap" && body.text !== undefined) {
      const hit = await tapText(device, body.text, c.req.raw.signal)
      return c.json({ ok: true, phone, text: hit.text, x: hit.x, y: hit.y })
    }
    if (body.op === "tap") {
      const at = toFrame(body.x!, body.y!, ...(await size()))
      const aim = device.aim
      const was = aim && { ...aim }
      try {
        await device.tap(...at, c.req.raw.signal)
      } catch (error) {
        if (aim && was && codeOf(error)?.code === "pointer_unseen") {
          const pointer = aim.nowhere !== was.nowhere ? "nowhere" : aim.notFound !== was.notFound ? "not_seen" : "still_off"
          stat("tap_unconfirmed", { pointer, ...calibrated(device) })
        }
        throw error
      }
      if (aim) return c.json({ ok: true, phone, sent: true, pointerConfirmed: true })
    } else if (body.op === "press") await device.press(...toFrame(body.x, body.y, ...(await size())), body.ms ?? 800)
    else if (body.op === "drag") {
      if (!device.drag) throw coded(new InputError("drag is available on iPhone only"), "unsupported", "server")
      const frame = await size()
      const from = toFrame(body.x, body.y, ...frame)
      const to = toFrame(body.toX, body.toY, ...frame)
      if (body.scroll === true && device.stroke) await device.stroke([from, to], body.hold ?? 0, 0, undefined, false, true)
      else await device.drag(...from, ...to, body.hold ?? 300, undefined, undefined, body.slider === true)
    } else if (body.op === "swipe") await device.swipe(body.direction, ...(await size()))
    else if (body.op === "back") await device.back()
    else if (body.op === "home") await device.home()
    else if (body.op === "paste") {
      if (!device.paste) throw coded(new InputError("paste is for an iPhone driven from a Mac: on Android, `manina type` puts any text in"), "unsupported", "server")
      const note = await device.paste(body.text)
      if (note) return c.json({ ok: true, phone, note })
    } else {
      const note = await device.type(body.text, undefined, body.hid ? { hid: true } : undefined)
      if (note) return c.json({ ok: true, phone, note })
    }
    return c.json({ ok: true, phone })
  })

  // Skydive, ChatGPT's model that watches the screen as video and says what to do on it, drives the phone: the
  // task goes to it as it is, with no plan and no model of Manina's. The phone is held as by a run until it ends.
  const skydives = new Skydives(options.skydive)
  app.post("/skydive", async (c) => {
    const body = skydiveBody.parse(await jsonBody(c))
    const { phone, device } = await pickOne(c, body.phone)
    const held = await runs.hold(device, "skydive")
    const live = await skydives.start({ phone, device, text: body.text ?? "", voice: body.voice, most: body.most, confirm: body.confirm, held }).catch((error: unknown) => {
      held[Symbol.dispose]()
      throw error
    })
    return c.json({ id: live.id, phone })
  })
  /** The session a request names in its path, for a caller that may reach its phone (else 403). */
  const liveSkydive = (c: Ctx) => {
    const live = skydives.get(c.req.param("id")!)
    if (!maySee(c, live.phone)) throw new ForbiddenPhoneError(`phone "${live.phone}" is not allowed for this remote token`)
    return live
  }
  app.get("/skydive", (c) => c.json({ sessions: skydives.going().sessions.filter((session) => maySee(c, session.phone)) }))
  // Whose sign-in a session would use, without opening one: nothing of the sign-in itself is answered.
  app.get("/skydive/sign-in", async (c) => c.json({ from: (await codexSignIn()).from }))
  // ?after=N: the events from the Nth on; ?wait=SECONDS (25 at most): waited for that long when there are none yet.
  app.get("/skydive/:id", async (c) => {
    const wait = Math.min(25, Math.max(0, Number(c.req.query("wait")) || 0))
    return c.json(await skydives.progress(liveSkydive(c), Number(c.req.query("after")) || 0, wait * 1000, c.req.raw.signal))
  })
  app.post("/skydive/:id/message", async (c) => c.json({ taken: skydives.message(liveSkydive(c), skydiveMessageBody.parse(await jsonBody(c)).text) }))
  app.post("/skydive/:id/confirm", async (c) => c.json({ taken: skydives.confirm(liveSkydive(c), skydiveConfirmBody.parse(await jsonBody(c)).code) }))
  // The frame last sent to Skydive (a JPEG or a PNG, as the phone gives it): what it is looking at, for a page to
  // show beside the task without asking the phone again. 404 before the first frame and after the end.
  app.get("/skydive/:id/frame", (c) => {
    const picture = liveSkydive(c).frame()
    if (!picture) return c.json({ error: "no frame: the session has not sent one yet, or has ended" }, 404)
    return new Response(picture, { headers: { "Content-Type": picture[0] === 0x89 ? "image/png" : "image/jpeg" } })
  })
  // A voice session's microphone and speaker: the page's WebRTC offer, answered. The sound goes between the browser
  // and this server, which passes it on to Skydive and back.
  app.post("/skydive/:id/audio", async (c) => {
    const live = liveSkydive(c)
    const { sdp } = skydiveAudioBody.parse(await jsonBody(c))
    if (!live.hear || live.end) return c.json({ error: live.end ? "this Skydive session has ended" : "this Skydive session takes no voice: start one with voice" }, 409)
    return c.json({ sdp: await live.hear(sdp) })
  })
  app.post("/skydive/:id/stop", (c) => c.json({ stopped: skydives.stop(liveSkydive(c)) }))

  app.post("/runs", async (c) => {
    const parsed = runBody.parse(await jsonBody(c))
    const phone = resolvePhoneFor(c, parsed.phone)
    const live = await runs.start(phone === parsed.phone ? parsed : { ...parsed, phone }, {
      way: oneOf(WAYS, c.req.header(STATS_HEADERS.way), "api"),
      agent: oneOf(AGENTS, c.req.header(STATS_HEADERS.agent) ?? "none", "other"),
    })
    // The iPhone it runs on as --phone names it: the one iphone:any took, or the one named, when there are several.
    const chosen = live.chosen ?? live.local
    return c.json({ id: live.id, phone: live.phone, ...(chosen ? { chosen } : {}) })
  })
  app.get("/runs", (c) => c.json({ runs: runs.going().filter((run) => maySeeRun(c, runs.get(run.id)!)) }))
  // A message changes the task from the run's next step on. It is never an answer to a question the run asked.
  app.post("/runs/:id/message", async (c) => c.json({ waiting: runs.message(liveRun(c), messageBody.parse(await jsonBody(c)).text) }))
  // With ?include_screen=1, the last picture of the screen the run read (none once it has ended).
  app.get("/runs/:id", (c) => {
    const live = liveRun(c)
    const progress = runs.progress(live)
    const screen = c.req.query("include_screen") && runs.screen(live)
    return c.json(screen ? { ...progress, screen } : progress)
  })
  // A question about a run, answered by a model call of its own from what the run has done and last saw. The
  // run is not paused and gets nothing of it, and the phone is not read again: the actor may count its calls.
  app.post("/runs/:id/ask", async (c) => {
    const told = await runs.ask(liveRun(c), questionBody.parse(await jsonBody(c)).question, c.req.raw.signal)
    if (!told) {
      return c.json({ error: "only a chat model of your own answers a question in words, and none is connected (the Manina account acts on the screen and answers none): `manina ask` alone, or ? alone while it runs, says how far it is; `manina login --other` connects a chat model" }, 422)
    }
    return c.json(told)
  })
  app.get("/runs/:id/events", (c) => {
    const live = liveRun(c)
    return streamSSE(c, async (stream) => {
      await new Promise<void>((resolve) => {
        // Writes are queued so the last event is out before the stream closes.
        let written = Promise.resolve()
        const unfollow = runs.follow(live, (event) => {
          written = written.then(() => stream.writeSSE({ event: event.type, data: JSON.stringify(event) })).catch(() => {})
          if (event.type === "end") void written.then(resolve)
        })
        stream.onAbort(() => {
          unfollow()
          resolve()
        })
      })
    })
  })
  app.post("/runs/:id/answer", async (c) => {
    const live = liveRun(c)
    const { id, yes } = answerBody.parse(await jsonBody(c))
    // An answer to an earlier question (a follower that joined late is shown them all) is not one to this.
    if (!runs.answer(live, id, yes)) return c.json({ error: "this run is not asking that" }, 409)
    return c.json({ ok: true })
  })
  app.post("/runs/:id/stop", (c) => c.json(runs.stop(liveRun(c))))

  // Where one thing is on the phone's screen now (in the same picture pixels as `manina screen` and `manina tap`); with `tap`, it is tapped.
  app.post("/find", async (c) => {
    const body = findBody.parse(await jsonBody(c))
    const device = await deps.pickDevice(resolvePhoneFor(c, body.phone))
    using _ = await runs.hold(device)
    // The sign-in and the connection are made ready while the screen is read, not after.
    const brain = await deps.resolveBrain()
    brain.actor.warm?.()
    const frame = await device.frame()
    const shot = await makeShot(frame)
    frames.set(device.id, [shot.frameWidth, shot.frameHeight])
    // The screen's text is read while the model looks: a label it says is there, read nowhere, is not (`offScreen`).
    // A computer that cannot read text leaves it to the model.
    const view = body.text || labelWords(body.what).length ? makeView(frame) : undefined
    const reading = view?.then(async (v) => ({ view: v, seen: await readText(v, c.req.raw.signal, device) })).catch(() => undefined)
    const hit = await brain.actor.locate({ shot, text: body.what })
    const [frameX, frameY] = toDevice(shot, hit.point.x, hit.point.y)
    const [viewWidth, viewHeight] = viewSize(shot.frameWidth, shot.frameHeight)
    const x = Math.min(viewWidth - 1, Math.max(0, Math.round((hit.point.x * viewWidth) / shot.width)))
    const y = Math.min(viewHeight - 1, Math.max(0, Math.round((hit.point.y * viewHeight) / shot.height)))
    const read = hit.on_screen ? await reading : undefined
    const missing = Boolean(read && offScreen(body.what, read.seen, (x * read.view.width) / viewWidth, (y * read.view.height) / viewHeight, read.view.height, body.text))
    const onScreen = hit.on_screen && !missing
    const tapped = Boolean(body.tap && onScreen)
    if (tapped) aimedUncalibrated(device)
    if (tapped) await device.tap(frameX, frameY, c.req.raw.signal, !isFinalStep(body.what))
    // Wait only for a caller about to read the screen. A phone with a stream can see the page stop moving.
    let settled = false
    if (tapped && body.settle && device.settle) {
      // A failed look after a successful tap must never turn the tap into a failure that could be repeated.
      settled = await device.settle(800, c.req.raw.signal).then(() => true, () => false)
    }
    // A tap at the bottom edge that changed nothing: the thing may be under a bar floating over the page. The
    // pointer and the clock are about 1% of the screen; a page that opened is far more.
    let still = false
    if (tapped && body.edge && y >= viewHeight * 0.85) {
      // A still screen may still be loading the next page (a sign-up's button after a second): wait it out.
      await Bun.sleep(1000)
      // A failed look after a successful tap must not fail the tap.
      const after = await device.frame().then(frameThumb).catch(() => undefined)
      still = Boolean(after && screenMoved(shot, { ...shot, thumb: after }) < 0.02)
    }
    return c.json({ x, y, on_screen: onScreen, present_prob: missing ? 0 : hit.present_prob, tapped, ...(settled ? { settled: true } : {}), ...(still ? { still } : {}) })
  })

  // Whether the screen shows a page: the planner's check of a run's goal ("is it done on this screen?") with the goal
  // "The screen shows: TEXT". One planner call, billed as one.
  app.post("/check", async (c) => {
    const body = checkBody.parse(await jsonBody(c))
    const device = await deps.pickDevice(resolvePhoneFor(c, body.phone))
    using _ = await runs.hold(device)
    const brain = await deps.resolveBrain()
    if (!brain.planner?.sees) throw coded(new InputError("no planner that sees the screen is connected"), "model_not_connected", "server")
    const shot = await makeShot(await device.frame())
    const answer = await brain.planner.plan({ goal: `The screen shows: ${body.text}`, shot, runId: crypto.randomUUID(), ask: { kind: "check", why: "done" }, signal: c.req.raw.signal })
    return c.json({ yes: isDonePlan(answer), why: answer.trim().slice(0, 300) })
  })

  // `?limit=N`: only the last N runs (the page and `history list` show a few of a record of up to a thousand).
  app.get("/history", (c) => {
    const limit = Number(c.req.query("limit"))
    return c.json({ runs: listRuns(Number.isInteger(limit) && limit > 0 ? limit : undefined) })
  })
  // Feedback about a run: what it holds, and, with `send`, sent to the developers (the interface's /feedback).
  app.post("/feedback", async (c) => {
    let request: unknown
    try {
      request = feedbackJson(await c.req.text())
    } catch {
      throw new BadBody("Invalid feedback request.")
    }
    const body = feedbackBody.parse(request)
    const all = listRuns()
    const run = body.run ? all.find((r) => r.id === body.run) : all[0]
    if (body.run && !run) throw new InputError(`no run has the id ${body.run}`)
    const list = await phones.list().catch(() => undefined)
    const { body: feedback, draft } = draftFeedback(run, { words: body.words, screenshot: body.screenshot, ...(list ? { phones: phonesSummary(list, undefined, {}) } : {}) })
    if (body.feedback_id) feedback.feedback_id = body.feedback_id
    return c.json({ draft, ...(body.send ? { sent: await sendFeedback(feedback, run) } : {}) } satisfies FeedbackAnswer)
  })

  // Saved intents: the account's when Manina is signed in, else this computer's own.
  app.get("/intents", async (c) => {
    const store = intentStore()
    return c.json({ kind: store.kind, intents: await store.list() })
  })
  app.put("/intents", async (c) => {
    const intent = await intentStore().save(intentBody.parse(await jsonBody(c)))
    options.intentsChanged?.()
    return c.json({ intent })
  })
  app.delete("/intents/:id", async (c) => {
    await intentStore().remove(c.req.param("id"))
    options.intentsChanged?.()
    return c.json({ ok: true })
  })
  app.get("/schedule", async (c) => {
    const intents = (await intentStore().list()).filter((intent) => intent.schedule)
    const next = nextRuns(intents)
    return c.json({
      running: Boolean(options.schedules),
      schedules: intents.map((intent) => ({
        id: intent.id,
        title: intent.title,
        schedule: intent.schedule,
        describes: describeSchedule(intent.schedule),
        enabled: intent.enabled,
        next: next[intent.id!]?.toISOString() ?? null,
      })),
    })
  })

  return { app, runs, phones, skydives }
}
