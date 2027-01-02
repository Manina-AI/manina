import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chatActor, chatPlanner, credential, readConfig, findModel, listModels, listProviders, makeShot, resolveBrain, saveCredential, saveKey, splitModel, typesafeActor, writeConfig, type Say } from "../src/index.ts"
import { sayWith } from "../src/brain/chat.ts"
import { models } from "../src/models.ts"
import { codeOf } from "../src/stats.ts"
import { png } from "./png.ts"

let last: any
let reply: any
let responseStatus = 200
let calls = 0
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    last = { path: new URL(req.url).pathname, auth: req.headers.get("authorization"), body: await req.json() }
    calls++
    return Response.json(reply, { status: responseStatus })
  },
})
// The settings folder this file was started with: put back when it is done, never left unset.
const configBefore = process.env.MANINA_CONFIG_DIR
afterAll(() => {
  server.stop(true)
  delete process.env.TYPESAFE_API_KEY
  if (configBefore === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = configBefore
})
const base = `http://127.0.0.1:${server.port}`
const shot = await makeShot(png(540, 1170))

beforeEach(() => {
  responseStatus = 200
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
  delete process.env.TYPESAFE_API_KEY
  delete process.env.DEEPSEEK_API_KEY
})

test("Jev's answers become an action in the upload's pixels", async () => {
  reply = {
    answers: {
      step: { choice: "step 2", probabilities: { "step 2": 0.8 } },
      operation: { choice: "TAP", probabilities: { TAP: 0.9 } },
      box_now: { box: { left: 0.4, top: 0.5, right: 0.6, bottom: 0.6 }, confidence: 0.7 },
    },
  }
  const r = await typesafeActor("k", base).act({ goal: "g", shot, plan: "1. Open Settings\n2. Tap WLAN", history: "", runId: "r" })
  // The operation is as sure as its place: 0.9 for a tap whose box is 0.7.
  expect(r).toMatchObject({ op: "TAP", opProb: 0.7, step: "step 2", stepText: "Tap WLAN", presentProb: 0.7 })
  // Jev's own choice, of the op and of the step: neither taken from the plan.
  expect([r.fromPlan, r.stepFromPlan]).toEqual([undefined, undefined])
  expect(r.point!.x).toBeCloseTo(270)
  expect(r.point!.y).toBeCloseTo(643.5)
  expect(last.auth).toBe("Bearer k")
  expect(Object.keys(last.body.questions.step.criteria)).toEqual(["step 1", "step 2", "done", "other"])
})

test("when Jev is unsure, the plan's own order and words decide", async () => {
  const actor = typesafeActor("k", base)
  const plan = '1. Open "设置"\n2. Tap 通用'
  // Lost on a sheet that covers the screen: the step that is due says to open an app.
  reply = { answers: { step: { choice: "other", probabilities: { other: 0.6 } }, operation: { choice: "WAIT", probabilities: { WAIT: 0.5 } } } }
  expect(await actor.act({ goal: "g", shot, plan, history: "", runId: "r1" })).toMatchObject({ op: "OPEN", opProb: 0.7, step: "step 1", stepText: 'Open "设置"', fromPlan: true, stepFromPlan: true })
  // A guessed step does not move the plan; the tap is found by its name, in one more question.
  reply = { answers: { step: { choice: "step 1", probabilities: { "step 1": 0.3 } }, operation: { choice: "TAP", probabilities: { TAP: 0.4 } }, box: { box: { left: 0, top: 0, right: 0.2, bottom: 0.2 }, confidence: 0.8 } } }
  const tap = await actor.act({ goal: "g", shot, plan, history: "", runId: "r1" })
  expect(tap).toMatchObject({ op: "TAP", step: "step 2", stepText: "Tap 通用", point: { x: 54, y: 117 }, presentProb: 0.8 })
  expect(last.body.questions.box.instructions).toContain("通用")
  // Every step was carried out.
  expect(await actor.act({ goal: "g", shot, plan, history: "", runId: "r1" })).toMatchObject({ op: "DONE", step: "done" })
  // The goal changed under the same plan (the person sent a message): Jev is asked again, from the first step.
  last = undefined
  reply = { answers: {} }
  expect(await actor.act({ goal: "g\n- and the second one too", shot, plan, history: "", runId: "r1" })).toMatchObject({ op: "OPEN", step: "step 1" })
  expect(last.body.state.task).toStartWith("g\n- and the second one too")
  // Another run starts at the first step.
  reply = { answers: {} }
  expect(await actor.act({ goal: "g", shot, plan, history: "", runId: "r2" })).toMatchObject({ op: "OPEN", step: "step 1" })
})

test("Jev with no box says the thing is not on the screen", async () => {
  reply = { answers: { box: {} } }
  expect(await typesafeActor("k", base).locate({ shot, text: "the camera" })).toMatchObject({ on_screen: false, present_prob: 0 })
})

/** A model that answers with what the test put in `answer`, and keeps what it was asked. */
let answer = ""
let asked: { system: string; user: string; image?: string } | undefined
const say: Say = async (system, user, image) => ((asked = { system, user, image }), answer)

test("a text model plans, and names the text for a step", async () => {
  const planner = chatPlanner("deepseek/m", say)
  answer = '1) Open "Notes"\n2) Tap the compose button\n'
  expect(await planner.plan({ goal: "g", shot, runId: "r", ask: { kind: "plan" } })).toBe('1. Open "Notes"\n2. Tap the compose button')
  expect(asked).toMatchObject({ user: "g", image: undefined })
  answer = '"hello mac"'
  expect(await planner.plan({ goal: "g", shot, runId: "r", ask: { kind: "type", step: "Type the note" } })).toBe("hello mac")
})

test("a vision model's JSON becomes an action, fenced or not", async () => {
  answer = '```json\n{"op":"TAP","op_prob":0.8,"step":"step 1","x":500,"y":500,"present_prob":0.9}\n```'
  const r = await chatActor("lab/seer", say).act({ goal: "g", shot, plan: "1. Tap OK", history: "", runId: "r" })
  expect(r).toMatchObject({ op: "TAP", stepText: "Tap OK", point: { x: 270, y: 585 }, presentProb: 0.9 })
  expect(asked!.image).toBe(shot.base64)
})

test("a provider returning a JSON error distinguishes a refusal from a retried rate limit", async () => {
  const say = sayWith(models(), { ...findModel("google", "test")!, baseUrl: base }, "test")
  for (const [status, code, retries] of [[400, "model_refused", 0], [429, "model_rate_limited", 2]] as const) {
    responseStatus = status
    reply = { error: { code: status, message: "refused" } }
    calls = 0
    const error = await say("test", "test").catch((e) => e)
    expect(codeOf(error)).toMatchObject({ code, status, retries })
    expect(calls).toBe(retries + 1)
  }
})

test("providers and models are pi-ai's, as chosen here, and a provider of your own is added from manina.json", async () => {
  const providers = await listProviders()
  const ids = providers.map((p) => p.id)
  expect(ids).toEqual(expect.arrayContaining(["openai", "anthropic", "google", "deepseek", "typesafe", "openrouter", "moonshotai-cn", "vercel-ai-gateway"]))
  expect(ids).not.toContain("amazon-bedrock")
  expect(ids).not.toContain("github-copilot")
  expect(providers.find((p) => p.id === "deepseek")).toMatchObject({ connected: false })
  await saveKey("deepseek", "d")
  expect((await listProviders()).find((p) => p.id === "deepseek")).toMatchObject({ connected: true })
  expect(saveKey("nowhere", "k")).rejects.toThrow('no provider "nowhere"')
  expect((await listModels("anthropic")).every((m) => m.id.startsWith("anthropic/") && m.vision)).toBe(true)
  writeConfig({ provider: { mine: { api: base, models: { "org/seer": { vision: true }, plain: {} } } } })
  expect(await listModels("mine")).toEqual([{ id: "mine/org/seer", name: "org/seer", vision: true, chat: true }, { id: "mine/plain", name: "plain", vision: false, chat: true }])
  // A model the catalogue does not have yet is still that provider's.
  expect(findModel("deepseek", "deepseek-next")).toMatchObject({ id: "deepseek-next", provider: "deepseek", api: "openai-completions" })
  expect(findModel("nowhere", "m")).toBeUndefined()
})

test("the brain is what manina.json names, else Manina, TypeSafe and DeepSeek when connected", async () => {
  expect(resolveBrain()).rejects.toThrow("manina login")
  process.env.TYPESAFE_API_KEY = "t"
  expect(await resolveBrain()).toMatchObject({ actor: { id: "typesafe" }, planner: undefined })
  await saveKey("deepseek", "d")
  expect((await resolveBrain()).planner?.id).toStartWith("deepseek/")
  // An API elsewhere needs its key; one on this computer (llama-server) is connected without one.
  writeConfig({ provider: { mine: { api: "https://models.example/v1", models: { "org/seer": { vision: true } } } }, actor: "mine/org/seer" })
  expect(resolveBrain()).rejects.toThrow('"mine" is not connected')
  writeConfig({ provider: { mine: { api: base, models: { "org/seer": { vision: true } } } }, actor: "mine/org/seer" })
  expect((await listProviders()).find((p) => p.id === "mine")).toMatchObject({ connected: true })
  expect(await resolveBrain()).toMatchObject({ actor: { id: "mine/org/seer" }, planner: { id: expect.stringMatching(/^deepseek\//), sees: false } })
  await saveKey("mine", "m")
  // The planner is shown the screen for a check only when it is the very model the actor shows it to.
  writeConfig({ ...readConfig(), planner: "mine/org/seer" })
  expect((await resolveBrain()).planner).toMatchObject({ id: "mine/org/seer", sees: true })
  writeConfig({ ...readConfig(), planner: "none" })
  expect((await resolveBrain()).planner).toBeUndefined()
  // A model that cannot take pictures would be sent the words alone: refused as the actor.
  writeConfig({ ...readConfig(), provider: { mine: { api: base, models: { plain: {} } } }, actor: "mine/plain" })
  expect(resolveBrain()).rejects.toThrow('"mine/plain" does not take pictures')
  writeConfig({ actor: "nowhere/model" })
  expect(resolveBrain()).rejects.toThrow('no provider "nowhere"')
  writeConfig({ actor: "manina" })
  expect(resolveBrain()).rejects.toThrow('"manina" is not connected')
  expect(splitModel("openrouter/google/gemini")).toEqual(["openrouter", "google/gemini"])
})

/**
 * An access token shaped like ChatGPT's: the account's id is read from its claims, which are written in the
 * URL-safe base64 a token uses. The name in it makes the encoding hold a "-" or a "_".
 */
const chatgptToken = (account: string, tag: string) => `h.${Buffer.from(JSON.stringify({ name: "吴?>~", "https://api.openai.com/auth": { chatgpt_account_id: account }, tag })).toString("base64url")}.s`

/** ChatGPT's addresses, answered here: renewals (counted, and as slow as asked) and one model answer. */
function chatgpt(renewalMs = 0) {
  const real = globalThis.fetch
  // pi-ai tries ChatGPT's WebSocket first, then the stream over fetch answered here: sent to a proxy at a port
  // nothing listens on, the WebSocket fails at once instead of reaching out to chatgpt.com.
  const proxy = { https_proxy: process.env.https_proxy, HTTPS_PROXY: process.env.HTTPS_PROXY, no_proxy: process.env.no_proxy, NO_PROXY: process.env.NO_PROXY }
  for (const name of Object.keys(proxy)) delete process.env[name]
  process.env.https_proxy = "http://127.0.0.1:9"
  const calls: { url: string; auth: string | null; body: string }[] = []
  let renewals = 0
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input as any, init)
    const url = request.url
    calls.push({ url, auth: request.headers.get("authorization"), body: await request.text() })
    if (url === "https://auth.openai.com/oauth/token") {
      const n = ++renewals
      await Bun.sleep(renewalMs)
      return Response.json({ access_token: chatgptToken("acct", "new" + n), refresh_token: "refresh-" + (n + 1), expires_in: 3600 })
    }
    const events = [
      { type: "response.output_item.added", item: { type: "message", id: "m", role: "assistant", content: [] } },
      { type: "response.content_part.added", part: { type: "output_text", text: "" } },
      { type: "response.output_text.delta", delta: "1. Open Settings" },
      { type: "response.output_item.done", item: { type: "message", id: "m", role: "assistant", content: [{ type: "output_text", text: "1. Open Settings" }] } },
      { type: "response.completed", response: { status: "completed", usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
    ]
    return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } })
  }) as typeof fetch
  const restore = () => {
    globalThis.fetch = real
    for (const [name, value] of Object.entries(proxy)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
  return { calls, renewals: () => renewals, [Symbol.dispose]: restore }
}

const expired = () => saveCredential("openai-codex", { type: "oauth", access: chatgptToken("acct", "old"), refresh: "refresh-1", expires: Date.now() - 60_000, accountId: "acct" })

test("OpenAI Codex is signed in to, not given a key: its models see, they are called with the access token, and an expired one is renewed and kept", async () => {
  expect(chatgptToken("acct", "old").split(".")[1]).toMatch(/[-_]/)
  const listed = async () => (await listProviders()).find((p) => p.id === "openai-codex")!
  expect(await listed()).toMatchObject({ name: "OpenAI Codex", connected: false, signIn: true })
  // the one a key connects is named for that, under the id it had
  expect((await listProviders()).find((p) => p.id === "openai")).toMatchObject({ name: "OpenAI API key" })
  // the other providers pi-ai could sign in to stay key providers here
  for (const id of ["openai", "anthropic", "openrouter", "xai"]) expect((await listProviders()).find((p) => p.id === id)!.signIn).toBeUndefined()
  // what a sign-in leaves in auth.json, with an access token that ran out a minute ago
  expired()
  expect(await listed()).toMatchObject({ connected: true, detail: "OAuth" })
  // a key is refused, and the sign-in is still there
  expect(saveKey("openai-codex", "k")).rejects.toThrow('"openai-codex" takes no key: sign in with `manina login openai-codex`')
  expect(credential("openai-codex")).toMatchObject({ type: "oauth", refresh: "refresh-1" })
  const models = await listModels("openai-codex")
  expect(models.length).toBeGreaterThan(0)
  expect(models.every((m) => m.vision && m.chat && m.id.startsWith("openai-codex/"))).toBe(true)
  writeConfig({ actor: models[0]!.id, planner: models[0]!.id })
  using net = chatgpt()
  expect(await (await resolveBrain()).planner!.plan({ goal: "Open Settings", shot, runId: "r", ask: { kind: "plan" } })).toBe("1. Open Settings")
  const { calls } = net
  // renewed first, from the refresh token, and the renewed tokens are what auth.json now holds
  expect(calls[0]).toMatchObject({ url: "https://auth.openai.com/oauth/token" })
  expect(new URLSearchParams(calls[0]!.body).get("refresh_token")).toBe("refresh-1")
  expect(credential("openai-codex")).toMatchObject({ type: "oauth", access: chatgptToken("acct", "new1"), refresh: "refresh-2", accountId: "acct" })
  // then the model is asked at ChatGPT's own address, with the new access token
  expect(calls[1]!.url).toStartWith("https://chatgpt.com/backend-api/")
  expect(calls[1]!.auth).toBe("Bearer " + chatgptToken("acct", "new1"))
})
