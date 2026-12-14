import { beforeEach, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { UsageError } from "../src/args.ts"
import { runFlow, saveFlow, type FlowPhone } from "../src/flow.ts"

beforeEach(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-flow-"))
})

/** A phone that shows `screen`; a tap on a thing goes where `taps` says (nowhere when it says nothing). */
function fakePhone(screen: Set<string>, taps: Record<string, (screen: Set<string>) => void> = {}) {
  const done: string[] = []
  const phone: FlowPhone = {
    find: async (what, tap) => {
      const on = screen.has(what)
      if (on && tap) done.push("tap " + what), taps[what]?.(screen)
      return { x: 1, y: 1, on_screen: on, present_prob: on ? 1 : 0, tapped: on && tap }
    },
    type: async (text) => (done.push("type " + text), { ok: true, phone: "p" }),
    run: async ({ goal }) => (done.push("run " + goal), { status: "done" }),
    sleep: async () => {},
  }
  return { phone, done }
}

const notes = (phases: object, more: object = {}) =>
  saveFlow("Notes", JSON.stringify({ version: 1, inputs: { text: { type: "text", max: 10 } }, phases, ...more }))
const run = (intent: ReturnType<typeof saveFlow>, phone: FlowPhone, o: { phase?: string; set?: Record<string, string>; now?: () => number } = {}) =>
  runFlow({ intent, phone, phoneKey: "", set: o.set ?? { text: "hi" }, phase: o.phase, now: o.now })

test("a flow is checked when it is saved: unknown fields, a final step before approval, an undeclared input", () => {
  expect(() => notes({ a: [{ do: "tap", what: "x", colour: "red" }] })).toThrow(UsageError)
  expect(() => notes({ a: [{ do: "tap", what: "x", final: true }] }, { approval: "a" })).toThrow(UsageError)
  expect(() => notes({ a: [{ do: "type", text: "{{title}}" }] })).toThrow(UsageError)
})

test("inputs are checked before anything is done on the phone", async () => {
  const intent = notes({ write: [{ do: "type", text: "{{text}}" }] })
  const { phone, done } = fakePhone(new Set())
  for (const set of [{}, { text: "far too long a note" }, { text: "hi", other: "x" }] as Record<string, string>[]) {
    expect(await run(intent, phone, { set }).catch((e) => e)).toBeInstanceOf(UsageError)
  }
  expect(done).toEqual([])
  expect((await run(intent, phone)).status).toBe("done")
  expect(done).toEqual(["type hi"])
})

test("a tap whose check is not seen is tapped again, up to its tries", async () => {
  // The first tap on "new note" does nothing; the second opens the editor.
  let taps = 0
  const screen = new Set(["new note"])
  const { phone, done } = fakePhone(screen, { "new note": (s) => void (++taps === 2 && s.add("editor")) })
  const intent = notes({ write: [{ do: "tap", what: "new note", check: "editor" }, { do: "type", text: "{{text}}" }] })
  const result = await run(intent, phone)
  expect([result.status, done]).toEqual(["done", ["tap new note", "tap new note", "type hi"]])
})

test("a once or final tap is never tapped twice", async () => {
  const intent = notes({ prepare: [{ do: "see", what: "share" }], publish: [{ do: "tap", what: "share", check: "posted", final: true }], draft: [{ do: "tap", what: "share", check: "posted", once: true }] }, { approval: "prepare" })
  for (const phase of ["publish", "draft"]) {
    const { phone, done } = fakePhone(new Set(["share"]))
    expect((await run(intent, phone, { phase: "prepare" })).status).toBe("done")
    const result = await run(intent, phone, { phase })
    expect([phase, result.status, done]).toEqual([phase, "needs", ["tap share"]])
  }
})

test("a phase after the approval phase runs only within 15 minutes of it being done", async () => {
  const intent = notes({ prepare: [{ do: "see", what: "draft" }], publish: [{ do: "tap", what: "post", final: true }] }, { approval: "prepare" })
  const { phone, done } = fakePhone(new Set(["draft", "post"]))
  expect(await run(intent, phone, { phase: "publish" }).catch((e) => e)).toBeInstanceOf(Error)
  expect((await run(intent, phone, { phase: "prepare" })).status).toBe("done")
  expect(await run(intent, phone, { phase: "publish", now: () => Date.now() + 16 * 60_000 }).catch((e) => e)).toBeInstanceOf(Error)
  expect((await run(intent, phone, { phase: "publish" })).status).toBe("done")
  expect(done).toEqual(["tap post"])
  // Posted once: the approval is spent.
  expect(await run(intent, phone, { phase: "publish" }).catch((e) => e)).toBeInstanceOf(Error)
})

test("use runs another flow's phase, from its start", async () => {
  saveFlow("Save video", JSON.stringify({ version: 1, start: { app: "Files" }, phases: { save: [{ do: "tap", what: "save video" }] } }))
  const intent = notes({ write: [{ do: "use", intent: "save video", phase: "save" }, { do: "type", text: "{{text}}" }] })
  const { phone, done } = fakePhone(new Set(["save video"]))
  const result = await run(intent, phone)
  expect([result.status, done]).toEqual(["done", ["run Open Files", "tap save video", "type hi"]])
})
