import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createModels, fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-ai"
import { answerAbout, chatActor, chatPlanner, findModel, listModels, listProviders, makeShot, readConfig, resolveBrain, saveKey, sayWith, splitModel, typesafeActor, writeConfig, type Say } from "../src/index.ts"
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

test("a pi-ai model is asked with the picture, and its text is the answer", async () => {
  const faux = fauxProvider()
  const collection = createModels()
  collection.setProvider(faux.provider)
  faux.setResponses([fauxAssistantMessage([fauxText(" 1. Tap OK \n")])])
  expect(await sayWith(collection, faux.getModel())("system", "user", shot.base64)).toBe("1. Tap OK")
})

test("providers and models are pi-ai's, and a provider of your own is added from manina.json", async () => {
  const providers = await listProviders()
  expect(providers.map((p) => p.id)).toEqual(expect.arrayContaining(["openai", "anthropic", "google", "deepseek", "typesafe", "openrouter"]))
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

test("the providers offered are the ones chosen here, and Jev-style models can be added in manina.json", async () => {
  const ids = (await listProviders()).map((p) => p.id)
  expect(ids).toEqual(expect.arrayContaining(["typesafe", "openai", "moonshotai-cn", "vercel-ai-gateway"]))
  expect(ids).not.toContain("amazon-bedrock")
  expect(ids).not.toContain("github-copilot")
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
  const qwen = "openrouter/qwen/qwen3-vl-235b-a22b-instruct"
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
  expect(asked!.body).toMatchObject({ model: "qwen/qwen3-vl-235b-a22b-instruct", messages: expect.any(Array) })
  // A model pi-ai lists there as one that looks at a screen is not taken for a chat model nobody has listed yet.
  writeConfig({ actor: "openrouter/typesafe/jev-1.14" })
  expect(resolveBrain()).rejects.toThrow("cannot be used here")
  writeConfig({ actor: "openrouter/black-forest-labs/flux-3-image" })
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
  expect(await resolveBrain()).toMatchObject({ actor: { id: "mine/org/seer" }, planner: { id: expect.stringMatching(/^deepseek\//) } })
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

test("a brain keeps the address and the key it was put together with: the actor and the model that answers are one connection, whatever is saved later", async () => {
  writeConfig({ provider: { mine: { api: "https://first.test/v1", models: { seer: { vision: true } } } }, actor: "mine/seer", planner: "none" })
  await saveKey("mine", "key-one")
  const brain = await resolveBrain()
  // while the run goes on, the same name is pointed elsewhere and given another key
  writeConfig({ provider: { mine: { api: "https://second.test/v1", models: { seer: { vision: true } } } }, actor: "mine/seer", planner: "none" })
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
    await answerAbout(brain.answerer!.say, "Goal: g", "how far?", shot.base64)
    // a brain put together now is the new connection
    await (await resolveBrain()).actor.act({ goal: "g", shot, plan: "1. g", history: "", runId: "r2" })
  } finally {
    globalThis.fetch = real
  }
  expect(calls).toEqual([
    { url: "https://first.test/v1/chat/completions", auth: "Bearer key-one" },
    { url: "https://first.test/v1/chat/completions", auth: "Bearer key-one" },
    { url: "https://second.test/v1/chat/completions", auth: "Bearer key-two" },
  ])
})
