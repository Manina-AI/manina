import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CHECK, CHECK_AGAIN, CHECK_BOUNCING, Client, isDonePlan, logLines, Session, credential, credentials, removeCredential, saveCredential } from "../src/index.ts"

// The settings folder this file was started with, put back after every test (one that fails too): a test that
// sets its own leaves neither it nor an unset one (the real folder) to the tests after it.
import { afterEach } from "bun:test"
const configBefore = process.env.MANINA_CONFIG_DIR
afterEach(() => {
  if (configBefore === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = configBefore
})

const seen: { method: string; path: string; auth: string | null; body: any }[] = []
let old = false
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname
    seen.push({ method: req.method, path, auth: req.headers.get("authorization"), body: await req.json().catch(() => null) })
    // An API from before the ways, app and done_steps fields refuses them, as a strict schema does.
    if (old && ["ways", "app", "done_steps"].some((key) => key in (seen.at(-1)!.body ?? {}))) return new Response("", { status: 400 })
    if (path === "/api/playground/plan") return Response.json({ plan: ["1) Open Settings", "Tap WLAN"], text: "hi", app: "Settings" })
    if (path === "/api/playground/act") return Response.json({ op: "BACK", op_prob: 0.9, step: "step 1", latency_ms: 5 })
    if (path === "/api/account") return new Response("", { status: 402 })
    if (path.startsWith("/api/intents/") && seen.at(-1)!.body?.title === "slow" && seen.filter((r) => r.path === path).length === 1) await Bun.sleep(300)
    if (path.startsWith("/api/intents/")) return Response.json({ intent: { ...seen.at(-1)!.body, id: path.split("/").pop() } })
    return Response.json({})
  },
})
afterAll(() => server.stop(true))
const client = new Client(Session.fake(`http://127.0.0.1:${server.port}`))

test("the planner's lines come back numbered", async () => {
  const runId = "123e4567-e89b-42d3-a456-426614174000"
  expect(await client.plan("goal", "img", runId, { kind: "plan" })).toBe("1. Open Settings\n2. Tap WLAN")
  expect(seen.at(-1)).toMatchObject({ method: "POST", auth: "Bearer test", body: { goal: "goal", kind: "plan", run_id: runId } })
  // A run id that is not a UUID is left out: the planner refuses it, the other calls drop it.
  await client.plan("goal", "img", "run1", { kind: "plan" })
  expect(seen.at(-1)!.body).not.toHaveProperty("run_id")
  expect(seen.at(-1)!.body).not.toHaveProperty("plan")
  expect(await client.plan("goal", "img", "run1", { kind: "type", plan: "1. x", step: "Type hi" })).toBe("hi")
  expect(seen.at(-1)!.body).toMatchObject({ plan: "1. x", history: null, step: "Type hi" })
})

test("a check is a replan to the account's planner, with the check as the last of the actions", async () => {
  await client.plan("goal", "img", "run1", { kind: "check", plan: "1. x", history: '{"action": "back"} -> screen changed' })
  const body = seen.at(-1)!.body
  expect(body).toMatchObject({ kind: "replan", plan: "1. x" })
  expect(body).not.toHaveProperty("step")
  expect(body.history).toBe('{"action": "back"} -> screen changed\n' + CHECK)
  await client.plan("goal", "img", "run1", { kind: "check", plan: "1. x" })
  expect(seen.at(-1)!.body.history).toBe(CHECK)
  // What the phone does its own way (an iPhone's time wheel) is said after the check, for that phone only.
  await client.plan("goal", "img", "run1", { kind: "check", plan: "1. x", ways: " A wheel is typed.", app: "Clock" })
  expect(seen.at(-1)!.body).toMatchObject({ history: CHECK, ways: " A wheel is typed.", app: "Clock" })
  // An API from before those fields: asked again as before, the ways in the history.
  old = true
  await client.plan("goal", "img", "run1", { kind: "check", plan: "1. x", ways: " A wheel is typed.", app: "Clock" })
  old = false
  expect(seen.at(-1)!.body.history).toBe(CHECK + " A wheel is typed.")
  expect(seen.at(-1)!.body).not.toHaveProperty("app")
  await client.plan("goal", "img", "run1", { kind: "check", why: "bouncing", plan: "1. x" })
  expect(seen.at(-1)!.body).toMatchObject({ kind: "replan", history: CHECK_BOUNCING })
  await client.plan("goal", "img", "run1", { kind: "check", why: "again", plan: "1. x" })
  expect(seen.at(-1)!.body).toMatchObject({ kind: "replan", history: CHECK_AGAIN })
  expect(["DONE", "1. DONE", "已完成", "目标已完成。"].every(isDonePlan)).toBe(true)
  expect(["1. DONE\n2. Tap A", "Tap Done", "点\"完成\""].some(isDonePlan)).toBe(false)
})

