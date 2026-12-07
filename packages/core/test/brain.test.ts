import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai"
import { json } from "../src/brain/chat.ts"
import { answerAbout, chatActor, chatPlanner, credential, credentialStore, findModel, forget, listModels, listProviders, makeShot, models, readConfig, resolveBrain, saveCredential, saveKey, sayWith, scrub, splitModel, typesafeActor, writeConfig, type Say, type Spent } from "../src/index.ts"
import { png } from "./png.ts"

let last: any
let reply: any
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    last = { path: new URL(req.url).pathname, auth: req.headers.get("authorization"), body: await req.json() }
    return Response.json(reply)
  },
})
afterAll(() => {
  server.stop(true)
  delete process.env.TYPESAFE_API_KEY
  delete process.env.MANINA_CONFIG_DIR
})
const base = `http://127.0.0.1:${server.port}`
const shot = await makeShot(png(540, 1170))
const chatReply = (content: string) => ({ choices: [{ message: { content } }] })

beforeEach(() => {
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
  expect(await actor.act({ goal: "g", shot, plan, history: "", runId: "r1" })).toMatchObject({ op: "OPEN", opProb: 0.7, step: "step 1", stepText: 'Open "设置"' })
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

test("the JSON in a model's answer is read whatever is said around it", () => {
  // what gpt-6-luna answered on a real run, and what stopped the run before this was read
  expect(json('{"op":"SWIPE_DOWN","op_prob":0.87,"step":"step 1","present_prob":0.97} I can’t access response JSON? Must JSON only. {see} plan')).toEqual({ op: "SWIPE_DOWN", op_prob: 0.87, step: "step 1", present_prob: 0.97 })
  expect(json('Sure:\n```json\n{"x": 1, "note": "a } in a string, and a \\" too"}\n```')).toEqual({ x: 1, note: 'a } in a string, and a " too' })
  expect(json('{not json} then {"x": {"y": 2}}')).toEqual({ x: { y: 2 } })
  expect(() => json("no object here")).toThrow("not JSON")
})

test("a pi-ai model is asked with the picture, and its text is the answer", async () => {
  const faux = fauxProvider()
  const collection = createModels()
  collection.setProvider(faux.provider)
  faux.setResponses([fauxAssistantMessage([fauxText(" 1. Tap OK \n")])])
  expect(await sayWith(collection, faux.getModel())("system", "user", shot.base64)).toBe("1. Tap OK")
})

test("the tokens a pi-ai model used and their cost are told as they came, after the answer is read, also when the call failed after using some", async () => {
  const faux = fauxProvider()
  const usage = (total: number, totalFromProvider?: boolean) => ({ input: 1200, output: 40, cacheRead: 300, cacheWrite: 0, totalTokens: 1540, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total, ...(totalFromProvider === undefined ? {} : { totalFromProvider }) } })
  const replies = [
    { ...fauxAssistantMessage("1. Tap OK"), usage: usage(0.00042, true) },
    { ...fauxAssistantMessage("", { stopReason: "error", errorMessage: "500 the provider broke" }), usage: usage(0.0001) },
  ]
  const collection = { complete: async () => replies.shift()! } as unknown as ReturnType<typeof createModels>
  const told: Spent[] = []
  const say = sayWith(collection, faux.getModel())
  expect(await say("system", "user", undefined, undefined, (spent) => told.push(spent))).toBe("1. Tap OK")
  await expect(say("system", "user", undefined, undefined, (spent) => told.push(spent))).rejects.toThrow("the provider broke")
  expect(told).toEqual([
    { tokens: { input: 1200, output: 40, cacheRead: 300, cacheWrite: 0, usd: 0.00042, fromProvider: true } },
    { tokens: { input: 1200, output: 40, cacheRead: 300, cacheWrite: 0, usd: 0.0001, fromProvider: undefined } },
  ])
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

test("Jev-style models can be added in manina.json", async () => {
  expect(await listModels("typesafe")).toEqual([{ id: "typesafe/jev-latest", name: "Jev", vision: true, chat: false }])
  // A model of your own that looks at a screen the way Jev does: asked at its own root, by its own name.
  writeConfig({ provider: { lab: { api: base + "/v9", npm: "typesafe-system-one", models: { "seer-2": {} } } }, actor: "lab/seer-2" })
  expect(await listModels("lab")).toEqual([{ id: "lab/seer-2", name: "seer-2", vision: true, chat: false }])
  await saveKey("lab", "L")
  const brain = await resolveBrain()
  expect(brain.actor.id).toBe("lab/seer-2")
  reply = { answers: { box: { box: { left: 0, top: 0, right: 0.2, bottom: 0.2 }, confidence: 0.9 } } }
  expect(await brain.actor.locate({ shot, text: "the button" })).toMatchObject({ on_screen: true, present_prob: 0.9 })
  expect(last).toMatchObject({ path: "/v9/systemone", auth: "Bearer L", body: { model: "seer-2" } })
  // A model its list does not have, or with no list at all, is asked for by the name given.
  writeConfig({ provider: { lab: { api: base + "/v9", npm: "typesafe-system-one" } }, actor: "lab/next" })
  await (await resolveBrain()).actor.locate({ shot, text: "the button" })
  expect(last).toMatchObject({ path: "/v9/systemone", body: { model: "next" } })
})

test("a chat provider's model is asked as chat, though pi-ai lists screen models under that provider", async () => {
  // Models from pi-ai's catalogue, whichever it lists now: one asked as OpenAI chat that takes pictures, one that
  // looks at a screen, one that makes pictures.
  const vision = models().getModels("openrouter").find((m) => m.api === "openai-completions" && m.input.includes("image"))!
  const screen = models().getModelsOfType("classifier", "openrouter")[0]!
  const painter = models().getModelsOfType("image", "openrouter")[0]!
  const qwen = "openrouter/" + vision.id
  const listed = await listModels("openrouter")
  expect(listed.map((m) => m.id)).toContain(qwen)
  expect(listed.every((m) => m.chat)).toBe(true)
  expect((await listProviders()).find((p) => p.id === "openrouter")!.models).toBe(listed.length)
  writeConfig({ actor: qwen, planner: "none" })
  await saveKey("openrouter", "o")
  const real = globalThis.fetch
  let asked: { url: string; body: any } | undefined
  const events = [{ choices: [{ delta: { content: '{"x":500,"y":500,"present_prob":0.9}' } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }, "[DONE]"]
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    asked = { url: String(input instanceof Request ? input.url : input), body: JSON.parse(String(init?.body ?? (await (input as Request).text()))) }
    return new Response(events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } })
  }) as typeof fetch
  try {
    expect(await (await resolveBrain()).actor.locate({ shot, text: "the button" })).toMatchObject({ on_screen: true, point: { x: 270, y: 585 } })
  } finally {
    globalThis.fetch = real
  }
  expect(asked!.url).toEndWith("/chat/completions")
  expect(asked!.body).toMatchObject({ model: vision.id, messages: expect.any(Array) })
  // A model pi-ai lists there as one that looks at a screen is not taken for a chat model nobody has listed yet.
  writeConfig({ actor: "openrouter/" + screen.id })
  expect(resolveBrain()).rejects.toThrow("cannot be used here")
  writeConfig({ actor: "openrouter/" + painter.id })
  expect(resolveBrain()).rejects.toThrow("makes pictures")
})

test("the brain is what manina.json names, else Manina, TypeSafe and DeepSeek when connected", async () => {
  expect(resolveBrain()).rejects.toThrow("manina auth login")
  process.env.TYPESAFE_API_KEY = "t"
  expect(await resolveBrain()).toMatchObject({ actor: { id: "typesafe" }, planner: undefined })
  await saveKey("deepseek", "d")
  expect((await resolveBrain()).planner?.id).toStartWith("deepseek/")
  writeConfig({ provider: { mine: { api: base, models: { "org/seer": { vision: true } } } }, actor: "mine/org/seer" })
  expect(resolveBrain()).rejects.toThrow('"mine" is not connected')
  await saveKey("mine", "m")
  expect(await resolveBrain()).toMatchObject({ actor: { id: "mine/org/seer" }, planner: { id: expect.stringMatching(/^deepseek\//), sees: false } })
  // The planner is shown the screen for a check only when it is the very model the actor shows it to.
  writeConfig({ ...readConfig(), planner: "mine/org/seer" })
  expect((await resolveBrain()).planner).toMatchObject({ id: "mine/org/seer", sees: true })
  writeConfig({ ...readConfig(), planner: "none" })
  expect((await resolveBrain()).planner).toBeUndefined()
  writeConfig({ actor: "nowhere/model" })
  expect(resolveBrain()).rejects.toThrow('no provider "nowhere"')
  writeConfig({ actor: "manina" })
  expect(resolveBrain()).rejects.toThrow('"manina" is not connected')
  expect(splitModel("openrouter/google/gemini")).toEqual(["openrouter", "google/gemini"])
})

test("the brain names the model that answers a question about a run: the actor with the screen when it is a chat model, else the planner or DeepSeek without it; never Manina or Jev", async () => {
  const answerer = async () => (await resolveBrain()).answerer
  // Jev alone: nobody answers in words
  process.env.TYPESAFE_API_KEY = "t"
  expect(await answerer()).toBeUndefined()
  // DeepSeek when connected, as the planner it then is: it takes pictures, but the screen does not go to it during a run, so not for this either
  await saveKey("deepseek", "d")
  expect(await answerer()).toMatchObject({ id: expect.stringMatching(/^deepseek\//), vision: false })
  // with no planner, DeepSeek still answers from the steps
  writeConfig({ planner: "none" })
  expect(await answerer()).toMatchObject({ id: expect.stringMatching(/^deepseek\//), vision: false })
  // the planner named answers, without the screen
  writeConfig({ provider: { mine: { api: base, models: { seer: { vision: true }, talker: {} } } }, planner: "mine/seer" })
  await saveKey("mine", "m")
  expect(await answerer()).toMatchObject({ id: "mine/seer", vision: false })
  // the actor answers first, with the screen when it takes pictures
  writeConfig({ ...readConfig(), actor: "mine/seer", planner: "mine/talker" })
  expect(await answerer()).toMatchObject({ id: "mine/seer", vision: true })
  writeConfig({ ...readConfig(), actor: "mine/talker" })
  expect(await answerer()).toMatchObject({ id: "mine/talker", vision: false })
  // the question goes with the progress, and the picture when there is one
  const said: unknown[][] = []
  const say: Say = async (...args) => (said.push(args), "two steps in")
  expect(await answerAbout(say, "Goal: g", "how far?", "abc")).toBe("two steps in")
  expect(said[0]!.slice(1)).toEqual(["Goal: g\n\nQuestion: how far?", "abc", undefined])
})

test("the actor, its completion check and its answers use one connection even if the provider changes while the brain is being built", async () => {
  writeConfig({ provider: { mine: { api: "https://first.test/v1", models: { seer: { vision: true } } } }, actor: "mine/seer", planner: "mine/seer" })
  await saveKey("mine", "key-one")
  const building = resolveBrain()
  // The actor's model has been selected, and its credential is still being resolved.
  writeConfig({ provider: { mine: { api: "https://second.test/v1", models: { seer: { vision: true } } } }, actor: "mine/seer", planner: "none" })
  const brain = await building
  await saveKey("mine", "key-two")
  const real = globalThis.fetch
  const calls: { url: string; auth: string | null }[] = []
  const events = [{ choices: [{ delta: { content: '{"op":"DONE","op_prob":1,"step":"done"}' } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }, "[DONE]"]
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input as any, init)
    calls.push({ url: request.url, auth: request.headers.get("authorization") })
    return new Response(events.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } })
  }) as typeof fetch
  try {
    await brain.actor.act({ goal: "g", shot, plan: "1. g", history: "", runId: "r" })
    await brain.planner!.plan({ goal: "g", shot, runId: "r", ask: { kind: "check" } })
    await answerAbout(brain.answerer!.say, "Goal: g", "how far?", shot.base64)
    // a brain put together now is the new connection
    await (await resolveBrain()).actor.act({ goal: "g", shot, plan: "1. g", history: "", runId: "r2" })
  } finally {
    globalThis.fetch = real
  }
  expect(calls).toEqual([
    { url: "https://first.test/v1/chat/completions", auth: "Bearer key-one" },
    { url: "https://first.test/v1/chat/completions", auth: "Bearer key-one" },
    { url: "https://first.test/v1/chat/completions", auth: "Bearer key-one" },
    { url: "https://second.test/v1/chat/completions", auth: "Bearer key-two" },
  ])
})

/**
 * An access token shaped like ChatGPT's: the account's id is read from its claims, which are written in the
 * URL-safe base64 a token uses. The name in it makes the encoding hold a "-" or a "_".
 */
const chatgptToken = (account: string, tag: string) => `h.${Buffer.from(JSON.stringify({ name: "吴?>~", "https://api.openai.com/auth": { chatgpt_account_id: account }, tag })).toString("base64url")}.s`

/** ChatGPT's addresses, answered here: renewals (counted, and as slow as asked) and one model answer. */
function chatgpt(renewalMs = 0) {
  const real = globalThis.fetch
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
  return { calls, renewals: () => renewals, [Symbol.dispose]: () => void (globalThis.fetch = real) }
}

const expired = () => saveCredential("openai-codex", { type: "oauth", access: chatgptToken("acct", "old"), refresh: "refresh-1", expires: Date.now() - 60_000, accountId: "acct" })

test("OpenAI Codex is signed in to, not given a key: its models see, they are called with the access token, and an expired one is renewed and kept", async () => {
  expect(chatgptToken("acct", "old").split(".")[1]).toMatch(/[-_]/)
  const listed = async () => (await listProviders()).find((p) => p.id === "openai-codex")!
  expect(await listed()).toMatchObject({ name: "OpenAI Codex", connected: false, signIn: true })
  // the other providers pi-ai could sign in to stay key providers here
  for (const id of ["openai", "anthropic", "openrouter", "xai"]) expect((await listProviders()).find((p) => p.id === id)!.signIn).toBeUndefined()
  // what a sign-in leaves in auth.json, with an access token that ran out a minute ago
  expired()
  expect(await listed()).toMatchObject({ connected: true, detail: "OAuth" })
  // a key is refused, and the sign-in is still there
  expect(saveKey("openai-codex", "k")).rejects.toThrow('"openai-codex" takes no key: sign in with `manina auth login openai-codex`')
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

test("a credential changes one turn at a time: two calls renew once, and a sign-out beside a renewal stays a sign-out", async () => {
  expired()
  const all = models()
  {
    using net = chatgpt(100)
    const [one, two] = await Promise.all([all.getAuth("openai-codex"), all.getAuth("openai-codex")])
    expect(net.renewals()).toBe(1)
    expect(one!.auth.apiKey).toBe(two!.auth.apiKey)
    expect(credential("openai-codex")).toMatchObject({ refresh: "refresh-2" })
  }
  expired()
  {
    using net = chatgpt(100)
    const renewing = all.getAuth("openai-codex")
    await Bun.sleep(20)
    // signed out while the renewal is on its way: it waits its turn, and what it removes stays removed
    expect(await forget("openai-codex")).toBe(true)
    await renewing
    expect(net.renewals()).toBe(1)
    expect(credential("openai-codex")).toBeUndefined()
    expect((await listProviders()).find((p) => p.id === "openai-codex")!.connected).toBe(false)
  }
})

test("what went wrong with a sign-in or a renewal is told without what the provider answered, tokens of any shape with it", async () => {
  expect(scrub(`OpenAI Codex token exchange response missing fields: {"access_token":"${chatgptToken("acct", "x")}","refresh_token":"rt_short"}`)).toBe("OpenAI Codex token exchange response missing fields")
  expect(scrub("OpenAI Codex token refresh failed (401): refresh token rt_short was revoked")).toBe("OpenAI Codex token refresh failed (401)")
  expect(scrub("port 1455 on this computer is in use")).toBe("port 1455 on this computer is in use")
  expect(scrub("sk-proj-abcdefghijklmnopqrstuvwxyz012345")).toBe("…")
  // a renewal that fails in the middle of a run: the run's error has nothing of the answer in it
  expired()
  const [first] = await listModels("openai-codex")
  writeConfig({ actor: first!.id, planner: "none" })
  const real = globalThis.fetch
  globalThis.fetch = (async () => new Response("refresh token rt_short was revoked", { status: 401 })) as unknown as typeof fetch
  try {
    const error = await (await resolveBrain()).actor.act({ goal: "g", shot, plan: "1. g", history: "", runId: "r" }).catch((e) => e)
    expect(error.message).not.toContain("rt_short")
    expect(error.message).toContain("sign in again: manina auth login")
  } finally {
    globalThis.fetch = real
  }
})

test("a sign-in that was stopped while it waited its turn to be kept is not kept", async () => {
  expired()
  const stop = new AbortController()
  using net = chatgpt(150)
  // a renewal holds the provider's turn
  const renewing = models().getAuth("openai-codex")
  await Bun.sleep(20)
  // what a sign-in would keep waits behind it, and the sign-in is stopped before its turn comes
  const kept = credentialStore.modify("openai-codex", async () => ({ type: "oauth", access: "a", refresh: "from-the-stopped-sign-in", expires: Date.now() + 3600_000 }), { signal: stop.signal }).catch((e) => e)
  stop.abort()
  await renewing
  expect(await kept).toMatchObject({ message: "stopped" })
  expect(net.renewals()).toBe(1)
  expect(credential("openai-codex")).toMatchObject({ refresh: "refresh-2" })
})
