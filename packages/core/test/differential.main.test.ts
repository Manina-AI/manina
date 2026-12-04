/**
 * The iPhone driver of this checkout against main's, scene by scene (`MANINA_DIFF=1 bun test
 * packages/core/test/differential.main.test.ts`; `MANINA_DIFF_REF` picks main's commit, origin/main by default).
 * Main's `packages/core/src` is taken from git into `packages/core/.cache/differential/<commit>/` (beside this
 * package's own dependencies), and both classes run the same simulated phone (`iphone-sim.ts`) with a clock that
 * only moves when they wait. Each command goes as the server sends it on each side: held with the pointer check
 * first (main: refused when it fails; here the same, except that `screen` and `find` without a tap are never refused
 * for it), then the device call with the arguments each side's route passes.
 *
 * What is compared is the effect on the phone: the text each Bluetooth device took, where a tap landed, where a
 * press went down, where a drag started and ended, which way and how far a flick went. Upright on a pointer
 * connected upright, both must answer the same and send the same reports. Everywhere, where main's effect was the
 * one asked for, this one's must be too; this one never types into a device that does not mirror, never acts on
 * a refusal, and never does the wrong thing where main refused. A last test breaks this driver on purpose, one way
 * per kind of command, and the comparison must catch each.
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

type Command = "screen" | "find" | "type" | "type han" | "tap" | "tap text" | "press" | "drag" | "swipe" | "home" | "back"
const COMMANDS: Command[] = ["screen", "find", "type", "type han", "tap", "tap text", "press", "drag", "swipe", "home", "back"]
/** The phone's way, and the way it was when the pointer connected. */
type Ways = readonly [Turn, "upright" | "sideways"]
const WAYS: Ways[] = [
  ["upright", "upright"],
  ["topLeft", "sideways"],
  ["topRight", "sideways"],
  ["topLeft", "upright"],
  ["upright", "sideways"],
]
type Seen = "visible" | "rect" | "after 3 s" | "none"
const SEEN: Seen[] = ["visible", "rect", "after 3 s", "none"]
type Fault = "none" | "late first frame" | "video helper exits" | "other device in pairing" | "screen first"
const FAULTS: Fault[] = ["none", "late first frame", "video helper exits", "other device in pairing", "screen first"]
/** How wide the pointer shows, in pixels: as in these tests, and as reviewers' simulations drew it. */
const DISCS = [21, 28]
const A = "aa:bb:cc:dd"
const B = "bb:bb:bb:bb"

type Effect = { typedA: string; typedB: string; click?: [number, number]; clicks: number; press?: [number, number]; drag?: { from: [number, number]; to: [number, number] }; flick?: { from: [number, number]; to: [number, number] } }
type Outcome = { answer: string; hid: string[]; effect: Effect; right: boolean; why?: string }
type Sim = Awaited<ReturnType<typeof simulate>>
type Scene = {
  name: string
  ways: Ways
  command: Command
  seen?: Seen
  across?: number
  /** The first move lands where it is sent (no acceleration), as reviewers' simulations had it. */
  exact?: boolean
  sideSize?: [number, number]
  target?: [number, number]
  /** Done before the command, with the pointer showing; `phone` is the driver. */
  before?: (sim: Sim, phone: Record<string, any>, act: (command: Command) => Promise<void>) => Promise<void>
  /** Hooks the scene gives the simulated phone. */
  hook?: (sim: Sim, phone: Record<string, any>) => { visible?: (x: number, y: number) => void; onInput?: (line: string) => void }
}
type Sabotage = (phone: Record<string, any>, sim: Sim) => void

