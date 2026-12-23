import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { saveRun, Session } from "@manina/core"
import type { RunResult } from "@manina/contracts"
import { draftFeedback, sendFeedback } from "../src/index.ts"
import { keepScreen } from "../src/feedback.ts"

/** The Manina API as a stand-in: what it was sent, and whether POST /api/feedback is there yet. */
const got: { path: string; auth: string | null; body: Record<string, unknown> }[] = []
let deployed = true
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
      if (path === "/api/feedback") return deployed ? Response.json({ id: "fb_1" }, { status: 201 }) : new Response("not found", { status: 404 })
      return Response.json({ id: "rp_1" }, { status: 201 })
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

test("feedback goes with the run, its log lines and its last screen; until the endpoint is there, as a report when signed in, else as a GitHub issue", async () => {
  saveRun(run)
  writeFileSync(join(process.env.MANINA_CONFIG_DIR!, "server.log"), "manina serving\n3f2a9c1e run started (cli)\nabcdef12 another run\n3f2a9c1e run ended: done\n")
  keepScreen(run.id, "/9j/picture")
  const { body } = draftFeedback(run, { words: "it said done but nothing was sent" })
  expect(await sendFeedback(body, run)).toEqual({ via: "feedback", id: "fb_1" })
  const sent = got.at(-1)!
  expect(sent.auth).toBeNull()
  expect(sent.body).toMatchObject({ source: "cli", comment: "it said done but nothing was sent", run_id: run.id, status: "done", log: "3f2a9c1e run started (cli)\n3f2a9c1e run ended: done", image: "/9j/picture" })
  expect(JSON.parse(sent.body.details as string)).toMatchObject({ steps: [{ at: { x: 500, y: 120 } }], notes: run.notes })
  expect(sent.body.details).not.toContain("annas-phone")
  expect(sent.body.details).not.toContain("see you at six")

  deployed = false
  expect(await sendFeedback(body, run)).toEqual({ via: "github", why: expect.any(String) })
  expect(await sendFeedback(body, run, { session: () => Session.fake(process.env.MANINA_API!) })).toEqual({ via: "report", id: "rp_1" })
  expect(got.at(-1)).toMatchObject({ path: "/api/reports", auth: "Bearer test", body: { report_id: body.feedback_id, run_id: run.id, reason: "cli_feedback", comment: "it said done but nothing was sent", image: "/9j/picture" } })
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
