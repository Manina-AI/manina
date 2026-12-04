import { expect, test } from "bun:test"
import { UsageError } from "../src/args.ts"
import { Output } from "../src/output.ts"
import { intents, runCommand } from "../src/tasks.ts"

/** A server that keeps what it was sent and goes no further. */
function server() {
  const sent: { path: string; body: any }[] = []
  const api = {
    get: async () => ({ kind: "local", intents: [] }),
    post: async (path: string, body: any) => (sent.push({ path, body }), Promise.reject(new Error("stop"))),
    put: async (path: string, body: any) => (sent.push({ path, body }), Promise.reject(new Error("stop"))),
  } as never
  return { api, sent }
}

// The bug hunt of 2026-12-04: `--max-steps=` (an empty $N in a script) was read as 0, which is no limit at all.
test("--max-steps takes digits only", async () => {
  // The review of #90: 310 digits are Infinity to Number, and with --save the intent was saved before maxSteps went
  // to the server as null.
  for (const value of ["", " ", "0x10", "1e2", "-1", "2.5", "ten", "1".repeat(310), "9007199254740993"]) {
    const { api, sent } = server()
    const error = await runCommand(api, new Output(true), ["open settings", `--max-steps=${value}`, "--save", "S"]).catch((e) => e)
    expect([value, error instanceof UsageError, sent]).toEqual([value, true, []])
  }
  for (const value of ["0", "12"]) {
    const { api, sent } = server()
    await runCommand(api, new Output(true), ["open settings", "--max-steps", value]).catch((e) => e)
    expect(sent[0]!.body.maxSteps).toBe(Number(value))
  }
})

// The bug hunt of 2026-12-04: the account refused a goal over 1000 characters with a bare 400.
test("a goal longer than a run takes is refused before it is sent, saying why", async () => {
  for (const args of [["add", "N", "g".repeat(1001)], ["add", "N", "g".repeat(600), "g".repeat(600)]]) {
    const { api, sent } = server()
    const error = await intents(api, new Output(true), args).catch((e) => e)
    expect(error).toBeInstanceOf(UsageError)
    expect(error.message).toBe(`the goal is ${args.slice(2).join(" ").length} characters, more than the 1000 Manina takes`)
    expect(sent).toEqual([])
  }
  const { api, sent } = server()
  expect(await runCommand(api, new Output(true), ["g".repeat(1001)]).catch((e) => e)).toBeInstanceOf(UsageError)
  expect(sent).toEqual([])
  // 1000, and spaces around it, are taken.
  const fits = server()
  await intents(fits.api, new Output(true), ["add", "N", ` ${"g".repeat(1000)} `]).catch((e) => e)
  expect(fits.sent).toHaveLength(1)
  // Counted as the account counts it: 500 emoji are 1000, one character more is too many.
  const emoji = server()
  expect(await intents(emoji.api, new Output(true), ["add", "N", "x" + "😀".repeat(500)]).catch((e) => e)).toBeInstanceOf(UsageError)
  expect(emoji.sent).toEqual([])
  await intents(emoji.api, new Output(true), ["add", "N", "😀".repeat(500)]).catch((e) => e)
  expect(emoji.sent).toHaveLength(1)
})

// The review of #90: `intents add` asked the server for the intents first, so with no server the goal's length was
// never said.
test("a goal too long is said before the intents are asked for", async () => {
  const asked: string[] = []
  const api = { get: async (path: string) => (asked.push(path), Promise.reject(new Error("no server"))) } as never
  const error = await intents(api, new Output(true), ["add", "N", "g".repeat(1001)]).catch((e) => e)
  expect(error).toBeInstanceOf(UsageError)
  expect(asked).toEqual([])
})
