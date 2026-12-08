import { expect, spyOn, test } from "bun:test"
import { ServerError, type Connection } from "@manina/client"
import { UsageError } from "../src/args.ts"
import { main } from "../src/main.ts"
import { Output } from "../src/output.ts"
import { history, intents, runCommand, stopCommand } from "../src/tasks.ts"

/** A server that keeps what it was sent and goes no further. */
function stops() {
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
    const { api, sent } = stops()
    const error = await runCommand(api, new Output(true), ["open settings", `--max-steps=${value}`, "--save", "S"]).catch((e) => e)
    expect([value, error instanceof UsageError, sent]).toEqual([value, true, []])
  }
  for (const value of ["0", "12"]) {
    const { api, sent } = stops()
    await runCommand(api, new Output(true), ["open settings", "--max-steps", value]).catch((e) => e)
    expect(sent[0]!.body.maxSteps).toBe(Number(value))
  }
})

// The bug hunt of 2026-12-04: the account refused a goal over 1000 characters with a bare 400.
test("a goal longer than a run takes is refused before it is sent, saying why", async () => {
  for (const args of [["add", "N", "g".repeat(1001)], ["add", "N", "g".repeat(600), "g".repeat(600)]]) {
    const { api, sent } = stops()
    const error = await intents(api, new Output(true), args).catch((e) => e)
    expect(error).toBeInstanceOf(UsageError)
    expect(error.message).toBe(`the goal is ${args.slice(2).join(" ").length} characters, more than the 1000 Manina takes`)
    expect(sent).toEqual([])
  }
  const { api, sent } = stops()
  expect(await runCommand(api, new Output(true), ["g".repeat(1001)]).catch((e) => e)).toBeInstanceOf(UsageError)
  expect(sent).toEqual([])
  // 1000, and spaces around it, are taken.
  const fits = stops()
  await intents(fits.api, new Output(true), ["add", "N", ` ${"g".repeat(1000)} `]).catch((e) => e)
  expect(fits.sent).toHaveLength(1)
  // Counted as the account counts it: 500 emoji are 1000, one character more is too many.
  const emoji = stops()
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

/** A server with no intents and no runs, which keeps what is put. */
function server() {
  const put: unknown[] = []
  const api = {
    get: async (path: string) => (path === "/intents" ? { kind: "local", intents: [] } : { runs: [] }),
    put: async (_path: string, body: any) => (put.push(body), { intent: { ...body, id: "i1" } }),
  }
  return { api: api as unknown as Connection, put }
}

// "--platform ios" was saved, and a scheduled intent then failed at each run with `unknown phone "ios"`.
test("intents add takes only a phone the runs can use", async () => {
  const { api, put } = server()
  const out = new Output(true)
  expect(intents(api, out, ["add", "n", "goal", "--platform", "ios"])).rejects.toThrow('--platform takes any, android, android:SERIAL, iphone, iphone:NAME or iphone:any, not "ios"')
  // iphone:all is no phone a run can be given (yet): each scheduled run would be refused.
  expect(intents(api, out, ["add", "n", "goal", "--platform", "iphone:ALL"])).rejects.toThrow('not "iphone:ALL"')
  for (const platform of ["any", "iphone", "android", "android:R5CT", "iphone:any"]) await intents(api, out, ["add", "n", "goal", "--platform", platform])
  expect(put.map((body: any) => body.platform)).toEqual(["any", "iphone", "android", "android:R5CT", "iphone:any"])
})

test("with no runs, history show says so", async () => {
  expect(history(server().api, new Output(true), ["show", "latest"])).rejects.toThrow("no runs yet")
})

test("stop stops the run --run names, or the only one going on, and says when it has ended", async () => {
  const going = (ids: string[], ended?: "gone" | "done" | "stopping" | "old server") => {
    const stopped: string[] = []
    const api = {
      get: async () => ({ runs: ids.map((id) => ({ id, goal: "goal " + id, phone: "iphone", steps: 1 })) }),
      post: async (path: string) => {
        if (ended === "gone") throw new ServerError("no such run", 404)
        if (ended === "done" || ended === "stopping") return { stopped: false, status: ended }
        if (ended === "old server") return { ok: true }
        stopped.push(path)
        return { stopped: true }
      },
    }
    return { api: api as unknown as Connection, stopped }
  }
  const named = going(["aaaa1111", "bbbb2222"])
  await stopCommand(named.api, new Output(true), ["--run", "bbbb"])
  expect(named.stopped).toEqual(["/runs/bbbb2222/stop"])
  const only = going(["aaaa1111"])
  await stopCommand(only.api, new Output(true), [])
  expect(only.stopped).toEqual(["/runs/aaaa1111/stop"])
  await expect(stopCommand(going([]).api, new Output(true), [])).rejects.toThrow("no run is going on")
  await expect(stopCommand(going(["aaaa1111"], "gone").api, new Output(true), [])).rejects.toThrow("aaaa1111 is no longer going on")
  // It finished on its own between the list and the stop: not "Stopped".
  await expect(stopCommand(going(["aaaa1111"], "done").api, new Output(true), [])).rejects.toThrow("aaaa1111 had already ended (done): nothing was stopped")
  // An earlier stop is still ending it: this one stopped nothing.
  await expect(stopCommand(going(["aaaa1111"], "stopping").api, new Output(true), [])).rejects.toThrow("aaaa1111 is already stopping: nothing more to do")
  // A server from before { stopped } answers { ok: true } and did stop it.
  await stopCommand(going(["aaaa1111"], "old server").api, new Output(true), [])
})

// A typo reached for the server first: it started one in the background, and with none that could start, the
// person was told the server's trouble in place of "unknown command".
test("an unknown command is said without starting the server", async () => {
  let connected = 0
  const code = await main(["stauts"], async () => (connected++, {} as Connection))
  expect([code, connected]).toEqual([1, 0])
})

// The new-user test of 2026-12-08: a wrong value got the usage line alone, a typo no guess, and --help exit 1.
test("a wrong value or command says what is wrong, and COMMAND --help prints its usage", async () => {
  const { api } = stops()
  expect((await runCommand(api, new Output(true), ["hi", "--mode", "fast"]).catch((e) => e)).message).toStartWith('--mode takes ask, auto or always, not "fast"')
  expect((await runCommand(api, new Output(true), ["hi", "--max-steps", "abc"]).catch((e) => e)).message).toStartWith('--max-steps takes a whole number (0: no limit), not "abc"')
  const said: string[] = []
  const error = spyOn(console, "error").mockImplementation((text: string) => void said.push(text))
  const write = spyOn(process.stdout, "write").mockImplementation((text: any) => (said.push(String(text)), true))
  try {
    expect(await main(["rnu"], async () => ({}) as Connection)).toBe(1)
    expect(await main(["iphone", "statsu"], async () => ({}) as Connection)).toBe(1)
    expect(await main(["run", "--help"], async () => ({}) as Connection)).toBe(0)
  } finally {
    error.mockRestore()
    write.mockRestore()
  }
  expect(said[0]).toContain('unknown command "rnu": did you mean run?')
  expect(said[1]).toContain('unknown iphone command "statsu": did you mean iphone status?')
  expect(said[2]).toStartWith('manina run:\n  run "GOAL" [flags]')
  expect(said[2]).toContain("--max-steps N")
})

// `--daily 08:30 --every 30m` saved the intent every 30 minutes, and the daily time was dropped without a word.
test("intents add takes one kind of schedule", async () => {
  const { api, put } = server()
  const error = await intents(api, new Output(true), ["add", "n", "goal", "--daily", "08:30", "--every", "30m"]).catch((e) => e)
  expect([error instanceof UsageError, error.message]).toEqual([true, "give one schedule: --every, --daily or --weekly"])
  expect(put).toEqual([])
  // The same one given again is the last one, as for every flag.
  await intents(api, new Output(true), ["add", "n", "goal", "--daily", "08:30", "--daily", "09:00"])
  expect(put).toMatchObject([{ schedule: { kind: "daily", time: "09:00" } }])
})

// `history list` showed no ids, so `history show ID` could not be used from it; and a short start of an id that
// several runs share showed one of them as if it were the one.
test("history list shows each run's id, and show refuses an id that several runs start with", async () => {
  const run = (id: string, goal: string) => ({ id, at: "2026-12-04T10:00:00.000Z", goal, phone: "p", planner: "own", plan: "", status: "done", seconds: 3, steps: [] })
  const api = { get: async () => ({ runs: [run("ab12cd34ef", "newer"), run("ab99ffff00", "older")] }) } as unknown as Connection
  const log = spyOn(console, "log").mockImplementation(() => {})
  try {
    await history(api, new Output(false), [])
    expect(log.mock.calls[0]![0]).toMatch(/^ab12cd34 .* newer\nab99ffff .* older$/)
    await expect(history(api, new Output(false), ["show", "ab"])).rejects.toThrow('several runs have an id that starts with "ab": give more of it')
    log.mockClear()
    // Without --json, show tells the run in words: never the record as it is kept.
    await history(api, new Output(false), ["show", "ab9"])
    expect(log.mock.calls[0]![0]).toStartWith("ab99ffff · ")
    expect(log.mock.calls[0]![0]).toContain("goal: older\nended: done · 0 steps · 3s")
    log.mockClear()
    await history(api, new Output(true), ["show", "ab9"])
    expect(JSON.parse(log.mock.calls[0]![0]).data.goal).toBe("older")
    log.mockClear()
    await history(api, new Output(true), ["show", "latest"])
    expect(JSON.parse(log.mock.calls[0]![0]).data.goal).toBe("newer")
  } finally {
    log.mockRestore()
  }
})

// The error-recovery review of 2026-12-08: `--phone=` ran on the default phone, and `--steps=` let the planner plan.
test("an option given an empty value is refused, naming it, and nothing is sent", async () => {
  for (const option of ["--phone=", "--steps=", "--mode="]) {
    const { api, sent } = stops()
    const error = await runCommand(api, new Output(true), ["open settings", option]).catch((e) => e)
    expect([error instanceof UsageError, error.message.split("\n")[0], sent]).toEqual([true, `${option.slice(0, -1)} was given an empty value`, []])
  }
})
