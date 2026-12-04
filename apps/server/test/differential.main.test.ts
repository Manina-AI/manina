/**
 * The iPhone driver of this checkout against main's, through the server's own routes (`MANINA_DIFF=1 bun test
 * apps/server/test/differential.main.test.ts`; `MANINA_DIFF_REF` picks main's commit, origin/main by default). Main's
 * `packages/core/src` is taken from git into `packages/core/.cache/differential/<commit>/` (beside that package's
 * own dependencies). Each side's `IPhone` runs the same simulated phone (`packages/core/test/iphone-sim.ts`, with a
 * clock that only moves when it waits), behind `createApp`, and each command is the HTTP request the CLI sends.
 *
 * What is compared is the effect on the phone: the text each Bluetooth device took, where a tap landed and how
 * many clicks there were, where a press went down and for how long, where a drag started and ended, which way and
 * how far a flick went, and whether a request came back at all (a held phone answers others with 409 busy). Upright
 * on a pointer connected upright, both must answer the same and send the same reports. Everywhere, where main's
 * effect was the one asked for, this one's must be too; this one never types into a device that does not mirror,
 * never acts and then refuses, and never does the wrong thing where main refused. The last test breaks this driver
 * on purpose in fourteen ways, and the comparison must catch each.
 */
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Actor, Seen } from "@manina/core"
import { createApp } from "../src/index.ts"
import { simulate, type Turn } from "../../../packages/core/test/iphone-sim.ts"

const on = process.env.MANINA_DIFF === "1"
const root = join(import.meta.dir, "../../..")
const core = join(root, "packages/core")
const clock = { now: 0 }
let sleep: ReturnType<typeof spyOn> | undefined
beforeAll(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-diff-"))
  sleep = spyOn(Bun, "sleep").mockImplementation(async (ms: number | Date) => void (clock.now += Number(ms)))
})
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
type Seen0 = "visible" | "rect" | "after 3 s" | "none"
const SEEN: Seen0[] = ["visible", "rect", "after 3 s", "none"]
type Fault = "none" | "late first frame" | "video helper exits" | "other device in pairing" | "screen first"
const FAULTS: Fault[] = ["none", "late first frame", "video helper exits", "other device in pairing", "screen first"]
/** How wide the pointer shows, in pixels: as in these tests, and as reviewers' simulations drew it. */
const DISCS = [21, 28]
const A = "aa:bb:cc:dd"
const B = "bb:bb:bb:bb"

type Made = Awaited<ReturnType<typeof simulate>>
type Effect = {
  typedA: string
  typedB: string
  clicks: number
  click?: [number, number]
  presses: number
  press?: [number, number]
  pressMs?: number
  drag?: { from: [number, number]; to: [number, number] }
  flick?: { from: [number, number]; to: [number, number] }
}
type Outcome = { answer: string; hid: string[]; effect: Effect; right: boolean; why?: string }
type Scene = {
  name: string
  ways: Ways
  command: Command
  seen?: Seen0
  across?: number
  /** The first move lands where it is sent (no acceleration), as reviewers' simulations had it. */
  exact?: boolean
  sideSize?: [number, number]
  target?: [number, number]
  /** Done before the command, the pointer showing: `request` sends a command as the CLI does. */
  before?: (made: Made, phone: Record<string, any>, request: (command: Command) => Promise<string>) => Promise<void>
  /** Hooks the scene gives the simulated phone. */
  hook?: (made: Made, phone: Record<string, any>) => Hooks
  /** Another request of this kind sent while the command runs: its answer is part of the outcome. */
  meanwhile?: Command
}
type Hooks = { visible?: (x: number, y: number) => void; onInput?: (line: string) => void; paint?: (picture: { width: number; height: number; data: Uint8Array }) => void }
type Sabotage = (phone: Record<string, any>, made: Made) => void
const clockNow = () => clock.now

