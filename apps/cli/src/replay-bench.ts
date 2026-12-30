import { Replay, type Learned, type Shot } from "@manina/core"

type Case = [string, object[], string[], boolean?]
const hit = (x: number, y: number, present = 1) => ({
  status: "reflex_hit", advance_step: true, present_prob: present, action: { op: "TAP", point: { x, y } },
})

const recovered = (step_text: string) => ({ status: "reflex_miss_recovered", action: {
  op: "TAP", step_text, point: { x: 120, y: 145 }, present_prob: 1, op_prob: 1 } })

const dev: Case[] = [
  ["two pages", [hit(80, 120), hit(70, 200)], ["TAP", "TAP", "DONE"]],
  ["low presence", [hit(40, 40, .49)], ["fallback"]],
  ["permission", [{ status: "approval_required" }], ["ask"]],
  ["missing answer", [{}], ["fallback"]],
  ["no progress", [hit(70, 120)], ["TAP", "fallback"], false],
  ["one recovery", [recovered("Dismiss"), hit(80, 120), hit(70, 200)], ["TAP", "TAP", "TAP"]],
  ["two recoveries in a row", [recovered("Dismiss"), recovered("Close")], ["TAP", "TAP", "fallback"]],
  ["hit at the service's gate", [hit(40, 40, .75), hit(70, 200)], ["TAP", "TAP", "DONE"]],
]

// Fixed held-out scenarios. Only the aggregate is returned. Never select a policy using this split.
const blind: Case[] = [
  ["landscape", [hit(890, 100), hit(680, 460)], ["TAP", "TAP", "DONE"]],
  ["rotated out of view", [hit(100, 550)], ["fallback"]],
  ["late frame", [hit(430, 80), hit(320, 40)], ["TAP", "fallback"], false],
  ["absent next page", [hit(360, 100), hit(40, 300, .74)], ["TAP", "fallback"]],
  ["commit after a hit", [hit(780, 300), { ...hit(20, 40), status: "approval_required" }], ["TAP", "ask"]],
  ["ask from recovery", [{ status: "reflex_miss_recovered", action: { op: "ASK_CONFIRM" } }], ["ask"]],
  ["server skipped a page", [{ status: "fast_forward_next", advance_step: true }, hit(44, 44)], ["TAP", "DONE"]],
  ["invalid anchor", [hit(NaN, 90)], ["fallback"]],
  ["unsupported operation", [{ ...hit(12, 14), action: { op: "TYPE" } }], ["fallback"]],
  ["failed recovery", [{ status: "reflex_miss_recovered", advance_step: false }], ["fallback"]],
]

export async function bench(split: "dev" | "blind") {
  const cases = split === "dev" ? dev : blind
  const shot: Shot = { width: split === "dev" ? 540 : 960, height: split === "dev" ? 1170 : 540,
    base64: "", frameWidth: 0, frameHeight: 0, thumb: { data: new Uint8Array(), width: 0, height: 0 } }
  const item: Learned = { id: "fixture", app: "Settings", phone: "test", goal: "Open Settings", rate: 1,
    steps: ["General", "About"].map(what => ({ what, kind: "reflex_locate", op: "TAP" })) }
  const failed: string[] = []
  for (const [name, replies, expected, changed = true] of cases) {
    let calls = 0
    const cursor = new Replay(item, { flow: async () => replies[calls++], anchor: async () => { throw Error() } })
    const actual = []
    for (let i = 0; i < 3; i++) {
      const choice = await cursor.next(shot, "", changed)
      const action = !choice ? "fallback" : "ask" in choice ? "ask" : choice.answer.op
      actual.push(action)
      if (action !== "TAP") break
    }
    if (actual.join() !== expected.join() || calls > replies.length) failed.push(name)
  }
  return { split, total: cases.length, passed: cases.length - failed.length, ...(split === "dev" ? { failed } : {}) }
}