test("a long replan keeps the latest actions and the final check within the history limit", async () => {
  const latest = "Tapped the switch"
  const history = "Earlier action, screen changed\n".repeat(350) + latest
  await client.plan("goal", "img", "run1", { kind: "check", history })
  const sent = seen.at(-1)!.body.history
  expect(sent.length).toBeLessThanOrEqual(8000)
  expect(sent.endsWith(latest + "\n" + CHECK)).toBe(true)
  expect(sent.startsWith("Earlier action, screen changed\n")).toBe(true)
  await client.plan("goal", "img", "run1", { kind: "replan", history: "a".repeat(8000) })
  expect(seen.at(-1)!.body.history).toBe("a".repeat(8000))
})

test("a new intent gets an id and a platform", async () => {
  const saved = await client.saveIntent({ title: "t", goal: "g", steps: null, platform: "", schedule: null, enabled: true })
  expect(saved.id).toMatch(/^[0-9a-f]{32}$/)
  expect(saved.platform).toBe("any")
})

test("a new intent's save that gets no answer in time is sent once more with the same id", async () => {
  const saved = await client.saveIntent({ title: "slow", goal: "g", steps: null, platform: "", schedule: null, enabled: true }, undefined, 100)
  const puts = seen.filter((r) => r.method === "PUT" && r.body?.title === "slow")
  expect(puts.map((r) => r.path)).toEqual(["/api/intents/" + saved.id, "/api/intents/" + saved.id])
})

test("an intent saved to the account for one iPhone is saved for iPhones", async () => {
  const saved = await client.saveIntent({ title: "t", goal: "g", steps: null, platform: "iphone:work", schedule: null, enabled: true })
  expect(saved.platform).toBe("iphone")
})

test("credentials are kept per provider, and a 0.1 session is still read", () => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
  writeFileSync(
    join(process.env.MANINA_CONFIG_DIR, "session.json"),
    JSON.stringify({ env: { name: "live", site: "s", api: "a" }, email: "a@b.c", firebase_api_key: "k", refresh_token: "r" }),
  )
  expect(credential("manina")).toMatchObject({ type: "oauth", email: "a@b.c", refresh: "r" })
  saveCredential("deepseek", { type: "api_key", key: "sk" })
  expect(Object.keys(credentials()).sort()).toEqual(["deepseek", "manina"])
  expect(removeCredential("deepseek")).toBe(true)
  expect(removeCredential("deepseek")).toBe(false)
  expect(removeCredential("manina")).toBe(true)
  expect(credential("manina")).toBeUndefined()
  delete process.env.MANINA_CONFIG_DIR
})

