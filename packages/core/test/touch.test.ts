import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { absolute, gesture, orientation, touchFrame } from "../src/device/iphone/touch.ts"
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
