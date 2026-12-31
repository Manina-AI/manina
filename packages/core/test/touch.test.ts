import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { absolute, gesture, liveFrame, orientation, touchFrame } from "../src/device/iphone/touch.ts"
import { codeOf } from "../src/stats.ts"
import { Pointer } from "../src/device/iphone/hid.ts"
import { IPhone } from "../src/device/iphone/phone.ts"
import { Radio } from "../src/device/iphone/radio.ts"
import { png } from "./png.ts"

test("both HID maps fit a single GATT value and describe the same two fingers", () => {
  const maps = ["macos/Radio.swift", "windows/Radio.cs"].map(file => {
    const source = readFileSync(new URL("../../../native/" + file, import.meta.url), "utf8")
    const fields = [...source.matchAll(/hex\(\s*"([\da-f ]+)"/gi)].map(m => Buffer.from(m[1]!.replaceAll(" ", ""), "hex"))
    expect(fields).toHaveLength(6)
    expect(source).toMatch(/mouseMap[+.,\s]+keyboardMap[+.,\s]+consumerMap[+.,\s]+touchMap/i)
    expect(source).toMatch(/finger[+.,\s]+finger[+.,\s]+hex\(/i)
    const [mouse, keyboard, consumer, finger, start, end] = fields
    return Buffer.concat([mouse!, keyboard!, consumer!, start!, finger!, finger!, end!])
  })
  expect(maps[0]).toEqual(maps[1])
  expect(maps[0]!.length).toBeLessThanOrEqual(512)
  expect(maps[0]!.toString("hex").split("0922a102")).toHaveLength(3)
  expect(maps[0]!.toString("hex")).toEndWith("0954810285050955b102c0")
})

test("two fingers keep distinct endpoints through lift and clear", async () => {
  const events: (number[] | number)[] = []
  await gesture(async d => void events.push([...d]), [[[0, 10000], [5000, 42]], [[200, 300]]], 0, 12, 0,
    () => {}, async ms => events.push(ms))
  expect(events).toEqual([
    [3, 1, 0, 0, 16, 39, 3, 2, 200, 0, 44, 1, 2], 12,
    [3, 1, 136, 19, 42, 0, 3, 2, 200, 0, 44, 1, 2],
    [2, 1, 136, 19, 42, 0, 2, 2, 200, 0, 44, 1, 2], 12,
    [0, 1, 136, 19, 42, 0, 0, 2, 200, 0, 44, 1, 0],
  ])
})

test("a single drag carries the idle slot to the same endpoint without adding a contact", async () => {
  const reports: number[][] = []
  await gesture(async d => void reports.push([...d]), [[[1, 2], [6140, 1170]]], 800, 12, 850,
    () => {}, async () => {})
  expect(reports).toEqual([
    [3, 1, 1, 0, 2, 0, 0, 2, 1, 0, 2, 0, 1],
    [3, 1, 252, 23, 146, 4, 0, 2, 252, 23, 146, 4, 1],
    [2, 1, 252, 23, 146, 4, 0, 2, 252, 23, 146, 4, 1],
    [0, 1, 252, 23, 146, 4, 0, 2, 252, 23, 146, 4, 0],
  ])
})

test("a cancelled swipe lifts at the last point sent", async () => {
  const reports: Uint8Array[] = []
  await expect(gesture(async d => void reports.push(d), [[[1, 2], [3, 4]]], 0, 24, 0,
    () => { if (reports.length) throw new Error("cancel") }, async () => {})).rejects.toThrow("cancel")
  expect(reports.map(r => [r[0], r[2], r[4], r[12]])).toEqual([[3, 1, 2, 1], [2, 1, 2, 1], [0, 1, 2, 0]])
})

test("neither the encoder nor the radio accepts a third contact", async () => {
  const contact = { id: 1, at: [0, 0] } as const
  expect(() => touchFrame([contact, contact, contact])).toThrow()
  const data = new Uint8Array(13)
  data[12] = 3
  await expect((Object.create(Radio.prototype) as Radio).report("A", 4, data)).rejects.toThrow("invalid touch report")
})

test("landscape uses the measured side unless the server specifies one", () => {
  const saved = process.env.MANINA_IPHONE_LANDSCAPE
  try {
    delete process.env.MANINA_IPHONE_LANDSCAPE
    expect(orientation(720, 334)).toBe("landscape-left")
    expect(orientation(720, 334, "right")).toBe("landscape-right")
    expect(orientation(334, 720, "right")).toBe("portrait")
    process.env.MANINA_IPHONE_LANDSCAPE = "left"
    expect(orientation(720, 334, "right")).toBe("landscape-left")
  } finally {
    if (saved === undefined) delete process.env.MANINA_IPHONE_LANDSCAPE
    else process.env.MANINA_IPHONE_LANDSCAPE = saved
  }
})

test("the two landscape turns invert opposite axes", () => {
  expect(absolute([20, 30], [101, 201], "portrait")).toEqual([2000, 1500])
  expect(absolute([20, 30], [201, 101], "landscape-left")).toEqual([7000, 1000])
  expect(absolute([20, 30], [201, 101], "landscape-right")).toEqual([3000, 9000])
  expect(absolute([200, 0], [201, 101], "landscape-right")).toEqual([0, 0])
})

test("a touch subscription alone cannot authorize input on an unverified mirror", async () => {
  const phone = Object.create(IPhone.prototype) as IPhone
  let sent = false
  Object.assign(phone, {
    saved: { owner: "A" }, checked: "A|1", session: 2, mirroring: true,
    radio: { status: { phone: "A", touch: true }, report: async () => { sent = true } },
  })
  await expect(phone.tap(50, 100)).rejects.toThrow("another device")
  expect(sent).toBe(false)
})

test("a silent first tap on an ordinary mirror switches to the pointer without replaying the action", async () => {
  const phone = Object.create(IPhone.prototype) as IPhone
  const sent: number[] = []
  const saved = { owner: "A", pointerOnly: false }
  const thumb = { width: 10, height: 20, data: new Uint8Array(200) }
  const frame = png(100, 200)
  Object.assign(phone, {
    saved, checked: "A|1", session: 1, mirroring: true, busy: Promise.resolve(),
    frame: async () => frame, gray: async () => thumb, look: async () => ({ frame, thumb }),
    textOn: async () => [], read: async () => [],
    radio: { status: { phone: "A", touch: true, ready: true }, report: async (_id: number, d: Uint8Array) => sent.push(d[0]!) },
    save: (change: object) => Object.assign(saved, change), pointerTap: async () => sent.push(-1),
    point: async (x: number, y: number) => {
      expect([x, y]).toEqual([500, 500])
      return { at: [x, y], frame }
    },
    input: async (command: string) => {
      expect(command).toBe("click")
      sent.push(-2)
    },
  })
  await phone.unaided().tap(50, 100)
  expect(sent).toEqual([-1])
  expect(await phone.tap(50, 100).catch(e => codeOf(e)?.code)).toBe("no_effect")
  expect(saved.pointerOnly).toBe(true)
  expect(sent).toEqual([-1, 3, 2, 0])
  await phone.tap(50, 100)
  expect(sent).toEqual([-1, 3, 2, 0, -1])
})

test("the model can pinch with two fingers but a direct client cannot", async () => {
  const phone = Object.create(IPhone.prototype) as IPhone
  const frame = png(100, 200)
  const reports: Uint8Array[] = []
  Object.assign(phone, {
    saved: { owner: "A" }, checked: "A|1", session: 1, mirroring: true, busy: Promise.resolve(),
    frame: async () => frame,
    textOn: async () => menu("Zoom Out").slice(0, 1),
    radio: { status: { phone: "A", touch: true, ready: true }, report: async (_id: number, data: Uint8Array) => reports.push(data) },
  })
  expect(phone.unaided().pinch).toBeUndefined()
  await phone.pinch(50, 100, 2)
  expect(reports.slice(0, -1).every(d => d[12] === 2)).toBe(true)
  expect(reports.at(-2)![0]).toBe(2)
  expect(reports.at(-2)![6]).toBe(2)
  expect(reports.at(-1)![12]).toBe(0)
})

const menu = (label: string) => [label, "Choose Region", "Choose Filter"].map((text, i) =>
  ({ text, left: .3, right: .7, top: .2 + i / 10, bottom: .24 + i / 10 }))

function zoomPhone() {
  const phone = Object.create(IPhone.prototype) as IPhone
  const reports: number[][] = []
  const saved = { name: "test", owner: "A", mirrors: ["sender"], wayBack: {}, pointerOnly: false }
  const screens: (ReturnType<typeof menu> | Error)[] = []
  let reads = 0
  const read = async () => {
    reads++
    const screen = screens.shift()
    if (screen instanceof Error) throw screen
    return screen ?? []
  }
  Object.assign(phone, {
    saved, sender: "sender", session: 1, mirroring: true, busy: Promise.resolve(),
    radio: { status: { phone: "A", touch: true, ready: true },
      report: async (_id: number, data: Uint8Array) => reports.push([...data]) },
    pointer: new Pointer(async (_id, data, guard) => { guard?.(); reports.push([...data]) }),
    frame: async () => png(100, 200), read, textOn: read,
    save: (change: object) => Object.assign(saved, change),
  })
  return { phone, saved, reports, screens, reads: () => reads }
}

test("a verified connection only reduces stable system magnification and checks the result", async () => {
  const { phone, reports, screens } = zoomPhone()
  screens.push(menu("Zoom Out"), menu("Zoom Out"), menu("Zoom In"))
  expect(await phone.verify(true)).toBe(true)
  expect(reports.map(d => d.slice(0, 3))).toEqual([[12, 0, 45], [0, 0, 0]])
})

test("a missing menu after Zoom Out cannot clear the pause or repeat the key", async () => {
  const { phone, reports, screens } = zoomPhone()
  screens.push(menu("Zoom Out"), menu("Zoom Out"), [])
  await expect(phone.verify(true)).rejects.toThrow()
  await expect(phone.verify()).rejects.toThrow()
  await expect(phone.rawInput("click")).rejects.toThrow()
  await expect(phone.unaided().chord!("cmd+space")).rejects.toThrow()
  expect(reports).toHaveLength(2)
  screens.push(menu("Zoom Out"), new Error("unreadable"), [])
  await expect(phone.confirmZoom()).rejects.toThrow()
  await expect(phone.confirmZoom()).rejects.toThrow()
  await phone.confirmZoom()
  await phone.rawInput("key enter")
  expect(reports[2]?.[2]).toBe(40)
})

test("a first gesture checks scale after verification, then a multi-step task reuses the check", async () => {
  const { phone, reports, screens, reads } = zoomPhone()
  await phone.verify(true)
  screens.push(menu("Zoom Out"))
  await expect(phone.press(50, 100, 1)).rejects.toThrow()
  expect(reports).toEqual([])
  await phone.confirmZoom()
  const before = reads()
  await phone.press(50, 100, 1)
  await phone.press(50, 100, 1)
  expect(reads() - before).toBe(1)
  expect(reports).toHaveLength(6)
})

test("a cached identity and pointer fallback still check Zoom before input", async () => {
  const { phone, saved, screens, reports } = zoomPhone()
  await phone.verify(true)
  saved.pointerOnly = true
  screens.push(menu("Zoom Out"), [])
  await expect(phone.verify(true)).rejects.toThrow()
  await expect(phone.rawInput("key enter")).rejects.toThrow()
  expect(reports).toEqual([])
})

test("direct keys and model chords cannot toggle or increase system Zoom", async () => {
  const { phone, reports } = zoomPhone()
  await expect(phone.rawInput("key cmd+alt+8")).rejects.toThrow()
  await expect(phone.chord("alt+cmd+=")).rejects.toThrow()
  await expect(phone.chord("shift+cmd+8+alt")).rejects.toThrow()
  expect(reports).toEqual([])
  await phone.chord("cmd+=")
  expect(reports[0]?.slice(0, 3)).toEqual([8, 0, 46])
})

test("a system menu appearing on a first tap cannot count as a successful response", async () => {
  const { phone, screens, reports } = zoomPhone()
  const frame = png(100, 200)
  const thumb = (value: number) => ({ width: 10, height: 20, data: new Uint8Array(200).fill(value) })
  Object.assign(phone, { gray: async () => thumb(0), look: async () => ({ frame, thumb: thumb(255) }) })
  await phone.verify(true)
  screens.push([], menu("Zoom Out"))
  await expect(phone.tap(50, 100)).rejects.toThrow()
  await expect(phone.rawInput("click")).rejects.toThrow()
  expect(reports.map(d => d[0])).toEqual([3, 2, 0])
})

test("an unreadable recheck after a system warning stops input even on a later ordinary frame", async () => {
  const { phone, screens, reports } = zoomPhone()
  screens.push(menu("Zoom Out"), new Error("unreadable"))
  await expect(phone.verify(true)).rejects.toThrow()
  await expect(phone.rawInput("click")).rejects.toThrow()
  expect(reports).toEqual([])
})

test("a Chinese Zoom menu stops a raw pointer click without sending a recovery key", async () => {
  const { phone, screens, reports } = zoomPhone()
  screens.push(menu("缩小").map((row, i) => ({ ...row, text: ["缩小", "选取区域", "选取滤镜"][i]! })))
  await expect(phone.rawInput("click")).rejects.toThrow()
  expect(reports).toEqual([])
  await phone.rawInput("release")
  expect(reports).toEqual([[0, 0, 0, 0, 0]])
})

test("a new touch pairing sees the Zoom warning before the Spotlight probe", async () => {
  const { phone, saved, screens, reports } = zoomPhone()
  Object.assign(saved, { owner: undefined, pending: "A", mirrors: [] })
  screens.push(menu("Zoom Out"))
  expect(await phone.verify(true).catch(e => codeOf(e)?.code)).toBe("input_invalid")
  expect(reports).toEqual([])
})

test("ordinary taps add one check before and one after the first tap only", async () => {
  const { phone, reads, reports } = zoomPhone()
  const frame = png(100, 200)
  const thumb = (value: number) => ({ width: 10, height: 20, data: new Uint8Array(200).fill(value) })
  Object.assign(phone, { gray: async () => thumb(0), look: async () => ({ frame, thumb: thumb(255) }) })
  await phone.verify(true)
  await phone.tap(50, 100)
  await phone.tap(50, 100)
  await phone.tap(50, 100)
  expect(reads()).toBe(3)
  expect(reports.map(d => d[0])).toEqual([3, 2, 0, 3, 2, 0, 3, 2, 0])
})

test("a landscape picture maps by the side the caller names, then the environment, then the measured one", () => {
  const was = process.env.MANINA_IPHONE_LANDSCAPE
  delete process.env.MANINA_IPHONE_LANDSCAPE
  try {
    expect(orientation(332, 720)).toBe("portrait")
    expect(orientation(332, 720, "right", "right")).toBe("portrait")
    expect(orientation(720, 332)).toBe("landscape-left")
    expect(orientation(720, 332, "right")).toBe("landscape-right")
    expect(orientation(720, 332, "right", "left")).toBe("landscape-left")
    expect(orientation(720, 332, undefined, "right")).toBe("landscape-right")
    process.env.MANINA_IPHONE_LANDSCAPE = "right"
    expect(orientation(720, 332)).toBe("landscape-right")
    expect(orientation(720, 332, undefined, "left")).toBe("landscape-left")
  } finally {
    if (was === undefined) delete process.env.MANINA_IPHONE_LANDSCAPE
    else process.env.MANINA_IPHONE_LANDSCAPE = was
  }
  // The same place on the glass: a joystick at the picture's bottom left, 720x332.
  const stick: [number, number] = [0.15 * 719, 0.85 * 331]
  const left = absolute(stick, [720, 332], "landscape-left")
  const right = absolute(stick, [720, 332], "landscape-right")
  expect(left).toEqual([1500, 1500])
  expect(right).toEqual([8500, 8500])
  // The two sides are each other's mirror through the middle of the screen: the fault a wrong side makes.
  expect(right).toEqual([10000 - left[0], 10000 - left[1]])
})

test("a live frame keeps one finger down while the other lifts", () => {
  const both = liveFrame([{ id: 1, at: [1000, 2000], flags: 3 }, { id: 2, at: [9000, 8000], flags: 2 }])
  expect([...both]).toEqual([3, 1, 0xe8, 0x03, 0xd0, 0x07, 2, 2, 0x28, 0x23, 0x40, 0x1f, 2])
  const one = liveFrame([{ id: 1, at: [1000, 2000], flags: 3 }, { id: 2, at: [9000, 8000], flags: 0 }])
  // The idle slot keeps its own id at the active finger's place; only one contact counts.
  expect([...one]).toEqual([3, 1, 0xe8, 0x03, 0xd0, 0x07, 0, 2, 0xe8, 0x03, 0xd0, 0x07, 1])
  const none = liveFrame([{ id: 1, at: [1000, 2000], flags: 0 }, { id: 2, at: [9000, 8000], flags: 0 }])
  expect(none[12]).toBe(0)
  expect(() => liveFrame([{ id: 1, at: [10001, 0], flags: 3 }, { id: 2, at: [0, 0], flags: 0 }])).toThrow()
})

/** An iPhone with a live finger path and nothing else: reports written down, a fresh frame shape, short waits. */
function livePhone(report: (bytes: number[]) => void) {
  const sent: number[][] = []
  const phone = Object.create(IPhone.prototype) as IPhone
  Object.assign(phone, {
    radio: { status: { ready: true, touch: true, phone: "p" }, report: async (_n: number, bytes: Uint8Array, guard?: () => void) => (guard?.(), report([...bytes]), void sent.push([...bytes])) },
    saved: { owner: "p" }, busy: Promise.resolve(), fingersDown: {}, liveWaits: [60, 20, 80], liftTries: 0, usedAt: 0,
    liveShape: { at: Date.now(), size: [720, 1560], turn: "portrait", side: undefined },
    frame: async () => { throw new Error("the iPhone is not mirroring") },
  })
  return { phone, sent, state: phone as unknown as { fingersDown: Record<number, unknown>; liveShape: { at: number }; saved: Record<string, unknown> } }
}

test("a live finger left alone is lifted with no picture and during a check: mirroring lost does not keep it down", async () => {
  const { phone, sent, state } = livePhone(() => {})
  await phone.liveTouch([{ id: 1, x: 0.5, y: 0.5 }])
  expect(sent).toHaveLength(1)
  expect(sent[0]![0]).toBe(3)
  // The picture is gone and a Zoom check holds ordinary input back: a new touch is refused, the lift is not.
  state.liveShape.at = 0
  state.saved.zoomPending = true
  await expect(phone.liveTouch([{ id: 1, x: 0.6, y: 0.5 }])).rejects.toThrow()
  await Bun.sleep(200)
  // Lifted where it was last down (tip up, still in range), then cleared.
  expect(sent.slice(-2).map(r => [r[0], r[12]])).toEqual([[2, 1], [0, 0]])
  expect(sent.at(-2)!.slice(2, 6)).toEqual(sent[0]!.slice(2, 6))
  expect(state.fingersDown).toEqual({})
})

test("a live report that fails does not forget the finger: its lift is sent again until one gets through", async () => {
  let failing = 0
  const { phone, sent, state } = livePhone(() => {
    if (failing-- > 0) throw new Error("link unavailable")
  })
  await phone.liveTouch([{ id: 1, x: 0.5, y: 0.5 }, { id: 2, x: 0.2, y: 0.8 }])
  // The next move and the first try of the lift after it both fail.
  failing = 2
  await expect(phone.liveTouch([{ id: 1, x: 0.6, y: 0.5 }])).rejects.toThrow("link unavailable")
  expect(Object.keys(state.fingersDown)).toEqual(["1", "2"])
  await Bun.sleep(250)
  expect(sent.slice(-2).map(r => [r[0], r[6], r[12]])).toEqual([[2, 2, 2], [0, 0, 0]])
  expect(state.fingersDown).toEqual({})
  // A lift asked for while the link is down is not forgotten either.
  await phone.liveTouch([{ id: 2, x: 0.2, y: 0.8 }])
  failing = 1
  await expect(phone.liveTouch([{ id: 2, up: true }])).rejects.toThrow("link unavailable")
  await Bun.sleep(150)
  expect(sent.slice(-2).map(r => [r[6], r[12]])).toEqual([[2, 1], [0, 0]])
  expect(state.fingersDown).toEqual({})
})

test("an iPhone that stops lifts its live fingers first", async () => {
  const { phone, sent, state } = livePhone(() => {})
  Object.assign(phone, { pointer: new Pointer(async () => {}), air: { stop: async () => {} }, video: { stop: async () => {} }, moves: 0 })
  Object.assign((phone as unknown as { radio: object }).radio, { stop: async () => {} })
  await phone.liveTouch([{ id: 1, x: 0.5, y: 0.5 }])
  await phone.stop()
  expect(sent.slice(-2).map(r => [r[0], r[12]])).toEqual([[2, 1], [0, 0]])
  expect(state.fingersDown).toEqual({})
})

test("a lift that keeps failing is tried again after twice as long each time, and is not a use of the phone", async () => {
  let failing = false
  const tries: number[] = []
  const { phone, state } = livePhone(() => {
    if (!failing) return
    tries.push(Date.now())
    throw new Error("link unavailable")
  })
  const used = phone as unknown as { usedAt: number }
  await phone.liveTouch([{ id: 1, x: 0.5, y: 0.5 }])
  const usedAt = used.usedAt
  expect(usedAt).toBeGreaterThan(0)
  // The idle lift (60 ms) fails, then 20, 40, 80, 80... ms apart: about 7 tries in half a second, where one every
  // 20 ms would be over 20.
  failing = true
  await Bun.sleep(500)
  expect(tries.length).toBeGreaterThanOrEqual(4)
  expect(tries.length).toBeLessThanOrEqual(9)
  expect(tries.at(-1)! - tries.at(-2)!).toBeGreaterThan(60)
  // The server's own lifts do not count the phone as used: it is not kept awake for them.
  expect(used.usedAt).toBe(usedAt)
  expect(Object.keys(state.fingersDown)).toEqual(["1"])
  failing = false
  await Bun.sleep(200)
  expect(state.fingersDown).toEqual({})
})

test("while the phone is not listening a lift waits its turn outside the phone's queue; a forgotten phone has none", async () => {
  const { phone, sent, state } = livePhone(() => {})
  const radio = (phone as unknown as { radio: { status: { phone?: string }; report: (n: number, bytes: Uint8Array, guard?: () => void) => Promise<void> } }).radio
  // As the radio does: a report for a phone that is not listening waits for it to come back.
  radio.report = async (_n, bytes, guard) => {
    while (!radio.status.phone) await Bun.sleep(5)
    guard?.()
    sent.push([...bytes])
  }
  await phone.liveTouch([{ id: 1, x: 0.5, y: 0.5 }])
  // The link is gone: no report is queued, so another command for the phone does not wait behind a lift.
  radio.status.phone = undefined
  await Bun.sleep(250)
  expect(sent).toHaveLength(1)
  const queue = (phone as unknown as { busy: Promise<unknown> }).busy
  expect(await Promise.race([queue.then(() => "free"), Bun.sleep(40).then(() => "held")])).toBe("free")
  expect(Object.keys(state.fingersDown)).toEqual(["1"])
  // It is back: the next try gets through.
  radio.status.phone = "p"
  await Bun.sleep(200)
  expect(sent.slice(-2).map(r => [r[0], r[12]])).toEqual([[2, 1], [0, 0]])
  expect(state.fingersDown).toEqual({})
  // A phone forgotten with a finger down: nothing is sent to whoever listens now, and nothing is tried again.
  await phone.liveTouch([{ id: 1, x: 0.5, y: 0.5 }])
  const before = sent.length
  state.saved.owner = undefined
  await Bun.sleep(200)
  expect(sent).toHaveLength(before)
  expect(state.fingersDown).toEqual({})
})

test("an iPhone that stopped does not try a lift again", async () => {
  let tries = 0
  let failing = false
  const { phone, state } = livePhone(() => {})
  Object.assign(phone, { pointer: new Pointer(async () => {}), air: { stop: async () => {} }, video: { stop: async () => {} }, moves: 0 })
  // A lift that fails only after the stop has stopped waiting for it (1.5 s): a link that takes its time to say no.
  Object.assign((phone as unknown as { radio: object }).radio, {
    stop: async () => {},
    report: async () => {
      if (!failing) return
      tries++
      await Bun.sleep(1700)
      throw new Error("link unavailable")
    },
  })
  await phone.liveTouch([{ id: 1, x: 0.5, y: 0.5 }])
  failing = true
  await phone.stop()
  // Its one lift was tried as it stopped; when that fails later, no timer of a stopped phone sends another.
  expect(tries).toBe(1)
  await Bun.sleep(600)
  expect(tries).toBe(1)
  expect(Object.keys(state.fingersDown)).toEqual(["1"])
})

test("a lift with nothing down is checked as any touch is: none reaches the phone during a check", async () => {
  const { phone, sent, state } = livePhone(() => {})
  expect(await phone.liveTouch([{ id: 1, up: true }, { id: 2, up: true }])).toEqual({ down: [], turn: "portrait" })
  expect(sent).toHaveLength(1)
  state.saved.zoomPending = true
  await expect(phone.liveTouch([{ id: 1, up: true }])).rejects.toThrow()
  expect(sent).toHaveLength(1)
})
