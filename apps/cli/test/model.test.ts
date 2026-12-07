import { expect, test } from "bun:test"
import type { Connection } from "@manina/client"
import type { AuthState } from "@manina/contracts"
import { UsageError } from "../src/args.ts"
import { auth } from "../src/auth.ts"
import { choices, model } from "../src/model.ts"
import { Output } from "../src/output.ts"

const state = (config: AuthState["config"] = {}): AuthState => ({
  providers: [
    { id: "manina", name: "Manina", method: "browser", connected: true },
    { id: "mine", name: "Mine", method: "key", connected: true },
    { id: "other", name: "Other", method: "key", connected: false },
  ],
  config,
})
const models = [
  { id: "mine/seer", name: "Seer", vision: true, chat: true },
  { id: "mine/talker", name: "Talker", vision: false, chat: true },
]

test("the actor and the planner are each chosen from Manina and the models of what is connected", () => {
  expect(choices("actor", state({ actor: "mine/seer" }), models)).toEqual([
    { value: "manina", label: "Manina", hint: "your Manina account" },
    { value: "mine/seer", label: "Seer", hint: "now" },
  ])
  expect(choices("planner", state(), models).map((c) => c.value)).toEqual(["manina", "mine/seer", "mine/talker", "none"])
  const signedOut = { ...state(), providers: state().providers.slice(1) }
  expect(choices("actor", signedOut, models).map((c) => c.value)).toEqual(["mine/seer"])
})

test("model actor and model planner set one of the two by name, from a connected provider only", async () => {
  const puts: unknown[] = []
  const api = {
    get: async (path: string) => (path === "/auth" ? state() : { models }),
    put: async (_path: string, body: object) => (puts.push(body), { ...body }),
  } as unknown as Connection
  const out = new Output(true)
  const log = console.log
  const said: string[] = []
  console.log = (text: string) => void said.push(text)
  try {
    await model(api, out, ["actor", "mine/seer"])
    await model(api, out, ["planner", "none"])
    expect(puts).toEqual([{ actor: "mine/seer" }, { planner: "none" }])
    expect(model(api, out, ["actor", "other/seer"])).rejects.toThrow('"other" is not connected: manina login other')
    expect(model(api, out, ["actor", "none"])).rejects.toBeInstanceOf(UsageError)
    // without a terminal nothing is asked: the two are said as they are, and a role alone is not enough
    await model(api, out, [])
    expect(model(api, out, ["planner"])).rejects.toBeInstanceOf(UsageError)
    expect(puts).toHaveLength(2)
    await model(api, out, ["list"])
    expect(JSON.parse(said.at(-1)!).data.map((m: { id: string }) => m.id)).toEqual(["manina", "mine/seer", "mine/talker"])
  } finally {
    console.log = log
  }
})

test("auth says what each provider answered about its key: what is left, a refusal with what to do, or that it could not be asked", async () => {
  const api = {
    get: async (path: string) =>
      path === "/auth" ? { ...state(), providers: [...state().providers.slice(1, 2), { id: "deepseek", name: "DeepSeek", method: "key", connected: true }, { id: "typesafe", name: "TypeSafe (Jev)", method: "key", connected: true }, { id: "openrouter", name: "OpenRouter", method: "key", connected: true }] }
      : { checks: { deepseek: { state: "ok", balance: { amount: 39.96, currency: "CNY" } }, typesafe: { state: "refused", reason: "it turned the key away" }, openrouter: { state: "unknown", reason: "it did not answer in time" } } },
  } as unknown as Connection
  const log = console.log
  const said: string[] = []
  console.log = (text: string) => void said.push(text)
  try {
    await auth(api, new Output(false), [])
  } finally {
    console.log = log
  }
  expect(said[0]!.split("\n").slice(0, 4)).toEqual([
    "● Mine                 mine             connected",
    "● DeepSeek             deepseek         connected · balance ¥39.96",
    "✗ TypeSafe (Jev)       typesafe         it turned the key away: manina login typesafe",
    "● OpenRouter           openrouter       connected · not checked now (it did not answer in time)",
  ])
})
