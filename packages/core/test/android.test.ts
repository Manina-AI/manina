import { expect, spyOn, test } from "bun:test"
import { adb, androidDevices, openAndroid, pictureSize, type Adb, type Connect, type Link } from "../src/device/android.ts"
import { message } from "../src/device/android/scrcpy.ts"
import { keyReport, touchReport } from "../src/device/android/touch.ts"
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

test("control messages are framed as scrcpy 3.3.3 reads them", () => {
  expect(message.touch(0, 10, 20, 1080, 2400, 1).length).toBe(32)
  expect([...message.key(1, 4)]).toEqual([0, 1, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0])
  expect([...message.uhidCreate(1, "T", new Uint8Array([7]))]).toEqual([12, 0, 1, 0, 0, 0, 0, 1, 84, 0, 1, 7])
  expect([...message.startApp("?计算器")].slice(0, 2)).toEqual([16, 10])
  expect([...keyReport(2)]).toEqual([2, 2])
  expect([...touchReport(true, 1079, 0, 1080, 2400)].slice(0, 7)).toEqual([1, 3, 0, 0xff, 0x7f, 0, 0])
})

test("adb runs without a console window of its own on Windows (it is polled every few seconds)", async () => {
  const spawn = spyOn(Bun, "spawn").mockImplementation((() => ({ stdout: new Response("").body, stderr: new Response("").body, exited: Promise.resolve(0) })) as never)
  try {
    await adb(["devices", "-l"])
    expect(spawn.mock.calls[0]![1]).toMatchObject({ windowsHide: true })
  } finally {
    spawn.mockRestore()
  }
})
