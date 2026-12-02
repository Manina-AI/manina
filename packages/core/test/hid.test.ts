import { expect, test } from "bun:test"
import { InputError, keyboardReport, Pointer } from "../src/device/iphone/hid.ts"
import { candidates, choose, keyboardLanguage, letters, PIECES, runs, type Token } from "../src/device/iphone/pinyin.ts"

function recorder() {
  const calls: [number, number[]][] = []
  return { calls, pointer: new Pointer(async (report, data) => void calls.push([report, [...data]])) }
}
const signed = (byte: number) => (byte << 24) >> 24

test("a move adds up to what was asked, in steps", async () => {
  const { calls, pointer } = recorder()
  await pointer.run("move", "13 -11 8")
  expect([calls.reduce((sum, [, d]) => sum + signed(d[1]!), 0), calls.reduce((sum, [, d]) => sum + signed(d[2]!), 0)]).toEqual([13, -11])
  calls.length = 0
  await pointer.run("move", "5 -1 3")
  expect(calls.map(([, d]) => [signed(d[1]!), signed(d[2]!)])).toEqual([[3, -1], [2, 0]])
})

test("a press is released, keys are pressed and let go", async () => {
  const { calls, pointer } = recorder()
  await pointer.run("press_for", "10")
  await Bun.sleep(30)
  expect(calls.at(-1)).toEqual([2, [0, 0, 0, 0, 0]])
  expect([...keyboardReport("cmd+shift+a")]).toEqual([10, 0, 4, 0, 0, 0, 0, 0])
  expect([";", "/", "\\", "?", "0", "="].map((key) => [...keyboardReport(key)].slice(0, 3))).toEqual([[0, 0, 51], [0, 0, 56], [0, 0, 49], [2, 0, 56], [0, 0, 39], [0, 0, 46]])
  await pointer.run("key", "eject")
  expect(calls.slice(-2)).toEqual([[3, [0xb8, 0]], [3, [0, 0]]])
  await pointer.run("click")
  expect(calls.slice(-2)).toEqual([[2, [1, 0, 0, 0, 0]], [2, [0, 0, 0, 0, 0]]])
  await pointer.run("type", "aB")
  expect(calls.slice(-4).map(([, d]) => d.slice(0, 3))).toEqual([[0, 0, 4], [0, 0, 0], [2, 0, 5], [0, 0, 0]])
  expect(pointer.run("type", "汉")).rejects.toThrow(InputError)
  expect(pointer.run("nope")).rejects.toThrow("unknown command")
})

const token = (text: string, left: number, top = 0.645): Token => ({ text, left, top, right: left + 0.05, bottom: top + 0.03 })
const KEYS = [..."qWertyUiop"].map((key, i) => token(key, 0.04 + 0.1 * i, 0.702))

test("text is split by language, and what no key makes is dropped", () => {
  expect(runs("我在北邮学习 AI，hello 世界！😀")).toEqual({
    pieces: [["han", "我在北邮学习"], ["plain", " "], ["latin", "AI"], ["plain", ","], ["latin", "hello"], ["plain", " "], ["han", "世界"], ["plain", "!"]],
    dropped: ["😀"],
  })
  expect(runs("一".repeat(PIECES + 3)).pieces.map(([, piece]) => piece.length)).toEqual([PIECES, 3])
  expect(letters("明天见")).toBe("mingtianjian")
  expect(letters("绿色女生")).toBe("lvsenvsheng")
})

test("the keyboard's language is read from its keys", () => {
  expect(keyboardLanguage([...KEYS, token("空格", 0.46, 0.88)])).toBe("pinyin")
  expect(keyboardLanguage([...KEYS, token("拼", 0.69, 0.895)])).toBe("pinyin")
  expect(keyboardLanguage([...KEYS, token("Space", 0.45, 0.885)])).toBe("english")
  expect(keyboardLanguage([...KEYS, token("空白", 0.45, 0.885)])).toBe("other")
  expect(keyboardLanguage([token("备忘录", 0.1, 0.1)])).toBeUndefined()
})

test("candidates are the line above the keys, and the longest start of what is wanted is taken", () => {
  const tokens = [token("nihao", 0.06, 0.138), token("格式", 0.05, 0.581), token("你号", 0.51), token("你好", 0.02), token("v", 0.93), ...KEYS]
  expect(candidates(tokens).map((c) => c.text)).toEqual(["你好", "你号"])
  expect(candidates([token("你好", 0.02)])).toEqual([])
  const bar = [token("明", 0.02), token("明天", 0.2), token("名", 0.4), token("明天见面", 0.6)]
  expect(choose(bar, "明天见")).toMatchObject({ index: 1, token: { text: "明天" } })
  expect(choose(bar, "后天")).toBeUndefined()
})
