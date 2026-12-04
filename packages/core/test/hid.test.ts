import { expect, spyOn, test } from "bun:test"
import { InputError, keyboardReport, Pointer } from "../src/device/iphone/hid.ts"
import { IPhone } from "../src/device/iphone/phone.ts"
import { candidates, choose, inPlace, keyboardLanguage, letters, lit, PIECES, runs } from "../src/device/iphone/pinyin.ts"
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

type Keyboard = "english" | "pinyin"
const LOOKS: Record<Keyboard, Token[]> = {
  english: [...KEYS, token("space", 0.45, 0.885)],
  pinyin: [...KEYS, token("空格", 0.46, 0.88)],
}

/** Words the make-believe pinyin keyboard offers: for what is composing, those whose pinyin starts it, longest first. */
const WORDS = ["今天天气很好", "今天天气不错", "今天", "天气", "很好", "不错", "我们", "一起去", "一起", "公园", "散步", "明天见", "明天", "见", "你好", "视频", "一下", "园"]
const box = (text: string, left: number, right: number, top = 0.645): Token => ({ text, left, top, right, bottom: top + 0.03 })

interface Sim {
  /** Ctrl+Space goes round these; the first is up at the start. */
  cycle?: Keyboard[]
  title?: string
  /** The bar for what is composing, instead of the one from WORDS: words, or boxes as OCR reads them. */
  bars?: Record<string, string[] | Token[]>
  /** What OCR reads for the field's text. */
  ocr?: (text: string) => string
  /** What each click takes, in turn, instead of the candidate under the pointer. */
  clicked?: string[]
  /** The bar read on the picture with the pointer on it; "gone": no keyboard there. */
  aimed?: Token[] | "gone"
  /** The highlight that Right moves is not seen: keys take nothing but the first. */
  unlit?: boolean
  /** The pointer is never seen. */
  unseen?: boolean
  /** Where the pointer is seen after the corrections, off the place aimed at, in thousandths across. */
  off?: number
  /** Return takes the first candidate but only this much of the pinyin, once. */
  short?: [word: string, keys: string]
  /** The last key of ASCII typed lands only when the screen is next looked at or another key comes: after a
   * Ctrl+Space sent at once, on the keyboard it went to. */
  lag?: boolean
}

/**
 * An iPhone with a make-believe phone behind it: one text field under a title, the pinyin keyboard's bar, a
 * highlight Right moves along it, and a pointer. It counts the screen's reads and the HID reports sent.
 */