// A model call whose answer is lost on the way is sent again after the first try's time, not after the whole 30 s.
test("a find with no answer in its first try is sent once more alongside it, and both tries are logged; an act is not sent early", async () => {
  const tries: string[] = []
  const slow = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname
      const body = (await req.json().catch(() => null)) as { text?: string } | null
      tries.push(path + (body?.text ? ":" + body.text : ""))
      // The first ask for "lost" never answers in time; every other one answers at once.
      if (body?.text === "lost" && tries.filter((t) => t.endsWith(":lost")).length === 1) await Bun.sleep(2_000)
      if (path === "/api/playground/act" && tries.filter((t) => t === path).length === 1) await Bun.sleep(2_000)
      if (path === "/api/playground/act") return Response.json({ op: "BACK", op_prob: 0.9, step: "step 1", latency_ms: 5 })
      return Response.json({ point: [1, 2], text: body?.text ?? "" })
    },
  })
  const lines: string[] = []
  const error = console.error
  console.error = (line: string) => void lines.push(String(line))
  logLines(true)
  try {
    const quick = new Client(Session.fake(`http://127.0.0.1:${slow.port}`), 200)
    const started = Date.now()
    expect(await quick.locate("img", "lost")).toMatchObject({ text: "lost" })
    expect(Date.now() - started).toBeLessThan(1_500)
    expect(tries.filter((t) => t.endsWith(":lost"))).toHaveLength(2)
    // An answer within the first try is asked for once.
    await quick.locate("img", "found")
    expect(tries.filter((t) => t.endsWith(":found"))).toHaveLength(1)
    // An act is not sent early: a slow answer (2 s here) is waited for within its try, not asked for again.
    expect((await quick.act("goal", "img", "", "", "run1")).op).toBe("BACK")
    expect(tries.filter((t) => t === "/api/playground/act")).toHaveLength(1)
    expect(lines.filter((l) => l.includes("no answer in 0.2 s, sent again"))).toHaveLength(1)
    expect(lines.filter((l) => l.includes("answered on the second try"))).toHaveLength(1)
  } finally {
    logLines(false)
    console.error = error
    slow.stop(true)
  }
})

test("a plan with no answer in its first try is sent again with the same Idempotency-Key; several finds go in one call where the API takes them, else one by one", async () => {
  const keys: (string | null)[] = []
  let plans = 0
  let many = true
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname
      const body = (await req.json().catch(() => null)) as { targets?: string[]; text?: string } | null
      if (path === "/api/playground/plan") {
        keys.push(req.headers.get("idempotency-key"))
        if (++plans === 1) await Bun.sleep(2_000)
        return Response.json({ plan: ["Tap A"] })
      }
      if (path === "/api/playground/locate" && body?.targets) {
        if (!many) return Response.json({ error: { code: "invalid_request" } }, { status: 400 })
        return Response.json({ results: body.targets.map((target, i) => ({ target, point: { x: i, y: i }, on_screen: true, present_prob: 1 })), count: body.targets.length })
      }
      if (path === "/api/playground/act") return Response.json({ op: "TAP", op_prob: 0.9, step: "step 1", step_text: "Open Settings and go to General", point: { x: 1, y: 1 } })
      return Response.json({})
    },
  })
  try {
    const quick = new Client(Session.fake(`http://127.0.0.1:${api.port}`), 200, 200)
    expect(await quick.plan("goal", "img", "run1", { kind: "plan" })).toBe("1. Tap A")
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBeTruthy()
    expect(keys[1]).toBe(keys[0])
    expect((await quick.locateMany("img", ["Tap 1", "Tap 2"]))?.map((r) => r.point)).toEqual([{ x: 0, y: 0 }, { x: 1, y: 1 }])
    // The goal named back as the step is no step of a plan: nothing reads an app to open from it.
    expect((await quick.act("Open Settings and go to General", "img", "", "", "run1")).stepText).toBeNull()
    many = false
    // An API before `targets` refuses them, here a fresh process's first call: undefined, and the finds go one by one.
    expect(await new Client(Session.fake(`http://127.0.0.1:${api.port}`)).locateMany("img", ["Tap 1"])).toBeUndefined()
  } finally {
    api.stop(true)
  }
})