async function run(IPhone: { prototype: object }, side: "main" | "this", scene: Scene, sabotage?: Sabotage): Promise<Outcome> {
  clock.now = 0
  const [turn, connected] = scene.ways
  let setup = true
  const seen = scene.seen ?? "visible"
  let hooks: Hooks = {}
  const visible = (x: number, y: number, _look: number, now: number) => {
    hooks.visible?.(x, y)
    return setup || seen === "visible" || (seen === "rect" && !(x >= 205 && x <= 275 && y >= 175 && y <= 325)) || (seen === "after 3 s" && now < 3000)
  }
  const made = await simulate(IPhone, turn, {
    clock,
    visible,
    goesHome: true,
    exact: scene.exact,
    across: scene.across ?? 21,
    sideSize: scene.sideSize,
    onInput: (line) => hooks.onInput?.(line),
    paint: (picture) => hooks.paint?.(picture),
  })
  const { sim, sent, clicks, presses, pressed, flicks, drags, typed } = made
  const phone = made.phone as Record<string, any>
  sim.connected = connected
  ;(phone.link as { way: string }).way = connected
  hooks = scene.hook?.(made, phone) ?? {}
  if (side === "this") sabotage?.(phone, made)
  const [w, h] = sim.size
  const target: [number, number] = scene.target ?? (turn === "upright" ? [100, 300] : [w * 0.75, h * 0.6])
  const end: [number, number] = [target[0], target[1] - h * 0.15]
  // The server, as the CLI reaches it: this phone the one picked, a label read where the target is.
  const label = (view: { width: number; height: number; frameWidth: number; frameHeight: number }): Seen => {
    const [sx, sy] = [view.width / view.frameWidth, view.height / view.frameHeight]
    const [x, y] = [Math.round(target[0] * sx), Math.round(target[1] * sy)]
    return { text: "Open", x, y, left: x - Math.round(28 * sx), right: x + Math.round(28 * sx), top: y - Math.round(28 * sy), bottom: y + Math.round(28 * sy) }
  }
  const actor = {
    id: "diff",
    act: async () => {
      throw new Error("no runs here")
    },
    locate: async ({ shot }: { shot: { width: number; height: number; frameWidth: number; frameHeight: number } }) => ({
      point: { x: (target[0] * shot.width) / shot.frameWidth, y: (target[1] * shot.height) / shot.frameHeight },
      on_screen: true,
      present_prob: 0.9,
    }),
  } as unknown as Actor
  const device = (phone as { unaided(): any }).unaided()
  const { app } = createApp({
    token: "t",
    pickOne: async () => ({ phone: "iphone", device }),
    pickDevice: async () => device,
    resolveBrain: () => ({ actor }) as never,
    readText: async (view) => [label(view)],
  })
  const call = async (method: string, path: string, body?: object): Promise<string> => {
    const answer = await app.request(path, { method, headers: { Authorization: "Bearer t", "Content-Type": "application/json" }, body: body && JSON.stringify(body) })
    if (answer.status === 200) return "ok"
    const { code } = (await answer.json().catch(() => ({}))) as { code?: string }
    return code ?? String(answer.status)
  }
  const request = (command: Command): Promise<string> => {
    if (command === "screen") return call("GET", "/phones/screen")
    if (command === "find") return call("POST", "/find", { what: "the button" })
    if (command === "type") return call("POST", "/phones/act", { op: "type", text: "hello" })
    if (command === "type han") return call("POST", "/phones/act", { op: "type", text: "你好" })
    if (command === "tap") return call("POST", "/phones/act", { op: "tap", x: Math.round(target[0]), y: Math.round(target[1]) })
    if (command === "tap text") return call("POST", "/phones/act", { op: "tap", text: "Open" })
    if (command === "press") return call("POST", "/phones/act", { op: "press", x: Math.round(target[0]), y: Math.round(target[1]), ms: 800 })
    if (command === "drag") return call("POST", "/phones/act", { op: "drag", x: Math.round(target[0]), y: Math.round(target[1]), toX: Math.round(end[0]), toY: Math.round(end[1]), hold: 300 })
    if (command === "swipe") return call("POST", "/phones/act", { op: "swipe", direction: "up" })
    if (command === "home") return call("POST", "/phones/act", { op: "home" })
    return call("POST", "/phones/act", { op: "back" })
  }
  await scene.before?.(made, phone, request)
  setup = false
  ;(made as { armed?: boolean }).armed = true
  const from = { sent: sent.length, clicks: clicks.length, presses: presses.length, pressed: pressed.length, flicks: flicks.length, drags: drags.length, a: (typed[A] ?? "").length, b: (typed[B] ?? "").length }
  // A request that does not come back (a video helper that never answers) hangs; one sent meanwhile is answered.
  const hung = new Promise<string>((done) => setTimeout(() => done("hung"), 1250))
  const sending = request(scene.command)
  let answer = await Promise.race([sending, hung])
  const effect: Effect = {
    typedA: (typed[A] ?? "").slice(from.a),
    typedB: (typed[B] ?? "").slice(from.b),
    clicks: clicks.length - from.clicks,
    click: clicks.length > from.clicks ? clicks.at(-1) : undefined,
    presses: presses.length - from.presses,
    press: presses.length > from.presses ? presses.at(-1) : undefined,
    pressMs: pressed.length > from.pressed ? pressed.at(-1) : undefined,
    drag: drags.length > from.drags ? drags.at(-1) : undefined,
    flick: flicks.length > from.flicks ? flicks.at(-1) : undefined,
  }
  // Sent while the command still holds the phone, or after it: what it is answered is part of the outcome.
  if (scene.meanwhile) {
    const other = await Promise.race([request(scene.meanwhile), new Promise<string>((done) => setTimeout(() => done("hung"), 1250))])
    if (other !== "ok") answer = answer === "ok" ? `meanwhile ${other}` : answer
  }
  const near = (p: [number, number] | undefined, q: [number, number]) => Boolean(p) && Math.hypot(p![0] - q[0], p![1] - q[1]) <= 30
  const command = scene.command
  const [W, H] = [w, h]
  let why: string | undefined
  if (answer !== "ok") why = `refused (${answer})`
  else if (effect.typedB) why = "typed into another device"
  else if (command === "type" && effect.typedA !== "hello") why = `typed "${effect.typedA}"`
  else if (command === "type han" && !effect.typedA.includes("nihao")) why = `typed "${effect.typedA}"`
  else if (["screen", "find", "type", "type han"].includes(command) && (effect.clicks || effect.presses || effect.flick)) why = "touched the screen"
  else if ((command === "tap" || command === "tap text") && (effect.clicks !== 1 || effect.presses !== 0 || !near(effect.click, target))) why = `clicked ${effect.clicks}× at ${effect.click?.map(Math.round)}`
  else if (command === "press" && (effect.presses !== 1 || effect.clicks !== 0 || effect.pressMs !== 800 || !near(effect.press, target))) why = `pressed ${effect.presses}× for ${effect.pressMs} ms at ${effect.press?.map(Math.round)}, ${effect.clicks} clicks`
  else if (command === "drag" && !(effect.clicks === 0 && effect.drag && near(effect.drag.from, target) && near(effect.drag.to, end)))
    why = `dragged ${effect.drag ? `${effect.drag.from.map(Math.round)} to ${effect.drag.to.map(Math.round)}` : "nowhere"}, ${effect.clicks} clicks`
  else if (command === "swipe" && !(effect.clicks === 0 && effect.flick && effect.flick.from[1] - effect.flick.to[1] >= 60)) why = "swipe not up"
  else if (command === "home" && !(effect.clicks === 0 && effect.flick && effect.flick.from[1] > 0.8 * H && effect.flick.from[1] - effect.flick.to[1] >= 60)) why = "home not up from the bottom"
  else if (command === "back" && !(effect.clicks === 0 && effect.flick && effect.flick.from[0] < 0.1 * W && effect.flick.to[0] - effect.flick.from[0] >= 60)) why = "back not right from the left edge"
  void sending.catch(() => {})
  return { answer, hid: sent.slice(from.sent), effect, right: !why, why }
}

