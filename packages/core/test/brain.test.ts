import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { chatActor, chatPlanner, connected, makeShot, resolveBrain, saveCredential, typesafeActor, writeConfig } from "../src/index.ts"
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
  expect(r).toMatchObject({ op: "TAP", opProb: 0.9, step: "step 2", stepText: "Tap WLAN", presentProb: 0.7 })
  expect(r.point!.x).toBeCloseTo(270)
  expect(r.point!.y).toBeCloseTo(643.5)
  expect(last.auth).toBe("Bearer k")
  expect(Object.keys(last.body.questions.step.criteria)).toEqual(["step 1", "step 2", "done", "other"])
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
  reply = chatReply('"hello mac"')
  expect(await planner.plan({ goal: "g", shot, runId: "r", ask: { kind: "type", step: "Type the note" } })).toBe("hello mac")
})

test("a vision model's JSON becomes an action, fenced or not", async () => {
  reply = chatReply('```json\n{"op":"TAP","op_prob":0.8,"step":"step 1","x":500,"y":500,"present_prob":0.9}\n```')
  const r = await chatActor({ id: "openai-compatible", key: "k", baseURL: base, model: "m" }).act({ goal: "g", shot, plan: "1. Tap OK", history: "", runId: "r" })
  expect(r).toMatchObject({ op: "TAP", stepText: "Tap OK", point: { x: 270, y: 585 }, presentProb: 0.9 })
  expect(last.body.messages[1].content[1].image_url.url).toStartWith("data:image/jpeg;base64,")
})

test("the brain is what is connected, the environment first, and manina.json decides between them", () => {
  expect(() => resolveBrain()).toThrow("manina auth login")
  process.env.TYPESAFE_API_KEY = "t"
  expect(resolveBrain()).toMatchObject({ actor: { id: "typesafe" }, planner: undefined })
  saveCredential("deepseek", { type: "key", key: "d" })
  expect(resolveBrain().planner?.id).toBe("deepseek")
  saveCredential("openai-compatible", { type: "key", key: "o", baseURL: base, model: "m" })
  expect(resolveBrain()).toMatchObject({ actor: { id: "typesafe" }, planner: { id: "deepseek" } })
  writeConfig({ actor: "openai-compatible" })
  expect(resolveBrain()).toMatchObject({ actor: { id: "openai-compatible" }, planner: { id: "openai-compatible" } })
  writeConfig({ actor: "openai-compatible", planner: "none" })
  expect(resolveBrain().planner).toBeUndefined()
  writeConfig({ actor: "manina" })
  expect(() => resolveBrain()).toThrow("not connected")
  expect(Object.keys(connected()).sort()).toEqual(["deepseek", "openai-compatible", "typesafe"])
})