async function run(IPhone: { prototype: object }, side: "main" | "this", scene: Scene, sabotage?: Sabotage): Promise<Outcome> {
  clock.now = 0
  const [turn, connected] = scene.ways
  let setup = true
  const seen = scene.seen ?? "visible"
  let hooks: ReturnType<NonNullable<Scene["hook"]>> = {}
  const visible = (x: number, y: number, _look: number, now: number) => {
    hooks.visible?.(x, y)
    return setup || seen === "visible" || (seen === "rect" && !(x >= 205 && x <= 275 && y >= 175 && y <= 325)) || (seen === "after 3 s" && now < 3000)
  }
  const made = await simulate(IPhone, turn, { clock, visible, goesHome: true, exact: scene.exact, across: scene.across ?? 21, sideSize: scene.sideSize, onInput: (line) => hooks.onInput?.(line) })
  const { sim, sent, clicks, presses, flicks, drags, typed } = made
  const phone = made.phone as Record<string, any>
  sim.connected = connected
  ;(phone.link as { way: string }).way = connected
  hooks = scene.hook?.(made, phone) ?? {}
  if (side === "this") sabotage?.(phone, made)
  const [w, h] = sim.size
  const target: [number, number] = scene.target ?? (turn === "upright" ? [100, 300] : [w * 0.75, h * 0.6])
  const label = { left: target[0] - 28, right: target[0] + 28, top: target[1] - 28, bottom: target[1] + 28 }
  const hold = async (command: Command) => {
    if (side === "this" && (command === "screen" || command === "find")) return void (await phone.verify().catch(() => false))
    if (!(await phone.verify())) throw Object.assign(new Error("other device"), { answer: "other_device" })
  }
  const act = async (command: Command) => {
    await hold(command)
    // What the route reads first: the size of the frame now (each place on the picture is taken on it).
    const frameSize = async () => {
      const { width, height } = await new Bun.Image(await phone.frame()).metadata()
      return [width, height] as const
    }
    if (command === "screen" || command === "find") await phone.frame()
    else if (command === "type") await phone.type("hello")
    else if (command === "type han") await phone.type("你好")
    else if (command === "tap") {
      const size = await frameSize()
      await phone.tap(...target, undefined, side === "this" ? size : undefined)
    } else if (command === "tap text") {
      await phone.tapConfirmed(...target, [w, h], undefined, async (_frame: Uint8Array, [x, y]: [number, number]) => {
        if (x < label.left || x > label.right || y < label.top || y > label.bottom) throw Object.assign(new Error("off the label"), { answer: "pointer_unseen" })
      })
    } else if (command === "press") {
      const size = await frameSize()
      await phone.press(...target, 800, undefined, side === "this" ? size : undefined)
    } else if (command === "drag") {
      const size = await frameSize()
      await phone.drag(...target, target[0], target[1] - h * 0.15, 300, undefined, side === "this" ? size : undefined)
    } else if (command === "swipe") {
      const size = await frameSize()
      await phone.swipe("up", ...size)
    } else if (command === "home") await phone.home()
    else await phone.unaided().back()
  }
  await scene.before?.(made, phone, act)
  setup = false
  const [W, H] = sim.size
  const from = { sent: sent.length, clicks: clicks.length, presses: presses.length, flicks: flicks.length, drags: drags.length, a: (typed[A] ?? "").length, b: (typed[B] ?? "").length }
  let answer = "ok"
  try {
    // A command that never ends (a video helper that never answers) is one that hangs.
    const hung = new Promise<never>((_, fail) => setTimeout(() => fail(Object.assign(new Error("hung"), { answer: "hung" })), 2000))
    await Promise.race([act(scene.command), hung])
  } catch (error) {
    answer = (error as { answer?: string }).answer ?? codeOf(error)?.code ?? (error as Error).name
  }
  const effect: Effect = {
    typedA: (typed[A] ?? "").slice(from.a),
    typedB: (typed[B] ?? "").slice(from.b),
    clicks: clicks.length - from.clicks,
    click: clicks.length > from.clicks ? clicks.at(-1) : undefined,
    press: presses.length > from.presses ? presses.at(-1) : undefined,
    drag: drags.length > from.drags ? drags.at(-1) : undefined,
    flick: flicks.length > from.flicks ? flicks.at(-1) : undefined,
  }
  const near = (p: [number, number] | undefined, q: [number, number]) => Boolean(p) && Math.hypot(p![0] - q[0], p![1] - q[1]) <= 30
  const command = scene.command
  let why: string | undefined
  if (answer !== "ok") why = `refused (${answer})`
  else if (effect.typedB) why = "typed into another device"
  else if (command === "type" && effect.typedA !== "hello") why = `typed "${effect.typedA}"`
  else if ((command === "tap" || command === "tap text") && (effect.clicks !== 1 || !near(effect.click, target))) why = `clicked ${effect.click?.map(Math.round)}`
  else if (command === "press" && !near(effect.press, target)) why = `pressed at ${effect.press?.map(Math.round)}`
  else if (command === "drag" && !(effect.drag && near(effect.drag.from, target) && near(effect.drag.to, [target[0], target[1] - h * 0.15])))
    why = `dragged ${effect.drag ? `${effect.drag.from.map(Math.round)} to ${effect.drag.to.map(Math.round)}` : "nowhere"}`
  else if (command === "swipe" && !(effect.flick && effect.flick.from[1] - effect.flick.to[1] >= 60)) why = "swipe not up"
  else if (command === "home" && !(effect.flick && effect.flick.from[1] > 0.8 * H && effect.flick.from[1] - effect.flick.to[1] >= 60)) why = "home not up from the bottom"
  else if (command === "back" && !(effect.flick && effect.flick.from[0] < 0.1 * W && effect.flick.to[0] - effect.flick.from[0] >= 60)) why = "back not right from the left edge"
  return { answer, hid: sent.slice(from.sent), effect, right: !why, why }
}

