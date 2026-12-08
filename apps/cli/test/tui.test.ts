import { expect, test } from "bun:test"
import { visibleWidth } from "@earendil-works/pi-tui"
import type { View } from "@manina/client"
import { Footer, Keys } from "../src/tui/index.ts"
import { stepCard, stepLine, table } from "../src/tui/lines.ts"

const plain = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "")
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

test("at 80 columns the keys stay on the line under the box: the phone and the models are said shorter first", () => {
  const box = { typed: false, menu: false }
  for (const view of [running(), running({ id: 1, question: "Send it?", code: "4821", shown: 0 })]) {
    const [row] = new Footer(() => view, () => box).render(80)
    expect(visibleWidth(row!)).toBeLessThanOrEqual(80)
    expect(plain(row!)).toContain(view.run!.asking ? "4 digits · n no · esc stop" : "esc stop")
    expect(plain(row!)).not.toContain("iPhone16,2")
  }
  expect(plain(new Footer(() => running(), () => ({ typed: false, menu: true })).render(80)[0]!)).toContain("↑↓ move · tab/enter pick · esc close")
})

test("a step's time is never cut off, and a long step text wraps inside its card", () => {
  const step = { n: 37, op: "TAP", text: "点右上角的菜单按钮，然后在弹出的列表里找到设置并打开它，再往下滑到最底部", capture_ms: 400, act_ms: 500 }
  expect(plain(stepLine(step, 60)).trimEnd()).toEndWith("0.9s")
  expect(visibleWidth(stepLine(step, 60))).toBeLessThanOrEqual(60)
  const card = stepCard(step, 80).map(plain)
  expect(card.length).toBeGreaterThan(3)
  expect(card[1]).toContain("0.9s")
  expect(card.join("")).toContain("最底部")
})

test("a list of commands is set to the width: what does not fit beside its command wraps under its own column", () => {
  const rows = table([["/phone [android[:SERIAL]|iphone[:NAME]|auto]", "the phones, or which one the next task uses"], ["/mode [ask|auto|always]", "how much a task does without asking, said at length so that it has to wrap at eighty columns"]], 80).map(plain)
  for (const row of rows) expect(visibleWidth(row)).toBeLessThanOrEqual(80)
  expect(rows[0]).toBe("  /phone [android[:SERIAL]|iphone[:NAME]|auto]")
  expect(rows[2]).toStartWith("  /mode [ask|auto|always]  how much")
  expect(rows[3]).toStartWith(" ".repeat(27))
})
