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
  expect(intents(api, out, ["add", "n", "goal", "--platform", "ios"])).rejects.toThrow('--platform takes any, android, android:SERIAL or iphone, not "ios"')
  for (const platform of ["any", "iphone", "android", "android:R5CT"]) await intents(api, out, ["add", "n", "goal", "--platform", platform])
  expect(put.map((body: any) => body.platform)).toEqual(["any", "iphone", "android", "android:R5CT"])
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

/** A server holding these intents, which keeps what is put (or refuses it) and what is posted, and starts no run. */
function holding(intents: object[], refusePut?: Error) {
  const put: any[] = []
  const posted: string[] = []
  const api = {
    get: async () => ({ kind: "local", intents }),
    put: async (_path: string, body: any) => {
      if (refusePut) throw refusePut
      put.push(body)
      return { intent: { ...body, id: body.id ?? "new" } }
    },
    post: async (path: string) => (posted.push(path), Promise.reject(new Error("stop"))),
  }
  return { api: api as unknown as Connection, put, posted }
}

/** `manina run GOAL ...args`, with what it says on stderr. */
async function runSaving(api: Connection, args: string[]) {
  const said: string[] = []
  const spy = spyOn(console, "error").mockImplementation((text: string) => void said.push(text))
  try {
    const error = await runCommand(api, new Output(true), ["open wifi", ...args]).catch((e) => e)
    return { error, said }
  } finally {
    spy.mockRestore()
  }
}

// `manina run GOAL --save wifi`, twice, saved two intents called wifi, and `manina intents run wifi` then refused
// both ("several intents are called"). The review of #107: replacing the one of that name could undo another
// client's change to it, pick one of two named alike, or send back a schedule the server no longer takes, and then
// the run was not done at all.
test("run --save saves a new intent only, with the phone it names, and the run is done whatever the saving does", async () => {
  const fresh = holding([])
  await runSaving(fresh.api, ["--save", "wifi", "--phone", "iphone"])
  expect(fresh.put).toEqual([{ title: "wifi", goal: "open wifi", steps: null, platform: "iphone" }])
  expect(fresh.posted).toEqual(["/runs"])
  // One of that name, or two named alike, or one with a schedule of an older form: left as they are, and said.
  for (const kept of [
    [{ id: "i1", title: "WiFi", goal: "old", steps: null, platform: "android", schedule: { kind: "daily", time: "08:30" }, enabled: true }],
    [{ id: "i1", title: "wifi", goal: "one", platform: "any" }, { id: "i2", title: "WiFi", goal: "two", platform: "any" }],
    [{ id: "i1", title: "wifi", goal: "old", platform: "any", schedule: { kind: "interval" }, enabled: true }],
  ]) {
    const same = holding(kept)
    const { said } = await runSaving(same.api, ["--save", "wifi"])
    expect(same.put).toEqual([])
    expect(same.posted).toEqual(["/runs"])
    expect(said).toEqual(['manina: not saved as the intent "wifi": an intent of that name is saved already, and was left as it is (`manina intents add "wifi" "GOAL"` replaces it)'])
  }
  // The saving refused: said, and the run is still done.
  const refused = holding([], new ServerError("bad request: goal too long", 400))
  const { said } = await runSaving(refused.api, ["--save", "wifi"])
  expect(said).toEqual(['manina: not saved as the intent "wifi": bad request: goal too long'])
  expect(refused.posted).toEqual(["/runs"])
  // A phone an intent cannot keep is said before anything is saved or run.
  const wrong = holding([])
  expect((await runSaving(wrong.api, ["--save", "wifi", "--phone", "ios"])).error).toBeInstanceOf(UsageError)
  expect([wrong.put, wrong.posted]).toEqual([[], []])
})

// `--daily 08:30 --every 30m` saved the intent every 30 minutes, and the daily time was dropped without a word.
test("intents add takes one schedule", async () => {
  const { api, put } = holding([])
  const error = await intents(api, new Output(true), ["add", "n", "goal", "--daily", "08:30", "--every", "30m"]).catch((e) => e)
  expect(error).toBeInstanceOf(UsageError)
  expect(error.message).toBe("give one schedule: --every, --daily or --weekly")
  // The same one twice is no clearer (the review of #107: 09:00 was saved, 08:30 dropped).
  const twice = await intents(api, new Output(true), ["add", "n", "goal", "--daily", "08:30", "--daily", "09:00"]).catch((e) => e)
  expect([twice instanceof UsageError, twice.message]).toEqual([true, "--daily is given more than once: give it once"])
  expect(put).toEqual([])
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
    await history(api, new Output(true), ["show", "ab9"])
    expect(JSON.parse(log.mock.calls[0]![0]).data.goal).toBe("older")
  } finally {
    log.mockRestore()
  }
})