/** What is wrong with this driver's outcome against main's, if anything. */
function judge(scene: Scene, main: Outcome, mine: Outcome): string | undefined {
  const acted = (o: Outcome) => o.effect.clicks > 0 || o.effect.press || o.effect.drag || o.effect.flick || o.effect.typedA || o.effect.typedB
  if (mine.effect.typedB) return `this typed "${mine.effect.typedB}" into another device`
  if (mine.answer !== "ok" && acted(mine)) return `this refused (${mine.answer}) after acting`
  if (main.right && !mine.right) return `main did it, this did not: ${mine.why}`
  if (!main.right && main.answer !== "ok" && mine.answer === "ok" && !mine.right) return `main refused, this did it wrong: ${mine.why}`
  const [turn, connected] = scene.ways
  if (turn === "upright" && connected === "upright" && !scene.before && !scene.hook) {
    const looked = (scene.command === "screen" || scene.command === "find") && mine.answer === "ok" && main.answer === "other_device"
    if ((mine.answer !== main.answer && !looked) || mine.hid.join("\n") !== main.hid.join("\n")) {
      return `upright differs: main ${main.answer} [${main.hid.join(", ")}], this ${mine.answer} [${mine.hid.join(", ")}]`
    }
  }
}

/** The matrix: every way, pointer, fault, size and command. */
function matrix(ways = WAYS, seens = SEEN, faults = FAULTS, discs = DISCS, commands = COMMANDS): Scene[] {
  const scenes: Scene[] = []
  for (const across of discs)
    for (const w of ways)
      for (const seen of seens)
        for (const fault of faults)
          for (const command of commands) {
            const before: Scene["before"] =
              fault === "none"
                ? undefined
                : async ({ sim }, phone, act) => {
                    if (fault === "late first frame") sim.firstFrameAt = 200
                    if (fault === "screen first") await act("screen").catch(() => {})
                    if (fault === "video helper exits" || fault === "other device in pairing") await phone.verify().catch(() => false)
                    if (fault === "video helper exits") sim.helperGone = true
                    if (fault === "other device in pairing") {
                      phone.pairingUntil = Date.now() + 180_000
                      const radio = phone.radio as { status: { phone: string } }
                      ;[radio.status.phone, sim.receiver] = [B, B]
                      await phone.verify().catch(() => false)
                      ;[radio.status.phone, sim.receiver] = [A, A]
                    }
                  }
            scenes.push({ name: `${w[0]}/${w[1]} ${across}px ${seen} ${fault} ${command}`, ways: w, seen, across, command, before: fault === "none" ? undefined : before })
          }
  return scenes
}

