import { expect, test } from "bun:test"
import { InputError, keyboardReport, Pointer } from "../src/device/iphone/hid.ts"
import { IPhone } from "../src/device/iphone/phone.ts"
import { candidates, choose, keyboardLanguage, letters, PIECES, runs } from "../src/device/iphone/pinyin.ts"
import type { Token } from "../src/device/view.ts"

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
  // Nothing goes out when one character has no key: not the letters before it either.
  const sent = calls.length
  expect(pointer.run("type", "abé")).rejects.toThrow('typed 0 of 3: no key for "é"')
  expect(calls.length).toBe(sent)
  expect(pointer.run("nope")).rejects.toThrow("unknown command")
})

test("review: a drag whose button-down report is refused leaves no button down for the tap after it", async () => {
  // The first report with the button down is refused (the radio failed it); everything else goes out.
  const sent: number[][] = []
  let refused = false
  const pointer = new Pointer(async (report, data) => {
    if (report === 2 && data[0] === 1 && !refused) {
      refused = true
      throw new Error("report refused")
    }
    if (report === 2) sent.push([...data])
  })
  const phone = Object.assign(Object.create(IPhone.prototype), {
    pointer,
    busy: Promise.resolve(),
    reference: async () => ({ width: 480, height: 1040 }),
    ready: async () => "upright",
  }) as IPhone
  expect(await phone.drag(240, 520, 300, 700, 0).then(() => "", (error: Error) => error.message)).toBe("report refused")
  // Let go at once (by the pointer, then by the drag), and nothing else.
  expect(sent.length > 0 && sent.every((report) => report.join() === "0,0,0,0,0")).toBe(true)
  sent.length = 0
  await phone.input("move 30 0")
  await phone.tap(100, 850)
  // The move (three reports) goes with no button down, and the tap is one click: down, then up.
  expect(sent.map((report) => report[0])).toEqual([0, 0, 0, 1, 0])
})

test("a raw type keeps its text as it is: a trailing no-break space, vertical tab or form feed is refused, and no key goes out", async () => {
  const { calls, pointer } = recorder()
  const phone = Object.create(IPhone.prototype) as IPhone
  Object.assign(phone, { pointer, busy: Promise.resolve() })
  for (const [end, code] of [["\u00a0", "U+00A0"], ["\v", "U+000B"], ["\f", "U+000C"]] as const) {
    await expect(phone.input("type ab" + end)).rejects.toThrow(`typed 0 of 3: no key for ${code}`)
    expect(calls).toEqual([])
  }
  await phone.input("type ab")
  expect(calls.length).toBe(4) // press and release for each letter
  calls.length = 0
  // Other commands still take spaces around them.
  await phone.input("  move  3 0 3 ")
  expect(calls.map(([, d]) => signed(d[1]!))).toEqual([3])
})

const token = (text: string, left: number, top = 0.645): Token => ({ text, left, top, right: left + 0.05, bottom: top + 0.03 })
const KEYS = [..."qWertyUiop"].map((key, i) => token(key, 0.04 + 0.1 * i, 0.702))

test("text is split by language, and what no key makes is set apart", () => {
  expect(runs("我在北邮学习 AI，hello 世界！😀")).toEqual({
    pieces: [["han", "我在北邮学习"], ["plain", " "], ["latin", "AI"], ["plain", ","], ["latin", "hello"], ["plain", " "], ["han", "世界"], ["plain", "!"]],
    dropped: ["😀"],
  })
  expect(runs("café 你好\t😀\x07").dropped).toEqual(["é", "😀", "\x07"])
  // In the range of Chinese characters, but with no pinyin to key it by.
  expect(runs("你㐀好").dropped).toEqual(["㐀"])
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

/** An iPhone with no phone behind it: what it would send, and an English keyboard on every look. */
function fakeIPhone() {
  const phone = Object.create(IPhone.prototype) as IPhone
  const sent: string[] = []
  const english = [..."qwertyuiopasd"].map((key, i) => token(key, 0.05 * i, 0.7))
  Object.assign(phone, { hops: new Map(), input: async (line: string) => void sent.push(line), read: async () => english })
  return { phone, sent }
}

test("type refuses, before any key, text with characters no key makes, and names them", async () => {
  const { phone, sent } = fakeIPhone()
  const refused = phone.type("café 你好😀").catch((error: unknown) => error)
  expect(await refused).toBeInstanceOf(InputError)
  expect(String(await refused)).toContain('nothing was typed: the iPhone\'s keyboard cannot type "é" "😀"')
  expect(phone.type("bell\x07")).rejects.toThrow("cannot type U+0007 from here")
  expect(phone.type("a\u200bb")).rejects.toThrow("cannot type U+200B from here")
  expect(sent).toEqual([])
})

test("type gives a tab and a new line their own keys, at any place", async () => {
  const { phone, sent } = fakeIPhone()
  await phone.type("\ta b\r\nc\t")
  expect(sent).toEqual(["key tab", "type a", "key space", "type b", "key enter", "type c", "key tab"])
})
