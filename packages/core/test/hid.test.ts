import { expect, spyOn, test } from "bun:test"
import { InputError, keyboardReport, Pointer } from "../src/device/iphone/hid.ts"
import { IPhone } from "../src/device/iphone/phone.ts"
import { candidates, check, chosen, composing, inPlace, keyboardLanguage, letters, lit, norm, pick, PIECES, runs } from "../src/device/iphone/pinyin.ts"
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
  expect(runs("一".repeat(PIECES + 3)).pieces.map(([, piece]) => piece.length)).toEqual([6, 5]) // in even parts
  expect(runs("一".repeat(15)).pieces.map(([, piece]) => piece.length)).toEqual([8, 7])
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

test("the bar is every box on the line above the keys, and the longest start of what is wanted is taken", () => {
  const tokens = [token("nihao", 0.06, 0.138), token("格式", 0.05, 0.581), token("你号", 0.51), token("你好", 0.02), token("v", 0.93), ...KEYS]
  expect(candidates(tokens).map((c) => c.text)).toEqual(["你好", "你号", "v"])
  expect(candidates([token("你好", 0.02)])).toEqual([])
  const bar = [token("明", 0.02), token("明天", 0.2), token("名", 0.4), token("明天见面", 0.6)]
  expect(pick(bar, "明天见")).toMatchObject({ text: "明天", index: 1, first: false })
  expect(pick(bar, "明白")).toMatchObject({ text: "明", index: 0, first: true })
  expect(pick(bar, "后天")).toBeUndefined()
  // A Latin candidate first is a place in the bar too: 啊 after it is not the first.
  expect(pick([token("a", 0.01), token("啊", 0.07)], "啊")).toMatchObject({ text: "啊", index: 1, first: false })
  // Nothing read at the left edge: the first box read is not known to be the first.
  expect(pick([token("你好", 0.12)], "你好")).toMatchObject({ index: 0, first: false })
})

