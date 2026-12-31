import { expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { flowSchema } from "@manina/contracts"
import { findFlow, runFlow, type FlowIntent, type FlowPhone } from "../src/flow.ts"
import { liveCommand, liveEnding, liveLines, older } from "../src/live.ts"
import { Output } from "../src/output.ts"

const recipe = { version: 1, targets: { thumb: "the slider's thumb", mark: "the 50% mark" }, pointers: [{ id: 1, drag: { anchor: "thumb", to: "mark" } }], until: "the slider is at 50%" }

test("a tick reads as the session's line and one line for each pointer", () => {
  const lines = liveLines({
    type: "tick", ms: 12_400, calls: 61, perSecond: 5.1, modelMs: 142,
    aims: [{ id: 1, verb: "drag", thing: "enemy", at: [0.21, 0.8], angle: 38 }, { id: 2, verb: "hold", thing: "fire", at: [0.87, 0.81] }],
  })
  expect(lines).toEqual([
    "LIVE 00:12  5.1 looks/s  model 142 ms  61 calls",
    "     pointer 1  drag  38° toward enemy (0.21, 0.80)",
    "     pointer 2  hold  fire (0.87, 0.81)",
  ])
  expect(liveLines({ type: "tick", ms: 61_000, calls: 300, perSecond: 4.9, modelMs: 150, aims: [] })).toEqual([
    "LIVE 01:01  4.9 looks/s  model 150 ms  300 calls",
    "     pointer 1  up",
    "     pointer 2  up",
  ])
})

test("an end says why: the picture turned, or what the planner said of the screen", () => {
  expect(liveEnding({ type: "end", why: "lost", ms: 9000, calls: 40 })).toBe("Live ended: the screen is no longer the one this began on. 9.0 s, 40 model calls.")
  expect(liveEnding({ type: "end", why: "lost", error: "the planner has no answer to the recipe's question on this screen", ms: 13_000, calls: 60, planner: 3 }))
    .toBe("Live ended: the screen is no longer the one this began on: the planner has no answer to the recipe's question on this screen. 13.0 s, 60 model calls, 3 planner calls.")
})

test("a server from before live steps is named as that, any other failure stays as it is", () => {
  expect(() => older(new Error("no such thing: /live"))).toThrow("the server is older than this command: run `manina serve --restart`")
  expect(() => older(new Error("the iPhone is not mirroring"))).toThrow("the iPhone is not mirroring")
})

test("check reads a recipe's form and says what is wrong with one that is not", async () => {
  const dir = mkdtempSync(join(tmpdir(), "manina-live-"))
  const good = join(dir, "good.json")
  const bad = join(dir, "bad.json")
  writeFileSync(good, JSON.stringify(recipe))
  writeFileSync(bad, JSON.stringify({ ...recipe, pointers: [{ id: 2, hold: "stick" }] }))
  const api = {} as never
  expect(await liveCommand(api, new Output(true), ["check", good])).toBe(0)
  await expect(liveCommand(api, new Output(true), ["check", bad])).rejects.toThrow(/not a live recipe.*"stick" is not under targets, at or ask/)
  await expect(liveCommand(api, new Output(true), ["run"])).rejects.toThrow(/manina live run NAME\|FILE/)
  await expect(liveCommand(api, new Output(true), ["run", good, "--side", "up"])).rejects.toThrow(/manina live run NAME\|FILE/)
  await expect(liveCommand(api, new Output(true), ["run", "no-such-intent"])).rejects.toThrow(/no intent of that name with a live step/)
})

test("a live step of a flow is done when its until shows, and not done when its seconds end first", async () => {
  const flow = flowSchema.parse({ version: 1, phases: { play: [{ do: "live", recipe, seconds: 30 }, { do: "see", what: "the Done button" }] } })
  const intent: FlowIntent = { id: "x", title: "Slider", flow, updatedAt: "" }
  const calls: unknown[] = []
  const phone = (why: "until" | "seconds"): FlowPhone => ({
    find: async () => ({ on_screen: true, present_prob: 1, x: 1, y: 1, tapped: true }) as never,
    type: async () => ({}) as never,
    paste: async () => ({}) as never,
    check: async () => ({ yes: true, why: "" }),
    run: async () => ({ status: "done" }),
    sleep: async () => {},
    live: async (r, seconds) => (calls.push([r.until, seconds]), { why, calls: 40, ms: 9000 }),
  })
  const done = await runFlow({ intent, set: {}, phoneKey: "", phone: phone("until") })
  expect(done.status).toBe("done")
  expect(done.steps.map(s => [s.do, s.ok])).toEqual([["live", true], ["see", true]])
  expect(calls).toEqual([["the slider is at 50%", 30]])
  const late = await runFlow({ intent, set: {}, phoneKey: "", phone: phone("seconds") })
  expect(late.status).toBe("needs")
  expect(late.steps.at(-1)!.why).toBe('"the slider is at 50%" not seen in 30 s')
  // A flow with no live step reads and runs as before: the step is one more kind, nothing else changed.
  expect(flowSchema.parse({ version: 1, phases: { a: [{ do: "tap", what: "OK" }] } }).phases.a).toEqual([{ do: "tap", what: "OK" }])
})

test("a live step of a flow has an end of its own: seconds, or its recipe's until", () => {
  const { until: _until, ...endless } = recipe
  expect(() => flowSchema.parse({ version: 1, phases: { play: [{ do: "live", recipe: endless }] } })).toThrow(/would never end/)
  expect(() => flowSchema.parse({ version: 1, phases: { play: [{ do: "tap", what: "Play", then: { do: "live", recipe: endless } }] } })).toThrow(/would never end/)
  expect(flowSchema.parse({ version: 1, phases: { play: [{ do: "live", recipe: endless, seconds: 7200 }] } }).phases.play).toHaveLength(1)
  expect(flowSchema.parse({ version: 1, phases: { play: [{ do: "live", recipe }] } }).phases.play).toHaveLength(1)
})

test("learn asks for an end before it looks at the phone, and does not write over an intent's flow unasked", async () => {
  const before = process.env.MANINA_CONFIG_DIR
  const dir = (process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-live-")))
  try {
    const { until: _until, ...endless } = recipe
    const [draft, open] = [join(dir, "draft.json"), join(dir, "open.json")]
    writeFileSync(draft, JSON.stringify(recipe))
    writeFileSync(open, JSON.stringify(endless))
    const posts: unknown[] = []
    const api = { post: async (_path: string, body: unknown) => (posts.push(body), { live: true, things: {}, recipe: (body as { recipe: unknown }).recipe, calls: 6, ms: 1800 }) } as never
    await expect(liveCommand(api, new Output(true), ["learn", "Slider", open])).rejects.toThrow(/needs an end/)
    expect(posts).toHaveLength(0)
    expect(await liveCommand(api, new Output(true), ["learn", "Slider", open, "--seconds", "20"])).toBe(0)
    expect(findFlow("Slider")!.flow.phases.live).toEqual([{ do: "live", recipe: endless, seconds: 20 }] as never)
    // The name is taken now: said, and nothing is asked of the phone.
    await expect(liveCommand(api, new Output(true), ["learn", "slider", draft])).rejects.toThrow(/already has a flow.*--replace/)
    expect(posts).toHaveLength(1)
    expect(await liveCommand(api, new Output(true), ["learn", "slider", draft, "--replace"])).toBe(0)
    expect(findFlow("Slider")!.flow.phases.live).toEqual([{ do: "live", recipe }] as never)
  } finally {
    if (before === undefined) delete process.env.MANINA_CONFIG_DIR
    else process.env.MANINA_CONFIG_DIR = before
  }
})
