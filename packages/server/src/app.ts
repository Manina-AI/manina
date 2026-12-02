import { timingSafeEqual } from "node:crypto"
import { Hono } from "hono"
import { streamSSE } from "hono/streaming"
import { z } from "zod"
import {
  account, Client, InputError, MODES, describeSchedule, envNamed, intentStore, listModels, listProviders, listRuns, login, makeShot, readConfig, removeCredential,
  resolveBrain, saveKey, Session, toDevice, VERSION, writeConfig,
} from "@manina/core"
import { Phones } from "./phones.ts"
import { BusyError, Runs, type RunDeps } from "./runs.ts"
import { nextRuns } from "./scheduler.ts"

const runBody = z.object({
  goal: z.string().min(1),
  steps: z.string().optional(),
  phone: z.string().optional(),
  maxSteps: z.number().int().min(0).optional(),
  attended: z.boolean().optional(),
  mode: z.enum(MODES).optional(),
  intentId: z.string().optional(),
})
const keyBody = z.object({ key: z.string().min(1) })
const configBody = z.object({ planner: z.string().optional(), actor: z.string().optional(), mode: z.enum(MODES).optional() })
const providerBody = z.object({
  name: z.string().optional(),
  api: z.string().url(),
  npm: z.string().optional(),
  models: z.record(z.string(), z.object({ name: z.string().optional(), vision: z.boolean().optional() })).optional(),
})
const intentBody = z.object({
  id: z.string().optional(),
  title: z.string().min(1),
  goal: z.string().min(1),
  steps: z.string().nullable().default(null),
  platform: z.string().default("any"),
  schedule: z
    .object({ kind: z.enum(["daily", "weekly", "interval"]), time: z.string().optional(), days: z.array(z.number().int().min(0).max(6)).optional(), minutes: z.number().int().min(5).optional() })
    .nullable()
    .default(null),
  enabled: z.boolean().default(true),
})
const findBody = z.object({ what: z.string().min(1), tap: z.boolean().optional(), phone: z.string().optional() })

export interface AppOptions extends Partial<RunDeps> {
  /** Every request carries it as a bearer token. */
  token: string
  /** Whether this server runs scheduled intents. */
  schedules?: boolean
  /** Called when a client asks the server to end. */
  shutdown?: () => void
}

/** A sign-in through the browser that is under way, or how the last one ended. */
type SignIn = { state: "waiting"; url: string } | { state: "done"; email?: string } | { state: "error"; error: string }

