import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client, saveRun, Session } from "@manina/core"
import type { RunResult } from "@manina/contracts"
import { createApp, draftFeedback, sendFeedback } from "../src/index.ts"
import { keepScreen } from "../src/feedback.ts"

/** The Manina API as a stand-in: what it was sent, and whether POST /api/feedback is there yet. */
const got: { path: string; auth: string | null; body: Record<string, unknown> }[] = []
const accepted = (id: unknown, path: string) => Response.json(path === "/api/reports" ? { report_id: id, id } : { id }, { status: 201 })
let reply = accepted
let stand: ReturnType<typeof Bun.serve>
const keys = ["MANINA_CONFIG_DIR", "MANINA_SITE", "MANINA_API"] as const
const before = keys.map((key) => process.env[key])

beforeAll(() => {
  stand = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: async (request) => {
      const path = new URL(request.url).pathname
      got.push({ path, auth: request.headers.get("authorization"), body: (await request.json()) as Record<string, unknown> })
      const body = got.at(-1)!.body
      return reply(body.feedback_id ?? body.report_id, path)
    },
  })
  Object.assign(process.env, { MANINA_CONFIG_DIR: mkdtempSync(join(tmpdir(), "manina-")), MANINA_SITE: "http://site.test", MANINA_API: `http://127.0.0.1:${stand.port}` })
})
afterAll(() => {
  stand.stop(true)
  keys.forEach((key, i) => (before[i] === undefined ? delete process.env[key] : (process.env[key] = before[i])))
})

const run: RunResult = {
  id: "3f2a9c1e-0000-4000-8000-000000000000",
  at: "2026-12-09T10:00:00.000Z",
  goal: "send hi to the group",
  phone: "iPhone16,2",
  local: "iphone:annas-phone",
  planner: "auto",
  plan: "1. Open WeChat",
  status: "done",
  seconds: 30,
  steps: [{ n: 1, op: "TAP", text: "Open WeChat", value: "see you at six", confidence: 0.8, at: { x: 500, y: 120 }, capture_ms: 10, act_ms: 20 }],
  notes: [{ step: 1, text: "the planner wrote no new plan: carrying on with this one" }],
}

test("feedback receives a matching receipt", async () => {
  saveRun(run)
  writeFileSync(join(process.env.MANINA_CONFIG_DIR!, "server.log"), "manina serving\n3f2a9c1e run started (cli)\nabcdef12 another run\n3f2a9c1e run ended: done\n")
  keepScreen(run.id, "/9j/picture")
  const { body } = draftFeedback(run, { words: "it said done but nothing was sent" })
  expect(await sendFeedback(body, run)).toEqual({ via: "feedback", id: body.feedback_id })
  const sent = got.at(-1)!
  expect(sent.auth).toBeNull()
  expect(sent.body).toMatchObject({ source: "cli", comment: "it said done but nothing was sent", run_id: run.id, status: "done", log: "3f2a9c1e run started (cli)\n3f2a9c1e run ended: done", image: "/9j/picture" })
  expect(JSON.parse(sent.body.details as string)).toMatchObject({ steps: [{ at: { x: 500, y: 120 } }], notes: run.notes })
  expect(sent.body.details).not.toContain("annas-phone")
  expect(sent.body.details).not.toContain("see you at six")

  const client = new Client(Session.fake(process.env.MANINA_API!))
  expect(await client.report({ report_id: body.feedback_id })).toBe(body.feedback_id)
})

