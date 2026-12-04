import { expect, spyOn, test } from "bun:test"
import { InputError, keyboardReport, Pointer } from "../src/device/iphone/hid.ts"
import { IPhone } from "../src/device/iphone/phone.ts"
import { blank, candidates, check, composing, type Field, inPlace, keyboardLanguage, letters, lit, norm, pick, PIECES, runs, unread } from "../src/device/iphone/pinyin.ts"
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
  // Some keyboard, not read for sure: never taken for English or pinyin. Handwriting, Emoji.
  expect(keyboardLanguage([token("手写", 0.06, 0.9), token("空格", 0.46, 0.88)])).toBe("unknown")
  expect(keyboardLanguage([token("拼", 0.06, 0.9), token("常用", 0.06, 0.66)])).toBe("unknown")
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

type Keyboard = "english" | "german" | "english read with four keys" | "pinyin" | "pinyin read with four keys" | "emoji" | "handwriting" | "japanese"
const LOOKS: Record<Keyboard, Token[]> = {
  english: [...KEYS, token("space", 0.45, 0.885)],
  german: [...KEYS.map((key) => (key.text === "y" ? { ...key, text: "z" } : key)), token("Leerzeichen", 0.45, 0.885)],
  "english read with four keys": [...KEYS.slice(0, 4), token("space", 0.45, 0.885)],
  pinyin: [...KEYS, token("空格", 0.46, 0.88)],
  "pinyin read with four keys": [...KEYS.slice(0, 4), token("空格", 0.46, 0.88)],
  emoji: [],
  handwriting: [token("手写", 0.06, 0.9), token("空格", 0.46, 0.88)],
  japanese: [...KEYS, token("空白", 0.45, 0.885)],
}

/** Words the make-believe pinyin keyboard offers: for what is composing, those whose pinyin starts it, longest first. */
const WORDS = ["今天天气很好", "今天天气不错", "今天", "天气", "很好", "不错", "我们", "一起去", "一起", "公园", "散步", "明天见", "明天", "见", "你好", "视频"]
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
  /** What each click takes, in turn, instead of the candidate under the pointer ("": it lets the pinyin go). */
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
}

/**
 * An iPhone with a make-believe phone behind it: one text field under a title, the pinyin keyboard's bar, a
 * highlight Right moves along it, and a pointer. It counts the screen's reads and the HID reports sent.
 */
