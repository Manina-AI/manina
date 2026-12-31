import { expect, test } from "bun:test"
import type { View } from "@manina/client"
import { guideBlock, Keys } from "../src/tui/index.ts"

const running = (asking?: NonNullable<View["run"]>["asking"]): View => ({
  lines: [],
  status: "",
  answering: 0,
  quit: false,
  run: { id: "run-1", goal: "g", phone: "iPhone (iPhone16,2)", phase: asking ? "asking" : "acting", steps: 41, since: performance.now(), plan: "", queued: [], asking },
  setup: { phone: "iPhone (iPhone16,2) ready", phoneReady: true, actor: "openai-codex/gpt-6-luna", planner: "openai-codex/gpt-6.2-sol", mode: "always", connected: true },
})

function keys(view: View, typed = "") {
  const did: string[] = []
  let clock = 0
  const box = { text: typed, getText: () => box.text, setText: (text: string) => void (box.text = text) }
  const session = { view, stop: async () => void did.push("stop"), quit: async () => void did.push("quit"), hideConnect: () => void did.push("hide") }
  return { keys: new Keys(box, session, () => clock), box, did, wait: (ms: number) => (clock += ms) }
}

test("Esc with something typed clears it and leaves the task alone; with nothing typed, the second Esc soon after stops it", () => {
  const { keys: k, box, did, wait } = keys(running(), "你好")
  k.escape()
  expect(box.text).toBe("")
  expect(did).toEqual([])
  k.escape()
  expect(did).toEqual([])
  expect(k.hint()).toBe("press esc again to stop the task")
  wait(2500)
  expect(k.hint()).toBeUndefined()
  k.escape()
  wait(500)
  k.escape()
  expect(did).toEqual(["stop"])
})

test("Ctrl+C on an empty box says how to leave, and a second within a second and a half leaves", () => {
  const { keys: k, did, wait } = keys({ lines: [], status: "", answering: 0, quit: false })
  k.ctrlC()
  expect(k.hint()).toBe("press ctrl+c again to quit")
  wait(1000)
  k.ctrlC()
  expect(did).toEqual(["quit"])
})

test("with no phone yet, the first steps offer a way to start without one: the iOS Simulator only on a Mac", () => {
  const guide = (windows: boolean): string =>
    guideBlock(
      {
        lines: [],
        status: "",
        answering: 0,
        quit: false,
        guide: { email: "you@example.com" },
        devices: { devices: [], problems: [], mac: { app: "Terminal", ...(windows && { windows: true }) } },
        setup: { phone: "no phone", phoneReady: false, actor: "default", planner: "default", mode: "auto", connected: true },
      } as View,
      120,
      0,
    ).join("\n")
  expect(guide(false)).toContain("iOS Simulator")
  expect(guide(false)).toContain("manina.ai/llm/screenshot-to-coordinates")
  expect(guide(true)).not.toContain("Simulator")
  expect(guide(true)).toContain("manina.ai/llm/screenshot-to-coordinates")
})