function typist(o: Sim = {}) {
  const phone = Object.create(IPhone.prototype) as IPhone
  const { calls, pointer } = recorder()
  const sent: string[] = []
  const state = { cycle: o.cycle ?? ["pinyin", "english"], at: 0, field: "", composing: "", lit: -1, aiming: false, reads: 0, short: o.short, pending: "", version: 0 }
  const clicks = [...(o.clicked ?? [])]
  const now = () => state.cycle[state.at % state.cycle.length]!
  const bar = (): Token[] => {
    const given = o.bars?.[state.composing]
    if (given?.length && typeof given[0] !== "string") return given as Token[]
    const list = (given as string[] | undefined) ?? WORDS.filter((w) => state.composing.startsWith(letters(w))).sort((a, b) => letters(b).length - letters(a).length)
    let left = 0.02
    return list.map((word) => {
      const right = left + 0.05 * [...word].length
      const t = box(word, left, right)
      left = right + 0.04
      return t
    })
  }
  const take = (word: string | undefined, keys = word ? letters(word) : "") => {
    if (word === undefined) return
    state.field += word
    state.composing = state.composing.slice(keys.length)
    state.lit = -1
  }
  const typeText = (text: string) => (now().startsWith("pinyin") && /^[a-z]+$/.test(text) ? (state.composing += text) : (state.field += text))
  const flush = () => {
    const key = state.pending
    state.pending = ""
    if (key) typeText(key), state.version++
  }
  const look = (): Token[] => {
    flush()
    state.reads++
    const text = state.field + state.composing
    const shown = o.ocr ? o.ocr(text) : text
    if (state.aiming && o.aimed === "gone") return [token(o.title ?? "", 0.1, 0.1)]
    return [
      ...(o.title ? [token(o.title, 0.1, 0.1)] : []),
      ...(shown ? [{ text: shown, left: 0.1, top: 0.2, right: 0.1 + 0.03 * shown.length, bottom: 0.23 }] : []),
      ...(state.composing ? (state.aiming && Array.isArray(o.aimed) ? o.aimed : bar()) : []),
      ...LOOKS[now()],
    ]
  }
  const input = async (line: string) => {
    sent.push(line)
    const space = line.indexOf(" ")
    await pointer.run(space < 0 ? line : line.slice(0, space), space < 0 ? "" : line.slice(space + 1))
    state.version++
    if (line === "key ctrl+space") {
      state.at++
      flush() // a key sent before Ctrl+Space but not yet in lands on the keyboard it went to
    } else flush()
    if (line === "key ctrl+space") return
    if (line.startsWith("type ")) {
      const text = line.slice(5)
      if (o.lag && !now().startsWith("pinyin")) typeText(text.slice(0, -1)), (state.pending = text.slice(-1))
      else typeText(text)
    }
    else if (line === "key right") state.lit++
    else if (line === "key enter" || line === "key space") {
      if (!state.composing) state.field += line === "key enter" ? "\n" : " "
      else if (state.short && state.lit <= 0) take(...state.short), (state.short = undefined)
      else take(bar()[Math.max(state.lit, 0)]?.text)
    } else if (line === "click") {
      const x = (state as { x?: number }).x ?? 0
      take(clicks.length ? clicks.shift() : bar().find((t) => t.left <= x && x <= t.right)?.text)
      state.aiming = false
    } else if (line === "key esc") (state.composing = ""), (state.lit = -1), (state.aiming = false)
    else if (line === "key backspace") state.composing ? (state.composing = state.composing.slice(0, -1)) : (state.field = [...state.field].slice(0, -1).join(""))
  }
  Object.assign(phone, {
    hops: new Map(),
    input,
    read: async () => look(),
    readOf: async () => look(),
    frame: async () => (flush(), new Uint8Array()),
    // A picture: its shade changes with every key that lands.
    gray: async () => ({ width: 200, height: 200, data: new Uint8Array(200 * 200).fill(20 + (state.version % 5) * 40) }),
    highlighted: async (_frame: Uint8Array, _bar: Token[], index: number) => !o.unlit && state.lit === index,
    point: async (x: number, y: number) => {
      const at = o.off ?? x
      Object.assign(state, { x: at / 1000, aiming: true })
      return o.unseen ? { frame: new Uint8Array(), on: false } : { frame: new Uint8Array(), at: [at, y], on: o.off === undefined }
    },
  })
  return { phone, sent, state, reports: () => calls.length }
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

const failure = (promise: Promise<unknown>) => promise.then(() => "ok", (e: unknown) => String(e))


test("typing counts: a sentence of 15 characters, and one of Chinese and English", () =>
  quick(async () => {
    const chinese = typist()
    await chinese.phone.type("今天天气很好我们一起去公园散步")
    expect(chinese.state.field).toBe("今天天气很好我们一起去公园散步")
    const mixed = typist()
    await mixed.phone.type("今天天气不错 OK，明天见")
    expect(mixed.state.field).toBe("今天天气不错 OK,明天见")
    console.log(`reads/HID reports: 15 characters ${chinese.state.reads}/${chinese.reports()}, mixed ${mixed.state.reads}/${mixed.reports()}`)
    // As many as main: 7 and 8.
    expect(chinese.state.reads).toBeLessThanOrEqual(7)
    expect(mixed.state.reads).toBeLessThanOrEqual(8)
  }))

/** A 100 x 100 picture of the bar's line, lit (darker) across x = from..to. */
function gray(lit: [number, number][] = [], shade = 200) {
  const data = new Uint8Array(100 * 100).fill(shade)
  for (const [from, to] of lit) for (let y = 64; y < 68; y++) for (let x = from; x < to; x++) data[y * 100 + x] = shade - 80
  return { width: 100, height: 100, data }
}

test("pure checks: a highlight is seen on its box, and a click needs the candidate under the pointer", () => {
  const bar = [box("工", 0.02, 0.06), box("公", 0.1, 0.14), box("功", 0.18, 0.22)]
  expect(lit(gray(), gray([[10, 14]]), bar, 1)).toBe(true)
  expect(lit(gray(), gray([[18, 22]]), bar, 1)).toBe(false)
  expect(lit(gray([[2, 6]]), gray([[10, 14]]), bar, 1)).toBe(true) // the first one let go of it
  expect(lit(gray(), gray([[10, 14], [18, 22]]), bar, 1)).toBe(false) // the bar changed

  expect(inPlace(bar, [...bar, ...KEYS], bar[1]!, [0.12, 0.66])).toBe(true)
  expect(inPlace(bar, [bar[0]!, bar[2]!, ...KEYS], bar[1]!, [0.12, 0.66])).toBe(true) // the pointer hides it
  expect(inPlace(bar, [bar[0]!, box("工", 0.1, 0.14), bar[2]!, ...KEYS], bar[1]!, [0.12, 0.66])).toBe(false)
  expect(inPlace(bar, [bar[0]!, box("公", 0.1, 0.14, 0.6), bar[2]!, ...KEYS], bar[1]!, [0.12, 0.66])).toBe(false) // moved up, off the pointer
  expect(inPlace([box("公", 0.1, 0.14)], [token("备忘录", 0.1, 0.1)], box("公", 0.1, 0.14), [0.12, 0.66])).toBe(false) // no keyboard
})

test("Return needs one box lit at its place: not two dimmed together, nor a screen that turned", () => {
  const bar = [box("工", 0.02, 0.06), box("公", 0.1, 0.14)]
  expect(lit(gray(), gray([], 120), bar, 1)).toBe(false) // the whole screen dimmed: both boxes darker
  expect(lit(gray(), { width: 100, height: 46, data: new Uint8Array(4600) }, bar, 1)).toBe(false) // turned
})

test("no click with the pointer seen on another candidate, nor at a place the candidate moved from", () =>
  quick(async () => {
    // Aimed at 公, seen on 功 after both corrections.
    const off = typist({ bars: { gong: ["工", "公", "功"] }, unlit: true, off: 225 })
    expect(await failure(off.phone.type("公"))).toContain("nothing was taken")
    expect(off.sent).not.toContain("click")
    // 公 moved right, still over the place aimed at: what is under the click is no box, and 公 is read elsewhere.
    const bar = [box("工", 0.02, 0.1), box("公", 0.14, 0.22)]
    expect(inPlace(bar, [bar[0]!, box("公", 0.2, 0.28), ...KEYS], bar[1]!, [0.18, 0.66])).toBe(false)
  }))

test("no click with the candidate's box moved down off the pointer", () =>
  quick(async () => {
    const bars = { gong: ["工", "公", "功"] }
    // 公 read 0.02 lower, still across from the pointer: the pointer is above its box.
    const down = typist({ bars, unlit: true, aimed: [box("工", 0.02, 0.07), box("公", 0.11, 0.16, 0.665), box("功", 0.2, 0.25)] })
    expect(await failure(down.phone.type("公"))).toContain("nothing was taken")
    expect(down.sent).not.toContain("click")
  }))

test("Ctrl+Space waits for the last key of ASCII to be seen in: no letter goes into the pinyin after it", () =>
  quick(async () => {
    const run = typist({ lag: true })
    await run.phone.type("一下walk一下walk一下")
    expect(run.state.field).toBe("一下walk一下walk一下")
  }))

test("a candidate after the first is taken by Right to it and Return once its highlight is seen; else by a click", () =>
  quick(async () => {
    const bars = { gong: ["工", "公", "功", "共"] }
    const keyed = typist({ bars })
    await keyed.phone.type("公")
    expect(keyed.sent).toEqual(["type gong", "key right", "key right", "key enter"])
    expect(keyed.state.field).toBe("公")

    const clicked = typist({ bars, unlit: true })
    await clicked.phone.type("公")
    expect(clicked.sent).toEqual(["type gong", "key right", "key right", "click"])
    expect(clicked.state.field).toBe("公")

    // The pointer turns into the candidate's highlight and is not seen: the bar in place is enough.
    const unseen = typist({ bars, unlit: true, unseen: true })
    await unseen.phone.type("公")
    expect(unseen.state.field).toBe("公")
  }))

test("a click needs the bar in place under a pointer seen: not with the keyboard gone, nor with the candidate moved; a pointer not seen clicks as before", () =>
  quick(async () => {
    const bars = { gong: ["工", "公"] }
    const gone = typist({ bars, unlit: true, aimed: "gone" })
    expect(await failure(gone.phone.type("公"))).toContain("nothing was taken")
    expect(gone.sent).toEqual(["type gong", "key right", "key right", "key esc"])
    expect(gone.state.field).toBe("")

    const up = typist({ bars, unlit: true, aimed: [box("工", 0.02, 0.07), box("公", 0.11, 0.16, 0.6)] })
    expect(await failure(up.phone.type("公"))).toContain("nothing was taken")
    expect(up.sent).not.toContain("click")

    const swapped = typist({ bars, title: "公司", unlit: true, aimed: [box("公", 0.02, 0.07), box("工", 0.11, 0.16)] })
    expect(await failure(swapped.phone.type("公"))).toContain("nothing was taken")
    expect(swapped.sent).not.toContain("click")

    // The pointer not seen: no evidence it is off, so it clicks where it was aimed, as main did.
    const unseen = typist({ bars, unlit: true, unseen: true, aimed: "gone" })
    await unseen.phone.type("公")
    expect(unseen.sent).toEqual(["type gong", "key right", "key right", "click"])
  }))
