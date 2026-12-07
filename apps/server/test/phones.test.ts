import { expect, mock, test } from "bun:test"
import { IPhone, setStatsSink, type IPhoneStatus } from "@manina/core"
import { IPhoneWatch, missing, Phones, phoneSpec } from "../src/phones.ts"

test("a phone is a kind and an id, and a serial reached over Wi-Fi keeps its port", () => {
  expect(phoneSpec("")).toEqual(["", ""])
  expect(phoneSpec("iphone")).toEqual(["iphone", ""])
  expect(phoneSpec("android:R58M1234")).toEqual(["android", "R58M1234"])
  expect(phoneSpec("android:192.168.1.5:5555")).toEqual(["android", "192.168.1.5:5555"])
  expect(phoneSpec("simulator:00000000-0000-4000-8000-000000000001")).toEqual(["simulator", "00000000-0000-4000-8000-000000000001"])
})

test("looking at the iPhone's screen never starts one: with none held there is no picture", async () => {
  const phones = new Phones(() => {
    throw new Error("no brain is needed to look")
  })
  expect(await phones.screen()).toBeUndefined()
  // nothing was made to hold an iPhone (its Bluetooth and its receiver start with it)
  expect((phones as unknown as { held?: unknown }).held).toBeUndefined()
})

test("a preview only returns a picture from the same mirroring session", async () => {
  const phones = new Phones(() => { throw new Error("no brain is needed to look") })
  const jpeg = Uint8Array.of(1, 2, 3)
  const frame = mock((): Promise<Uint8Array | undefined> => Promise.resolve(undefined))
  // Use the real preview method with a scripted decoder. Constructing an IPhone would start native helpers.
  const receiver = { mirroring: false, session: 0, video: { frame } }
  Object.assign(phones, { held: Object.setPrototypeOf(receiver, IPhone.prototype) })
  expect(await phones.screen()).toBeUndefined()
  expect(frame).not.toHaveBeenCalled()

  receiver.mirroring = true
  expect(await phones.screen()).toBeUndefined() // before the first decoded frame
  frame.mockResolvedValue(jpeg)
  expect(await phones.screen()).toEqual(jpeg)

  const last = Promise.withResolvers<Uint8Array>()
  frame.mockReturnValueOnce(last.promise)
  const pending = phones.screen()
  receiver.mirroring = false
  expect(await phones.screen()).toBeUndefined()
  expect(frame).toHaveBeenCalledTimes(3)
  receiver.mirroring = true
  receiver.session++
  last.resolve(jpeg)
  expect(await pending).toBeUndefined()
  expect(await phones.screen()).toEqual(jpeg)
})

test("manual selection refuses ambiguity, missing phones and an invalid explicit iPhone", async () => {
  const phones = new Phones(() => { throw new Error("manual selection needs no brain") })
  phones.list = async () => ({ devices: [
    { platform: "iphone", id: "iphone", state: "device" },
    { platform: "android", id: "192.168.1.5:5555", state: "device" },
  ], problems: [] })
  await expect(phones.one()).rejects.toThrow("iphone, android:192.168.1.5:5555")
  await expect(phones.one("iphone:wrong")).rejects.toThrow("unknown phone")
  await expect(phones.one("")).rejects.toThrow("unknown phone")
  phones.list = async () => ({ devices: [], problems: [] })
  await expect(phones.one()).rejects.toThrow("no phone available")
})

