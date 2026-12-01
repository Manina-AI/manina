import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chatActor, chatPlanner, connected, makeShot, readCatalog, readConfig, resolveBrain, saveCredential, splitModel, typesafeActor, writeConfig } from "../src/index.ts"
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
  delete process.env.MANINA_MODELS_URL
})
const base = `http://127.0.0.1:${server.port}`
const shot = await makeShot(png(540, 1170))
const chatReply = (content: string) => ({ choices: [{ message: { content } }] })

beforeEach(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))
  delete process.env.TYPESAFE_API_KEY
  delete process.env.DEEPSEEK_API_KEY
  process.env.MANINA_MODELS_URL = "off"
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
  // Another run starts at the first step.
  reply = { answers: {} }
  expect(await actor.act({ goal: "g", shot, plan, history: "", runId: "r2" })).toMatchObject({ op: "OPEN", step: "step 1" })
})

test("Jev with no box says the thing is not on the screen", async () => {
  reply = { answers: { box: {} } }
  expect(await typesafeActor("k", base).locate({ shot, text: "the camera" })).toMatchObject({ on_screen: false, present_prob: 0 })
})

test("a text model plans, and names the text for a step", async () => {
  const planner = chatPlanner({ id: "deepseek", key: "k", baseURL: base, model: "m" })
  reply = chatReply('1) Open "Notes"\n2) Tap the compose button\n')
  expect(await planner.plan({ goal: "g", shot, runId: "r", ask: { kind: "plan" } })).toBe('1. Open "Notes"\n2. Tap the compose button')
  expect(last.path).toBe("/chat/completions")
  expect(last.body.model).toBe("m")
  expect(last.body).not.toHaveProperty("temperature")
  reply = chatReply('"hello mac"')
  expect(await planner.plan({ goal: "g", shot, runId: "r", ask: { kind: "type", step: "Type the note" } })).toBe("hello mac")
})

test("a vision model's JSON becomes an action, fenced or not", async () => {
  reply = chatReply('```json\n{"op":"TAP","op_prob":0.8,"step":"step 1","x":500,"y":500,"present_prob":0.9}\n```')
  const r = await chatActor({ id: "openai-compatible", key: "k", baseURL: base, model: "m" }).act({ goal: "g", shot, plan: "1. Tap OK", history: "", runId: "r" })
  expect(r).toMatchObject({ op: "TAP", stepText: "Tap OK", point: { x: 270, y: 585 }, presentProb: 0.9 })
  expect(last.body.messages[1].content[1].image_url.url).toStartWith("data:image/jpeg;base64,")
})

test("an Anthropic-style API is asked its own way", async () => {
  reply = { content: [{ type: "text", text: "1. Tap OK" }] }
  const planner = chatPlanner({ id: "anthropic/m", key: "k", baseURL: base + "/v1", model: "m", transport: "anthropic" })
  expect(await planner.plan({ goal: "g", shot, runId: "r", ask: { kind: "plan" } })).toBe("1. Tap OK")
  expect(last).toMatchObject({ path: "/v1/messages", auth: null, body: { model: "m", system: expect.any(String), messages: [{ role: "user" }] } })
})

test("models.dev's list is cut down to what an API key reaches", () => {
  const read = readCatalog({
    acme: { name: "Acme", env: ["ACME_KEY"], npm: "@ai-sdk/openai-compatible", api: "https://acme.test/v1", models: { see: { name: "See", modalities: { input: ["text", "image"], output: ["text"] } }, draw: { modalities: { input: ["text"], output: ["image"] } } } },
    anthropic: { name: "Anthropic", env: ["ANTHROPIC_API_KEY"], npm: "@ai-sdk/anthropic", models: { c: { modalities: { input: ["text"], output: ["text"] } } } },
    cloud: { name: "No root", npm: "@ai-sdk/amazon-bedrock", models: { x: {} } },
  })
  expect(Object.keys(read)).toEqual(["acme", "anthropic"])
  expect(read.acme).toMatchObject({ api: "https://acme.test/v1", transport: "openai", models: { see: { name: "See", vision: true } } })
  expect(read.acme!.models.draw).toBeUndefined()
  expect(read.anthropic).toMatchObject({ api: "https://api.anthropic.com/v1", transport: "anthropic", models: { c: { vision: false } } })
})

test("the brain is what manina.json names, else Manina, TypeSafe and DeepSeek when connected", async () => {
  expect(resolveBrain()).rejects.toThrow("manina auth login")
  process.env.TYPESAFE_API_KEY = "t"
  expect(await resolveBrain()).toMatchObject({ actor: { id: "typesafe" }, planner: undefined })
  saveCredential("deepseek", { type: "api", key: "d" })
  expect((await resolveBrain()).planner?.id).toBe("deepseek/deepseek-chat")
  // A provider of your own, written in manina.json.
  writeConfig({ provider: { mine: { api: base, models: { "org/seer": { vision: true } } } }, actor: "mine/org/seer" })
  expect(resolveBrain()).rejects.toThrow('"mine" is not connected')
  saveCredential("mine", { type: "api", key: "m" })
  const brain = await resolveBrain()
  expect(brain).toMatchObject({ actor: { id: "mine/org/seer" }, planner: { id: "deepseek/deepseek-chat" } })
  reply = chatReply('{"op":"DONE","op_prob":0.9,"step":"done"}')
  await brain.actor.act({ goal: "g", shot, plan: "", history: "", runId: "r" })
  expect(last).toMatchObject({ path: "/chat/completions", auth: "Bearer m", body: { model: "org/seer" } })
  writeConfig({ ...readConfig(), planner: "none" })
  expect((await resolveBrain()).planner).toBeUndefined()
  writeConfig({ actor: "nowhere/model" })
  expect(resolveBrain()).rejects.toThrow('no provider "nowhere"')
  writeConfig({ actor: "manina" })
  expect(resolveBrain()).rejects.toThrow('"manina" is not connected')
  expect(Object.keys(await connected()).sort()).toEqual(["deepseek", "mine", "typesafe"])
  expect(splitModel("openrouter/google/gemini")).toEqual(["openrouter", "google/gemini"])
})