/** Round 14's repros, as scenes. */
function repros(): Scene[] {
  const scenes: Scene[] = []
  // 1: sideways, `type hello`; at 5.2 s B takes the keyboard while A still mirrors (main: 409, nothing typed).
  scenes.push({
    name: "r14.1 another device takes the keyboard during the check",
    ways: ["topLeft", "sideways"],
    command: "type",
    hook: (sim, phone) => ({
      visible: () => {
        if (clockNow() >= 5200 && sim.sim.receiver === A) {
          ;(phone.radio as { status: { phone: string } }).status.phone = B
          sim.sim.receiver = B
        }
      },
    }),
  })
  // 2: sideways, back upright, the same phone connects again upright and `screen` is upright; then the video
  // helper stops: `back` and `home` (main flicks both).
  for (const command of ["back", "home"] as const)
    scenes.push({
      name: `r14.2 upright again after sideways, connected again, then no picture: ${command}`,
      ways: ["topLeft", "sideways"],
      command,
      before: async (sim, phone, act) => {
        await act("screen").catch(() => {})
        await act("tap").catch(() => {})
        ;[sim.sim.turn, sim.sim.size] = ["upright", [480, 1040]]
        const radio = phone.radio as { status: { connects: number } }
        radio.status.connects++
        sim.sim.connected = "upright"
        await phone.connected?.(radio)
        await phone.linking
        await act("screen").catch(() => {})
        sim.sim.helperGone = true
      },
    })
  // 3: upright only; the video helper answers once, then never: `home` and `back` (main flicks at once).
  for (const command of ["home", "back"] as const)
    scenes.push({
      name: `r14.3 a video helper that stops answering: ${command}`,
      ways: ["upright", "upright"],
      command,
      before: async (sim, _phone, act) => {
        await act("screen").catch(() => {})
        sim.sim.silent = true
      },
    })
  // 4: sideways, 28 px, `tap` the middle; as the pointer is there, the same phone connects again, and the connect
  // callback's picture comes 40 ms late (main clicks).
  scenes.push({
    name: "r14.4 the same phone connects again as the pointer arrives, its callback late",
    ways: ["topLeft", "sideways"],
    command: "tap",
    across: 28,
    exact: true,
    target: [520, 240],
    hook: (sim, phone) => {
      let done = false
      return {
        visible: (x, y) => {
          if (done || Math.hypot(x - 520, y - 240) > 10 || !phone.linked) return
          done = true
          const radio = phone.radio as { status: { connects: number } }
          radio.status.connects++
          sim.sim.delayNext = 40
          // The connect callback (`connected`; before it had a name, `linked` itself).
          if (phone.connected) phone.connected(radio)
          else void phone.linked(radio).catch(() => {})
        },
      }
    },
  })
  // 5: 960 x 540 sideways, a 34 px pointer, `tap --text` on a label at the middle, both ways, twice.
  for (const turn of ["topLeft", "topRight"] as const)
    for (const time of [1, 2])
      scenes.push({
        name: `r14.5 a 34 px pointer on 960 x 540, ${turn}, tap --text, time ${time}`,
        ways: [turn, "sideways"],
        command: "tap text",
        across: 34,
        exact: true,
        sideSize: [960, 540],
        target: [480, 270],
        before: time === 2 ? async (_sim, _phone, act) => void (await act("tap text").catch(() => {})) : undefined,
      })
  return scenes
}
const clockNow = () => clock.now

