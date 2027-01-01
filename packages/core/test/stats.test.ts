import { afterAll, expect, test } from "bun:test"
import {
  ApiError, BASE, codeOf, coded, describeFailure, deviceKind, deviceKindOf, InputError, InvalidAnswerError, invalid, postJson, ProviderError,
  phoneKind, recoded, UnsupportedError,
} from "../src/index.ts"

test("only declared events, properties and words pass", () => {
  expect(invalid("cli_command", { command: "run", subcommand: "", ok: true, agent: "none" })).toBeUndefined()
  expect(invalid("cli_command", { command: "run", version: BASE.version.words[0], os: "darwin" })).toBeUndefined()
  expect(invalid("goal_typed", {})).toContain("undeclared event")
  expect(invalid("cli_command", { goal: "buy milk" })).toContain("undeclared property")
  // A word that is not on the property's list, whatever it is.
  expect(invalid("cli_command", { command: "buy milk" })).toContain("not declared")
  expect(invalid("run_ended", { failure_code: "couldn't read the screen: no picture" })).toContain("not declared")
  expect(invalid("phone_used", { via: "run", agent: "Claude Code 2.1" })).toContain("not declared")
  // A number where a word goes, a word where a number goes, and numbers that are not numbers.
  expect(invalid("cli_command", { command: 3 })).toContain("not declared")
  expect(invalid("run_ended", { steps: "3" })).toContain("not declared")
  expect(invalid("run_ended", { steps: Number.NaN })).toContain("not declared")
  expect(invalid("run_ended", { steps: Infinity })).toContain("not declared")
  // What an object has without saying so is not declared either.
  expect(invalid("run_ended", { constructor: "x" })).toContain("undeclared property")
  expect(invalid("run_ended", JSON.parse('{"__proto__": "x"}'))).toContain("undeclared property")
  expect(invalid("toString", {})).toContain("undeclared event")
})

test("a failure is what was said where it was thrown, else what our classes tell, else the place's own", () => {
  const inner = coded(new InputError("Bluetooth acknowledgement timed out"), "bluetooth_ack_timeout", "iphone.radio")
  // Said again higher up, the first word stays.
  coded(inner, "phone_error", "run.phone")
  expect(codeOf(inner)).toEqual({ code: "bluetooth_ack_timeout", stage: "iphone.radio" })
  const outer = recoded(inner, new InputError("typed 3 of 9: Bluetooth acknowledgement timed out"))
  expect(describeFailure(outer, { code: "phone_error", stage: "run.phone" })).toEqual({ code: "bluetooth_ack_timeout", stage: "iphone.radio", errorClass: "InputError" })
  // Through a cause: the screen could not be read because the mirroring was gone.
  const lost = new Error("couldn't read the screen: no picture", { cause: coded(new Error("no picture"), "mirroring_lost", "iphone.frame") })
  expect(describeFailure(lost, { code: "screenshot_failed", stage: "run.screen" })).toMatchObject({ code: "mirroring_lost", stage: "iphone.frame" })
  expect(describeFailure(new ApiError("topup", 402), { code: "model_error", stage: "run.model" })).toEqual({ code: "out_of_credit", stage: "manina.api", status: 402, errorClass: "ApiError" })
  expect(describeFailure(new ApiError("unavailable", 0, true), { code: "model_error", stage: "run.model" })).toMatchObject({ code: "timeout" })
  expect(describeFailure(new InvalidAnswerError(), { code: "model_error", stage: "run.model" })).toMatchObject({ code: "model_output_unreadable", errorClass: "InvalidAnswerError" })
  expect(describeFailure(new UnsupportedError(), { code: "phone_error", stage: "run.phone" })).toMatchObject({ code: "unsupported", errorClass: "UnsupportedError" })
  expect(describeFailure(new DOMException("late", "TimeoutError"), { code: "model_error", stage: "run.model" })).toMatchObject({ code: "timeout", errorClass: "DOMException" })
  // Anything else: the place's own code, and the class only as one of a fixed list.
  class Strange extends Error {}
  expect(describeFailure(new Strange("Alice's secret"), { code: "phone_error", stage: "run.phone" })).toEqual({ code: "phone_error", stage: "run.phone", errorClass: "other" })
  expect(describeFailure("a string", { code: "other", stage: "cli" })).toEqual({ code: "other", stage: "cli", errorClass: "other" })
})

const provider = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (req) => (new URL(req.url).pathname === "/refuse" ? new Response("SECRET-REFUSAL: content policy", { status: 400 }) : new Response("down", { status: 503 })),
})
afterAll(() => provider.stop(true))

test("a model's HTTP refusal is a code and its status, never its body", async () => {
  const refused = await postJson(`http://127.0.0.1:${provider.port}/refuse`, "", {}).catch((error) => error)
  expect(refused).toBeInstanceOf(ProviderError)
  expect(describeFailure(refused, { code: "model_error", stage: "run.model" })).toEqual({ code: "model_refused", stage: "provider.http", status: 400, retries: 0, errorClass: "ProviderError" })
}, 20_000)

test("a real phone is told from an iOS Simulator and an Android emulator", () => {
  expect(deviceKindOf({ source: "iphone", id: "iphone-a", name: "Manina" })).toBe("iphone")
  expect(deviceKindOf({ source: "simulator", id: "simulator-UDID", name: "iPhone 16" })).toBe("ios_simulator")
  expect(deviceKind({ platform: "iphone", model: "iPhone Simulator" })).toBe("ios_simulator")
  expect(deviceKindOf({ source: "adb", id: "android-R58M12345", name: "Android SM G991B" })).toBe("android")
  expect(deviceKindOf({ source: "adb", id: "android-emulator-5554", name: "Android Pixel 8" })).toBe("android_emulator")
  expect(deviceKindOf({ source: "adb", id: "android-192.168.1.5:5555", name: "Android sdk gphone64 arm64" })).toBe("android_emulator")
  expect(deviceKind({ platform: "adb", serial: "R58M12345", qemu: "1\n" })).toBe("android_emulator")
  expect(deviceKind({ platform: "adb", serial: "R58M12345", hardware: "ranchu" })).toBe("android_emulator")
  expect(deviceKind({ platform: "adb", serial: "R58M12345", hardware: "goldfish" })).toBe("android_emulator")
  expect(deviceKind({ platform: "adb", serial: "R58M12345", qemu: "0", model: "Pixel 7" })).toBe("android")
  expect(deviceKind({ platform: "other" })).toBe("unknown")
  // A --phone value as the server answers it.
  expect(phoneKind("iphone:Manina")).toBe("iphone")
  expect(phoneKind("simulator:UDID")).toBe("ios_simulator")
  expect(phoneKind("android:emulator-5556")).toBe("android_emulator")
  expect(phoneKind("android:R58M12345")).toBe("android")
  expect(phoneKind(undefined)).toBe("unknown")
  expect(phoneKind("SOMETHING-ELSE")).toBe("unknown")
  expect(invalid("phone_used", { via: "phone", agent: "none", acted: true, device_kind: "android_emulator" })).toBeUndefined()
  expect(invalid("run_ended", { device_kind: "ios_simulator" })).toBeUndefined()
  expect(invalid("phone_used", { device_kind: "emulator-5554" })).toContain("not declared")
})
