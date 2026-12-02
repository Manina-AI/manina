import { expect, test } from "bun:test"
import { phoneSpec } from "../src/phones.ts"

test("a phone is a kind and an id, and a serial reached over Wi-Fi keeps its port", () => {
  expect(phoneSpec("")).toEqual(["", ""])
  expect(phoneSpec("iphone")).toEqual(["iphone", ""])
  expect(phoneSpec("android:R58M1234")).toEqual(["android", "R58M1234"])
  expect(phoneSpec("android:192.168.1.5:5555")).toEqual(["android", "192.168.1.5:5555"])
})