async function compare(scenes: Scene[], sabotage?: Sabotage) {
  const Main = await mainIPhone()
  const { IPhone: This } = await import("../src/device/iphone/phone.ts")
  const problems: string[] = []
  const tally = { same: 0, better: 0, mainWrong: 0, both: 0 }
  for (const scene of scenes) {
    const main = await run(Main, "main", scene)
    const mine = await run(This, "this", scene, sabotage)
    const problem = judge(scene, main, mine)
    if (process.env.MANINA_DIFF_SHOW && scene.name.includes(process.env.MANINA_DIFF_SHOW)) console.log(scene.name, JSON.stringify({ main: [main.answer, main.why], mine: [mine.answer, mine.why] }))
    if (problem) problems.push(`${scene.name}: ${problem}`)
    else if (main.right && mine.right) tally.same++
    else if (mine.right) tally.better++
    else if (main.answer === "ok") tally.mainWrong++
    else tally.both++
  }
  return { problems, tally }
}

test.skipIf(!on)("this iPhone driver does what main's does upright, and at least that sideways, by effect", async () => {
  const { problems, tally } = await compare([...matrix(), ...repros()])
  console.log(`differential: ${JSON.stringify(tally)}, problems: ${problems.length}`)
  expect(problems).toEqual([])
}, 900_000)

test.skipIf(!on)("the comparison catches this driver broken on purpose, one way per kind of command", async () => {
  const sideways = (phone: Record<string, any>) => phone.seenWay === "sideways"
  const wrap = (phone: Record<string, any>, name: string, make: (original: (...args: any[]) => Promise<any>) => (...args: any[]) => Promise<any>) => {
    const original = phone[name].bind(phone)
    phone[name] = make(original)
  }
  const sabotages: Record<string, Sabotage> = {
    // The reviewer's two: typing sideways says done and types nothing; a drag ends where it began.
    "type drops its text sideways": (phone) => wrap(phone, "type", (type) => async (text) => (sideways(phone) ? undefined : type(text))),
    "a drag goes nowhere": (phone) => {
      let pressed = false
      wrap(phone, "input", (input) => async (line, signal) => {
        if (line === "press") pressed = true
        if (line === "release") pressed = false
        return input(pressed && line.startsWith("move ") ? "move 0 0 10" : line, signal)
      })
    },
    // One per kind of command.
    "a tap lands 60 px to the right": (phone) => wrap(phone, "tap", (tap) => async (x, y, ...rest) => tap(x + 60, y, ...rest)),
    "tap --text clicks 60 px off the label, unchecked": (phone) => wrap(phone, "tapConfirmed", (confirmed) => async (x, y, size, signal) => confirmed(x + 60, y, size, signal)),
    "a press lands 60 px down": (phone) => wrap(phone, "press", (press) => async (x, y, ...rest) => press(x, y + 60, ...rest)),
    "a swipe goes down": (phone) => wrap(phone, "swipe", (swipe) => async (_direction, ...rest) => swipe("down", ...rest)),
    "home does nothing sideways": (phone) => wrap(phone, "home", (home) => async () => (sideways(phone) ? undefined : home())),
    "back flicks the wrong way": (phone) => wrap(phone, "goBack", () => async () => phone.swipe("left")),
    "screen is refused": (phone) => wrap(phone, "frame", (frame) => async () => (phone.refuseLooks ? Promise.reject(new Error("refused")) : frame())),
    "the check keeps a pass for a device that left during it": (phone) =>
      wrap(phone, "verify", (verify) => async () => (await verify()) || (phone.radio as { status: { phone: string } }).status.phone === B),
  }
  const caught: Record<string, number> = {}
  for (const [name, sabotage] of Object.entries(sabotages)) {
    const scenes = name === "the check keeps a pass for a device that left during it" ? repros().slice(0, 1) : matrix(WAYS, ["visible"], ["none"], [21])
    const looks = name === "screen is refused"
    const { problems } = await compare(scenes, looks ? (phone, sim) => (sabotage(phone, sim), (phone.refuseLooks = true)) : sabotage)
    caught[name] = problems.length
  }
  console.log(`sabotages caught: ${JSON.stringify(caught)}`)
  for (const [name, count] of Object.entries(caught)) expect([name, count > 0]).toEqual([name, true])
}, 900_000)
