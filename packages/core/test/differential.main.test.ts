/**
 * The iPhone driver of this checkout against main's, scene by scene (`MANINA_DIFF=1 bun test
 * packages/core/test/differential.main.test.ts`; `MANINA_DIFF_REF` picks main's commit, origin/main by default).
 * Main's `packages/core/src` is taken from git into `packages/core/.cache/differential/<commit>/` (beside this
 * package's own dependencies), and both classes run the same
 * simulated phone (`iphone-sim.ts`) with a clock that only moves when they wait. Each command goes as the server
 * sends it on each side: held with the pointer check first (main: refused when it fails; here the same, except that
 * `screen` and `find` without a tap are never refused for it), then the device call with the arguments each side's
 * route passes. Upright on a pointer connected upright, both must answer the same and send the same reports.
 * Otherwise this must do at least what main does: never refuse where main succeeds, unless main's success put the
 * pointer, a press or a flick somewhere else than asked.
 */
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"
import { existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { codeOf } from "../src/stats.ts"
import { simulate, type Turn } from "./iphone-sim.ts"

const on = process.env.MANINA_DIFF === "1"
const root = join(import.meta.dir, "../../..")
const core = join(import.meta.dir, "..")
const clock = { now: 0 }
let sleep: ReturnType<typeof spyOn> | undefined
beforeAll(() => void (sleep = spyOn(Bun, "sleep").mockImplementation(async (ms: number | Date) => void (clock.now += Number(ms)))))
afterAll(() => sleep?.mockRestore())

/** Main's driver: its sources at `ref`, taken from git once per commit. */
async function mainIPhone(): Promise<{ prototype: object }> {
  const ref = process.env.MANINA_DIFF_REF ?? "origin/main"
  const sha = (await Bun.$`git -C ${root} rev-parse ${ref}`.text()).trim()
  const dir = join(core, ".cache/differential", sha)
  if (!existsSync(join(dir, "src/device/iphone/phone.ts"))) {
    mkdirSync(dir, { recursive: true })
    await Bun.$`git -C ${root} archive ${sha} packages/core/src packages/core/package.json | tar -x -C ${dir} --strip-components=2`
  }
  return (await import(join(dir, "src/device/iphone/phone.ts"))).IPhone
}

type Command = "screen" | "find" | "type" | "type han" | "tap" | "press" | "drag" | "swipe" | "home" | "back"
const COMMANDS: Command[] = ["screen", "find", "type", "type han", "tap", "press", "drag", "swipe", "home", "back"]
/** The phone's way, and the way it was when the pointer connected. */
const WAYS = [
  ["upright", "upright"],
  ["topLeft", "sideways"],
  ["topLeft", "upright"],
  ["upright", "sideways"],
] as const
type Seen = "visible" | "rect" | "after 3 s" | "none"
const SEEN: Seen[] = ["visible", "rect", "after 3 s", "none"]
/** How wide the pointer shows, in pixels: as in these tests, and as a reviewer's simulation drew it. */
const DISCS = [21, 28]
type Fault = "none" | "late first frame" | "video helper exits" | "other device in pairing" | "screen first"
const FAULTS: Fault[] = ["none", "late first frame", "video helper exits", "other device in pairing", "screen first"]

type Outcome = { answer: string; hid: string[]; wrong?: string }

async function run(IPhone: { prototype: object }, side: "main" | "this", [turn, connected]: (typeof WAYS)[number], seen: Seen, fault: Fault, command: Command, across: number): Promise<Outcome> {
  clock.now = 0
  let setup = true
  const visible = (x: number, y: number, _look: number, now: number) =>
    setup || seen === "visible" || (seen === "rect" && !(x >= 205 && x <= 275 && y >= 175 && y <= 325)) || (seen === "after 3 s" && now < 3000)
  const made = await simulate(IPhone, turn as Turn, { clock, visible, across })
  const { sim, sent, clicks, presses, flicks } = made
  const phone = made.phone as Record<string, any>
  sim.connected = connected
  ;(phone.link as { way: string }).way = connected
  const [w, h] = sim.size
  const target: [number, number] = turn === "upright" ? [100, 300] : [800, 300]
  const hold = async (command: Command) => {
    const looking = command === "screen" || command === "find"
    if (side === "this" && looking) return void (await phone.verify().catch(() => false))
    if (!(await phone.verify())) throw Object.assign(new Error("other device"), { answer: "other_device" })
  }
  const act = async (command: Command) => {
    await hold(command)
    const size = side === "this" ? ([sim.size[0], sim.size[1]] as const) : undefined
    if (command === "screen" || command === "find") await phone.frame()
    else if (command === "type") await phone.type("hello")
    else if (command === "type han") await phone.type("你好")
    else if (command === "tap") await phone.tap(...target, undefined, size)
    else if (command === "press") await phone.press(...target, 800, undefined, size)
    else if (command === "drag") await phone.drag(...target, target[0], target[1] + 100, 300, undefined, size)
    else if (command === "swipe") await phone.swipe("up", w, h)
    else if (command === "home") await phone.home()
    else await phone.unaided().back()
  }
  if (fault === "late first frame") sim.firstFrameAt = 200
  if (fault === "screen first") await act("screen").catch(() => {})
  if (fault === "video helper exits" || fault === "other device in pairing") await phone.verify().catch(() => false)
  if (fault === "video helper exits") sim.helperGone = true
  if (fault === "other device in pairing") {
    phone.pairingUntil = Date.now() + 180_000
    const radio = phone.radio as { status: { phone: string } }
    ;[radio.status.phone, sim.deaf] = ["bb:bb:bb:bb", true]
    await phone.verify().catch(() => false)
    ;[radio.status.phone, sim.deaf] = ["aa:bb:cc:dd", false]
  }
  setup = false
  const from = sent.length
  const [clicked, pressed, flicked] = [clicks.length, presses.length, flicks.length]
  let answer = "ok"
  try {
    await act(command)
  } catch (error) {
    answer = (error as { answer?: string }).answer ?? codeOf(error)?.code ?? (error as Error).name
  }
  // Where it went, against what was asked (only for what moves the pointer on the picture).
  const H = sim.size[1]
  const W = sim.size[0]
  const off = ([x, y]: [number, number]) => Math.hypot(x - target[0], y - target[1]) > 30
  let wrong: string | undefined
  if (answer === "ok") {
    if (command === "tap" && (clicks.length === clicked || off(clicks.at(-1)!))) wrong = "click elsewhere"
    if ((command === "press" || command === "drag") && (presses.length === pressed || off(presses.at(-1)!))) wrong = "press elsewhere"
    const flick = flicks.length > flicked ? flicks.at(-1)! : undefined
    if (command === "swipe" && !(flick && flick.to[1] < flick.from[1] - 20)) wrong = "swipe not up"
    if (command === "home" && !(flick && flick.from[1] > 0.8 * H && flick.to[1] < flick.from[1] - 20)) wrong = "home not up from the bottom"
    if (command === "back" && !(flick && flick.from[0] < 0.1 * W && flick.to[0] > flick.from[0] + 20)) wrong = "back not right from the left edge"
  }
  return { answer, hid: sent.slice(from), wrong }
}

test.skipIf(!on)("this iPhone driver does what main's does upright, and at least that sideways", async () => {
  const Main = await mainIPhone()
  const { IPhone: This } = await import("../src/device/iphone/phone.ts")
  const problems: string[] = []
  const tally = { same: 0, better: 0, mainWrong: 0, both: 0 }
  for (const across of DISCS)
  for (const ways of WAYS) {
    for (const seen of SEEN) {
      for (const fault of FAULTS) {
        for (const command of COMMANDS) {
          const scene = `${ways[0]}/${ways[1]} ${across}px ${seen} ${fault} ${command}`
          const main = await run(Main, "main", ways, seen, fault, command, across)
          const mine = await run(This, "this", ways, seen, fault, command, across)
          const uprightAsMain = ways[0] === "upright" && ways[1] === "upright"
          // Wrong where main was not (main's own blind misses, the same here, are main's).
          if (mine.answer === "ok" && mine.wrong && !(main.answer === "ok" && main.wrong)) problems.push(`${scene}: this went wrong (${mine.wrong})`)
          // Looking is never refused for the pointer check here (main refused it when the check failed).
          const looked = (command === "screen" || command === "find") && mine.answer === "ok" && main.answer === "other_device"
          if (uprightAsMain) {
            if ((mine.answer !== main.answer && !looked) || mine.hid.join("\n") !== main.hid.join("\n")) {
              problems.push(`${scene}: upright differs: main ${main.answer} [${main.hid.join(", ")}], this ${mine.answer} [${mine.hid.join(", ")}]`)
            } else tally.same++
            continue
          }
          const mainRight = main.answer === "ok" && !main.wrong
          if (mainRight && mine.answer !== "ok") problems.push(`${scene}: main did it, this refused (${mine.answer})`)
          else if (main.answer === "ok" && main.wrong) tally.mainWrong++
          else if (mine.answer === "ok" && main.answer !== "ok") tally.better++
          else tally.both++
        }
      }
    }
  }
  console.log(`differential: ${JSON.stringify(tally)}, problems: ${problems.length}`)
  expect(problems).toEqual([])
}, 600_000)
