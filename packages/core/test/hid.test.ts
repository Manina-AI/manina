import { expect, spyOn, test } from "bun:test"
import { CLICK_DWELL_MS, InputError, keyboardReport, Pointer } from "../src/device/iphone/hid.ts"
import { IPhone } from "../src/device/iphone/phone.ts"
import { candidates, choose, keyboardLanguage, keysTop, letters, PIECES, readByPc, runs } from "../src/device/iphone/pinyin.ts"
import { appPlace, asciiSeen, secureField, inField, islandLegs, mixedHan, onIsland, keyboardUp, nearly, permissionAlert, spaceMark, spotlightHeads, spotlightUp, topHit, underSettings } from "../src/device/iphone/phone.ts"
import type { Token } from "../src/device/view.ts"
import { png } from "./png.ts"
import { pngOfRows } from "../src/pixels.ts"
import { codeOf, coded } from "../src/stats.ts"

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

test.each(["left", "right"] as const)("a phone facing %s rotates both the corner reset and every mouse delta", async side => {
  const { calls, pointer } = recorder()
  pointer.turn = side
  await pointer.run("home")
  await pointer.run("move", "3 4 10")
  const sign = side === "right" ? 1 : -1
  const delta = (i: number) => calls[i]![1].slice(1, 3).map(signed)
  expect(delta(0)).toEqual([0, -127 * sign])
  expect(delta(25)).toEqual([127 * sign, 0])
  expect(delta(35)).toEqual([-4 * sign, 3 * sign])
})

