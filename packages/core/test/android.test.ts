import { expect, test } from "bun:test"
import { androidDevices, deviceSection, openAndroid, pictureSize, REFUSED_HELP, sources, type Adb, type Connect, type Link } from "../src/device/android.ts"
import { message, VideoReader, type Packet } from "../src/device/android/scrcpy.ts"
import { parseDump } from "../src/device/android/texts.ts"
import { keyReport, moveSteps, swipeSteps, tapSteps, touchReport } from "../src/device/android/touch.ts"
import { UnsupportedError } from "../src/device/types.ts"

function fake(devices: string, replies: Record<string, string> = {}) {
  const calls: string[] = []
  const run: Adb = async (args) => {
    calls.push(args.join(" "))
    if (args[0] === "devices") return Buffer.from(devices)
    const hit = Object.keys(replies).find((key) => args.join(" ").includes(key))
    return Buffer.from(hit ? replies[hit]! : "", "latin1")
  }
  return { run, calls }
}
const one = "List of devices attached\nabc123   device usb:1 product:x model:Mi_14 device:y\n"

/** A JPEG header that says 1080 x 2400, as the stream's frames are. */
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x09, 0x60, 0x04, 0x38, 0x03, 0, 0, 0, 0, 0, 0, 0, 0])

/** A live link that records what is sent, and says the log lines it is given when a message asks. */
function link(lines: Record<number, string> = {}) {
  const sent: Buffer[] = []
  let waiter: ((line: string) => boolean) | undefined
  const fakeLink: Link = {
    log: [],
    alive: true,
    ended: new Promise(() => {}),
    send: (bytes) => {
      sent.push(Buffer.from(bytes))
      const line = lines[bytes[0]!]
      if (line && waiter?.(line)) waiter = undefined
    },
    frame: async () => JPEG,
    settle: async () => {},
    changed: async () => true,
    setClipboard: async (text, paste) => void sent.push(Buffer.concat([Buffer.from([9]), Buffer.from(`${paste}:${text}`)])),
    clipboard: async () => "what was there",
    nextLine: (match) => new Promise((resolve) => {
      waiter = (line) => (match(line) ? (resolve(line), true) : false)
      setTimeout(() => resolve(undefined), 30)
    }),
    close: async () => {},
  }
  const connect: Connect = async () => fakeLink
  return { sent, connect, types: () => sent.map((b) => b[0]) }
}
const TOUCHSCREEN_DUMP = "Input Reader State:\n  Device 9: Touchscreen\n    Sources: KEYBOARD | TOUCHSCREEN\n  Device 3: gpio-keys\n    Sources: KEYBOARD\n"

test("adb's list is read, with the model as the name", async () => {
  expect(await androidDevices(fake(one + "zzz  unauthorized usb:2\n").run)).toEqual([
    { id: "abc123", platform: "android", name: "Mi 14", state: "device" },
    { id: "zzz", platform: "android", name: undefined, state: "unauthorized" },
  ])
})

test("picking a phone says what is wrong when it cannot", async () => {
  expect(openAndroid("", fake("List of devices attached\n").run)).rejects.toThrow("no Android phone: plug")
  expect(openAndroid("zzz", fake("zzz unauthorized\n").run)).rejects.toThrow("tap Allow")
  expect(openAndroid("", fake(one + "def device\n").run)).rejects.toThrow("several")
})

test("without a stream, taps, swipes and ASCII text go through `input`, and a drag is handed back", async () => {
  const { run, calls } = fake(one)
  const phone = await openAndroid("", run)
  expect([phone.id, phone.name, phone.source]).toEqual(["android-abc123", "Android Mi 14", "adb"])
  await phone.tap(10, 20)
  await phone.press(10, 20, 800)
  await phone.swipe("up", 1000, 2000)
  await phone.type("a b$c")
  expect(calls.slice(1)).toEqual([
    "-s abc123 shell input tap 10 20",
    "-s abc123 shell input swipe 10 20 10 20 800",
    "-s abc123 shell input swipe 500 1440 500 600 320",
    "-s abc123 shell input text a%sb\\$c",
  ])
  expect(phone.drag!(1, 2, 3, 4, 500)).rejects.toThrow(UnsupportedError)
})

