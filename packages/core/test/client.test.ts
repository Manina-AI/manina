import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CHECK, CHECK_AGAIN, CHECK_BOUNCING, Client, isDonePlan, Session, credential, credentials, removeCredential, saveCredential } from "../src/index.ts"

// The settings folder this file was started with, put back after every test (one that fails too): a test that
// sets its own leaves neither it nor an unset one (the real folder) to the tests after it.
import { afterEach } from "bun:test"
const configBefore = process.env.MANINA_CONFIG_DIR
afterEach(() => {
  if (configBefore === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = configBefore
})

const seen: { method: string; path: string; auth: string | null; body: any }[] = []
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname
    seen.push({ method: req.method, path, auth: req.headers.get("authorization"), body: await req.json().catch(() => null) })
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
  expect(await client.plan("goal", "img", "run1", { kind: "plan" })).toBe("1. Open Settings\n2. Tap WLAN")
  expect(seen.at(-1)).toMatchObject({ method: "POST", auth: "Bearer test", body: { goal: "goal", kind: "plan", run_id: "run1" } })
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
  await client.plan("goal", "img", "run1", { kind: "check", plan: "1. x", ways: " A wheel is typed." })
  expect(seen.at(-1)!.body.history).toBe(CHECK + " A wheel is typed.")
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

test("an action is read", async () => {
  expect((await client.act("goal", "img", "", "", "run1")).op).toBe("BACK")
  expect(seen.at(-1)!.body).toMatchObject({ plan: null, history: null })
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
