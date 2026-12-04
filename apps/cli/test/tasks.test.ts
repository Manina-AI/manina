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
  for (const value of ["", " ", "0x10", "1e2", "-1", "2.5", "ten"]) {
    const { api, sent } = server()
    const error = await runCommand(api, new Output(true), ["open settings", `--max-steps=${value}`]).catch((e) => e)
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
    expect(error.message).toBe(`the goal is ${args.slice(2).join(" ").length} characters: Manina takes at most 1000`)
    expect(sent).toEqual([])
  }
  const { api, sent } = server()
  expect(await runCommand(api, new Output(true), ["g".repeat(1001)]).catch((e) => e)).toBeInstanceOf(UsageError)
  expect(sent).toEqual([])
  // 1000, and spaces around it, are taken.
  const fits = server()
  await intents(fits.api, new Output(true), ["add", "N", ` ${"g".repeat(1000)} `]).catch((e) => e)
  expect(fits.sent).toHaveLength(1)
})
