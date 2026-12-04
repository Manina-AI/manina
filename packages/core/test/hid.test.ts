import { expect, spyOn, test } from "bun:test"
import { InputError, keyboardReport, Pointer } from "../src/device/iphone/hid.ts"
import { IPhone } from "../src/device/iphone/phone.ts"
import { candidates, inserted, keyboardLanguage, letters, pick, PIECES, runs } from "../src/device/iphone/pinyin.ts"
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
  // Some keyboard, not read for sure: never taken for English or pinyin. Pinyin read with four letter keys,
  // handwriting, Emoji.
  expect(keyboardLanguage([...KEYS.slice(0, 4), token("空格", 0.46, 0.88)])).toBe("unknown")
  expect(keyboardLanguage([token("手写", 0.06, 0.9), token("空格", 0.46, 0.88)])).toBe("unknown")
  expect(keyboardLanguage([token("拼", 0.06, 0.9), token("常用", 0.06, 0.66)])).toBe("unknown")
})

test("the bar is every box on the line above the keys, and the longest start of what is wanted is taken", () => {
  const tokens = [token("nihao", 0.06, 0.138), token("格式", 0.05, 0.581), token("你号", 0.51), token("你好", 0.02), token("v", 0.93), ...KEYS]
  expect(candidates(tokens).map((c) => c.text)).toEqual(["你好", "你号", "v"])
  expect(candidates([token("你好", 0.02)])).toEqual([])
  const bar = [token("明", 0.02), token("明天", 0.2), token("名", 0.4), token("明天见面", 0.6)]
  expect(pick(bar, "明天见")).toMatchObject({ text: "明天", keys: false })
  expect(pick(bar, "明白")).toMatchObject({ text: "明", keys: true })
  expect(pick(bar, "后天")).toBeUndefined()
  // A Latin candidate first is a place in the bar too: 啊 after it is not the first.
  expect(pick([token("a", 0.01), token("啊", 0.07)], "啊")).toMatchObject({ text: "啊", keys: false })
})

test("a bar read as one text is not cut by guess: only its first candidate is taken, by keys", () => {
  const bar = candidates([{ text: "我们命题啊\u3000我们 women", left: 0.02, top: 0.645, right: 0.96, bottom: 0.675 }, ...KEYS])
  expect(pick(bar, "我们命题啊")).toMatchObject({ text: "我们命题啊", keys: true })
  expect(pick(bar, "我们")).toBeUndefined()
})

test("the read-back wants the text gone in at one place, not just somewhere on the screen", () => {
  const screen = (...lines: string[]) => [...lines.map((text, i) => token(text, 0.1, 0.1 + 0.1 * i)), ...KEYS]
  expect(inserted(screen("公司"), screen("公司", "工"), "公")).toBe(false)
  expect(inserted(screen("公司"), screen("公司", "公"), "公")).toBe(true)
  expect(inserted(screen("搜索"), screen("公园"), "公园")).toBe(true) // the placeholder goes
  expect(inserted(screen("我们去玩"), screen("我们去公园玩"), "公园")).toBe(true)
  expect(inserted(screen("我们去玩"), screen("我们去公园玩", "公园"), "公园")).toBe(true)
  expect(inserted(screen("我们去玩"), screen("我们去公园玩了"), "公园")).toBe(false)
  expect(inserted(screen("我们"), [token("我们公园", 0.1, 0.1)], "公园")).toBe(false) // no keyboard read
})

