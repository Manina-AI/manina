import { expect, test } from "bun:test"
import { androidDevices, openAndroid, type Adb } from "../src/device/android.ts"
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

test("taps, swipes and ASCII text go through `input`", async () => {
  const { run, calls } = fake(one)
  const phone = await openAndroid("", run)
  expect([phone.id, phone.name, phone.source]).toEqual(["android-abc123", "Android Mi 14", "adb"])
  await phone.tap(10, 20)
  await phone.press(10, 20, 800)
  await phone.drag(10, 20, 30, 40, 300)
  await phone.swipe("up", 1000, 2000)
  await phone.type("a b$c")
  expect(calls.slice(1)).toEqual([
    "-s abc123 shell input tap 10 20",
    "-s abc123 shell input swipe 10 20 10 20 800",
    "-s abc123 shell input swipe 10 20 30 40 900",
    "-s abc123 shell input swipe 500 1440 500 600 320",
    "-s abc123 shell input text a%sb\\$c",
  ])
})

test("other text goes through ADBKeyBoard and the keyboard is put back", async () => {
  const { run, calls } = fake(one, { "ime list": "com.android.adbkeyboard/.AdbIME\n", "settings get": "com.sogou/.IME\n" })
  await (await openAndroid("", run)).type("你好")
  expect(calls.at(-2)).toContain("ADB_INPUT_B64 --es msg 5L2g5aW9")
  expect(calls.at(-1)).toBe("-s abc123 shell ime set com.sogou/.IME")
  expect((await openAndroid("", fake(one).run)).type("你好")).rejects.toThrow("ADBKeyBoard")
})

test("the frame is the PNG after any warnings, and an unknown app is unsupported", async () => {
  const phone = await openAndroid("", fake(one, { screencap: "WARNING: linker\n\x89PNG\r\n\x1a\nrest" }).run)
  expect(Buffer.from(await phone.frame()).toString("latin1")).toBe("\x89PNG\r\n\x1a\nrest")
  expect(phone.open("某个不存在的应用")).rejects.toThrow(UnsupportedError)
})
