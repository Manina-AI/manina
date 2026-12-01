import { timingSafeEqual } from "node:crypto"
import { Hono } from "hono"
import { streamSSE } from "hono/streaming"
import { z } from "zod"
import {
  Client, connected, envNamed, listDevices, listRuns, login, makeShot, pickDevice, PROVIDERS, readConfig, removeCredential, resolveBrain,
  saveCredential, Session, toDevice, VERSION, writeConfig,
} from "@manina/core"
import { BusyError, Runs, type RunDeps } from "./runs.ts"

const runBody = z.object({
  goal: z.string().min(1),
  steps: z.string().optional(),
  phone: z.string().optional(),
  yes: z.boolean().optional(),
  maxSteps: z.number().int().min(0).optional(),
  attended: z.boolean().optional(),
  intentId: z.string().optional(),
})
const keyBody = z.object({ key: z.string().min(1), baseURL: z.string().url().optional(), model: z.string().min(1).optional() })
const configBody = z.object({ planner: z.string().optional(), actor: z.string().optional() })
const findBody = z.object({ what: z.string().min(1), tap: z.boolean().optional(), phone: z.string().optional() })

export interface AppOptions extends Partial<RunDeps> {
  /** Every request carries it as a bearer token. */
  token: string
  /** Called when a client asks the server to end. */
  shutdown?: () => void
}

/** A sign-in through the browser that is under way, or how the last one ended. */
type SignIn = { state: "waiting"; url: string } | { state: "done"; email?: string } | { state: "error"; error: string }

/** The server's HTTP API: what the CLI calls, and what any other client can. */
export function createApp(options: AppOptions) {
  const deps: RunDeps = { pickDevice: options.pickDevice ?? pickDevice, resolveBrain: options.resolveBrain ?? resolveBrain }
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
    return c.json({ error: error.message }, error instanceof BusyError ? 409 : 500)
  })

  app.get("/health", (c) => c.json({ version: VERSION, pid: process.pid }))
  app.post("/shutdown", (c) => {
    setTimeout(() => options.shutdown?.(), 50)
    return c.json({ ok: true })
  })

  // What is connected, and which provider does what.
  app.get("/auth", (c) => {
    const saved = connected()
    return c.json({
      providers: PROVIDERS.map((p) => {
        const mine = saved[p.id]
        return {
          ...p,
          connected: Boolean(mine),
          detail: mine?.type === "account" ? mine.email : mine?.type === "key" ? (mine.model ?? (p.env && process.env[p.env] ? `from ${p.env}` : undefined)) : undefined,
        }
      }),
      config: readConfig(),
    })
  })
  app.put("/auth/:id", async (c) => {
    const provider = PROVIDERS.find((p) => p.id === c.req.param("id") && p.method === "key")
    if (!provider) return c.json({ error: "no such provider" }, 404)
    const body = keyBody.parse(await c.req.json())
    for (const field of provider.fields ?? []) if (!body[field]) return c.json({ error: `${provider.name} needs ${field}` }, 400)
    saveCredential(provider.id, { type: "key", ...body })
    return c.json({ ok: true })
  })
  app.delete("/auth/:id", (c) => c.json({ removed: removeCredential(c.req.param("id")) }))
  app.put("/config", async (c) => {
    writeConfig(configBody.parse(await c.req.json()))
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

  app.get("/devices", async (c) => c.json(await listDevices()))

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
    if (!live?.answer) return c.json({ error: "this run is not asking anything" }, 409)
    live.answer(z.object({ yes: z.boolean() }).parse(await c.req.json()).yes)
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
    const hit = await deps.resolveBrain().actor.locate({ shot, text: body.what })
    const [x, y] = toDevice(shot, hit.point.x, hit.point.y)
    const tapped = Boolean(body.tap && hit.on_screen)
    if (tapped) await device.tap(x, y)
    return c.json({ x, y, on_screen: hit.on_screen, present_prob: hit.present_prob, tapped })
  })

  app.get("/history", (c) => c.json({ runs: listRuns() }))

  return { app, runs }
}