function typist(o: Sim = {}) {
  const phone = Object.create(IPhone.prototype) as IPhone
  const { calls, pointer } = recorder()
  const sent: string[] = []
  const state = { cycle: o.cycle ?? ["pinyin", "english"], at: 0, field: "", composing: "", lit: -1, aiming: false, reads: 0, short: o.short }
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
  const look = (): Token[] => {
    state.reads++
    const text = state.field + state.composing
    const shown = o.ocr ? o.ocr(text) : text
    const suggestions = (o.suggest?.(text) ?? []).map((line, i) => token(line, 0.1, 0.3 + 0.05 * i))
    if (state.aiming && o.aimed === "gone") return [token(o.title ?? "", 0.1, 0.1)]
    return [
      ...(o.title ? [token(o.title, 0.1, 0.1)] : []),
      ...(shown ? [{ text: shown, left: 0.1, top: 0.2, right: 0.1 + 0.03 * shown.length, bottom: 0.23 }] : []),
      ...suggestions,
      ...(state.composing ? (state.aiming && Array.isArray(o.aimed) ? o.aimed : bar()) : []),
      ...LOOKS[now()],
    ]
  }
  const input = async (line: string) => {
    sent.push(line)
    const space = line.indexOf(" ")
    await pointer.run(space < 0 ? line : line.slice(0, space), space < 0 ? "" : line.slice(space + 1))
    if (line === "key ctrl+space") state.at++
    else if (line.startsWith("type ")) now().startsWith("pinyin") && /^[a-z]+$/.test(line.slice(5)) ? (state.composing += line.slice(5)) : (state.field += line.slice(5))
    else if (line === "key right") state.lit++
    else if (line === "key enter" || line === "key space") {
      if (!state.composing) state.field += line === "key enter" ? "\n" : " "
      else if (state.short && state.lit <= 0) take(...state.short), (state.short = undefined)
      else take(bar()[Math.max(state.lit, 0)]?.text)
    } else if (line === "click") {
      const x = (state as { x?: number }).x ?? 0
      const word = clicks.length ? clicks.shift() : bar().find((t) => t.left <= x && x <= t.right)?.text
      if (word === "") state.composing = ""
      else take(word)
      state.aiming = false
    } else if (line === "key esc") (state.composing = ""), (state.lit = -1), (state.aiming = false)
    else if (line === "key backspace") state.composing ? (state.composing = state.composing.slice(0, -1)) : (state.field = [...state.field].slice(0, -1).join(""))
  }
  Object.assign(phone, {
    input,
    read: async () => look(),
    readOf: async () => look(),
    frame: async () => new Uint8Array(),
    highlighted: async (_frame: Uint8Array, _bar: Token[], index: number) => !o.unlit && state.lit === index,
    blank: async (tokens: Token[], _frame: Uint8Array, field: Field) => unread(tokens, field) && !state.field,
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

test("one misread never changes the field, and a retype that left text behind is wrong, not ok", () =>
  quick(async () => {
    // 公园 went in; the first look after misses the field, the next reads 公yuan, then 公园.
    const reads = ["", "公yuan"]
    const once = typist({ ocr: (text) => (text === "公园" && reads.length ? reads.shift()! : text) })
    await once.phone.type("公园")
    expect(once.state.field).toBe("公园")
    expect(once.sent).not.toContain("key backspace")

    // Read 公yuan twice: one Backspace leaves 公, and the retype gives 公公园, which is wrong: all of it goes.
    let wrong = 2
    const twice = typist({ ocr: (text) => (text === "公园" && wrong-- > 0 ? "公yuan" : text) })
    expect(await failure(twice.phone.type("公园"))).toContain("went into the field as other characters twice")
    expect(twice.state.field).toBe("")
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
    await run.phone.type("公")
    expect(run.state.field).toBe("公")
    expect(run.sent.filter((line) => line === "key backspace")).toHaveLength(2)
  }))

test("no click with the candidate's box moved off the pointer down; a click that let the pinyin go is typed again", () =>
  quick(async () => {
    const bars = { gong: ["工", "公", "功"] }
    // 公 read 0.02 lower, still across from the pointer: the pointer is above its box.
    const down = typist({ bars, unlit: true, aimed: [box("工", 0.02, 0.07), box("公", 0.11, 0.16, 0.665), box("功", 0.2, 0.25)] })
    expect(await failure(down.phone.type("公"))).toContain("nothing was taken")
    expect(down.sent).not.toContain("click")

    // The click let the pinyin go and the empty field is seen blank: not ok, typed again.
    const gone = typist({ bars, unlit: true, clicked: [""] })
    await gone.phone.type("公")
    expect(gone.state.field).toBe("公")
    expect(gone.sent.filter((line) => line === "click")).toHaveLength(2)
    const field = { top: 0.63, bottom: 0.69, left: 0, right: 0.3, before: "", after: "" }
    expect(blank(gray([[2, 3]]), field)).toBe(true) // a caret
    expect(blank(gray([[5, 20]]), field)).toBe(false) // characters OCR did not read
  }))

test("two Latin keyboards told apart: English, then German, then pinyin", () =>
  quick(async () => {
    const run = typist({ cycle: ["english", "german", "pinyin"], bars: { gong: ["公"] } })
    await run.phone.type("公")
    expect(run.sent).toEqual(["key ctrl+space", "key ctrl+space", "type gong", "key right", "key enter"])
    expect(run.state.field).toBe("公")
  }))

test("pinyin read with four letter keys and its space bar is pinyin: Chinese goes in with no switch", () =>
  quick(async () => {
    const run = typist({ cycle: ["pinyin read with four keys"], bars: { gong: ["公"] } })
    await run.phone.type("公")
    expect(run.sent).toEqual(["type gong", "key right", "key enter"])
    expect(run.state.field).toBe("公")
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

test("what cannot be taken is keyed again in halves; a single character read in a merged bar stops, with nothing left", () =>
  quick(async () => {
    const halves = typist({ bars: { mingtianjian: [box("明天见 名填剑", 0.12, 0.6)] } })
    await halves.phone.type("明天见")
    expect(halves.state.field).toBe("明天见")
    expect(halves.sent.slice(0, 2)).toEqual(["type mingtianjian", "key esc"])

    const merged = typist({ bars: { a: [box("a　啊　阿", 0.01, 0.18)] } })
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

test("a field that cannot be read after a candidate taken for sure is trusted: typing goes on, with one look more", () =>
  quick(async () => {
    const shown = typist()
    await shown.phone.type("你好")
    const hidden = typist({ ocr: (text) => (/[a-z]/.test(text) ? text : "") })
    await hidden.phone.type("你好")
    expect(hidden.state.field).toBe("你好")
    expect(hidden.state.reads).toBe(shown.state.reads + 1)
  }))

test("a wrong word in the field is deleted and typed again once; wrong twice, it is deleted and reported", () =>
  quick(async () => {
    const bars = { gong: ["工", "公", "功"] }
    // The case from review: 功 went into the field while a new suggestion showed 公.
    const suggest = (field: string) => (field ? ["公"] : [])
    const once = typist({ bars, suggest, unlit: true, clicked: ["功", "公"] })
    await once.phone.type("公")
    expect(once.state.field).toBe("公")
    expect(once.sent.filter((line) => line === "key backspace")).toHaveLength(1)

    const twice = typist({ bars, suggest, title: "公司", unlit: true, clicked: ["功", "功"] })
    expect(await failure(twice.phone.type("公"))).toContain('"公" went into the field as other characters twice')
    expect(twice.state.field).toBe("")

    // Return took 公 for 公园 and left yuan composing: let go, deleted and typed again.
    const stray = typist({ short: ["公", "gong"] })
    await stray.phone.type("公园")
    expect(stray.state.field).toBe("公园")
    expect(stray.sent).toContain("key esc")
  }))

test("a part seen wrong with the next one's pinyin after it is put right first, then the next is keyed again", () =>
  quick(async () => {
    // 沃门 was clicked for 我们, and is seen when the next part is keyed: that is let go, the part before typed
    // again, then the next.
    const run = typist({ bars: { women: ["沃门", "我们"] }, unlit: true, clicked: ["沃门", "我们"] })
    await run.phone.type("今天天气很好我们一起去公园散步")
    expect(run.state.field).toBe("今天天气很好我们一起去公园散步")
    expect(run.sent.filter((line) => line === "key backspace")).toHaveLength(8)
    expect(run.sent.filter((line) => line === "type yiqiqugongyuansanbu")).toHaveLength(2)
  }))

test("ASCII on a pinyin keyboard read with four letter keys goes to English first; on English read with four, and with no keyboard, as it is", () =>
  quick(async () => {
    const sparse = typist({ cycle: ["pinyin read with four keys", "english"] })
    await sparse.phone.type("ni hao")
    expect(sparse.sent).toEqual(["key ctrl+space", "type ni", "key space", "type hao"])
    expect(sparse.state.field).toBe("ni hao")

    for (const cycle of [["english read with four keys"], ["emoji"]] as Keyboard[][]) {
      const plain = typist({ cycle })
      await plain.phone.type("ni hao")
      expect(plain.sent).toEqual(["type ni", "key space", "type hao"])
    }
  }))

test("setKeyboard goes on past Emoji and handwriting to pinyin", () =>
  quick(async () => {
    const { phone, sent, state } = typist({ cycle: ["emoji", "handwriting", "pinyin", "english"], bars: { gong: ["公"] } })
    await phone.type("公")
    expect(sent).toEqual(["key ctrl+space", "key ctrl+space", "type gong", "key right", "key enter"])
    expect(state.field).toBe("公")
  }))

test("each text reads the keyboard anew: with Emoji gone, OK is still typed on English", () =>
  quick(async () => {
    const { phone, state } = typist({ cycle: ["pinyin", "emoji", "english"], bars: { gong: ["公"] } })
    await phone.type("公OK")
    state.cycle = ["pinyin", "english"]
    state.at = 0
    await phone.type("公OK")
    expect(state.field).toBe("公OK公OK")
  }))

test("with no pinyin on the phone, setKeyboard goes round once, back to the keyboard it started on, and types nothing", () =>
  quick(async () => {
    const english = typist({ cycle: ["english", "emoji", "japanese"] })
    expect(await failure(english.phone.type("公"))).toContain("Ctrl+Space went through: english, none to read, another language")
    expect(english.sent).toEqual(["key ctrl+space", "key ctrl+space", "key ctrl+space"])

    const emoji = typist({ cycle: ["emoji", "handwriting", "japanese", "english"] })
    expect(await failure(emoji.phone.type("公"))).toContain("Simplified Pinyin")
    expect(emoji.sent.every((line) => line === "key ctrl+space")).toBe(true)
    expect(emoji.state.at % 4).toBe(0) // on Emoji again
    expect(emoji.state.field).toBe("")

    // Emoji cannot be told from another keyboard: handwriting read again tells it came round. Back on Emoji
    // after six presses, within the seven of main.
    const none = typist({ cycle: ["emoji", "handwriting", "japanese"] })
    expect(await failure(none.phone.type("公"))).toContain("Simplified Pinyin")
    expect(none.sent).toEqual(Array(6).fill("key ctrl+space"))
    expect(none.state.at % 3).toBe(0)
  }))