/** An iPhone with no phone behind it: what it would send, and an English keyboard on every look. */
function fakeIPhone() {
  const phone = Object.create(IPhone.prototype) as IPhone
  const sent: string[] = []
  const english = [..."qwertyuiopasd"].map((key, i) => token(key, 0.05 * i, 0.7))
  Object.assign(phone, { input: async (line: string) => void sent.push(line), read: async () => english })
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

type Keyboard = "english" | "pinyin" | "pinyin read with four keys" | "emoji" | "handwriting" | "japanese"
const LOOKS: Record<Keyboard, Token[]> = {
  english: [...KEYS, token("space", 0.45, 0.885)],
  pinyin: [...KEYS, token("空格", 0.46, 0.88)],
  "pinyin read with four keys": [...KEYS.slice(0, 4), token("空格", 0.46, 0.88)],
  emoji: [],
  handwriting: [token("手写", 0.06, 0.9), token("空格", 0.46, 0.88)],
  japanese: [...KEYS, token("空白", 0.45, 0.885)],
}

/**
 * An iPhone with a phone of make-believe behind it: Ctrl+Space goes round `cycle`; on a pinyin keyboard letters
 * compose and the bar shows `bar`; Right and Return take `first`, a click takes `clicked`. What is typed goes
 * into one field, under a title.
 */
function simIPhone(cycle: Keyboard[], o: { title?: string; bar?: Token[]; seen?: Token[]; first?: string; clicked?: string } = {}) {
  const phone = Object.create(IPhone.prototype) as IPhone
  const sent: string[] = []
  const typed: string[] = []
  const state = { cycle, at: 0, field: "", composing: "" }
  const now = () => state.cycle[state.at % state.cycle.length]!
  const take = (text = "") => ((state.field += text), (state.composing = ""))
  const look = (bar = o.bar ?? []) => [
    ...(o.title ? [token(o.title, 0.1, 0.1)] : []),
    ...(state.field + state.composing ? [token(state.field + state.composing, 0.1, 0.2)] : []),
    ...(state.composing ? bar : []),
    ...LOOKS[now()],
  ]
  const input = async (line: string) => {
    sent.push(line)
    if (line === "key ctrl+space") state.at++
    else if (line.startsWith("type ")) {
      typed.push(`${now()}: ${line.slice(5)}`)
      if (now().startsWith("pinyin")) state.composing += line.slice(5)
      else state.field += line.slice(5)
    } else if (line === "key space") state.composing ? take(o.first) : (state.field += " ")
    else if (line === "key enter") state.composing ? take(o.first) : (state.field += "\n")
    else if (line === "click") take(o.clicked)
    else if (line === "key esc") state.composing = ""
  }
  Object.assign(phone, {
    input,
    read: async () => look(),
    readOf: async () => look(o.seen),
    point: async (x: number, y: number) => ({ frame: new Uint8Array(), at: [x, y] }),
  })
  return { phone, sent, typed, state }
}

/** Without the real waits. */
async function quick(body: () => Promise<void>) {
  const sleep = spyOn(Bun, "sleep").mockImplementation(async () => {})
  try {
    await body()
  } finally {
    sleep.mockRestore()
  }
}

test("a candidate after a Latin one in a bar read as one text (a　啊　阿) is not keyed for: nothing is taken", () =>
  quick(async () => {
    const { phone, sent, state } = simIPhone(["pinyin"], { bar: [{ text: "a　啊　阿", left: 0.01, top: 0.645, right: 0.18, bottom: 0.675 }], first: "a" })
    expect(String(await phone.type("啊").catch((e: unknown) => e))).toContain("the candidate bar was read as one text")
    expect(sent).toEqual(["type a", "key esc"])
    expect(state.field).toBe("")
  }))

test("unevenly spaced candidates read as one box are not tapped by estimate; in boxes of their own, the box is", () =>
  quick(async () => {
    const box = (text: string, left: number, right: number) => ({ text, left, top: 0.645, right, bottom: 0.675 })
    const merged = simIPhone(["pinyin"], { bar: [box("工 公 功 共", 0.02, 0.42)], first: "工", clicked: "功" })
    expect(String(await merged.phone.type("公").catch((e: unknown) => e))).toContain("read as one text")
    expect(merged.sent).toEqual(["type gong", "key esc"])

    const bar = [box("工", 0.02, 0.06), box("公", 0.08, 0.12), box("功", 0.14, 0.18), box("共", 0.38, 0.42)]
    const apart = simIPhone(["pinyin"], { bar, first: "工", clicked: "公" })
    await apart.phone.type("公")
    expect(apart.sent).toEqual(["type gong", "click"])
    expect(apart.state.field).toBe("公")
  }))

test("a wrong word taken is not ok because the word wanted is in the title, and a bar changed under the pointer is not clicked", () =>
  quick(async () => {
    const bar = [token("工", 0.02), token("公", 0.12)]
    // The click took 工: 公 is on the screen, in the title, but did not go into the field.
    const wrong = simIPhone(["pinyin"], { title: "公司", bar, first: "工", clicked: "工" })
    expect(String(await wrong.phone.type("公").catch((e: unknown) => e))).toContain('"公" was keyed, but not seen going into the field')

    // On the picture with the pointer there, 工 had moved under it.
    const moved = simIPhone(["pinyin"], { title: "公司", bar, seen: [token("公", 0.02), token("工", 0.12)], first: "公", clicked: "工" })
    expect(String(await moved.phone.type("公").catch((e: unknown) => e))).toContain("the bar changed under it")
    expect(moved.sent).toEqual(["type gong", "key esc"])
    expect(moved.state.field).toBe("")
  }))

test("ASCII on a pinyin keyboard read with four letter keys goes to English first; with no keyboard at all, as it is", () =>
  quick(async () => {
    const { phone, sent, typed } = simIPhone(["pinyin read with four keys", "english"])
    await phone.type("ni hao")
    expect(sent).toEqual(["key ctrl+space", "type ni", "key space", "type hao"])
    expect(typed).toEqual(["english: ni", "english: hao"])

    const none = simIPhone(["emoji"])
    await none.phone.type("ni hao")
    expect(none.sent).toEqual(["type ni", "key space", "type hao"])
  }))

test("setKeyboard goes on past Emoji and handwriting to pinyin", () =>
  quick(async () => {
    const { phone, sent, state } = simIPhone(["emoji", "handwriting", "pinyin", "english"], { bar: [token("公", 0.02)], first: "公" })
    await phone.type("公")
    expect(sent).toEqual(["key ctrl+space", "key ctrl+space", "type gong", "key right", "key enter"])
    expect(state.field).toBe("公")
  }))

test("each text reads the keyboard anew: with Emoji gone, OK is still typed on English", () =>
  quick(async () => {
    const { phone, typed, state } = simIPhone(["pinyin", "emoji", "english"], { bar: [token("公", 0.02)], first: "公" })
    await phone.type("公OK")
    state.cycle = ["pinyin", "english"]
    state.at = 0
    await phone.type("公OK")
    expect(typed).toEqual(["pinyin: gong", "english: OK", "pinyin: gong", "english: OK"])
    expect(state.field).toBe("公OK公OK")
  }))

test("setKeyboard stops when it comes round to where it began, and nothing is typed", () =>
  quick(async () => {
    // No Simplified Pinyin on the phone: English, Emoji, Japanese and English again.
    const { phone, sent } = simIPhone(["english", "emoji", "japanese"])
    const error = await phone.type("公").catch((e: unknown) => e)
    expect(String(error)).toContain("Ctrl+Space went through: english, none to read, another language")
    expect(sent).toEqual(["key ctrl+space", "key ctrl+space", "key ctrl+space"])
  }))