test.each([false, true])("vertical Skydive strokes on iPhone stop before release (drag: %s)", async (drag) => {
  const phone = Object.create(IPhone.prototype) as IPhone
  const moves: number[] = []
  let released = 0
  Object.assign(phone, {
    frame: async () => png(200, 400),
    travel: () => [0, 500, 1000],
    point: async () => {},
    input: async (command: string) => {
      if (command.startsWith("move ")) moves.push(performance.now())
      if (command === "release") released = performance.now()
    },
  })
  await phone.unaided().stroke!([[100, 240], [100, 160]], 22, 131, undefined, drag)
  expect(moves).toHaveLength(20)
  // 120 ms + 900 ms per screen height of travel (here a fifth: 300 ms), then 100 ms still before release.
  expect(moves.at(-1)! - moves[0]!).toBeGreaterThan(250)
  expect(released - moves.at(-1)!).toBeGreaterThanOrEqual(95)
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
  const beforeClick = performance.now()
  await pointer.run("click")
  const clickMs = performance.now() - beforeClick
  expect(CLICK_DWELL_MS).toBeGreaterThanOrEqual(120)
  expect(CLICK_DWELL_MS).toBeLessThanOrEqual(220)
  expect(clickMs).toBeGreaterThanOrEqual(CLICK_DWELL_MS - 15)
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

test("an iPhone that stops lets go of everything it held first", async () => {
  const { calls, pointer } = recorder()
  const phone = Object.create(IPhone.prototype) as IPhone
  const stopped: string[] = []
  const stop = (what: string) => ({ stop: async () => void stopped.push(what) })
  Object.assign(phone, { pointer, busy: Promise.resolve(), moves: 0, radio: { status: { ready: true }, ...stop("radio") }, air: stop("air"), video: stop("video") })
  await phone.input("press")
  await phone.stop()
  expect(calls.slice(1)).toEqual([[2, [0, 0, 0, 0, 0]], [1, [0, 0, 0, 0, 0, 0, 0, 0]], [3, [0, 0]]])
  expect(stopped.sort()).toEqual(["air", "radio", "video"])
})

test("a button or key whose report fails is let go at once: the next move is no drag", async () => {
  // Reproduced with a refused or timed-out first report: the button stayed down in the next move.
  for (const [command, arg] of [["click", ""], ["flick", "-371 0 10"], ["press", ""], ["press_for", "30"], ["key", "a"]] as const) {
    for (const failUp of [false, true]) {
      const reports: number[][] = []
      const failure = new InputError("button down failed")
      const pointer = new Pointer(async (report, data) => {
        reports.push([report, ...data])
        if (reports.length === 1) throw failure
        if (failUp && reports.length === 2) throw new InputError("link unavailable")
      })
      await expect(pointer.run(command, arg)).rejects.toBe(failure)
      await pointer.run("move", "2 0 10")
      const down = command === "key" ? [1, 0, 0, 4, 0, 0, 0, 0, 0] : [2, 1, 0, 0, 0, 0]
      const up = command === "key" ? [1, 0, 0, 0, 0, 0, 0, 0, 0] : [2, 0, 0, 0, 0, 0]
      expect(reports).toEqual([down, up, [2, 0, 2, 0, 0, 0]])
    }
  }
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
  // Keys read several to a box, as on our test 13 Pro in Notes: still the English keyboard, and the phone types.
  const grouped = [token("QWERT", 0.1, 0.698), token("Y", 0.53, 0.697), token("UIOP", 0.7, 0.698), token("ASDFGH", 0.25, 0.762), token("KL", 0.8, 0.761), token("Z", 0.18, 0.825), token("XCVBNM", 0.4, 0.825)]
  expect(keyboardLanguage(grouped)).toBe("english")
  expect(keyboardUp(grouped)).toBe(true)
  // One row's letters as words (Spotlight's results) are no keyboard.
  expect(keyboardLanguage([token("your", 0.1, 0.7), token("type", 0.4, 0.7), token("output", 0.6, 0.7)])).toBeUndefined()
})

test("keys a PC's text recognition misreads still place the keyboard and its bar", () => {
  readByPc(true)
  // The top row read as "W《e" and "u《1" alone (marks between keys): the row of a s d f, l read as 丨, places it.
  const row = (texts: string[], top: number) => texts.map((text, i) => token(text, 0.05 + 0.1 * i, top))
  const keys = [...row(["W《e", "u《1"], 0.7), ...row(["a", "s", "《d", "f", "g", "h", "J", "k", "丨"], 0.76), ...row(["Z", "X", "C", "v", "b", "n", "m"], 0.826)]
  expect(keysTop(keys)).toBeCloseTo(0.694, 2)
  expect(candidates([token("你", 0.02), token("尼", 0.12), ...keys]).map((c) => c.text)).toEqual(["你", "尼"])
  expect(keyboardLanguage([token("你", 0.02), token("尼", 0.12), ...keys])).toBe("pinyin")
  expect(keyboardLanguage(keys)).toBe("english")
  // The emoji keyboard, its search field not read: no letter keys, and its key back to the last keyboard says 拼音.
  expect(keyboardLanguage([token("0", 0.1, 0.77), token("拼音", 0.03, 0.89)])).toBe("other")
  readByPc(false)
})

test("candidates are the line above the keys, and the longest start of what is wanted is taken", () => {
  const tokens = [token("nihao", 0.06, 0.138), token("格式", 0.05, 0.581), token("你号", 0.51), token("你好", 0.02), token("v", 0.93), ...KEYS]
  expect(candidates(tokens).map((c) => c.text)).toEqual(["你好", "你号"])
  expect(candidates([token("你好", 0.02)])).toEqual([])
  const bar = [token("明", 0.02), token("明天", 0.2), token("名", 0.4), token("明天见面", 0.6)]
  expect(choose(bar, "明天见")).toMatchObject({ index: 1, token: { text: "明天" } })
  expect(choose(bar, "后天")).toBeUndefined()
  // Over a dark keyboard read as four keys, a line of the page made of the row's letters is not the keys.
  const page = [token("Your", 0.1, 0.41), token("type", 0.3, 0.41), token("power", 0.5, 0.41)]
  const dark = ["w", "y", "u", "i"].map((key, i) => token(key, 0.1 + 0.2 * i, 0.69))
  expect(keysTop([...page, token("王玥", 0.02, 0.63), ...dark])).toBeCloseTo(0.69, 2)
})

/** An iPhone with no phone behind it: what it would send, and an English keyboard on every look. */
/** A screen that holds still while the focus is read before typing (`focusSeen`). */
const STILL = async () => ({ frame: Uint8Array.of(0), thumb: { width: 9, height: 19, data: new Uint8Array(9 * 19) } })

function fakeIPhone() {
  const phone = Object.create(IPhone.prototype) as IPhone
  const sent: string[] = []
  const english = [..."qwertyuiopasd"].map((key, i) => token(key, 0.05 * i, 0.7))
  Object.assign(phone, { hops: new Map(), input: async (line: string) => void sent.push(line), read: async () => english, look: STILL })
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
const WORDS = ["今天天气很好", "今天天气不错", "今天", "天气", "很好", "不错", "我们", "一起去", "一起", "公园", "散步", "明天见", "明天", "见", "你好", "视频", "一下", "园", "你"]
const box = (text: string, left: number, right: number, top = 0.645): Token => ({ text, left, top, right, bottom: top + 0.03 })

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
  /** The candidates the arrow at the bar's right end shows, for what is composing. */
  panels?: Record<string, string[]>
  /** Return puts in the letters composing, not a candidate. */
  rawEnter?: boolean
  rawSpace?: boolean
  /** Space takes the candidate only by the time the screen is next looked at: a Ctrl+Space sent before puts the
   * letters in as they are (Notes, ceshimanina for 测试 manina). */
  slowSpace?: boolean
  /** This many clicks on the bar miss its candidates, which puts the letters composing in as they are. */
  missedClicks?: number
  /** On iOS a space after selecting a pinyin candidate can be consumed by the keyboard. */
  eatsSpace?: boolean
  /** Text of the page itself, on every look. */
  page?: Token[]
  /** The last key of ASCII typed lands only when the screen is next looked at or another key comes: after a
   * Ctrl+Space sent at once, on the keyboard it went to. */
  lag?: boolean
  /** How OCR reads a candidate of the bar, when not as it is (今天天气很 read as 今天天气). */
  misread?: Record<string, string>
  /** After the first Space that takes a candidate, this many looks still show the screen from before it. */
  staleAfterSpace?: number
}

/**
 * An iPhone with a make-believe phone behind it: one text field under a title, the pinyin keyboard's bar, a
 * highlight Right moves along it, and a pointer. Its pictures change shade with every key that lands. It counts
 * the screen's reads and the HID reports sent.
 */
function typist(o: Sim = {}) {
  const phone = Object.create(IPhone.prototype) as IPhone
  const { calls, pointer } = recorder()
  const sent: string[] = []
  const state = { cycle: o.cycle ?? ["pinyin", "english"], at: 0, field: "", composing: "", lit: -1, reads: 0, short: o.short, pending: "", version: 0, x: 0, y: 0, panel: false, spaced: false }
  const now = () => state.cycle[state.at % state.cycle.length]!
  /**
   * The candidates where they stand, and the boxes OCR reads them as: "玥|悦" is two candidates read as one box, and
   * "我们命题啊 我们" two read as one box with a space between them. A Han character is 0.05 wide, any other 0.028.
   */
  const shelf = (): { each: Token[]; read: Token[] } => {
    const given = o.bars?.[state.composing]
    if (given?.length && typeof given[0] !== "string") return { each: given as Token[], read: given as Token[] }
    const list = (given as string[] | undefined) ?? WORDS.filter((w) => state.composing.startsWith(letters(w))).sort((a, b) => letters(b).length - letters(a).length)
    const each: Token[] = []
    const read: Token[] = []
    let left = 0.02
    for (const group of list) {
      const start = left
      for (const word of group.split(/[| ]/)) {
        const right = left + [...word].reduce((n, c) => n + (/[一-鿿]/.test(c) ? 0.05 : 0.028), 0)
        each.push(box(word, left, right))
        left = right + 0.04
      }
      const seen = group.replaceAll("|", "")
      read.push(box(o.misread?.[seen] ?? seen, start, left - 0.04))
    }
    return { each, read }
  }
  const bar = () => shelf().each
  /** The panel: candidates in rows of four over where the keys were. */
  const panel = (): Token[] => (o.panels?.[state.composing] ?? []).map((word, i) => box(word, 0.05 + 0.22 * (i % 4), 0.1 + 0.22 * (i % 4), 0.7 + 0.06 * Math.floor(i / 4)))
  const ARROW = box("v", 0.93, 0.97)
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
  let shown: Token[] = []
  let stale = 0
  const look = (): Token[] => {
    flush()
    if (state.spaced) (state.spaced = false), take(bar()[0]?.text)
    state.reads++
    if (stale > 0) {
      stale--
      return shown
    }
    shown = fresh()
    return shown
  }
  const fresh = (): Token[] => {
    const text = state.field + state.composing
    const shown = o.ocr ? o.ocr(text) : text
    return [
      ...(o.title ? [token(o.title, 0.1, 0.1)] : []),
      ...(o.page ?? []),
      ...(shown ? [{ text: shown, left: 0.1, top: 0.2, right: 0.1 + 0.03 * shown.length, bottom: 0.23 }] : []),
      ...(state.panel ? panel() : [...(state.composing ? [...shelf().read, ARROW] : []), ...LOOKS[now()]]),
    ]
  }
  const input = async (line: string) => {
    sent.push(line)
    const space = line.indexOf(" ")
    await pointer.run(space < 0 ? line : line.slice(0, space), space < 0 ? "" : line.slice(space + 1))
    state.version++
    if (line === "key ctrl+space") {
      if (state.spaced) (state.spaced = false), (state.field += state.composing), (state.composing = "")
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
      if (o.eatsSpace && !state.composing && line === "key space" && now() === "pinyin") return
      if (!state.composing) state.field += line === "key enter" ? "\n" : " "
      else if ((o.rawEnter && line === "key enter") || (o.rawSpace && line === "key space")) (state.field += state.composing), (state.composing = "")
      else if (state.short && state.lit <= 0) take(...state.short), (state.short = undefined)
      else if (o.slowSpace && state.lit <= 0) state.spaced = true
      else {
        if (o.staleAfterSpace) (stale = o.staleAfterSpace), (o.staleAfterSpace = 0)
        take(bar()[Math.max(state.lit, 0)]?.text)
      }
    } else if (line === "click") {
      const on = (t: Token) => t.left <= state.x && state.x <= t.right && t.top <= state.y && state.y <= t.bottom
      if (state.panel) {
        state.panel = false
        take(panel().find(on)?.text)
      } else if (state.composing && on(ARROW)) state.panel = true
      else if (o.missedClicks && state.composing) o.missedClicks--, (state.field += state.composing), (state.composing = "")
      else take(bar().find(on)?.text)
    } else if (line === "key esc") (state.composing = ""), (state.lit = -1), (state.panel = false)
    else if (line === "key backspace") state.composing ? (state.composing = state.composing.slice(0, -1)) : (state.field = [...state.field].slice(0, -1).join(""))
  }
  Object.assign(phone, {
    hops: new Map(),
    input,
    look: STILL,
    read: async () => look(),
    textOn: async () => [],
    frame: async () => {
      flush()
      return new Uint8Array()
    },
    // A picture: its shade changes with every key that lands.
    gray: async () => ({ width: 200, height: 200, data: new Uint8Array(200 * 200).fill(20 + (state.version % 5) * 40) }),
    point: async (x: number, y: number) => {
      state.x = x / 1000
      state.y = y / 1000
      return { frame: new Uint8Array(), at: [x, y] }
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



test("the space between a Chinese word and an English word reaches the field", () =>
  quick(async () => {
    for (const slowSpace of [false, true]) {
      const run = typist({ slowSpace, eatsSpace: true, bars: { ceshi: ["测试"] } })
      await run.phone.type("测试 manina")
      expect(run.state.field).toBe("测试 manina")
    }
  }))

test("the first candidate before an English word is taken with Space, not a tap that can miss and put its letters in", () =>
  quick(async () => {
    const run = typist({ slowSpace: true, missedClicks: 1, bars: { wangyue: ["王玥"], beijing: ["北京"] } })
    await run.phone.type("王玥 hello 北京")
    expect(run.state.field).toBe("王玥 hello 北京")
  }))

test("the rest of a run is not keyed again while the bar has candidates for it, though its letters are not read", () =>
  quick(async () => {
    // As a PC's text recognition reads the field: the letters composing are not read.
    const run = typist({ ocr: (text) => text.replace(/[a-z]+$/, ""), bars: { jintiantianqi: ["今天"], tianqi: ["天气"] } })
    await run.phone.type("今天天气")
    expect(run.state.field).toBe("今天天气")
  }))

test("a bar read while the run's letters are still coming is read again before its first character is keyed alone", () =>
  quick(async () => {
    // The first look shows the bar for bei of beijing: 辈 被, and no 北京.
    const run = typist({ bars: { beijing: ["北京", "背景"] } })
    const read = run.phone["read"].bind(run.phone) as () => Promise<Token[]>
    let early = true
    const late = async () => {
      const tokens = await read()
      if (!early || !tokens.some((t) => t.text === "北京")) return tokens
      early = false
      return tokens.map((t) => (t.text === "北京" ? { ...t, text: "辈" } : t.text === "背景" ? { ...t, text: "被" } : t))
    }
    Object.assign(run.phone, { read: late })
    await run.phone.type("北京")
    expect(run.state.field).toBe("北京")
    expect(run.sent).not.toContain("key backspace")
  }))

test("Ctrl+Space waits for the last key of ASCII to be seen in: no letter goes into the pinyin after it", () =>
  quick(async () => {
    const run = typist({ lag: true })
    await run.phone.type("一下walk一下walk一下")
    expect(run.state.field).toBe("一下walk一下walk一下")
  }))

test("a character wanted by itself is found in a word OCR made of several candidates, after the run before it was taken", () =>
  quick(async () => {
    // 我们 is taken from the whole run; 玥 is then the bar's first candidate, read with three others as one word.
    const run = typist({ bars: { womenyue: ["我们", "我"], yue: ["玥|悦|约|月", "越|曰"] } })
    await run.phone.type("我们玥")
    expect(run.state.field).toBe("我们玥")
    // Not the first: 佳 at its own place in "假价佳".
    const third = typist({ bars: { jia: ["架|加", "家", "假|价|佳"] } })
    await third.phone.type("佳")
    expect(third.state.field).toBe("佳")
  }))

test("typing goes on when the bar is read as one box with spaces: the candidate in it is tapped where it stands", () =>
  quick(async () => {
    const run = typist({ bars: { womenmingtianjian: ["我们命题啊 我们 women"] } })
    await run.phone.type("我们明天见")
    expect(run.state.field).toBe("我们明天见")
  }))

test("a rare character not on the bar is taken from the panel the arrow opens; not there either, the error says not to paste", () =>
  quick(async () => {
    const run = typist({ bars: { yue: ["月|越|约"] }, panels: { yue: ["月", "越", "约", "悦", "乐", "阅", "跃", "玥"] } })
    await run.phone.type("玥")
    expect(run.state.field).toBe("玥")
    const none = typist({ bars: { yue: ["月|越|约"] }, panels: { yue: ["月", "越"] } })
    const error = await none.phone.type("玥").catch((e: unknown) => e)
    expect(codeOf(error)?.code).toBe("candidate_not_found")
    expect(String(error)).toContain("do not paste")
    expect(none.state).toMatchObject({ field: "", composing: "", panel: false })
  }))

test("on a PC, a character its text recognition cannot read in the panel is placed by the screen model", () =>
  quick(async () => {
    // The PC reads 玥 as 明 wherever it stands.
    const pcTypist = (locate?: (frame: Uint8Array, text: string) => Promise<[number, number] | undefined>) => {
      const run = typist({ bars: { yue: ["月|越|约"] }, panels: { yue: ["月", "越", "约", "悦", "乐", "阅", "跃", "玥"] } })
      const read = run.phone["read"].bind(run.phone) as () => Promise<Token[]>
      // The keyboard is pinyin (how a PC tells is not what this is about).
      Object.assign(run.phone, { pc: true, locate, pcLook: async () => "pinyin", read: async () => (await read()).map((t) => ({ ...t, text: t.text.replaceAll("玥", "明") })) })
      return run
    }
    const asked: string[] = []
    const model = pcTypist(async (_, text) => (asked.push(text), [735, 770]))
    expect(await model.phone.type("玥")).toBeUndefined()
    expect([model.state.field, asked.length]).toEqual(["玥", 1])
    expect(asked[0]).toContain("玥")
    // Not signed in: no model, and nothing read the PC could take for it; not typed.
    const none = pcTypist()
    expect(codeOf(await none.phone.type("玥").catch((e: unknown) => e))?.code).toBe("candidate_not_found")
  }))

test("the first candidate is taken with Space: Return puts in the letters keyed in some fields (Spotlight on iOS 26)", () =>
  quick(async () => {
    const run = typist({ rawEnter: true, bars: { zhangwei: ["张伟", "张维"] } })
    await run.phone.type("张伟")
    expect(run.state.field).toBe("张伟")
  }))

test("a character taken by itself that does not show in the text stops the typing there", () =>
  quick(async () => {
    // Space puts the letters in: "wo" would stand where 我 should, and the rest be composed after it.
    const run = typist({ rawSpace: true, bars: { woaiyue: ["卧|窝"], wo: ["我|窝"], aiyue: ["爱玥"] } })
    const error = await run.phone.type("我爱玥").catch((e: unknown) => e)
    expect(codeOf(error)?.code).toBe("typed_not_seen")
    expect(String(error)).toContain('chose "我"')
    expect(run.state.field).toBe("wo")
  }))

test("ASCII is read back after it is typed; with no keyboard seen and nothing shown, no field had the focus", () =>
  quick(async () => {
    // No keyboard read and the text not shown: no field had the focus.
    const { phone } = fakeIPhone()
    Object.assign(phone, { read: async () => [token("Notes", 0.1, 0.1)] })
    const error = await phone.type("hello").catch((e: unknown) => e)
    expect(codeOf(error)?.code).toBe("no_focus")
    // No keyboard read: nothing is typed, whatever the screen shows (the keys would go wherever it changed to).
    const unread = fakeIPhone()
    Object.assign(unread.phone, { read: async () => [token("hello", 0.1, 0.1)] })
    expect(codeOf(await unread.phone.type("hello").catch((e: unknown) => e))?.code).toBe("no_focus")
    expect(unread.sent).toEqual([])
    // One letter of ten lands: not ok.
    const lost = typist({ cycle: ["english", "pinyin"], ocr: (text) => text.slice(0, 1) })
    expect(codeOf(await lost.phone.type("goodmorning").catch((e: unknown) => e))?.code).toBe("typed_not_seen")
    const typed = typist({ cycle: ["english", "pinyin"] })
    await typed.phone.type("see you at 10")
    expect(typed.state.field).toBe("see you at 10")
  }))

test("a password or code field the mirror masks is typed by the keys with no keyboard in view; --hid does it for any field", () =>
  quick(async () => {
    expect(secureField([token("Enter Verification Code", 0.1, 0.2)])).toBe(true)
    expect(secureField([token("Notes", 0.1, 0.1)])).toBe(false)
    const masked = fakeIPhone()
    let typed = false
    Object.assign(masked.phone, { read: async () => [token(typed ? "••••••" : "Apple ID Password", 0.1, 0.2)] })
    const input = masked.phone["input"].bind(masked.phone)
    Object.assign(masked.phone, { input: async (line: string) => (line.startsWith("type ") && (typed = true), input(line)) })
    expect(await masked.phone.type("secret1")).toBeUndefined()
    expect(masked.sent).toContain("type secret1")
    // No such field on the screen: nothing is typed. With --hid the keys go anyway; never non-ASCII.
    const plain = fakeIPhone()
    Object.assign(plain.phone, { read: async () => [token("Notes", 0.1, 0.1)] })
    const direct = plain.phone.unaided()
    expect(codeOf(await direct.type("hello").catch((e: unknown) => e))?.code).toBe("no_focus")
    expect(codeOf(await direct.type("hello", undefined, { hid: false }).catch((e: unknown) => e))?.code).toBe("no_focus")
    expect(plain.sent).toEqual([])
    const note = await direct.type("amber  lake ", undefined, { hid: true })
    expect(note).toContain("no check")
    expect(note).not.toMatch(/amber|lake/)
    expect(codeOf(await direct.type("你好", undefined, { hid: true }).catch((e: unknown) => e))?.code).toBe("input_invalid")
    expect(plain.sent).toEqual(["type amber", "key space", "key space", "type lake", "key space"])
  }))

test("a field that lost its focus to a sheet closing is tapped again, and typed in only once its keyboard is seen", () =>
  quick(async () => {
    const english = [..."qwertyuiopasd"].map((key, i) => token(key, 0.05 * i, 0.7))
    const run = (answers: boolean) => {
      const { phone, sent } = fakeIPhone()
      let up = false
      const taps: number[][] = []
      Object.assign(phone, {
        lastTap: { at: [500, 100], time: Date.now() },
        read: async () => (up ? english : [token("Notes", 0.1, 0.1)]),
        pointerTapAt: async (...at: number[]) => void (taps.push(at), (up = answers)),
      })
      return { phone, sent, taps }
    }
    const back = run(true)
    await back.phone.type("hello").catch(() => {}) // the fake screen never shows the text read back
    expect(back.taps).toEqual([[500, 100]])
    expect(back.sent).toContain("type hello")
    // Still no keyboard after the second tap: a clear refusal, nothing typed.
    const gone = run(false)
    const error = await gone.phone.type("hello").catch((e: unknown) => e)
    expect(codeOf(error)?.code).toBe("no_focus")
    expect(String(error)).toContain("tapped again")
    expect(gone.sent).toEqual([])
  }))

test("type puts emoji and new lines inside the text in through this Mac's clipboard, a new line at the end still as Return; on a PC it types as before", async () => {
  const sleep = spyOn(Bun, "sleep").mockImplementation(async () => {})
  try {
    const frame = pngOfRows({ width: 100, height: 200, data: new Uint8Array(100 * 200) }, 0, 200)
    const english = [..."qwertyuiopasd"].map((key, i) => token(key, 0.05 * i, 0.7))
    const copied: string[] = []
    const clipboard = (text: string) => (copied.push(text), () => {})
    // The bio on the screen once Cmd+V went: one line each, the emoji not read.
    const bio = [token("Coffee lover", 0.1, 0.2), token("DM for collabs", 0.1, 0.24), ...english]
    const mac = fakeIPhone()
    Object.assign(mac.phone, { clipboard, frame: async () => frame, textOn: async () => (mac.sent.includes("key cmd+v") ? bio : english), read: async () => (mac.sent.includes("key cmd+v") ? bio : english) })
    expect(await mac.phone.type("Coffee lover ☕️\nDM for collabs 🔥\n")).toBeUndefined()
    expect(copied).toEqual(["Coffee lover ☕️\nDM for collabs 🔥"])
    expect(mac.sent).toEqual(["key cmd+v", "key enter"])
    // Text the keys make, on one line: typed, the clipboard not touched.
    const plain = typist({ cycle: ["english", "pinyin"] })
    Object.assign(plain.phone, { clipboard })
    await plain.phone.type("see you at 10\n")
    expect(plain.state.field).toBe("see you at 10\n")
    expect(copied).toHaveLength(1)
    // A new line inside text the keys make, and the paste never shows (the phone on another Apple ID): typed as before.
    const other = typist({ cycle: ["english", "pinyin"] })
    Object.assign(other.phone, { clipboard, frame: async () => frame })
    await other.phone.type("good\nmorning")
    expect(other.sent).toContain("key cmd+v")
    expect(other.state.field).toBe("good\nmorning")
    // From a PC (no clipboard reaches the phone): the emoji is refused with nothing sent, and a new line is Return.
    const pc = fakeIPhone()
    expect(codeOf(await pc.phone.type("hi 🔥").catch((e: unknown) => e))?.code).toBe("input_invalid")
    expect(pc.sent).toEqual([])
    const pcLines = typist({ cycle: ["english", "pinyin"] })
    await pcLines.phone.type("good\nmorning")
    expect(pcLines.sent).not.toContain("key cmd+v")
    expect(pcLines.sent).toContain("key enter")
  } finally {
    sleep.mockRestore()
  }
})

test("paste sets this Mac's clipboard, presses Cmd+V once the phone can have it, taps iOS's Allow Paste, reads the field back and puts the clipboard back; text on the screen before is not confirmed; from a PC it is refused", async () => {
  const waits: number[] = []
  const sleep = spyOn(Bun, "sleep").mockImplementation(async (ms) => void waits.push(Number(ms)))
  try {
    const frame = pngOfRows({ width: 100, height: 200, data: new Uint8Array(100 * 200) }, 0, 200)
    const english = [..."qwertyuiopasd"].map((key, i) => token(key, 0.05 * i, 0.7))
    const done: string[] = []
    const clipboard = (text: string) => (done.push(`copy ${text}`), () => void done.push("put back"))
    // A phone whose screen reads `screen(sent)`, the keys sent so far.
    const pasting = (screen: (sent: string[]) => Token[]) => {
      const fake = fakeIPhone()
      Object.assign(fake.phone, { clipboard, frame: async () => frame, textOn: async () => screen(fake.sent), read: async () => screen(fake.sent) })
      return fake
    }
    const { phone, sent } = pasting((sent) => (sent.includes("key cmd+v") ? [token("王玥 北京市朝阳区", 0.1, 0.2), ...english] : english))
    expect(await phone.paste("王玥 北京市朝阳区")).toBeUndefined()
    expect(done).toEqual(["copy 王玥 北京市朝阳区", "put back"])
    expect(sent).toEqual(["key cmd+v"])
    expect(waits[0]).toBeGreaterThanOrEqual(6000)
    // iOS asks first (on our test 13 Pro, every time), its buttons read a word a piece. The grey pointer is not seen on
    // the grey button: with the travel measured, Allow Paste (not Don't Allow Paste) is clicked all the same, while the
    // text is still on the Mac's clipboard.
    done.length = 0
    let allowed = false
    const alert = [token("“Spotlight” would like to paste from “MacBook Pro”", 0.2, 0.4), token("Don't", 0.28, 0.5), token("Allow", 0.35, 0.5), token("Paste", 0.42, 0.5), token("Allow", 0.35, 0.56), token("Paste", 0.42, 0.56)]
    const asked = pasting((sent) => (allowed ? [token("王玥", 0.1, 0.2), ...english] : sent.includes("key cmd+v") ? [...alert, ...english] : english))
    Object.assign(asked.phone, {
      calibration: () => "auto",
      tapConfirmed: async () => {
        throw coded(new InputError("the pointer could not be seen"), "pointer_unseen", "iphone.input")
      },
      tapAt: async (x: number, y: number) => {
        done.push(`click ${x} ${y}`)
        allowed = true
      },
    })
    expect(await asked.phone.paste("王玥")).toBeUndefined()
    expect(done).toEqual(["copy 王玥", "click 410 575", "put back"])
    // Nothing of it shows (the phone pasted what it had before): not ok, and the clipboard is put back all the same.
    const stale = pasting(() => english)
    expect(codeOf(await stale.phone.paste("王玥").catch((e: unknown) => e))?.code).toBe("typed_not_seen")
    expect(done.slice(-1)).toEqual(["put back"])
    // A chat on the screen already has the text: what Cmd+V put in is not known.
    const chat = pasting(() => [token("王玥 北京市朝阳区", 0.1, 0.2), ...english])
    expect(await chat.phone.paste("王玥 北京市朝阳区")).toContain("not confirmed")
    const pc = fakeIPhone()
    expect(codeOf(await pc.phone.paste("王玥").catch((e: unknown) => e))?.code).toBe("unsupported")
    expect(pc.sent).toEqual([])
  } finally {
    sleep.mockRestore()
  }
})

test("a keyboard is up with letters or digits on it; ASCII read back allows for case, wrapping and a password's dots", () => {
  const pad = [..."123456789"].map((digit, i) => token(digit, 0.1 + 0.3 * (i % 3), 0.7 + 0.07 * Math.floor(i / 3)))
  expect(keyboardUp(pad)).toBe(true)
  expect(keyboardUp(KEYS)).toBe(true)
  expect(keyboardUp([token("1", 0.1, 0.2), token("Notes", 0.1, 0.1)])).toBe(false)
  expect(asciiSeen([token("Hello World", 0.1, 0.2)], "hello world")).toBe(true)
  expect(asciiSeen([token("w", 0.1, 0.2)], "goodmorning")).toBe(false)
  expect(asciiSeen([token("••••••••", 0.1, 0.2)], "secret123")).toBe(true)
  expect(asciiSeen([token("name@examp", 0.1, 0.2), token("le.com", 0.1, 0.23)], "name@example.com")).toBe(true)
  expect(asciiSeen([], "ok")).toBe(true)
})

test("Chinese words of the page just over the English keys are not taken for pinyin's bar", () =>
  quick(async () => {
    // A form's labels where the bar would be: the keyboard is asked with "ni", found English, and changed.
    const page = [box("收件人", 0.02, 0.17), box("物品名称", 0.3, 0.5)]
    const form = typist({ cycle: ["english", "pinyin"], page })
    await form.phone.type("你好")
    expect(form.state.field).toBe("你好")
    // No pinyin to be had: nothing is typed, and no letters are left in the field.
    const only = typist({ cycle: ["english"], page })
    expect(codeOf(await only.phone.type("你好").catch((e: unknown) => e))?.code).toBe("keyboard_not_pinyin")
    expect(only.state.field).toBe("")
  }))

test("pinyin keyed while the keyboard is English after all is deleted, and keyed again once the keyboard is pinyin", () =>
  quick(async () => {
    // The way from English to pinyin was learnt as one press, but a third keyboard now stands between them.
    const run = typist({ cycle: ["english", "pinyin"] })
    Object.assign(run.phone, { hops: new Map([["english>pinyin", 1]]) })
    run.state.cycle = ["english", "english", "pinyin"]
    await run.phone.type("OK你好")
    expect(run.state.field).toBe("OK你好")
  }))

test("an iOS permission alert is told by its question and its Don't Allow button", () => {
  const line = (text: string, top: number) => ({ text, left: 0.2, right: 0.8, top, bottom: top + 0.02 })
  const alert = [line("\u201cTikTok\u201d would like full", 0.24), line("access to your Photo", 0.27), line("Library.", 0.3), line("Allow Full Access", 0.85), line("Don\u2019t Allow", 0.92)]
  expect(permissionAlert(alert)).toBe("\u201cTikTok\u201d would like full access to your Photo Library.")
  expect(permissionAlert(alert.slice(0, 4))).toBeUndefined()
  expect(permissionAlert([line("I would like a coffee", 0.3), line("Allow", 0.8)])).toBeUndefined()
})

test("the app's own place in Spotlight: its row under Apps, or the Top Hit as a tile, never its page in Settings", () => {
  const at = (text: string, left: number, top: number) => ({ text, left, right: left + 0.2, top, bottom: top + 0.02 })
  const rows = [at("Top Hit", 0.05, 0.09), at("TikTok", 0.27, 0.14), at("Apps", 0.27, 0.17), at("Suggestions", 0.05, 0.25), at("TikTok", 0.15, 0.3), at("Apps", 0.05, 0.37), at("TikTok", 0.23, 0.44)]
  expect(appPlace(rows, "tiktok")?.[1]).toBeCloseTo(0.45)
  expect(appPlace(rows, "Notes")).toBeUndefined()
  expect(appPlace(rows.slice(0, 5), "TikTok")).toBeUndefined()
  const tile = [at("Top", 0.03, 0.08), at("Hit", 0.1, 0.08), at("TikTok", 0.04, 0.21), at("Search", 0.25, 0.21), at("Settings", 0.03, 0.39), at("TikTok", 0.27, 0.45), at("Apps", 0.27, 0.48)]
  expect(appPlace(tile, "TikTok")?.[1]).toBeCloseTo(0.18)
  expect(underSettings(tile, 0.47)).toBe(true)
  expect(underSettings(tile, 0.18)).toBe(false)
  // Return opens the Top Hit: only when that is the app's tile, never the row of its page in Settings.
  expect(topHit(tile, "TikTok")?.[1]).toBeCloseTo(0.18)
  expect(topHit(rows, "TikTok")).toBeUndefined()
  expect(topHit(tile, "Notes")).toBeUndefined()
  // Spotlight brought back on the way Home is typed into; an app's text field with its keyboard up is not.
  const keys = [..."qwertyuiop"].map((k, i) => at(k, 0.02 + i * 0.1, 0.75))
  expect(spotlightUp([...tile, ...keys])).toBe(true)
  expect(spotlightUp([at("Add a comment", 0.05, 0.6), ...keys])).toBe(false)
  expect(spotlightUp(tile)).toBe(false)
})

/**
 * A screen with a space bar across its lower part and a mark drawn in the bar's right corner: `strokes` upright
 * strokes joined by one line across (one for the bar of an A-like mark, three or more for 拼's many strokes).
 */
function spaceBar(width: number, height: number, mark?: { left: number; top: number; wide: number; high: number; strokes: number }, [bar, around, ink] = [255, 225, 150]) {
  const data = new Uint8Array(width * height).fill(around)
  for (let y = Math.floor(0.87 * height); y < Math.floor(0.915 * height); y++) {
    for (let x = Math.floor(0.26 * width); x < Math.floor(0.737 * width); x++) data[y * width + x] = bar
  }
  if (mark) {
    const [x0, y0] = [Math.floor(mark.left * width), Math.floor(mark.top * height)]
    for (let y = 0; y < mark.high; y++) {
      for (let x = 0; x < mark.wide; x++) {
        const stroke = mark.strokes === 1 ? x >= mark.wide / 2 - 1 && x <= mark.wide / 2 : Math.floor((x * (2 * mark.strokes - 1)) / mark.wide) % 2 === 0
        if (stroke || y === Math.floor(mark.high / 2)) data[(y0 + y) * width + x0 + x] = ink
      }
    }
  }
  return { width, height, data }
}

test("the space bar's mark is told by its shape, at any size and place in the corner", () => {
  // A small light 拼 low in the corner, as a phone with a larger screen shows it: it inks as little of the corner as an A.
  expect(spaceMark(spaceBar(718, 1560, { left: 0.697, top: 0.896, wide: 18, high: 18, strokes: 4 }))).toBe("pinyin")
  // A larger one on a dark keyboard.
  expect(spaceMark(spaceBar(720, 1558, { left: 0.685, top: 0.892, wide: 32, high: 32, strokes: 4 }, [70, 35, 150]))).toBe("pinyin")
  // An A-like mark: narrower than high, no line across it with three strokes.
  expect(spaceMark(spaceBar(720, 1558, { left: 0.7, top: 0.893, wide: 12, high: 29, strokes: 1 }, [70, 35, 150]))).toBe("english")
  // No mark in the bar: not known, so the keyboard is asked by typing.
  expect(spaceMark(spaceBar(718, 1560))).toBeUndefined()
})

test("a candidate read shorter than it was, on a late picture after the Space, is not typed twice", () =>
  quick(async () => {
    // 今天天气很 read as 今天天气, and the first look after the Space still the one from before it (our test iPhone 15).
    const bars = { jintiantianqihenhao: ["今天天气很", "今天天气", "今天"], hao: ["好", "号"], henhao: ["很好", "很"], hen: ["很", "恨"] }
    for (const pc of [false, true]) {
      const run = typist({ bars, misread: { 今天天气很: "今天天气" }, staleAfterSpace: 1 })
      // Before: the late picture showed jintiantianqihenhao still composing, and the field came to 今天天气很很好.
      if (pc) Object.assign(run.phone, { pc: true, pcLook: async () => "pinyin" })
      await run.phone.type("今天天气很好")
      expect([pc, run.state.field]).toEqual([pc, "今天天气很好"])
    }
  }))

test("on a PC the read-back finds a run only in order: every character read, but doubled, is not it", () => {
  expect(nearly("今天天气很好", new Set()).test("今天天气很很好")).toBe(false)
  expect(nearly("今天天气很好", new Set()).test("Q今天天气很好")).toBe(true)
  // 亡 for 王, and 玥 placed by the model and read as 明.
  expect(nearly("王玥", new Set(["玥"])).test("亡明")).toBe(true)
  expect(nearly("王悦", new Set()).test("王玥")).toBe(false)
})

test("on a PC, 玥 read as 明 is still taken when the bar read again at twice its size has a cell more that is not there", () =>
  quick(async () => {
    // Read again at twice its size, the bar had a 回 that is not there between two candidates (our test iPhone 15):
    // two odd cells, and 玥 was never guessed.
    const run = typist({ bars: { yue: ["月", "玥", "悦", "乐", "约", "越", "曰"] } })
    const read = run.phone["read"].bind(run.phone) as () => Promise<Token[]>
    const misread = async () => (await read()).map((t) => ({ ...t, text: t.text.replaceAll("玥", "明") }))
    const again = async () => {
      const bar = candidates(await misread())
      return [...bar.slice(0, 1), box("回", bar[0]!.right, bar[0]!.right + 0.02), ...bar.slice(1)]
    }
    Object.assign(run.phone, { pc: true, pcLook: async () => "pinyin", read: misread, readSharp: misread, barAgain: again })
    // Read as 明 in the field too, which no "yue" candidate is: it is 玥, confirmed (said "not confirmed", it was
    // typed a second time on our test PC).
    expect(await run.phone.type("玥")).toBeUndefined()
    expect(run.state.field).toBe("玥")
  }))

test("on a PC, a cell read only at twice the bar's size is not taken for a character it cannot read", () =>
  quick(async () => {
    // The 月 emoji was typed for 玥 (our test iPhone 15): not read at the bar's size, read as another character (回
    // here) at twice, and 玥 read as 明 and 月.
    const run = typist({ bars: { yue: ["玥", "悦", "乐", "约", "月", "回", "越", "曰"] } })
    const read = run.phone["read"].bind(run.phone) as () => Promise<Token[]>
    const misread = async () => (await read()).filter((t) => t.text !== "回").map((t) => ({ ...t, text: t.text.replaceAll("玥", "明") }))
    const again = async () => candidates(await read()).map((t) => ({ ...t, text: t.text.replaceAll("玥", "月") }))
    Object.assign(run.phone, { pc: true, pcLook: async () => "pinyin", read: misread, readSharp: misread, barAgain: again })
    await run.phone.type("玥").catch(() => {})
    expect(run.state.field).not.toContain("回")
  }))

test("the read-back looks for the whole text in order on the field's line, not for its parts anywhere on the screen", () =>
  quick(async () => {
    // 北京 went in as its letters while a Spotlight result below the field read 北京 (our test iPhone 15): each part was
    // on the screen, and typing was said to be done.
    const spotlight = typist({ ocr: (text) => text.replace("北京", "beijing"), page: [token("北京", 0.1, 0.4)], bars: { beijing: ["北京", "背景"] } })
    const said = await spotlight.phone.type("北京 Beijing")
    expect(said).toContain("not confirmed")
    expect(said).toContain('the field reads "beijing Beijing"')
    // A character more in the field: 王玥月 held all of 王玥 (our test 13 Pro).
    const extra = typist({ ocr: (text) => text.replace("王玥", "王玥月"), bars: { wangyue: ["王玥"] } })
    expect(await extra.phone.type("王玥 Manina2026")).toContain('the field reads "王玥月 Manina2026"')
    // Typed as it should be, it is said to be done.
    const right = typist({ page: [token("北京", 0.1, 0.4)], bars: { wangyue: ["王玥"] } })
    expect(await right.phone.type("王玥 Manina2026")).toBeUndefined()
  }))

test("the field's text is found on a line read in several boxes, or wrapped onto the next line", () => {
  const at = (text: string, left: number, top: number, right: number): Token => ({ text, left, top, right, bottom: top + 0.03 })
  expect(inField([at("Manina2026", 0.3, 0.2, 0.5), at("王玥", 0.1, 0.205, 0.25)], "王玥 Manina2026")).toBe("seen")
  expect(inField([at("今天天气很好我们", 0.1, 0.2, 0.9), at("一起去公园散步", 0.1, 0.235, 0.8)], "今天天气很好我们一起去公园散步")).toBe("seen")
  // Not lines far apart, not with a character more, and a PC's misread is only near.
  expect(inField([at("今天天气很好我们", 0.1, 0.2, 0.9), at("一起去公园散步", 0.1, 0.5, 0.8)], "今天天气很好我们一起去公园散步")).toBeUndefined()
  expect(inField([at("王玥月 Manina2026", 0.1, 0.2, 0.6)], "王玥 Manina2026")).toBeUndefined()
  expect(inField([at("亡玥 Manina2026", 0.1, 0.2, 0.6)], "王玥 Manina2026")).toBe("near")
  // 玥 read as 明 on our test PC: typing "yue" cannot give 明, so it is 玥 there.
  expect(inField([at("王明 Manina2026", 0.1, 0.2, 0.6)], "王玥 Manina2026")).toBe("seen")
})

test("no move to a place at the top of the screen passes over the Dynamic Island, and nothing is tapped on it", () => {
  // From home (the top left corner) to a search icon at the top right: down first, across below the island, then up.
  expect(islandLegs([0, 0], [900, 95])).toEqual([
    [0, 130],
    [900, 130],
  ])
  expect(islandLegs([0, 0], [500, 700])).toBeUndefined()
  expect(onIsland(500, 30)).toBe(true)
  expect(onIsland(900, 30)).toBe(false)
})

test("Chinese with Latin letters or digits goes through the clipboard on a Mac; Chinese alone is typed", () => {
  expect(["CP-2015 吸锡带 2.0mm", "559 免洗助焊膏 10cc 针筒"].every(mixedHan)).toBe(true)
  expect(["助焊膏", "hello"].some(mixedHan)).toBe(false)
})

test("only phones that may have a Dynamic Island avoid it", () => {
  for (const model of ["iPhone10,2", "iPhone10,5", "iPhone14,7", "iPhone17,5", "iPhone18,5"]) {
    expect(onIsland(500, 30, model)).toBe(false)
    expect(islandLegs([0, 0], [900, 95], model)).toBeUndefined()
  }
  for (const model of ["iPhone15,2", "iPhone15,3", "iPhone16,1", "", "unknown"]) {
    expect(onIsland(280, 44, model)).toBe(true)
    expect(onIsland(720, 44, model)).toBe(true)
    expect(onIsland(721, 44, model)).toBe(false)
    expect(onIsland(500, 45, model)).toBe(false)
    expect(islandLegs([0, 0], [900, 95], model)).toHaveLength(2)
  }
})

test("ordinary and confirmed taps use the current AirPlay model and portrait frame", async () => {
  const phone = Object.create(IPhone.prototype) as IPhone
  const commands: string[] = []
  Object.assign(phone, {
    saved: {}, video: { reset() {} }, aim: {}, inCheck: true,
    frame: async () => png(500, 1000),
    calibration: () => "auto",
    textOn: async () => [],
    sendInput: async (command: string) => commands.push(command),
    steer: async (x: number, y: number) => ({ frame: new Uint8Array(), at: [x, y] }),
    travelNow: () => ({ travel: [0, 500, 1000], from: "measured" }),
    input: async (command: string) => commands.push(command),
  })
  phone["heard"]({ type: "model", model: "iPhone10,2" })
  for (const y of [56, 58, 30]) await phone.tap(250, y)
  phone["heard"]({ type: "mirror", on: false })
  await expect(phone.tapConfirmed(250, 30, [500, 1000])).rejects.toThrow("Dynamic Island")
  phone["heard"]({ type: "model", model: "iPhone15,2" })
  await expect(phone.tap(250, 30)).rejects.toThrow("Dynamic Island")
  await expect(phone.tapConfirmed(250, 30, [500, 1000])).rejects.toThrow("Dynamic Island")
  await phone.tapConfirmed(500, 15, [1000, 500])
  expect(commands).toEqual(["click", "click", "click", "click"])
})

test("Spotlight on iOS 16 is up with its heading read as two words and a translucent keyboard whose letters are not read", () => {
  const t = (text: string, left: number, top: number, right: number, bottom: number): Token => ({ text, left, top, right, bottom })
  // Read off our test 8 Plus's mirrored picture: Spotlight right after Cmd+Space, and the Home Screen before it.
  const up = [t("No", 0.014, 0.007, 0.060, 0.023), t("SIMの", 0.058, 0.007, 0.159, 0.023), t("Siri", 0.022, 0.053, 0.102, 0.080), t("Suggestions", 0.102, 0.053, 0.389, 0.080), t("12:25", 0.431, 0.008, 0.517, 0.023), t("AM", 0.515, 0.008, 0.569, 0.024), t("①*", 0.858, 0.008, 0.914, 0.022), t("Show", 0.805, 0.061, 0.892, 0.078), t("More", 0.891, 0.061, 0.975, 0.078), t("Settings", 0.094, 0.202, 0.217, 0.220), t("Calculator", 0.311, 0.203, 0.461, 0.219), t("Translate", 0.547, 0.204, 0.681, 0.219), t("Freeform", 0.778, 0.203, 0.908, 0.219), t("Q", 0.053, 0.636, 0.108, 0.675), t("Search", 0.111, 0.636, 0.272, 0.675), t("3一", 0.339, 0.709, 0.394, 0.728), t("U", 0.633, 0.727, 0.672, 0.745), t("a", 0.092, 0.802, 0.122, 0.822), t("S", 0.189, 0.802, 0.222, 0.822), t("123", 0.031, 0.955, 0.100, 0.973), t("space", 0.497, 0.956, 0.609, 0.976), t("search", 0.811, 0.953, 0.936, 0.972)]
  const home = [t("No", 0.014, 0.007, 0.060, 0.023), t("SIMの", 0.058, 0.007, 0.159, 0.024), t("12:25", 0.431, 0.008, 0.517, 0.023), t("AM", 0.515, 0.008, 0.569, 0.023), t("No", 0.128, 0.152, 0.180, 0.169), t("weather", 0.178, 0.152, 0.329, 0.169), t("data", 0.327, 0.152, 0.411, 0.169), t("FRIDAY", 0.578, 0.076, 0.678, 0.091), t("1", 0.581, 0.100, 0.611, 0.131), t("|", 0.575, 0.150, 0.600, 0.170), t("New", 0.599, 0.150, 0.677, 0.170), t("Year's", 0.676, 0.150, 0.781, 0.170), t("Day", 0.780, 0.150, 0.844, 0.170), t("Weather", 0.208, 0.276, 0.331, 0.291), t("Calendar", 0.664, 0.274, 0.797, 0.291), t("FaceTime", 0.089, 0.405, 0.225, 0.423), t("FRI", 0.350, 0.325, 0.411, 0.339), t("1", 0.347, 0.347, 0.400, 0.383), t("Calendar", 0.322, 0.408, 0.450, 0.422), t("Photos", 0.561, 0.408, 0.669, 0.422), t("Camera", 0.783, 0.408, 0.897, 0.422), t("71", 0.806, 0.455, 0.833, 0.469), t("12", 0.826, 0.452, 0.860, 0.467), t("10", 0.789, 0.470, 0.811, 0.478), t("Mail", 0.128, 0.539, 0.189, 0.553), t("Notes", 0.341, 0.539, 0.428, 0.554), t("Reminders", 0.539, 0.539, 0.689, 0.554), t("6", 0.836, 0.512, 0.853, 0.522), t("Clock", 0.803, 0.539, 0.883, 0.553), t("StV", 0.112, 0.602, 0.219, 0.641), t("Videos", 0.105, 0.670, 0.206, 0.686), t("Podcasts", 0.319, 0.670, 0.450, 0.686), t("App", 0.542, 0.670, 0.606, 0.687), t("Store", 0.604, 0.670, 0.686, 0.688), t("A", 0.803, 0.616, 0.847, 0.644), t("Ma", 0.803, 0.669, 0.850, 0.686), t("Health", 0.108, 0.803, 0.203, 0.817), t("Wallet", 0.339, 0.803, 0.433, 0.817), t("Settings", 0.552, 0.801, 0.676, 0.819)]
  expect(spotlightHeads(up)).toBe(true)
  expect(keyboardUp(up)).toBe(true)
  expect(spotlightUp(up)).toBe(true)
  expect(spotlightUp(home)).toBe(false)
  expect(keyboardUp(home)).toBe(false)
  // Spotlight again with a search kept in its field: no heading of suggestions, its "Search in App" link read as three words.
  const kept = [t("No", 0.013, 0.007, 0.061, 0.024), t("SIMの", 0.058, 0.006, 0.159, 0.024), t("1:11", 0.444, 0.008, 0.503, 0.023), t("AM", 0.501, 0.008, 0.556, 0.023), t("①*", 0.858, 0.008, 0.917, 0.022), t("Quickly", 0.247, 0.048, 0.394, 0.073), t("get", 0.394, 0.048, 0.472, 0.073), t("in", 0.472, 0.048, 0.511, 0.073), t("touch", 0.511, 0.048, 0.633, 0.073), t("You", 0.247, 0.078, 0.307, 0.095), t("can", 0.306, 0.078, 0.368, 0.095), t("use", 0.367, 0.078, 0.430, 0.095), t("Sin", 0.428, 0.078, 0.487, 0.095), t("to", 0.485, 0.078, 0.525, 0.095), t("send", 0.523, 0.078, 0.605, 0.095), t("messages", 0.603, 0.078, 0.758, 0.095), t("in", 0.756, 0.078, 0.792, 0.095), t("your", 0.791, 0.078, 0.867, 0.095), t("favorite", 0.244, 0.100, 0.364, 0.119), t("messaging", 0.363, 0.100, 0.531, 0.119), t("apps.", 0.529, 0.100, 0.618, 0.119), t("For", 0.617, 0.100, 0.676, 0.119), t("example,", 0.675, 0.100, 0.814, 0.119), t("say", 0.812, 0.100, 0.869, 0.119), t("something", 0.244, 0.119, 0.403, 0.143), t("like", 0.403, 0.120, 0.464, 0.143), t("\"Hey", 0.463, 0.120, 0.544, 0.143), t("Sin,", 0.544, 0.121, 0.610, 0.143), t("text", 0.609, 0.121, 0.675, 0.144), t("Dawn", 0.674, 0.121, 0.766, 0.144), t("Il", 0.765, 0.121, 0.806, 0.144), t("be", 0.805, 0.122, 0.851, 0.144), t("ho...", 0.851, 0.122, 0.920, 0.145), t("Freeform", 0.025, 0.181, 0.228, 0.205), t("Untitled", 0.250, 0.259, 0.406, 0.280), t("Freeform", 0.247, 0.286, 0.385, 0.304), t("board", 0.383, 0.287, 0.478, 0.305), t("Calendar", 0.025, 0.369, 0.231, 0.392), t("Search", 0.719, 0.375, 0.830, 0.395), t("in", 0.828, 0.376, 0.866, 0.394), t("App", 0.864, 0.376, 0.931, 0.396), t("JAN", 0.108, 0.438, 0.169, 0.452), t("1", 0.122, 0.461, 0.156, 0.494), t("New", 0.249, 0.431, 0.339, 0.457), t("Year's", 0.338, 0.432, 0.468, 0.458), t("Day", 0.467, 0.434, 0.554, 0.460), t("Frl,", 0.247, 0.463, 0.300, 0.485), t("Jan", 0.298, 0.463, 0.363, 0.484), t("1•All", 0.361, 0.461, 0.444, 0.483), t("Day", 0.442, 0.461, 0.509, 0.482), t("US", 0.247, 0.488, 0.290, 0.505), t("Holidays", 0.288, 0.488, 0.406, 0.505), t("Dictionary", 0.024, 0.554, 0.257, 0.585), t("a", 0.089, 0.802, 0.122, 0.822), t("S", 0.186, 0.802, 0.222, 0.822), t("Z", 0.192, 0.878, 0.222, 0.898), t("123", 0.031, 0.955, 0.100, 0.973), t("space", 0.497, 0.956, 0.608, 0.975), t("search", 0.811, 0.951, 0.936, 0.972)]
  expect(spotlightHeads(kept)).toBe(false)
  expect(spotlightUp(kept)).toBe(true)
  expect(spotlightUp(kept.filter((x) => !["space", "search", "123"].includes(x.text)))).toBe(false)
  // "Siri" then "Suggestions" starting past the left margin: one heading when side by side on one line, else neither.
  expect(spotlightHeads([t("Siri", 0.05, 0.05, 0.14, 0.08), t("Suggestions", 0.15, 0.05, 0.44, 0.08)])).toBe(true)
  expect(spotlightHeads([t("Siri", 0.05, 0.05, 0.14, 0.08)])).toBe(false)
  expect(spotlightHeads([t("Siri", 0.05, 0.05, 0.14, 0.08), t("Suggestions", 0.15, 0.2, 0.44, 0.23)])).toBe(false)
  expect(spotlightHeads([t("Siri", 0.05, 0.05, 0.14, 0.08), t("Suggestions", 0.3, 0.05, 0.59, 0.08)])).toBe(false)
  // The bottom row needs the space bar and another key of that row beside it; a page's own "space" is no keyboard.
  expect(keyboardUp([t("space", 0.5, 0.956, 0.61, 0.976)])).toBe(false)
  expect(keyboardUp([t("space", 0.5, 0.956, 0.61, 0.976), t("search", 0.81, 0.7, 0.94, 0.72)])).toBe(false)
  expect(keyboardUp([t("123", 0.03, 0.955, 0.1, 0.973), t("space", 0.5, 0.956, 0.61, 0.976)])).toBe(true)
})
