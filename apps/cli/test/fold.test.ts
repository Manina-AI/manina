import { expect, spyOn, test } from "bun:test"
import type { DeviceList } from "@manina/contracts"
import type { Connection } from "@manina/client"
import { doctor } from "../src/doctor.ts"
import { modelsNow, roles } from "../src/auth.ts"
import { cut, fold, foldUsage } from "../src/fold.ts"
import { USAGE } from "../src/main.ts"
import { Output } from "../src/output.ts"
import { commonHelp } from "../src/start.ts"
import { phoneTable } from "../src/tasks.ts"

const tooLong = (text: string, columns: number) => text.split("\n").filter((line) => Bun.stringWidth(line) > columns)

test("a long line breaks between words, Chinese between characters, and an address stays whole", () => {
  expect(fold("goal  open the Wi-Fi page", 16, 6)).toEqual(["goal  open the", "      Wi-Fi page"])
  expect(fold("打开设置，然后看Wi-Fi", 10)).toEqual(["打开设置，", "然后看", "Wi-Fi"])
  const address = "https://manina.ai/" + "x".repeat(30)
  expect(fold(`see ${address} now`, 20)).toEqual(["see", address, "now"])
})

test("a run in the history is cut to the terminal's width, Chinese letters taking two cells", () => {
  expect(cut("打开设置", 8)).toBe("打开设置")
  expect(cut("打开设置页面", 8)).toBe("打开设…")
})

test("the models are said as a run would use them", () => {
  const state = (connected: string[], config = {}) => ({ config, providers: connected.map((id) => ({ id, connected: true })) }) as unknown as Parameters<typeof roles>[0]
  expect(roles(state(["manina"]))).toBe("Model: Manina (acts and plans)")
  expect(roles(state(["manina", "openai"], { actor: "openai/gpt" }))).toBe("Models: openai/gpt acts, without a planner")
  expect(modelsNow(state(["manina", "deepseek"], { actor: "openai/gpt" })).planner).toBe("deepseek")
  expect(roles(state([]))).toContain("manina login")
})

test("the whole help fits the terminal and loses no word", () => {
  const words = (text: string) => text.split(/\s+/).join(" ")
  for (const columns of [60, 80, 100, 200]) {
    const shown = foldUsage(USAGE, columns)
    expect(tooLong(shown, columns)).toEqual([])
    expect(words(shown)).toBe(words(USAGE))
  }
})

test("help for a person fits one screen of 80 by 24", () => {
  const shown = commonHelp("darwin")
  expect(shown.split("\n").length).toBeLessThan(24)
  expect(tooLong(shown, 80)).toEqual([])
  expect(commonHelp("linux")).not.toContain("iphone pair")
})

test("a fine doctor is one line a check for a person; an agent and --json get all of it", async () => {
  const answers: Record<string, unknown> = {
    "/health": { started: Date.now() - 42 * 60_000, idle: 120 },
    "/devices": { devices: [{ platform: "iphone", id: "iphone", state: "device" }], problems: [] },
    "/iphone": { name: "main", receiver: "Manina", bluetooth: "powered on", paired: true, keyboard: true, mirroring: true, stage: "", touch: "available" },
    "/phones/screen": { width: 590, height: 1280, text: [] },
    "/auth": { providers: [{ id: "manina", connected: true }] },
    "/account": { balanceMicroUsd: 8_420_000, freeCredit: { remainingMicroUsd: 40_000 } },
  }
  const api = { get: async (path: string) => answers[path.split("?")[0]!] } as unknown as Connection
  const log = spyOn(console, "log").mockImplementation(() => {})
  try {
    const said = async (out: Output) => (expect(await doctor(out, async () => api, undefined, async () => undefined)).toBe(0), String(log.mock.calls.at(-1)![0]))
    const out = new Output(false)
    out.person = true
    const person = await said(out)
    expect(person).toContain("account    signed in to Manina, balance $8.42 · free credit $0.04\n")
    expect(person).not.toContain("Zoom")
    expect(await said(new Output(false))).toContain("Maximum Zoom Level")
    const json = await said(new Output(true))
    expect(json).toContain("Maximum Zoom Level")
    expect(json).not.toContain('"brief"')
  } finally {
    log.mockRestore()
  }
})

test("the phones for a person: a heading, a name, whether it is ready, and what --phone takes", () => {
  const found = {
    devices: [
      { id: "iphone", platform: "iphone", name: "iPhone 15 Pro", state: "device" },
      { id: "R5CT", platform: "android", state: "unauthorized" },
    ],
    problems: [],
  } as DeviceList
  expect(phoneTable(found, "darwin", 80).split("\n")).toEqual([
    "PHONE           STATUS                      --phone",
    "iPhone 15 Pro   ready                       iphone",
    "Android         allow USB debugging on it   android:R5CT",
  ])
})
