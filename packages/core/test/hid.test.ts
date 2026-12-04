import { expect, spyOn, test } from "bun:test"
import { InputError, keyboardReport, Pointer } from "../src/device/iphone/hid.ts"
import { IPhone } from "../src/device/iphone/phone.ts"
import { candidates, choose, keyboardLanguage, letters, listed, PIECES, runs } from "../src/device/iphone/pinyin.ts"
import type { Gray } from "../src/pixels.ts"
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
  Object.assign(phone, { hops: new Map(), listGone: 0, input: async (line: string) => void sent.push(line), look: async () => ({ tokens: english, frame: new Uint8Array() }) })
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

type Keyboard = "english" | "pinyin" | "uk" | "deutsch" | "emoji" | "japanese"
const LOOKS: Record<Keyboard, Token[]> = {
  english: [...KEYS, token("space", 0.45, 0.885)],
  pinyin: [...KEYS, token("空格", 0.46, 0.88)],
  uk: [...KEYS, token("space", 0.45, 0.885)],
  deutsch: [..."qWertzUiop"].map((key, i) => token(key, 0.04 + 0.1 * i, 0.702)).concat(token("Leerzeichen", 0.4, 0.885)),
  emoji: [token("常用", 0.1, 0.7)],
  japanese: [...KEYS, token("空白", 0.45, 0.885)],
}
/** Each keyboard's row on the list Ctrl+Space shows, as OCR reads it (it splits English | （US）). */
const NAMES: Record<Keyboard, string[]> = {
  english: ["English", "（US）"],
  pinyin: ["简体拼音"],
  uk: ["English", "（UK）"],
  deutsch: ["Deutsch"],
  emoji: ["表情符号"],
  japanese: ["日本語口", "字"],
}

/** Words the make-believe pinyin keyboard offers: for what is composing, those whose pinyin starts it, longest first. */
const WORDS = ["今天天气很好", "今天天气不错", "今天", "天气", "很好", "不错", "我们", "一起去", "一起", "公园", "散步", "明天见", "明天", "见", "你好", "视频", "一下", "园"]
const box = (text: string, left: number, right: number, top = 0.645): Token => ({ text, left, top, right, bottom: top + 0.03 })

/** The make-believe clock the waits of `quick` move on: the list of keyboards is up from 0.3 s (0.4 s on the phone; the waits here are a little short of what was asked) to 1.7 s after a press. */
const clock = { now: 0 }

interface Sim {
  /** Ctrl+Space goes round these; the first is up at the start. */
  cycle?: Keyboard[]
  title?: string
  /** The bar for what is composing, instead of the one from WORDS: words, or boxes as OCR reads them. */
  bars?: Record<string, string[] | Token[]>
  /** What OCR reads for the field's text. */
  ocr?: (text: string) => string
  /** Return takes the first candidate but only this much of the pinyin, once. */
  short?: [word: string, keys: string]
  /** The last key of ASCII typed lands only when the screen is next looked at or another key comes: after a
   * Ctrl+Space sent at once, on the keyboard it went to. */
  lag?: boolean
  /** No picture of the screen can be had (its text still can be read): false, asking fails; "stalled", it never
   * comes; a number, only that request (counting from 1) fails. */
  pictures?: false | "stalled" | number
  /** What the keys read as on a keyboard, instead of LOOKS (the pinyin keyboard's faint 拼 missed). */
  looks?: Partial<Record<Keyboard, Token[]>>
  /** The keyboards on the list, in its order: by default those of `cycle`, then Emoji and Japanese. */
  order?: Keyboard[]
  /** The rows of the list as OCR reads them, from all of them; false: the list is never up. */
  list?: false | ((rows: Token[]) => Token[])
  /** Text of the page that is there all along, and boxes of it drawn in a shade (an icon beside a label). */
  page?: Token[]
  shades?: [box: Token, shade: number][]
}

/**
 * An iPhone with a make-believe phone behind it: one text field under a title, the pinyin keyboard's bar, a
 * highlight Right moves along it, a pointer, and the list of keyboards a press of Ctrl+Space shows for a moment.
 * Its pictures change shade with every key that lands; a look's picture is drawn from what is on the screen. It
 * counts the screen's reads and the HID reports sent.
 */