test("a newer CLI the API names in X-Manina-CLI-Latest is noted where the update line reads it; an older one is not", async () => {
  const dir = mkdtempSync(join(tmpdir(), "manina-latest-"))
  process.env.MANINA_CONFIG_DIR = dir
  let latest = "99.0.0"
  const api = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ plan: ["Tap A"] }, { headers: { "X-Manina-CLI-Latest": latest } }) })
  try {
    const c = new Client(Session.fake(`http://127.0.0.1:${api.port}`))
    await c.plan("goal", "img", "run1", { kind: "plan" })
    expect(JSON.parse(await Bun.file(join(dir, "update-check.json")).text()).latest).toBe("99.0.0")
    latest = "0.0.1"
    await c.plan("goal", "img", "run1", { kind: "plan" })
    expect(JSON.parse(await Bun.file(join(dir, "update-check.json")).text()).latest).toBe("99.0.0")
  } finally {
    api.stop(true)
  }
})

test("the lines done go to /act as done_steps; an API from before them is sent the lines after, counted back", async () => {
  const answer = await client.act("goal", "img", "1. a\n2. b\n3. c", "", "run1", undefined, false, [1, 2])
  expect(seen.at(-1)!.body).toMatchObject({ plan: "1. a\n2. b\n3. c", done_steps: [1, 2] })
  expect(answer.step).toBe("step 1")
  old = true
  const before = await client.act("goal", "img", "1. a\n2. b\n3. c", "", "run1", undefined, false, [1, 2])
  old = false
  expect(seen.at(-1)!.body.plan).toBe("1. c")
  expect(before.step).toBe("step 3")
})

/**
 * Manina's model as the API keeps it per Idempotency-Key: the first request of a key is billed and answered after
 * `firstMs`; a request of a key still being answered gets 409 idempotency_in_progress, one of a key answered gets
 * the same answer again with X-Idempotency-Replayed, not billed.
 */
function idempotentModel(firstMs: number, answer: object) {
  const done = new Map<string, boolean>()
  const seen = { tries: 0, charges: 0, replays: 0, keys: [] as (string | null)[] }
  const api = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const key = req.headers.get("idempotency-key") ?? ""
      seen.keys.push(key)
      if (done.get(key) === false) return Response.json({ error: { code: "idempotency_in_progress" } }, { status: 409, headers: { "Retry-After": "0.2" } })
      if (done.get(key)) return (seen.replays++, Response.json(answer, { headers: { "X-Idempotency-Replayed": "true" } }))
      done.set(key, false)
      seen.charges++
      if (++seen.tries === 1) await Bun.sleep(firstMs)
      done.set(key, true)
      return Response.json(answer)
    },
  })
  return { api, seen }
}

test("an act with no answer in its try is sent once more with the same Idempotency-Key, gets the first answer replayed and is billed once", async () => {
  const { api, seen } = idempotentModel(400, { op: "TAP", op_prob: 0.9, step: "step 1", point: { x: 1, y: 2 } })
  try {
    const c = new Client(Session.fake(`http://127.0.0.1:${api.port}`), 8_000, 10_000, 350)
    expect((await c.act("goal", "img", "", "", "run1")).op).toBe("TAP")
    expect(seen.keys.length).toBeGreaterThanOrEqual(2)
    expect(new Set(seen.keys).size).toBe(1)
    expect(seen.charges).toBe(1)
    expect(seen.replays).toBe(1)
  } finally {
    api.stop(true)
  }
})

test("an act whose two tries both get no answer says so, with the time waited, and is not sent a third time", async () => {
  const { api, seen } = idempotentModel(5_000, { op: "BACK", op_prob: 0.9, step: "step 1" })
  try {
    const c = new Client(Session.fake(`http://127.0.0.1:${api.port}`), 8_000, 10_000, 200)
    const started = Date.now()
    const error = await c.act("goal", "img", "", "", "run1").catch((e) => e)
    expect(error).toMatchObject({ kind: "unavailable", timedOut: true })
    expect(error.message).toContain("sent twice")
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(seen.charges).toBe(1)
  } finally {
    api.stop(true)
  }
})
