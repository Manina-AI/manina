import { expect, test } from "bun:test"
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