function typist(o: Sim = {}) {
  const phone = Object.create(IPhone.prototype) as IPhone
  const { calls, pointer } = recorder()
  const sent: string[] = []
  const state = { cycle: o.cycle ?? ["pinyin", "english"], at: 0, field: "", composing: "", lit: -1, reads: 0, short: o.short, pending: "", version: 0, x: 0, pressed: -Infinity, frames: 0, times: [] as [string, number][] }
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
  // The list: one row per keyboard, in the order Ctrl+Space goes, the one in use lit.
  const LIST = { left: 0.34, top: 0.26, pitch: 0.055 }
  const order = o.order ?? [...new Set<Keyboard>([...state.cycle, "emoji", "japanese"])]
  const rows = (): Token[] => {
    if (o.list === false || clock.now - state.pressed < 300 || clock.now - state.pressed >= 1700) return []
    const all = order.flatMap((keyboard, i) => {
      const top = LIST.top + i * LIST.pitch
      let left = LIST.left
      return NAMES[keyboard].map((text) => {
        const t = { text, left, top, right: left + 0.03 * [...text].length + 0.02, bottom: top + 0.025 }
        left = t.right
        return t
      })
    })
    return o.list ? o.list(all) : all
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
    return [
      ...(o.title ? [token(o.title, 0.1, 0.1)] : []),
      ...(shown ? [{ text: shown, left: 0.1, top: 0.2, right: 0.1 + 0.03 * shown.length, bottom: 0.23 }] : []),
      ...(o.page ?? []),
      ...rows(),
      ...(state.composing ? bar() : []),
      ...(o.looks?.[now()] ?? LOOKS[now()]),
    ]
  }
  // What a look's picture shows: text bright, the list's card dark grey with the chosen row in a lighter pill.
  const pictures = new Map<number, Gray>()
  const draw = (): Gray => {
    const [width, height] = [360, 780]
    const data = new Uint8Array(width * height)
    const fill = (left: number, top: number, right: number, bottom: number, shade: number) => {
      for (let y = Math.max(0, Math.floor(top * height)); y < Math.min(height, Math.ceil(bottom * height)); y++)
        for (let x = Math.max(0, Math.floor(left * width)); x < Math.min(width, Math.ceil(right * width)); x++) data[y * width + x] = shade
    }
    const list = clock.now - state.pressed >= 300 && clock.now - state.pressed < 1700
    if (list) {
      const chosen = order.indexOf(now())
      fill(LIST.left - 0.054, LIST.top - 0.02, LIST.left + 0.37, LIST.top + order.length * LIST.pitch, 16)
      fill(LIST.left - 0.036, LIST.top + chosen * LIST.pitch - 0.012, LIST.left + 0.36, LIST.top + chosen * LIST.pitch + 0.037, 41)
    }
    for (const [b, shade] of o.shades ?? []) fill(b.left, b.top, b.right, b.bottom, shade)
    const text = [...(o.page ?? []), ...(state.field ? [{ left: 0.1, top: 0.2, right: 0.1 + 0.03 * state.field.length, bottom: 0.23 }] : [])]
    // The list's rows are drawn whether OCR reads them or not.
    const shown = o.list === false || !list ? [] : order.map((_, i) => ({ left: LIST.left, top: LIST.top + i * LIST.pitch, right: LIST.left + 0.2, bottom: LIST.top + i * LIST.pitch + 0.025 }))
    for (const b of [...text, ...shown]) fill(b.left, b.top + 0.005, b.right, b.bottom - 0.005, 200)
    return { width, height, data }
  }
  const input = async (line: string) => {
    sent.push(line)
    state.times.push([line, clock.now])
    const space = line.indexOf(" ")
    await pointer.run(space < 0 ? line : line.slice(0, space), space < 0 ? "" : line.slice(space + 1))
    state.version++
    if (line === "key ctrl+space") {
      state.at++
      state.pressed = clock.now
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
    } else if (line === "click") take(bar().find((t) => t.left <= state.x && state.x <= t.right)?.text)
    else if (line === "key esc") (state.composing = ""), (state.lit = -1)
    else if (line === "key backspace") state.composing ? (state.composing = state.composing.slice(0, -1)) : (state.field = [...state.field].slice(0, -1).join(""))
  }
  Object.assign(phone, {
    hops: new Map(),
    listGone: 0,
    input,
    look: async () => {
      const tokens = look()
      pictures.set(pictures.size + 1, draw())
      return { tokens, frame: new Uint8Array([pictures.size]) }
    },
    frame: async () => {
      state.frames++
      if (o.pictures === false || o.pictures === state.frames) throw new Error("no picture")
      if (o.pictures === "stalled") return new Promise<Uint8Array>(() => {})
      flush()
      return new Uint8Array()
    },
    // A look's picture as drawn; any other picture: its shade changes with every key that lands.
    gray: async (frame: Uint8Array) => pictures.get(frame[0] ?? -1) ?? { width: 200, height: 200, data: new Uint8Array(200 * 200).fill(20 + (state.version % 5) * 40) },
    point: async (x: number) => void (state.x = x / 1000),
  })
  return { phone, sent, state, reports: () => calls.length }
}