test("both endpoints require a matching receipt and never follow redirects or switch destinations", async () => {
  const { body } = draftFeedback(undefined, { words: "sample" })
  const client = new Client(Session.fake(process.env.MANINA_API!))
  const id = body.feedback_id
  const other = crypto.randomUUID()
  try {
    for (const response of [
      () => new Response("private text", { status: 201 }),
      () => Response.json(null, { status: 201 }),
      ...[{ stored: false }, { ok: false }, { status: "failed" }, { extra: true }].map((fields) =>
        (_: unknown, path: string) => Response.json({ id, ...(path === "/api/reports" ? { report_id: id } : {}), ...fields }, { status: 201 })),
      (_: unknown, path: string) => new Response(`{"id":"${other}","\\u0069d":"${id}"${path === "/api/reports" ? `,"report_id":"${id}"` : ""}}`, { status: 201 }),
      ...[{}, { id: 42 }, { id: "" }, { id: id.slice(0, 8) }, { id: other }, { id, error: "private text" }, { id, report_id: other }, { id, report_id: null }, { report_id: id }].map((value) => () => Response.json(value, { status: 201 })),
      ...[200, 202, 307, 404, 429, 500].map((status) => () => Response.json({ id }, { status, headers: { Location: "/unexpected" } })),
    ]) {
      reply = response
      const start = got.length
      for (const send of [() => sendFeedback(body, undefined), () => client.report({ report_id: id })]) {
        const message = await send().then(() => "", (error) => error.message)
        expect(message).toContain("support@manina.ai")
        for (const hidden of [id, other, "private text", "github"]) expect(message).not.toContain(hidden)
      }
      expect(got.slice(start).map((r) => r.path)).toEqual(["/api/feedback", "/api/reports"])
    }
    reply = () => Response.json({ id }, { status: 201 })
    await expect(client.report({ report_id: id })).rejects.toThrow()
    reply = () => new Response(`{"report_id":"${id}","id":"${id}","report_id":"${id}"}`, { status: 201 })
    await expect(client.report({ report_id: id })).rejects.toThrow()
    reply = () => new Response(null, { status: 404 })
    const before = got.length
    await expect(sendFeedback(body, undefined, { session: () => Session.fake(process.env.MANINA_API!) })).rejects.toThrow("support@manina.ai")
    expect(got.slice(before).map((r) => r.path)).toEqual(["/api/feedback"])
    const signal = AbortSignal.abort(new Error("sensitive"))
    await expect(sendFeedback(body, undefined, { signal })).rejects.toThrow("support@manina.ai")
    await expect(client.report({ report_id: id }, signal)).rejects.toThrow("support@manina.ai")
    reply = () => Response.json({ id, report_id: id }, { status: 201 })
    await expect(sendFeedback(body, undefined)).rejects.toThrow()
    expect(await client.report({ report_id: id })).toBe(id)
    for (const invalid of ["short", "00000000-0000-0000-0000-000000000000", id + " "]) {
      reply = () => Response.json({ id: invalid }, { status: 201 })
      await expect(sendFeedback({ ...body, feedback_id: invalid }, undefined)).rejects.toThrow()
      await expect(client.report({ report_id: invalid })).rejects.toThrow()
    }
  } finally {
    reply = accepted
  }
})

test("feedback takes the run's log lines from the file turned over during it too", () => {
  const dir = process.env.MANINA_CONFIG_DIR!
  writeFileSync(join(dir, "server.log.1"), "3f2a9c1e run started (cli)\n3f2a9c1e step 1 TAP \"Open WeChat\" at 500,120\n")
  writeFileSync(join(dir, "server.log"), "abcdef12 another run\n3f2a9c1e run ended: done\n")
  try {
    expect(draftFeedback(run, {}).body.log).toBe('3f2a9c1e run started (cli)\n3f2a9c1e step 1 TAP "Open WeChat" at 500,120\n3f2a9c1e run ended: done')
  } finally {
    rmSync(join(dir, "server.log.1"), { force: true })
  }
})

test("the local route separates preview, confirmed receipt and failed submission", async () => {
  const { app, phones } = createApp({ token: "test" })
  phones.list = async () => ({ devices: [], problems: [] })
  const id = crypto.randomUUID()
  const post = (send: boolean, legacy = false) => app.request("http://localhost/feedback", {
    method: "POST",
    headers: { Host: "localhost", Authorization: "Bearer test", "Content-Type": "application/json" },
    body: JSON.stringify({ send, feedback_id: legacy ? undefined : id, words: "sample" }),
  })
  const before = got.length
  expect(await (await post(false)).text()).not.toContain(id)
  expect(got).toHaveLength(before)
  const duplicate = await app.request("http://localhost/feedback", {
    method: "POST",
    headers: { Host: "localhost", Authorization: "Bearer test", "Content-Type": "application/json" },
    body: '{"send":false,"send":true}',
  })
  expect(duplicate.status).toBe(400)
  expect(got).toHaveLength(before)
  const legacy = await post(true, true)
  expect(await legacy.json()).toMatchObject({ sent: { via: "feedback", id: got.at(-1)!.body.feedback_id } })
  expect(await (await post(true)).json()).toMatchObject({ sent: { via: "feedback", id } })
  try {
    for (const [remote, local] of [[201, 502], [404, 503], [429, 429]] as const) {
      reply = () => Response.json({ error: { message: "sensitive" } }, { status: remote })
      const res = await post(true)
      expect(res.status).toBe(local)
      const text = await res.text()
      expect(text).toContain("support@manina.ai")
      expect(text).not.toContain(id)
      expect(text).not.toMatch(/sensitive|github|"sent"/)
    }
  } finally {
    reply = accepted
  }
})
