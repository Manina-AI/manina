import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { absolute, gesture, orientation, touchFrame } from "../src/device/iphone/touch.ts"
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

test("a silent first model tap retries once in the same step and remembers the pointer", async () => {
  const phone = Object.create(IPhone.prototype) as IPhone
  const sent: number[] = []
  const saved = { owner: "A", pointerOnly: false }
  const thumb = { width: 10, height: 20, data: new Uint8Array(200) }
  const frame = png(100, 200)
  Object.assign(phone, {
    saved, checked: "A|1", session: 1, mirroring: true, busy: Promise.resolve(),
    frame: async () => frame, gray: async () => thumb, look: async () => ({ frame, thumb }),
    radio: { status: { phone: "A", touch: true }, report: async (_id: number, d: Uint8Array) => sent.push(d[0]!) },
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
  await phone.tap(50, 100)
  expect(saved.pointerOnly).toBe(true)
  expect(sent).toEqual([-1, 3, 2, 0, -2])
  await phone.tap(50, 100)
  expect(sent).toEqual([-1, 3, 2, 0, -2, -1])
  saved.pointerOnly = false
  await expect(phone.tap(50, 100, undefined, false)).rejects.toThrow("not repeated")
  expect(sent.slice(-3)).toEqual([3, 2, 0])
  expect(saved.pointerOnly).toBe(true)
})

test("the model can pinch with two fingers but a direct client cannot", async () => {
  const phone = Object.create(IPhone.prototype) as IPhone
  const frame = png(100, 200)
  const reports: Uint8Array[] = []
  Object.assign(phone, {
    saved: { owner: "A" }, checked: "A|1", session: 1, mirroring: true, busy: Promise.resolve(),
    frame: async () => frame,
    radio: { status: { phone: "A", touch: true }, report: async (_id: number, data: Uint8Array) => reports.push(data) },
  })
  expect(phone.unaided().pinch).toBeUndefined()
  await phone.pinch(50, 100, 2)
  expect(reports.slice(0, -1).every(d => d[12] === 2)).toBe(true)
  expect(reports.at(-2)![0]).toBe(2)
  expect(reports.at(-2)![6]).toBe(2)
  expect(reports.at(-1)![12]).toBe(0)
})

test("a verified connection only zooms out for a stable Zoom Out menu", async () => {
  const menu = (label: string) => [label, "Choose Region", "Choose Filter"].map((text, i) =>
    ({ text, left: .3, right: .7, top: .2 + i / 10, bottom: .24 + i / 10 }))
  const out = menu("Zoom Out")
  const setup = async (reads: typeof out[], retry = false) => {
    const phone = Object.create(IPhone.prototype) as IPhone
    const commands: string[] = []
    Object.assign(phone, {
      saved: { owner: "A", mirrors: ["sender"], wayBack: {} }, sender: "sender", session: 1, mirroring: true,
      radio: { status: { phone: "A", touch: true, ready: true } },
      read: async () => reads.shift() ?? [],
      enqueue: async (line: string, guard: () => void) => { guard(); commands.push(line) },
    })
    if (retry) await expect(phone.verify(true)).rejects.toThrow("magnified")
    await phone.verify(true)
    await phone.verify(true)
    return commands
  }
  expect(await setup([[], out, out])).toEqual([])
  expect(await setup([out.slice(0, 1), out])).toEqual([])
  expect(await setup([menu("Zoom In"), menu("Zoom In")])).toEqual([])
  expect(await setup([out, []])).toEqual([])
  expect(await setup([out, out, menu("Zoom In"), out, out])).toEqual(["key cmd+alt+-"])
  await expect(setup([out, out, out, out, out, out], true)).rejects.toThrow("magnified")
})