test("a phone that refuses input says how to allow it, also where adb shell gives no exit code", async () => {
  const phone = await openAndroid("", fake(one, { "input tap": "java.lang.SecurityException: Injecting to another application requires INJECT_EVENTS permission\n" }).run)
  expect(phone.tap(1, 2)).rejects.toThrow(REFUSED_HELP)
})

test("without a stream, other text goes through ADBKeyBoard in one shell, and the keyboard is put back", async () => {
  const { run, calls } = fake(one, { "ime set": "Input method com.android.adbkeyboard/.AdbIME selected\n" })
  await (await openAndroid("", run)).type("你好")
  const script = calls.at(-1)!
  expect(script.indexOf("settings get secure default_input_method")).toBeLessThan(script.indexOf("ADB_INPUT_B64 --es msg 5L2g5aW9"))
  expect(script).toContain('ime set "$b"')
  const missing = fake(one, { "ime set": "Unknown input method com.android.adbkeyboard/.AdbIME cannot be selected for user #0\n" })
  expect((await openAndroid("", missing.run)).type("你好")).rejects.toThrow("ADBKeyBoard")
})

test("without a stream, the frame is the PNG after any warnings, and an unknown app is unsupported", async () => {
  const phone = await openAndroid("", fake(one, { screencap: "WARNING: linker\n\x89PNG\r\n\x1a\nrest" }).run)
  expect(Buffer.from(await phone.frame()).toString("latin1")).toBe("\x89PNG\r\n\x1a\nrest")
  expect(phone.open("某个不存在的应用")).rejects.toThrow(UnsupportedError)
})

test("with a stream and the phone's own touch screen, gestures and keys are its reports", async () => {
  const { sent, connect, types } = link()
  const { run } = fake(one, { "/dev/uhid": "yes\n", "dumpsys input": TOUCHSCREEN_DUMP })
  const phone = await openAndroid("", run, undefined, connect)
  expect(pictureSize(await phone.frame())).toEqual([1080, 2400])
  expect(types().slice(0, 2)).toEqual([12, 12])
  sent.length = 0
  await phone.tap(540, 1200)
  expect(types()).toEqual([13, 13, 13])
  const down = sent[0]!.subarray(5)
  expect([down[0], down[1], Math.abs(down.readUInt16LE(3) - 16391) < 40, sent[2]!.subarray(5)[1]]).toEqual([1, 3, true, 0])
  sent.length = 0
  await phone.back()
  await phone.home()
  expect(sent.map((b) => [b.readUInt16BE(1), b[6]])).toEqual([[2, 2], [2, 0], [2, 1], [2, 0]])
  await phone.drag!(100, 100, 500, 500, 200)
})

test("with a stream but no touch screen of its own, touches and keys are injected", async () => {
  const { sent, connect, types } = link()
  const phone = await openAndroid("", fake(one).run, undefined, connect)
  await phone.frame()
  await phone.tap(540, 1200)
  expect(types()).toEqual([2, 2, 2])
  expect([sent[0]![1], Math.abs(sent[0]!.readInt32BE(14) - 1200) <= 1, sent[0]!.readUInt16BE(18), sent[2]![1]]).toEqual([0, true, 1080, 1])
  sent.length = 0
  await phone.back()
  expect(sent.map((b) => [b[0], b[1], b.readInt32BE(2)])).toEqual([[0, 0, 4], [0, 1, 4]])
})

test("with a stream, ASCII is sent as text, other text is pasted and the clipboard put back (Android 7+)", async () => {
  const { sent, connect } = link()
  const phone = await openAndroid("", fake(one, { getprop: "33\n" }).run, undefined, connect)
  await phone.type("hello")
  await phone.type("你好")
  expect(sent[0]!.subarray(5).toString()).toBe("hello")
  expect(sent.slice(1).map((b) => b.subarray(1).toString())).toEqual(["true:你好", "false:what was there"])
})