/** What is wrong with this driver's outcome against main's, if anything. */
function judge(scene: Scene, main: Outcome, mine: Outcome): string | undefined {
  const acted = (o: Outcome) => o.effect.clicks > 0 || o.effect.presses > 0 || o.effect.drag || o.effect.flick || o.effect.typedA || o.effect.typedB
  if (mine.effect.typedB && !main.effect.typedB) return `this typed "${mine.effect.typedB}" into another device`
  if (mine.answer !== "ok" && mine.answer !== "hung" && acted(mine) && !(main.answer === mine.answer && acted(main))) return `this refused (${mine.answer}) after acting`
  if (main.right && !mine.right) return `main did it, this did not: ${mine.why}`
  if (!main.right && main.answer !== "ok" && mine.answer === "ok" && !mine.right) return `main refused, this did it wrong: ${mine.why}`
  const [turn, connected] = scene.ways
  if (turn === "upright" && connected === "upright" && !scene.before && !scene.hook) {
    if (mine.answer !== main.answer || mine.hid.join("\n") !== main.hid.join("\n")) {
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
            const before: Scene["before"] = async ({ sim }, phone, request) => {
              if (fault === "late first frame") sim.firstFrameAt = 200
              if (fault === "screen first") await request("screen")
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

/** The reviewers' repros of rounds 14 and 15, as scenes. */
function repros(): Scene[] {
  const scenes: Scene[] = []
  // 14.1: sideways, `type hello`; at 5.2 s B takes the keyboard while A still mirrors (main: 409, nothing typed).
  scenes.push({
    name: "r14.1 another device takes the keyboard during the check",
    ways: ["topLeft", "sideways"],
    command: "type",
    hook: ({ sim }, phone) => ({
      visible: () => {
        if (clockNow() >= 5200 && sim.receiver === A) [(phone.radio as { status: { phone: string } }).status.phone, sim.receiver] = [B, B]
      },
    }),
  })
  // 15.1: the same, B taking it as the check's last `home` goes out.
  scenes.push({
    name: "r15.1 another device takes the keyboard on the check's last home",
    ways: ["topLeft", "sideways"],
    command: "type",
    hook: ({ sim }, phone) => ({
      onInput: (line) => {
        if (line === "home" && clockNow() >= 5000 && sim.receiver === A) [(phone.radio as { status: { phone: string } }).status.phone, sim.receiver] = [B, B]
      },
    }),
  })
  // 14.2: sideways, back upright, the same phone connects again upright and `screen` is upright; then the video
  // helper stops: `back` and `home` (main flicks both).
  for (const command of ["back", "home"] as const)
    scenes.push({
      name: `r14.2 upright again after sideways, connected again, then no picture: ${command}`,
      ways: ["topLeft", "sideways"],
      command,
      before: async ({ sim }, phone, request) => {
        await request("screen")
        await request("tap")
        ;[sim.turn, sim.size] = ["upright", [480, 1040]]
        const radio = phone.radio as { status: { connects: number } }
        radio.status.connects++
        sim.connected = "upright"
        phone.connected?.(radio)
        await phone.linking
        await request("screen")
        sim.helperGone = true
      },
    })
  // 14.3: upright only; the video helper answers once, then never: `home` and `back` (main flicks at once, and
  // another request meanwhile is answered).
  for (const command of ["home", "back"] as const)
    scenes.push({
      name: `r14.3 a video helper that stops answering: ${command}`,
      ways: ["upright", "upright"],
      command,
      meanwhile: "back",
      before: async ({ sim }, _phone, request) => {
        await request("screen")
        sim.silent = true
      },
    })
  // 15.3: connected sideways, the picture upright again (read), same connection; the video helper stops answering:
  // `back` (main flicks from the left edge at once).
  scenes.push({
    name: "r15.3 upright again on a sideways connection, a video helper that stops answering: back",
    ways: ["topLeft", "sideways"],
    command: "back",
    meanwhile: "back",
    across: 28,
    before: async ({ sim }, _phone, request) => {
      await request("screen")
      ;[sim.turn, sim.size] = ["upright", [480, 1040]]
      await request("screen")
      sim.silent = true
    },
  })
  // 14.4 / 15.4: sideways, 28 px, `tap` the middle; the same phone connects again (as the pointer arrives, or as
  // the tap's first picture is taken), its callback's picture 40 ms late; a helper started again would take 11 s.
  for (const when of ["as the pointer arrives", "on the tap's first picture"] as const)
    scenes.push({
      name: `r14.4/15.4 the same phone connects again ${when}, its callback late`,
      ways: ["topLeft", "sideways"],
      command: "tap",
      across: 28,
      exact: true,
      target: [520, 240],
      before: async (_made, phone) => void (await phone.verify()),
      hook: (made, phone) => {
        let done = false
        let looks = 0
        made.phone.makeRadio = () => ({ status: { phone: A, ready: false, connects: 1 }, deny: () => {}, stop: async () => {}, accept: () => {} })
        return {
          visible: (x, y) => {
            if (!(made as { armed?: boolean }).armed) return
            looks++
            const now = when === "as the pointer arrives" ? Math.hypot(x - 520, y - 240) <= 10 : looks === 1
            if (done || !now || !phone.linked) return
            done = true
            const radio = phone.radio as { status: { connects: number } }
            radio.status.connects++
            made.sim.delayNext = 40
            if (phone.connected) phone.connected(radio)
            else void phone.linked(radio).catch(() => {})
          },
        }
      },
    })
  // 14.5: 960 x 540 sideways, a 34 px pointer, `tap --text` on a label at the middle, both ways, twice.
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
        before: time === 2 ? async (_made, _phone, request) => void (await request("tap text")) : undefined,
      })
  // 15.2: upright only, a button at the middle; after the aim's first move the background above 300 and from 730
  // down changes: tap, tap --text, press, drag (main does all four).
  for (const command of ["tap", "tap text", "press", "drag"] as const)
    scenes.push({
      name: `r15.2 upright, the background changes while the pointer moves: ${command}`,
      ways: ["upright", "upright"],
      command,
      exact: true,
      target: [240, 520],
      before: async (_made, _phone, request) => void (await request("screen")),
      hook: (made) => {
        let moved = false
        return {
          onInput: (line) => void ((made as { armed?: boolean }).armed && line.startsWith("move ") && (moved = true)),
          paint: (picture) => {
            if (!moved) return
            for (let y = 0; y < picture.height; y++) if (y < 300 || y >= 730) picture.data.fill(128, y * picture.width, (y + 1) * picture.width)
          },
        }
      },
    })
  return scenes
}

async function compare(scenes: Scene[], sabotage?: Sabotage) {
  const Main = await mainIPhone()
  const { IPhone: This } = await import("../../../packages/core/src/device/iphone/phone.ts")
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

test.skipIf(!on)("through the routes, this iPhone driver does what main's does upright, and at least that sideways, by effect", async () => {
  const { problems, tally } = await compare([...matrix(), ...repros()])
  console.log(`differential: ${JSON.stringify(tally)}, problems: ${problems.length}`)
  expect(problems).toEqual([])
}, 1_800_000)

test.skipIf(!on)("the comparison catches this driver broken on purpose", async () => {
  const sideways = (phone: Record<string, any>) => phone.seen && phone.seen.width > phone.seen.height
  const wrap = (phone: Record<string, any>, name: string, make: (original: (...args: any[]) => Promise<any>) => (...args: any[]) => Promise<any>) => {
    const original = phone[name].bind(phone)
    phone[name] = make(original)
  }
  const sabotages: Record<string, Sabotage> = {
    // Reviewers': typing dropped sideways; a drag that ends where it began; a long press made 1 ms with a click
    // after it; Chinese typing said done with nothing typed; a command that keeps the phone (others get 409 busy).
    "type drops its text sideways": (phone) => wrap(phone, "type", (type) => async (text) => (sideways(phone) ? undefined : type(text))),
    "a drag goes nowhere": (phone) => {
      let held = false
      wrap(phone, "input", (input) => async (line, ...rest) => {
        if (line === "press") held = true
        if (line === "release") held = false
        return input(held && line.startsWith("move ") ? "move 0 0 10" : line, ...rest)
      })
    },
    "a long press lasts 1 ms, and a click follows it": (phone) =>
      wrap(phone, "input", (input) => async (line, ...rest) => (line.startsWith("press_for ") && sideways(phone) ? (await input("press_for 1", ...rest), input("click", ...rest)) : input(line, ...rest))),
    "Chinese typing says done and types nothing": (phone) => wrap(phone, "type", (type) => async (text) => (/[^\x00-\x7f]/.test(text) ? undefined : type(text))),
    "back keeps the phone (others get 409 busy)": (phone) => wrap(phone, "goBack", () => () => new Promise(() => {})),
    // This checkout's own, one per kind of command.
    "a tap lands 60 px to the right": (phone) => wrap(phone, "tap", (tap) => async (x, y, ...rest) => tap(x + 60, y, ...rest)),
    "tap --text clicks 60 px off the label, unchecked": (phone) => wrap(phone, "tapConfirmed", (confirmed) => async (x, y, size, signal) => confirmed(x + 60, y, size, signal)),
    "a press lands 60 px down": (phone) => wrap(phone, "press", (press) => async (x, y, ...rest) => press(x, y + 60, ...rest)),
    "a swipe goes down": (phone) => wrap(phone, "swipe", (swipe) => async (_direction, ...rest) => swipe("down", ...rest)),
    "home does nothing sideways": (phone) => wrap(phone, "home", (home) => async () => (sideways(phone) ? undefined : home())),
    "back flicks the wrong way": (phone) => wrap(phone, "goBack", () => async () => phone.swipe("left")),
    "screen is refused": (phone) => wrap(phone, "verify", (verify) => async () => (phone.looking ? false : verify())),
    "find taps the screen": (phone) => wrap(phone, "frame", (frame) => async () => (phone.finding ? (await phone.input("click"), frame()) : frame())),
    "the check keeps a pass for a device that left during it": (phone) =>
      wrap(phone, "verify", (verify) => async () => (await verify()) || (phone.radio as { status: { phone: string } }).status.phone === B),
  }
  // Scenes enough for each: the matrix with the pointer showing and nothing going wrong, and the device switch.
  const small = matrix(WAYS, ["visible"], ["none"], [21])
  const caught: Record<string, number> = {}
  for (const [name, sabotage] of Object.entries(sabotages)) {
    let scenes = name.startsWith("the check keeps") ? repros().slice(0, 2) : small
    let wrapped: Sabotage = sabotage
    if (name === "screen is refused") [scenes, wrapped] = [small.filter((s) => s.command === "screen"), (phone, made) => (sabotage(phone, made), (phone.looking = true))]
    if (name === "find taps the screen") [scenes, wrapped] = [small.filter((s) => s.command === "find"), (phone, made) => (sabotage(phone, made), (phone.finding = true))]
    if (name.startsWith("back keeps")) scenes = small.filter((s) => s.command === "back").map((s) => ({ ...s, meanwhile: "screen" as const }))
    caught[name] = (await compare(scenes, wrapped)).problems.length
  }
  console.log(`sabotages caught: ${JSON.stringify(caught)}`)
  for (const [name, count] of Object.entries(caught)) expect([name, count > 0]).toEqual([name, true])
}, 1_800_000)