test("the iPhone's links and pairing are followed as kinds and spans, and stop counting when the server stops", () => {
  const sent: [string, object][] = []
  setStatsSink((event, props) => sent.push([event, props]))
  try {
    let now = 0
    const status: IPhoneStatus = { bluetooth: "powered on", advertising: true, paired: true, keyboard: false, stage: "connecting", mirroring: false, model: "iPhone16,2", phoneIp: "192.168.1.9", pairingSeconds: 0 }
    const watch = new IPhoneWatch(() => status, () => now)
    watch.check()
    expect(sent).toEqual([])
    // Mirroring chosen again after the server started, with no pairing open.
    status.keyboard = true
    status.mirroring = true
    watch.check()
    expect(sent.splice(0)).toEqual([
      ["iphone_connected", { link: "mirroring", first_since_start: true, while_pairing: false }],
      ["iphone_connected", { link: "bluetooth", first_since_start: true, while_pairing: false }],
    ])
    now = 7 * 60_000
    status.mirroring = false
    watch.check()
    status.mirroring = true
    watch.check()
    expect(sent.splice(0)).toEqual([
      ["iphone_disconnected", { link: "mirroring", lasted: "5_15m", ended: "lost" }],
      ["iphone_connected", { link: "mirroring", first_since_start: false, while_pairing: false }],
    ])
    // A pairing that runs out with the phone not mirroring: what was missing.
    status.mirroring = false
    status.pairingSeconds = 180
    watch.paired()
    watch.check()
    now += 3 * 60_000
    status.pairingSeconds = 0
    watch.check()
    expect(sent.splice(0)).toEqual([
      ["pairing_started", {}],
      ["iphone_disconnected", { link: "mirroring", lasted: "under_1m", ended: "lost" }],
      ["pairing_ended", { result: "timed_out", missing: "not_mirroring", took: "1_5m" }],
    ])
    // One that gets all the way.
    status.pairingSeconds = 180
    watch.paired()
    status.mirroring = true
    watch.check()
    expect(sent.splice(0)).toEqual([
      ["pairing_started", {}],
      ["iphone_connected", { link: "mirroring", first_since_start: false, while_pairing: true }],
      ["pairing_ended", { result: "succeeded", missing: "none", took: "under_1m" }],
    ])
    // The server stops with both links up: each has lasted until now, and ended with the server. Once.
    now += 20 * 60_000
    watch.stop()
    watch.stop()
    expect(sent.splice(0)).toEqual([
      ["iphone_disconnected", { link: "mirroring", lasted: "15_60m", ended: "server_stopped" }],
      ["iphone_disconnected", { link: "bluetooth", lasted: "15_60m", ended: "server_stopped" }],
    ])
    status.mirroring = false
    watch.check()
    expect(sent).toEqual([])
  } finally {
    setStatsSink(undefined)
  }
})

test("what a pairing lacked is a kind, never the status's own words", () => {
  const base: IPhoneStatus = { bluetooth: "powered on", advertising: true, paired: true, keyboard: true, stage: "", mirroring: true, model: "", phoneIp: null, pairingSeconds: 0 }
  expect(missing(base)).toBe("none")
  expect(missing({ ...base, bluetooth: "permission denied" })).toBe("bluetooth_permission")
  expect(missing({ ...base, bluetooth: "the Bluetooth helper stopped" })).toBe("bluetooth_off")
  expect(missing({ ...base, paired: false })).toBe("not_paired")
  expect(missing({ ...base, keyboard: false, stage: "turned away Bluetooth device 1a2b3c4d: its pointer did not move the mirrored picture" })).toBe("other_device")
  expect(missing({ ...base, keyboard: false })).toBe("bluetooth_not_connected")
  expect(missing({ ...base, mirroring: false })).toBe("not_mirroring")
})

test("pairing opened again while it is open is one pairing: one start, one end, timed from the first", () => {
  const sent: [string, object][] = []
  setStatsSink((event, props) => sent.push([event, props]))
  try {
    let now = 0
    const status: IPhoneStatus = { bluetooth: "powered on", advertising: true, paired: false, keyboard: false, stage: "", mirroring: false, model: "", phoneIp: null, pairingSeconds: 180 }
    const watch = new IPhoneWatch(() => status, () => now)
    watch.paired()
    now = 3 * 60_000
    watch.paired()
    now = 6 * 60_000
    status.pairingSeconds = 0
    watch.check()
    expect(sent).toEqual([
      ["pairing_started", {}],
      ["pairing_ended", { result: "timed_out", missing: "not_paired", took: "5_15m" }],
    ])
  } finally {
    setStatsSink(undefined)
  }
})
