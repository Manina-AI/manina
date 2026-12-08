import { afterAll, expect, test } from "bun:test"
import {
  ApiError, BASE, codeOf, coded, codingAgent, describeFailure, EVENTS, funnelSteps, InputError, InvalidAnswerError, invalid, postJson, ProviderError,
  providerWord, recoded, sayWith, setStatsSink, span, stat, statsOffByEnv, UnsupportedError,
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

test("an undeclared event or property fails the test that sends it, and reaches no sink", () => {
  const sent: string[] = []
  setStatsSink((event) => sent.push(event))
  try {
    expect(() => stat("goal" as never, {})).toThrow("usage stats: undeclared event")
    expect(() => stat("phone_used", { via: "run", goal: "buy milk" } as never)).toThrow("undeclared property")
    expect(() => stat("phone_used", { via: "somewhere" as never })).toThrow("not declared")
    stat("phone_used", { via: "run", agent: "codex" })
    expect(sent).toEqual(["phone_used"])
  } finally {
    setStatsSink(undefined)
  }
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