/** The server's HTTP API: what the CLI calls, and what any other client can. */
export function createApp(options: AppOptions) {
  const brain = options.resolveBrain ?? resolveBrain
  const phones = new Phones(brain)
  const deps: RunDeps = { pickDevice: options.pickDevice ?? ((spec) => phones.pick(spec)), resolveBrain: brain }
  const runs = new Runs(deps)
  let signIn: SignIn | undefined
  const app = new Hono()

  app.use(async (c, next) => {
    const given = Buffer.from(c.req.header("authorization")?.replace(/^Bearer /, "") ?? "")
    const wanted = Buffer.from(options.token)
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return c.json({ error: "unauthorized" }, 401)
    await next()
  })
  app.onError((error, c) => {
    if (error instanceof z.ZodError) return c.json({ error: "bad request: " + error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ") }, 400)
    const status = error instanceof BusyError ? 409 : error instanceof InputError ? 422 : /^no provider "/.test(error.message) ? 404 : 500
    return c.json({ error: error.message }, status)
  })

  app.get("/health", (c) => c.json({ version: VERSION, pid: process.pid, schedules: Boolean(options.schedules) }))
  app.post("/shutdown", (c) => {
    setTimeout(() => options.shutdown?.(), 50)
    return c.json({ ok: true })
  })

  // Every provider that can be connected, which ones are, and which models do what.
  app.get("/auth", async (c) => {
    const signedIn = account()
    return c.json({
      providers: [
        { id: "manina", name: "Manina", method: "browser", connected: Boolean(signedIn), detail: signedIn?.email },
        ...(await listProviders()).map((p) => ({ ...p, method: "key" })),
      ],
      config: readConfig(),
    })
  })
  app.put("/auth/:id", async (c) => {
    await saveKey(c.req.param("id"), keyBody.parse(await c.req.json()).key)
    return c.json({ ok: true })
  })
  app.delete("/auth/:id", (c) => c.json({ removed: removeCredential(c.req.param("id")) }))
  // A provider of your own: an API root and its models, kept in manina.json.
  app.put("/providers/:id", async (c) => {
    const id = c.req.param("id")
    if (!/^[a-z0-9][a-z0-9._-]*$/.test(id) || id === "manina") return c.json({ error: "a provider id is lower-case letters, digits, dots and dashes" }, 400)
    // Read after the body has come, so that two changes at once both stay.
    const body = providerBody.parse(await c.req.json())
    const config = readConfig()
    writeConfig({ ...config, provider: { ...config.provider, [id]: body } })
    return c.json({ ok: true })
  })
  app.get("/models", async (c) => c.json({ models: await listModels(c.req.query("provider") || undefined) }))
  app.put("/config", async (c) => {
    const body = configBody.parse(await c.req.json())
    writeConfig({ ...readConfig(), ...body })
    return c.json(readConfig())
  })
  // The Manina sign-in: the page is opened by the client, and posts the session back to this computer.
  app.post("/auth/manina/login", async (c) => {
    const body = z.object({ env: z.string().optional() }).parse(await c.req.json().catch(() => ({})))
    const env = envNamed(body.env)
    const url = await new Promise<string>((resolve, reject) => {
      login(env, resolve).then(
        (session) => (signIn = { state: "done", email: session.email }),
        (error) => {
          signIn = { state: "error", error: (error as Error).message }
          reject(error)
        },
      )
    })
    signIn = { state: "waiting", url }
    return c.json(signIn)
  })
  app.get("/auth/manina/login", (c) => c.json(signIn ?? { state: "error", error: "no sign-in was started" }))
  app.get("/account", async (c) => {
    const session = Session.load()
    const account = await new Client(session).account()
    return c.json({ email: session.email, env: session.env.name, balanceMicroUsd: account.balance ?? null, freeCredit: account.freeCredit ?? null })
  })

  app.get("/devices", async (c) => c.json(await phones.list()))

  // The iPhone this Mac holds: its screen comes over AirPlay, and this Mac is its Bluetooth keyboard and pointer.
  app.get("/iphone", (c) => c.json(phones.iphone().status()))
  app.post("/iphone/pair", (c) => {
    phones.iphone().pair()
    return c.json(phones.iphone().status())
  })
  app.post("/iphone/forget", (c) => {
    phones.iphone().forget()
    return c.json(phones.iphone().status())
  })
  app.get("/iphone/frame", async (c) => new Response(await phones.iphone().frame(), { headers: { "Content-Type": "image/jpeg" } }))
  app.post("/iphone/input", async (c) => {
    await phones.iphone().input(z.object({ line: z.string().min(1) }).parse(await c.req.json()).line)
    return c.json({ ok: true })
  })

  app.post("/runs", async (c) => {
    const live = await runs.start(runBody.parse(await c.req.json()))
    return c.json({ id: live.id, phone: live.phone })
  })
  app.get("/runs/:id/events", (c) => {
    const live = runs.get(c.req.param("id"))
    if (!live) return c.json({ error: "no such run" }, 404)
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
    const live = runs.get(c.req.param("id"))
    const body = z.object({ id: z.number(), yes: z.boolean() }).parse(await c.req.json())
    // An answer to an earlier question (a follower that joined late is shown them all) is not one to this.
    const pending = live?.pending
    if (body.id !== pending?.id) return c.json({ error: "this run is not asking that" }, 409)
    pending!.answer(body.yes)
    return c.json({ ok: true })
  })
  app.post("/runs/:id/stop", (c) => {
    const live = runs.get(c.req.param("id"))
    if (!live) return c.json({ error: "no such run" }, 404)
    live.stop.abort()
    return c.json({ ok: true })
  })

  // Where one thing is on the phone's screen now; with `tap`, it is tapped.
  app.post("/find", async (c) => {
    const body = findBody.parse(await c.req.json())
    const device = await deps.pickDevice(body.phone)
    const shot = await makeShot(await device.frame())
    const hit = await (await deps.resolveBrain()).actor.locate({ shot, text: body.what })
    const [x, y] = toDevice(shot, hit.point.x, hit.point.y)
    const tapped = Boolean(body.tap && hit.on_screen)
    if (tapped) await device.tap(x, y)
    return c.json({ x, y, on_screen: hit.on_screen, present_prob: hit.present_prob, tapped })
  })

  app.get("/history", (c) => c.json({ runs: listRuns() }))

  // Saved intents: the account's when Manina is signed in, else this computer's own.
  app.get("/intents", async (c) => {
    const store = intentStore()
    return c.json({ kind: store.kind, intents: await store.list() })
  })
  app.put("/intents", async (c) => c.json({ intent: await intentStore().save(intentBody.parse(await c.req.json())) }))
  app.delete("/intents/:id", async (c) => {
    await intentStore().remove(c.req.param("id"))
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

  return { app, runs, phones }
}