test("a bar read as one text is not cut by guess: only its first candidate is taken, by keys", () => {
  const bar = candidates([{ text: "我们命题啊\u3000我们 women", left: 0.02, top: 0.645, right: 0.96, bottom: 0.675 }, ...KEYS])
  expect(pick(bar, "我们命题啊")).toMatchObject({ text: "我们命题啊", first: true })
  expect(pick(bar, "我们")).toBeUndefined()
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

type Keyboard = "english" | "german" | "pinyin" | "pinyin, 拼 not read"
const LOOKS: Record<Keyboard, Token[]> = {
  english: [...KEYS, token("space", 0.45, 0.885)],
  german: [...KEYS.map((key) => (key.text === "y" ? { ...key, text: "z" } : key)), token("Leerzeichen", 0.45, 0.885)],
  pinyin: [...KEYS, token("空格", 0.46, 0.88)],
  "pinyin, 拼 not read": KEYS,
}
/** The names the list Ctrl+Space shows gives the keyboards. */
const NAMES: Record<Keyboard, string> = { english: "English (US)", german: "Deutsch", pinyin: "简体拼音", "pinyin, 拼 not read": "简体拼音" }

/** Words the make-believe pinyin keyboard offers: for what is composing, those whose pinyin starts it, longest first. */
const WORDS = ["今天天气很好", "今天天气不错", "今天", "天气", "很好", "不错", "我们", "一起去", "一起", "公园", "散步", "明天见", "明天", "见", "你好", "视频", "一下", "园"]
const box = (text: string, left: number, right: number, top = 0.645): Token => ({ text, left, top, right, bottom: top + 0.03 })

interface Sim {
  /** Ctrl+Space goes round these; the first is up at the start. */
  cycle?: Keyboard[]
  title?: string
  /** The bar for what is composing, instead of the one from WORDS: words, or boxes as OCR reads them. */
  bars?: Record<string, string[] | Token[]>
  /** Lines of suggestions under the field, for what is in it. */
  suggest?: (field: string) => string[]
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
  /** How far down the field is once nothing composes in it: it moved there. */
  moved?: number
  /** Return takes the first candidate but only this much of the pinyin, once. */
  short?: [word: string, keys: string]
  /** The last key of ASCII typed lands only when the screen is next looked at or another key comes: after a
   * Ctrl+Space sent at once, on the keyboard it went to. */
  lag?: boolean
  /** Each character of a box in the bar is a candidate of its own, as when OCR reads neighbours as one text. */
  cells?: boolean
}

/**
 * An iPhone with a make-believe phone behind it: one text field under a title, the pinyin keyboard's bar, a
 * highlight Right moves along it, and a pointer. It counts the screen's reads and the HID reports sent.
 */
function typist(o: Sim = {}) {
  const phone = Object.create(IPhone.prototype) as IPhone
  const { calls, pointer } = recorder()
  const sent: string[] = []
  const state = { cycle: o.cycle ?? ["pinyin", "english"], at: 0, field: "", composing: "", lit: -1, aiming: false, reads: 0, short: o.short, pending: "", version: 0, listed: -1 }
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
  // The list of keyboards Ctrl+Space shows, until the next key: one row per keyboard, the one in use lit.
  const list = () => (state.listed === state.version ? [...new Set(state.cycle.map((k) => NAMES[k]))].map((name, i) => box(name, 0.34, 0.5, 0.4 + 0.05 * i)) : [])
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
    const suggestions = (o.suggest?.(text) ?? []).map((line, i) => token(line, 0.1, 0.3 + 0.05 * i))
    if (state.aiming && o.aimed === "gone") return [token(o.title ?? "", 0.1, 0.1)]
    return [
      ...(o.title ? [token(o.title, 0.1, 0.1)] : []),
      ...(shown ? [{ text: shown, left: 0.1, top: (!state.composing && o.moved) || 0.2, right: 0.1 + 0.03 * shown.length, bottom: ((!state.composing && o.moved) || 0.2) + 0.03 }] : []),
      ...suggestions,
      ...list(),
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
      state.listed = state.version
      flush()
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
      const under = bar().find((t) => t.left <= x && x <= t.right)
      const cell = under && o.cells ? [...under.text][Math.floor(((x - under.left) / (under.right - under.left)) * [...under.text].length)] : under?.text
      take(clicks.length ? clicks.shift() : cell)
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
    // A picture: its shade changes with every key, and the list's lit row is lighter just left of its name.
    gray: async () => {
      const data = new Uint8Array(200 * 200).fill(20 + (state.version % 5) * 40)
      const lit = list()[[...new Set(state.cycle.map((k) => NAMES[k]))].indexOf(NAMES[now()])]
      const middle = lit && Math.round(((lit.top + lit.bottom) / 2) * 200)
      if (middle) for (let y = middle - 3; y <= middle + 3; y++) for (let x = 61; x < 68; x++) data[y * 200 + x] = 250
      return { width: 200, height: 200, data }
    },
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
    // a9d9480 read the screen 9 and 11 times, with as many reports.
    expect(chinese.state.reads).toBeLessThanOrEqual(7)
    expect(mixed.state.reads).toBeLessThanOrEqual(9)
  }))

/** A 100 x 100 picture of the bar's line, lit (darker) across x = from..to. */
function gray(lit: [number, number][] = [], shade = 200) {
  const data = new Uint8Array(100 * 100).fill(shade)
  for (const [from, to] of lit) for (let y = 64; y < 68; y++) for (let x = from; x < to; x++) data[y * 100 + x] = shade - 80
  return { width: 100, height: 100, data }
}

test("pure checks: the field is found by its pinyin, compared on its own line, and a highlight is seen on its box", () => {
  const screen = (...boxes: Token[]) => [...boxes, ...KEYS]
  const field = composing(screen(token("公司", 0.1, 0.1), box("我们去gong yuan", 0.1, 0.5, 0.2), box("gongyuan", 0.1, 0.4, 0.3)), "gongyuan")
  expect(field).toBeUndefined() // two boxes hold the pinyin: which is the field is not known
  const found = composing(screen(token("公司", 0.1, 0.1), box("我们去gong yuan", 0.1, 0.5, 0.2)), "gongyuan")!
  expect(found).toMatchObject({ before: "我们去", after: "" })
  const taken = [{ text: "公园", others: ["公元", "工"] }]
  const after = (text: string) => screen(token("公司", 0.1, 0.1), box(text, 0.1, 0.5, 0.2), box("公园 - 搜索", 0.1, 0.5, 0.3))
  expect(check(found, after("我们去公园"), taken).verdict).toBe("ok")
  expect(check(found, after("我们去公元"), taken)).toEqual({ verdict: "wrong", erase: 2, composing: false })
  expect(check(found, after("我们去工yuan"), taken)).toEqual({ verdict: "wrong", erase: 1, composing: true })
  expect(check(found, after("我们去公圆"), taken).verdict).toBe("unclear") // OCR, not a word of the bar
  expect(check(found, screen(box("公园", 0.1, 0.5, 0.3)), taken).verdict).toBe("unclear") // the field's line is not read
  expect(check(found, after("我们去公园yi qi"), taken, "yiqi").verdict).toBe("ok") // the next part composing
  expect(norm("視频，ＯＫ。| it's")).toBe("视频,ok.|its")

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

test("one misread never changes the field; two that show a rest of pinyin no bar composes change nothing either", () =>
  quick(async () => {
    // 公园 went in; the first look after misses the field, the next reads 公yuan, then 公园.
    const reads = ["", "公yuan"]
    const once = typist({ ocr: (text) => (text === "公园" && reads.length ? reads.shift()! : text) })
    await once.phone.type("公园")
    expect(once.state.field).toBe("公园")
    expect(once.sent).not.toContain("key backspace")

    // Read 我要公yuan twice: the rest is taken from its bar, but none is up: nothing is deleted or typed again.
    let wrong = 2
    const twice = typist({ ocr: (text) => (text === "我要公园" && wrong-- > 0 ? "我要公yuan" : text) })
    twice.state.field = "我要"
    await twice.phone.type("公园")
    expect(twice.state.field).toBe("我要公园")
    expect(twice.sent).toEqual(["type gongyuan", "key right", "key enter"])
  }))

test("the same letters typed before are not taken for the pinyin composing", () =>
  quick(async () => {
    const run = typist({ bars: { gong: ["公"] } })
    run.state.field = "gong"
    await run.phone.type("公")
    expect(run.state.field).toBe("gong公")
    expect(run.sent).toEqual(["type gong", "key right", "key enter"])
  }))

test("a longer word of the bar where the candidate should be is wrong, and is put right", () =>
  quick(async () => {
    const run = typist({ bars: { gong: ["工", "公", "公司"] }, unlit: true, clicked: ["公司", "公"] })
    run.state.field = "我要"
    await run.phone.type("公")
    expect(run.state.field).toBe("我要公")
    expect(run.sent.filter((line) => line === "key backspace")).toHaveLength(2)
  }))

test("no click with the candidate's box moved down off the pointer", () =>
  quick(async () => {
    const bars = { gong: ["工", "公", "功"] }
    // 公 read 0.02 lower, still across from the pointer: the pointer is above its box.
    const down = typist({ bars, unlit: true, aimed: [box("工", 0.02, 0.07), box("公", 0.11, 0.16, 0.665), box("功", 0.2, 0.25)] })
    expect(await failure(down.phone.type("公"))).toContain("nothing was taken")
    expect(down.sent).not.toContain("click")
  }))

test("a field that moved after a candidate was taken is unclear, not wrong: nothing is typed twice", () =>
  quick(async () => {
    const run = typist({ moved: 0.3 })
    await run.phone.type("公园")
    expect(run.state.field).toBe("公园")
    expect(run.sent).toEqual(["type gongyuan", "key right", "key enter"])
  }))

test("two English keyboards that read the same do not end the search: English, German, English, then pinyin", () =>
  quick(async () => {
    const run = typist({ cycle: ["english", "german", "english", "pinyin"], bars: { gong: ["公"] } })
    await run.phone.type("公")
    expect(run.sent).toEqual(["key ctrl+space", "key ctrl+space", "key ctrl+space", "type gong", "key right", "key enter"])
    expect(run.state.field).toBe("公")
  }))

test("a box of its own is taken though another box of the bar was read as one text", () =>
  quick(async () => {
    const bar = [box("工", 0.02, 0.06), box("公", 0.1, 0.14), box("功\u3000共", 0.18, 0.3)]
    const run = typist({ bars: { gong: bar }, unlit: true })
    await run.phone.type("公")
    expect(run.state.field).toBe("公")
    expect(run.sent).toEqual(["type gong", "key right", "key right", "click"])
  }))

test("Ctrl+Space waits for the last key of ASCII to be seen in: no letter goes into the pinyin after it", () =>
  quick(async () => {
    const run = typist({ lag: true })
    await run.phone.type("一下walk一下walk一下")
    expect(run.state.field).toBe("一下walk一下walk一下")
  }))

test("pinyin whose space bar is not read is known on the list Ctrl+Space shows, without waiting for it to go", async () => {
  const waits: number[] = []
  const sleep = spyOn(Bun, "sleep").mockImplementation(async (ms) => void waits.push(Number(ms)))
  try {
    const run = typist({ cycle: ["english", "pinyin, 拼 not read"], bars: { gong: ["公"] } })
    await run.phone.type("公")
    expect(run.state.field).toBe("公")
    expect(run.sent).toEqual(["key ctrl+space", "type gong", "key right", "key enter"])
    expect(waits).not.toContain(2600)
  } finally {
    sleep.mockRestore()
  }
})

test("a candidate inside another box is never clicked: 以 in 亿以一, 公 in 公司", () =>
  quick(async () => {
    expect(pick([box("亿以一", 0.2, 0.5)], "以")).toBeUndefined()
    expect(pick([box("公司", 0.02, 0.12)], "公")).toBeUndefined()
    const run = typist({ bars: { gong: [box("公司", 0.12, 0.22)] } })
    expect(await failure(run.phone.type("公"))).toContain("no candidate starts")
    expect(run.sent).toEqual(["type gong", "key esc"])
  }))

test("the bar is every box whose middle is on its line: a chevron a little lower keeps the candidate", () => {
  const bar = [{ ...box("公", 0.02, 0.07, 0.645), bottom: 0.665 }, { ...box("⌄", 0.9, 0.95, 0.66), bottom: 0.676 }]
  expect(candidates([...bar, ...KEYS]).map((t) => t.text)).toEqual(["公", "⌄"])
  // A row of results just above the bar (Maps) is not on it.
  expect(candidates([box("风雅一区", 0.1, 0.5, 0.615), ...bar, ...KEYS]).map((t) => t.text)).toEqual(["公", "⌄"])
})

test("the list Ctrl+Space shows counts only as a column of keyboard names: a page's 拼音练习 lit by an icon is not it", () => {
  const data = new Uint8Array(200 * 200).fill(20)
  const page = [box("拼音练习", 0.6, 0.8, 0.3), box("今日练习", 0.6, 0.8, 0.35)]
  for (let y = 60; y <= 66; y++) for (let x = 114; x < 118; x++) data[y * 200 + x] = 70 // an icon left of 拼音练习
  const list = [box("简体拼音", 0.34, 0.5, 0.4), box("English (UK)", 0.34, 0.5, 0.45)] // the lit English (US) row not read
  expect(chosen([...page, ...list, ...KEYS], { width: 200, height: 200, data })).toBeUndefined()
})

test("a field scrolled so only the pinyin shows: text that was there before is never deleted", () =>
  quick(async () => {
    const run = typist({ bars: { gong: ["公", "功"] }, ocr: (text) => (/[a-z]/.test(text) ? text.replace(/^[^a-z]+/, "") : text) })
    run.state.field = "功"
    await run.phone.type("公")
    expect(run.state.field).toBe("功公")
    expect(run.sent).not.toContain("key backspace")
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

test("a click needs the bar in place right before it: not with the keyboard gone, nor with the candidate moved", () =>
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
  }))

test("what cannot be taken is keyed again in halves; a single character no box holds stops, with nothing left", () =>
  quick(async () => {
    const halves = typist({ bars: { mingtianjian: ["名填剑"] } })
    await halves.phone.type("明天见")
    expect(halves.state.field).toBe("明天见")
    expect(halves.sent.slice(0, 2)).toEqual(["type mingtianjian", "key esc"])

    const merged = typist({ bars: { a: [box("a　阿", 0.01, 0.18)] } })
    expect(await failure(merged.phone.type("啊"))).toContain("the candidate bar was read as one text")
    expect(merged.sent).toEqual(["type a", "key esc"])
    expect(merged.state.field).toBe("")
  }))

test("a suggestion list under the field, a title with the word, and OCR's own forms do not fail typing", () =>
  quick(async () => {
    // Safari or Maps: suggestions under the field change with every key.
    const search = typist({ title: "公园", suggest: (field) => (/[a-z]/.test(field) ? ["工员", "公园路"] : field ? [`${field}附近`, "工员"] : []) })
    await search.phone.type("公园")
    expect(search.state.field).toBe("公园")
    expect(search.sent).toEqual(["type gongyuan", "key right", "key enter"])
    expect(search.state.reads).toBe(3) // the keyboard, the bar, the field: seen ok at once

    // 視 for 视, ， for , : the same text.
    const variants = typist({ ocr: (text) => text.replace("视", "視").replace(",", "，") })
    await variants.phone.type("你好，视频")
    expect(variants.state.field).toBe("你好,视频")
    expect(variants.sent).not.toContain("key backspace")
    expect(variants.state.reads).toBe(5) // each part seen ok at once, with no second look
  }))

test("a field that cannot be read after a candidate taken for sure is trusted at once: typing goes on, with no look more", () =>
  quick(async () => {
    const shown = typist()
    await shown.phone.type("你好")
    const hidden = typist({ ocr: (text) => (/[a-z]/.test(text) ? text : "") })
    await hidden.phone.type("你好")
    expect(hidden.state.field).toBe("你好")
    expect(hidden.state.reads).toBe(shown.state.reads)
  }))

test("a wrong word in the field is deleted and typed again once; wrong twice, it is deleted and reported", () =>
  quick(async () => {
    const bars = { gong: ["工", "公", "功"] }
    // The case from review: 功 went into the field while a new suggestion showed 公.
    const suggest = (field: string) => (field ? ["公"] : [])
    const once = typist({ bars, suggest, unlit: true, clicked: ["功", "公"] })
    once.state.field = "我要"
    await once.phone.type("公")
    expect(once.state.field).toBe("我要公")
    expect(once.sent.filter((line) => line === "key backspace")).toHaveLength(1)

    const twice = typist({ bars, suggest, title: "公司", unlit: true, clicked: ["功", "功"] })
    twice.state.field = "我要"
    expect(await failure(twice.phone.type("公"))).toContain('"公" went into the field as other characters twice')
    expect(twice.state.field).toBe("我要")

    // Return took 公 for 公园 and left yuan composing: 园 is taken from its bar, and nothing is deleted.
    const stray = typist({ short: ["公", "gong"] })
    await stray.phone.type("公园")
    expect(stray.state.field).toBe("公园")
    expect(stray.sent).toEqual(["type gongyuan", "key right", "key enter", "key right", "key enter"])
  }))

test("a part seen wrong with the next one's pinyin after it is put right first, then the next is keyed again", () =>
  quick(async () => {
    // 沃门 was clicked for 我们, and is seen when the next part is keyed: that is let go, the part before typed
    // again, then the next.
    const run = typist({ bars: { women: ["沃门", "我们"] }, unlit: true, clicked: ["沃门", "我们"] })
    run.state.field = "我说"
    await run.phone.type("今天天气很好我们一起去公园散步")
    expect(run.state.field).toBe("我说今天天气很好我们一起去公园散步")
    expect(run.sent.filter((line) => line === "key backspace")).toHaveLength(8)
    expect(run.sent.filter((line) => line === "type yiqiqugongyuansanbu")).toHaveLength(2)
  }))

