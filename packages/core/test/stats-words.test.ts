import { expect, test } from "bun:test"
import { invalid, languageOf, typedOf } from "../src/stats.ts"

test("a goal and what was typed go as one word, and the new events are declared", () => {
  expect(languageOf("打开设置，进入蓝牙")).toBe("zh")
  expect(languageOf("Open Settings and go to Bluetooth")).toBe("en")
  expect(languageOf("12:30")).toBe("other")
  expect(typedOf([])).toBe("none")
  expect(typedOf(["wangjiayue", "hello world"])).toBe("ascii")
  expect(typedOf(["王玥", "，你好"])).toBe("cjk")
  expect(typedOf(["王玥 abc"])).toBe("mixed")
  expect(invalid("installed", { kind: "update", script: "ps1" })).toBeUndefined()
  expect(invalid("signed_in", {})).toBeUndefined()
  expect(invalid("doctor_ended", { ready: false, server: "ok", pointer: "fail", version: "warn" })).toBeUndefined()
  expect(invalid("run_ended", { goal_language: "zh", typed: "cjk", types_failed: 1, internal: true })).toBeUndefined()
})
