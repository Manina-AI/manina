import { expect, spyOn, test } from "bun:test"
import { ServerError, type Connection } from "@manina/client"
import { UsageError } from "../src/args.ts"
import { Output } from "../src/output.ts"
import { find, history, intents, runCommand, stopCommand } from "../src/tasks.ts"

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

test("run and find --tap with no --phone send the default announced to the caller", async () => {
  const { api, sent } = stops()
  const devices = [{ platform: "iphone", id: "iphone" }, { platform: "android", id: "R5", state: "device" }]
  Object.assign(api, { get: async () => ({ devices, defaultPhone: "android:R5" }) })
  const out = new Output(true)
  const notices: string[] = []
  out.need = (line) => notices.push(line)
  await runCommand(api, out, ["Open Settings"]).catch(() => {})
  await find(api, out, ["Wallpaper", "--tap"]).catch(() => {})
  expect(sent.map((r) => r.body.phone)).toEqual(["android:R5", "android:R5"])
  expect(notices).toHaveLength(2)
})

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

// `run --save weather` twice made two intents called weather, and `intents run weather` then refused both.
test("run --save replaces the intent of that name, keeping its schedule, with --phone as its platform", async () => {
  const daily = { kind: "daily", time: "08:30" }
  const put: any[] = []
  const api = {
    get: async () => ({ kind: "local", intents: [{ id: "w1", title: "Weather", goal: "old", platform: "any", schedule: daily, enabled: false }] }),
    put: async (_path: string, body: any) => (put.push(body), { intent: body }),
    post: async () => Promise.reject(new Error("stop")),
  } as never
  await runCommand(api, new Output(true), ["read the weather", "--save", "weather", "--phone", "iphone"]).catch((e) => e)
  expect(put).toEqual([{ id: "w1", title: "weather", goal: "read the weather", steps: null, platform: "iphone", schedule: daily, enabled: false }])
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
