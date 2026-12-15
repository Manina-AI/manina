import { expect, test } from "bun:test"
import type { AndroidStatus } from "@manina/contracts"
import { describeAndroid } from "../src/android.ts"
import { adbProblem, androidChecks } from "../src/doctor.ts"
import { ADB_SERVER_FAILED, ADB_TWO_VERSIONS } from "@manina/core"

const streaming: AndroidStatus = { phone: "android:abc", name: "Redmi Note 11", sdk: 33, input: true, screen: "stream", touchscreen: true }
const refused: AndroidStatus = { phone: "android:def", name: "Mi Note", sdk: 23, input: false, help: "turn on USB debugging (Security settings)", screen: "screenshots", note: "no Mac helper", touchscreen: false }

test("`manina android` says how the phone is driven", () => {
  expect(describeAndroid(streaming)).toContain("video stream")
  expect(describeAndroid(streaming)).toContain("touch screen of the phone's own")
  expect(describeAndroid(refused)).toContain("refused: turn on USB debugging")
  expect(describeAndroid(refused)).toContain("screenshots (no Mac helper)")
  expect(describeAndroid(refused)).toContain("adb input")
})

test("doctor fails on refused input, and only notes screenshots", () => {
  expect(androidChecks(streaming).map((c) => c.ok)).toEqual([true, true])
  const [input, stream] = androidChecks(refused)
  expect([input!.ok, input!.next]).toEqual([false, refused.help])
  expect([stream!.ok, stream!.optional, stream!.next]).toEqual([false, true, "no Mac helper"])
})

test("doctor names adb's own trouble with its step, and nothing when the list had none", () => {
  expect(adbProblem([`android: ${ADB_SERVER_FAILED}. adb devices -l: exit 1 adb: failed to check server version`])?.next).toBe(ADB_SERVER_FAILED)
  expect(adbProblem([`android: ${ADB_TWO_VERSIONS}`])?.next).toBe(ADB_TWO_VERSIONS)
  expect(adbProblem(["iphone: not paired"])).toBeUndefined()
})
