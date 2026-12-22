import { beforeEach, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { UsageError } from "../src/args.ts"
import { approveFlow, runFlow, saveFlow, type FlowPhone } from "../src/flow.ts"

beforeEach(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-flow-"))
})

/**
 * A phone that shows `screen`, each thing at a place of its own unless `at` says where and how sure the model is;
 * a tap on a thing, or a run, goes where `taps` says (nowhere when it says nothing).
 */
function fakePhone(screen: Set<string>, taps: Record<string, (screen: Set<string>) => void> = {}, at: Record<string, [number, number, number]> = {}, runs: (goal: string) => "done" | "needs" = () => "done", pages?: Set<string>) {
  const done: string[] = []
  const place = (what: string): [number, number, number] => at[what] ?? [[...what].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 10_000, 7), 500, 1]
  const phone: FlowPhone = {
    find: async (what, tap) => {
      const on = screen.has(what)
      const [x, y, p] = place(what)
      if (on && tap) done.push("tap " + what), taps[what]?.(screen)
      return { x, y, on_screen: on, present_prob: on ? p : 0, tapped: on && tap }
    },
    type: async (text) => (done.push("type " + text), { ok: true, phone: "p" }),
    paste: async (text) => (done.push("paste " + text), { ok: true, phone: "p" }),
    // With `pages`, a planner that sees the screen says which page it is; without, there is none.
    check: async (text) => (pages ? { yes: pages.has(text), why: "" } : undefined),
    run: async ({ goal }) => (done.push("run " + goal), taps[goal]?.(screen), { status: runs(goal) }),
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
    approveFlow(intent, "")
    const result = await run(intent, phone, { phase })
    expect([phase, result.status, done]).toEqual([phase, "needs", ["tap share"]])
  }
})

test("a phase after the approval phase runs only within 15 minutes of a person approving it", async () => {
  const intent = notes({ prepare: [{ do: "see", what: "draft" }], publish: [{ do: "tap", what: "post", final: true }] }, { approval: "prepare" })
  const { phone, done } = fakePhone(new Set(["draft", "post"]))
  expect(() => approveFlow(intent, "")).toThrow()
  expect((await run(intent, phone, { phase: "prepare" })).status).toBe("done")
  // Prepare done is not a yes.
  expect(await run(intent, phone, { phase: "publish" }).catch((e) => e)).toBeInstanceOf(Error)
  approveFlow(intent, "")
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
  expect([result.status, done]).toEqual(["done", ["run Open the Files app (any page of Files counts)", "tap save video", "type hi"]])
})

test("before the approval, no tap lands on a final step's target, and an optional tap the model is unsure of is skipped", async () => {
  const intent = notes({ prepare: [{ do: "tap", what: "continue", optional: true }, { do: "tap", what: "next" }], publish: [{ do: "tap", what: "share", final: true }] }, { approval: "prepare" })
  // "next" is where "share" is: refused, nothing tapped.
  const unsure = fakePhone(new Set(["continue", "next", "share"]), {}, { continue: [10, 10, 0.5], next: [300, 900, 1], share: [310, 905, 1] })
  const result = await run(intent, unsure.phone, { phase: "prepare" })
  expect([result.status, unsure.done]).toEqual(["needs", []])
})

test("start goes back to home when the app opens elsewhere, and home is not its back button", async () => {
  // Notes reopens inside a note: the open run says not done, and "the notes list" is found on the back button.
  const intent = notes({ write: [{ do: "type", text: "{{text}}" }] }, { start: { app: "Notes", home: "the notes list" } })
  const screen = new Set(["the notes list", "the back or close button at the top of the screen"])
  const back = "In Notes, go back to the notes list"
  const { phone, done } = fakePhone(screen, { [back]: (s) => void s.delete("the back or close button at the top of the screen") }, { "the notes list": [20, 60, 0.98], "the back or close button at the top of the screen": [24, 58, 1] }, (goal) => (goal === back ? "done" : "needs"))
  const result = await run(intent, phone)
  expect([result.status, done]).toEqual(["done", ["run Open the Notes app (any page of Notes counts)", "run " + back, "type hi"]])
})

test("a used flow's tap is not kept off a final target: that is another app's look-alike", async () => {
  saveFlow("Save video", JSON.stringify({ version: 1, phases: { save: [{ do: "tap", what: "files share" }] } }))
  const intent = notes({ prepare: [{ do: "use", intent: "Save video", phase: "save" }], publish: [{ do: "tap", what: "post", final: true }] }, { approval: "prepare" })
  const { phone, done } = fakePhone(new Set(["files share", "post"]), {}, { "files share": [300, 900, 1], post: [305, 902, 1] })
  const result = await run(intent, phone, { phase: "prepare" })
  expect([result.status, done]).toEqual(["done", ["tap files share"]])
})

test("home is judged by the planner when there is one, not by where locate points", async () => {
  // Locate finds "the notes list" (not on the back button), but the planner says this is not that page.
  const intent = notes({ write: [{ do: "type", text: "{{text}}" }] }, { start: { app: "Notes", home: "the notes list" } })
  const back = "In Notes, go back to the notes list"
  const pages = new Set<string>()
  const { phone, done } = fakePhone(new Set(["the notes list"]), { [back]: () => void pages.add("the notes list") }, {}, () => "done", pages)
  const result = await run(intent, phone)
  expect([result.status, done]).toEqual(["done", ["run Open the Notes app (any page of Notes counts)", "run " + back, "type hi"]])
})

test("a final target that the planner says is not on the screen does not keep a tap off its look-alike", async () => {
  const intent = notes({ prepare: [{ do: "tap", what: "checkmark" }], publish: [{ do: "tap", what: "next", final: true }] }, { approval: "prepare" })
  // Locate puts "next" on the checkmark, sure of it; the planner sees no Next.
  const { phone, done } = fakePhone(new Set(["checkmark", "next"]), {}, { checkmark: [650, 80, 1], next: [652, 82, 0.98] }, () => "done", new Set())
  const result = await run(intent, phone, { phase: "prepare" })
  expect([result.status, done]).toEqual(["done", ["tap checkmark"]])
})

test("with recover, a step that is not done gets one run to where it leads, and the flow goes on", async () => {
  // The editor hides "new note" until a run gets back to the list.
  const goal = "In Notes, get to the screen that shows the note editor, and stop there."
  const phases = { write: [{ do: "tap", what: "new note", check: "the note editor" }, { do: "type", text: "{{text}}" }] }
  for (const recover of [true, false]) {
    const { phone, done } = fakePhone(new Set(["notes list"]), { [goal]: (s) => void s.add("the note editor") })
    const result = await run(notes(phases, { recover, start: { app: "Notes", home: "notes list" } }), phone)
    expect(result.status).toBe(recover ? "done" : "needs")
    expect(done.slice(1)).toEqual(recover ? ["run " + goal, "type hi"] : [])
  }
})