test("with a stream, an app is started by its package, or else found by its name", async () => {
  const started = link({ 16: '[server] INFO: Starting app "Settings" [com.android.settings] on display 0...' })
  const phone = await openAndroid("", fake(one).run, undefined, started.connect)
  await phone.open("Settings")
  expect(started.sent[0]!.subarray(2).toString()).toBe("com.android.settings")
  const missing = link({ 16: '[server] WARN: No app found for name "x"' })
  const other = await openAndroid("", fake(one).run, undefined, missing.connect)
  expect(other.open("某个应用")).rejects.toThrow(UnsupportedError)
})

test("control messages are framed as scrcpy 3.3.3 reads them", () => {
  expect(message.touch(0, 10, 20, 1080, 2400, 1).length).toBe(32)
  expect([...message.key(1, 4)]).toEqual([0, 1, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0])
  expect([...message.uhidCreate(1, "T", new Uint8Array([7]))]).toEqual([12, 0, 1, 0, 0, 0, 0, 1, 84, 0, 1, 7])
  expect([...message.startApp("?计算器")].slice(0, 2)).toEqual([16, 10])
  expect([...keyReport(2)]).toEqual([2, 2])
  expect([...touchReport(true, 1079, 0, 1080, 2400)].slice(0, 7)).toEqual([1, 3, 0, 0xff, 0x7f, 0, 0])
})

test("the video socket is read into packets, however it is cut", () => {
  const packets: Packet[] = []
  const reader = new VideoReader((p) => packets.push(p))
  const head = Buffer.concat([Buffer.from([0]), Buffer.from("Pixel".padEnd(64, "\0")), Buffer.from("h264"), Buffer.from([0, 0, 4, 56, 0, 0, 9, 96])])
  const packet = (flags: number, body: number[]) => Buffer.concat([Buffer.from([flags, 0, 0, 0, 0, 0, 0, 0]), Buffer.from([0, 0, 0, body.length]), Buffer.from(body)])
  const all = Buffer.concat([head, packet(0x80, [1, 2]), packet(0x40, [3]), packet(0, [4, 5, 6])])
  for (let at = 0; at < all.length; at += 7) reader.feed(all.subarray(at, at + 7))
  expect(reader.meta).toEqual({ name: "Pixel", codec: "h264", width: 1080, height: 2400 })
  expect(packets.map((p) => [p.config, p.key, [...p.data]])).toEqual([[true, false, [1, 2]], [false, true, [3]], [false, false, [4, 5, 6]]])
})

test("gestures stay near their places and end lifted", () => {
  const random = () => 0.5
  const tap = tapSteps(100, 200, random)
  expect([tap[0]!.x, tap[0]!.y, tap.at(-1)!.down]).toEqual([100, 200, false])
  const move = moveSteps(0, 0, 100, 0, 80, 0, random)
  expect([move.length, move.at(-2)!.x, move.at(-1)!.down]).toEqual([12, 100, false])
  const swipe = swipeSteps("up", 1000, 2000, random)
  expect(swipe[0]!.y > swipe.at(-1)!.y).toBe(true)
})

test("the screen's text comes from the phone's accessibility tree", () => {
  const xml = '<hierarchy><node text="" bounds="[0,0][1080,2400]"><node text="Wi&#8209;Fi &amp; more" bounds="[108,240][540,360]"/><node text="" content-desc="Back" bounds="[0,0][108,120]"/></node></hierarchy>'
  expect(parseDump(xml)).toEqual([
    { text: "Wi‑Fi & more", left: 0.1, top: 0.1, right: 0.5, bottom: 0.15 },
    { text: "Back", left: 0, top: 0, right: 0.1, bottom: 0.05 },
  ])
})

test("dumpsys input is read for the phone's own touch screen, by names or numbers", () => {
  expect(sources(deviceSection(TOUCHSCREEN_DUMP, "Touchscreen"))).toBe(0x1103)
  expect(sources(deviceSection("  Device 4: Touchscreen\n    Sources: 0x00001002\n", "Touchscreen"))).toBe(0x1002)
  expect(deviceSection("    7: Touchscreen\n      Classes: TOUCH\n", "Touchscreen")).toBeUndefined()
})