/** Without the real waits. */
async function quick(body: () => Promise<void>, waits: number[] = []) {
  const sleep = spyOn(Bun, "sleep").mockImplementation(async (ms) => {
    waits.push(Number(ms))
    clock.now += Number(ms)
  })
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

test("Ctrl+Space waits for the last key of ASCII to be seen in: no letter goes into the pinyin after it", () =>
  quick(async () => {
    const run = typist({ lag: true })
    await run.phone.type("一下walk一下walk一下")
    expect(run.state.field).toBe("一下walk一下walk一下")
  }))

test("pictures that cannot be had never keep a key from being sent: the whole second is waited instead", async () => {
  const waits: number[] = []
  const sleep = spyOn(Bun, "sleep").mockImplementation(async (ms) => void waits.push(Number(ms)))
  try {
    const run = typist({ pictures: false, bars: { gong: ["公"] } })
    await run.phone.type("公walk公")
    expect(run.state.field).toBe("公walk公")
    expect(run.sent).toContain("type wal")
    expect(run.sent).toContain("type k")
    expect(waits.some((ms) => ms > 900)).toBe(true)
  } finally {
    sleep.mockRestore()
  }
})

test("a picture asked for that never comes holds the last key a second at most, by the clock", () =>
  quick(async () => {
    const run = typist({ pictures: "stalled", bars: { gong: ["公"] } })
    const started = Date.now()
    await run.phone.type("公walk公")
    const took = Date.now() - started
    expect(run.state.field).toBe("公walk公")
    expect(run.sent).toContain("type k")
    expect(took).toBeGreaterThanOrEqual(900)
    expect(took).toBeLessThan(1500)
  }))

/** What `type` sends and the keyboard it ends on, with the list of keyboards read (`sim`) and with it never up (main's way). */
async function both(text: string, o: Sim) {
  const waits: number[] = []
  const run = typist(o)
  const main = typist({ ...o, list: false })
  let error = ""
  let mainError = ""
  await quick(async () => void (error = await failure(run.phone.type(text))), waits)
  await quick(async () => void (mainError = await failure(main.phone.type(text))))
  return { run, main, error, mainError, waited: waits.some((ms) => ms >= 2000) }
}

test("the list Ctrl+Space shows takes pinyin and English at once, and nothing else", async () => {
  // Pinyin to English and back, with no wait for the list to go: the same keys as main, and as many reads (the
  // keys before the press, then the list where main reads the keys after the wait).
  const english = await both("hello", { cycle: ["pinyin", "english"] })
  expect([english.run.state.field, english.error, english.waited]).toEqual(["hello", "ok", false])
  expect(english.run.sent).toEqual(english.main.sent)
  expect(english.run.state.reads).toBe(2)
  const pinyin = await both("你好", { cycle: ["english", "pinyin"] })
  expect([pinyin.run.state.field, pinyin.error, pinyin.waited]).toEqual(["你好", "ok", false])
  expect(pinyin.run.sent).toEqual(pinyin.main.sent)
  // On the phone, after English the pinyin keyboard's faint 拼 is missed and its keys read as English: main
  // goes round and stops; the list says it is pinyin.
  const faint = await both("你好", { cycle: ["english", "pinyin"], looks: { pinyin: LOOKS.english } })
  expect([faint.run.state.field, faint.error]).toEqual(["你好", "ok"])
  expect(faint.mainError).toContain("could not be brought to Simplified Pinyin")
  // Japanese on the way to English is not taken from the list: its keys are read after the wait, as main does.
  const japanese = await both("hello", { cycle: ["pinyin", "japanese", "english"] })
  expect([japanese.run.state.field, japanese.waited]).toEqual(["hello", true])
  expect(japanese.run.sent).toEqual(japanese.main.sent)
  expect(japanese.run.sent.filter((line) => line === "key ctrl+space")).toHaveLength(2)
})

test("rows of the page never count as the list: 拼音练习, or a page listing the keyboards", async () => {
  // Round 6 of #103: English (US), English (UK), Pinyin; after the first press OCR misses the lit English (UK)
  // row, and the page has two rows aligned with the list, one with an icon beside it.
  const lessons = [token("拼音练习", 0.34, 0.15), token("今日练习", 0.34, 0.205)]
  const missed = await both("公", {
    cycle: ["english", "uk", "pinyin"],
    bars: { gong: ["公"] },
    page: lessons,
    shades: [[{ text: "", left: 0.31, top: 0.15, right: 0.335, bottom: 0.18 }, 90]],
    list: (rows) => rows.filter((row) => row.text !== "（UK）" && !(row.text === "English" && row.top > 0.3)),
  })
  expect([missed.run.state.field, missed.error]).toEqual(["公", "ok"])
  expect(missed.run.sent).toEqual(missed.main.sent)
  expect(missed.run.sent.filter((line) => line === "key ctrl+space")).toHaveLength(2)
  // A page naming the keyboards (Settings > Keyboards), 简体拼音 beside a lit icon, and no list read: the
  // English (UK) the press went to is read as main reads it, and the press after reaches pinyin.
  const settings = await both("公", {
    cycle: ["english", "uk", "pinyin"],
    bars: { gong: ["公"] },
    page: [token("简体拼音", 0.06, 0.3), token("English", 0.06, 0.355), token("表情符号", 0.06, 0.41)],
    shades: [[{ text: "", left: 0.03, top: 0.3, right: 0.055, bottom: 0.33 }, 90]],
    list: () => [],
  })
  expect([settings.run.state.field, settings.error, settings.waited]).toEqual(["公", "ok", true])
  expect(settings.run.sent).toEqual(settings.main.sent)
})

test("a second Latin layout on the list is neither skipped nor taken for English", async () => {
  // Deutsch lit: not English on the list, so its keys are read after the wait, and read as English (main's way).
  const deutsch = await both("hello", { cycle: ["pinyin", "deutsch"] })
  expect([deutsch.run.state.field, deutsch.error, deutsch.waited]).toEqual(["hello", "ok", true])
  expect(deutsch.run.sent).toEqual(["key ctrl+space", "type hello"])
  // English (US), Deutsch, English (UK), then pinyin: three presses, as main.
  const three = await both("公", { cycle: ["english", "deutsch", "uk", "pinyin"], bars: { gong: ["公"] } })
  expect([three.run.state.field, three.error]).toEqual(["公", "ok"])
  expect(three.run.sent).toEqual(three.main.sent)
  expect(three.run.sent.filter((line) => line === "key ctrl+space")).toHaveLength(3)
})

test("a list not read for certain is main's way: the wait, then the keys read", async () => {
  // The list never up; a row of it missed (no even spacing); a second lit row; only two keyboards on it.
  for (const o of [
    { list: false },
    { list: (rows: Token[]) => rows.filter((row) => row.text !== "表情符号") },
    { shades: [[{ text: "", left: 0.31, top: 0.37, right: 0.335, bottom: 0.4 }, 41]] },
    { order: ["pinyin", "english"] },
  ] as Sim[]) {
    const run = await both("hello 你好", { cycle: ["pinyin", "english"], ...o })
    expect([run.run.state.field, run.error, run.waited]).toEqual(["hello 你好", "ok", true])
    expect(run.run.sent).toEqual(run.main.sent)
  }
})

test("a picture missed while the keys before the last settle leaves no old one to compare: the second is waited out", () =>
  quick(async () => {
    // The second picture asked for, the first while settling, fails.
    const run = typist({ pictures: 2, bars: { gong: ["公"] } })
    Object.assign(run.phone, { hops: new Map([["pinyin>english", 1], ["english>pinyin", 1]]) }) // both switches known
    await run.phone.type("公walk公")
    expect(run.state.field).toBe("公walk公")
    const k = run.state.times.findIndex(([line]) => line === "type k")
    const next = run.state.times.slice(k).find(([line]) => line === "key ctrl+space")!
    expect(next[1] - run.state.times[k]![1]).toBeGreaterThan(900)
  }))
