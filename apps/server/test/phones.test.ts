import { expect, mock, test } from "bun:test"
import { IPhone } from "@manina/core"
import { Phones, phoneSpec } from "../src/phones.ts"

test("a phone is a kind and an id, and a serial reached over Wi-Fi keeps its port", () => {
  expect(phoneSpec("")).toEqual(["", ""])
  expect(phoneSpec("iphone")).toEqual(["iphone", ""])
  expect(phoneSpec("android:R58M1234")).toEqual(["android", "R58M1234"])
  expect(phoneSpec("android:192.168.1.5:5555")).toEqual(["android", "192.168.1.5:5555"])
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
