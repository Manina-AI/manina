/**
 * The iPhone driver of this checkout against main's, through the server's own routes (`MANINA_DIFF=1 bun test
 * apps/server/test/differential.main.test.ts`; `MANINA_DIFF_REF` picks main's commit, origin/main by default). Main's
 * `packages/core/src` is taken from git into `packages/core/.cache/differential/<commit>/` (beside that package's
 * own dependencies). Each side's `IPhone` runs the same simulated phone (`packages/core/test/iphone-sim.ts`, with a
 * clock that only moves when it waits), behind `createApp`, and each command is the HTTP request the CLI sends.
 *
 * What is compared is the effect on the phone: the text each Bluetooth device took and what the field shows (the
 * simulated keyboard types pinyin into Chinese), where a tap landed and how many clicks there were, where a press
 * went down and for how long, where a drag started and ended, which way and how far a flick went, what reached a
 * device that is not the phone, which devices were turned away, and whether a request came back at all (a held
 * phone answers others with 409 busy). Upright on a pointer connected upright, both must answer the same and send
 * the same reports. Everywhere, where main's effect was the one asked for, this one's must be too; this one never
 * types, clicks or flicks into a device that does not mirror, never acts and then refuses, and never does the wrong
 * thing where main refused. The round 16 test runs each sequence of that review upright on main beside it sideways
 * here (`round16`). The last test breaks this driver on purpose in fourteen ways, and the comparison must catch
 * each. `MANINA_DIFF_DUMP=FILE` appends each scene's outcome on both sides to FILE, one JSON line each, to compare
 * two versions of this driver.
 */
import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"
import { appendFileSync, existsSync, mkdirSync, mkdtempSync } from "node:fs"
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
  /** What the field on the phone gained (the simulated keyboard's), and what reached a device that is not the phone. */
  wrote: string
  pointerB: number
  /** Devices turned away for good. */
  denied: number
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
  /** The pointer connected before mirroring started: which way it connected is not known. */
  unknownLink?: boolean
  /** Whether the device is turned away must be as on main (where the check ran on no sideways picture). */
  sameDenial?: boolean
}
type Hooks = {
  visible?: (x: number, y: number) => void
  onInput?: (line: string) => void
  paint?: (picture: { width: number; height: number; data: Uint8Array }) => void
  /** The phone's own read of the screen (the keyboard), and the server's (a label). */
  onRead?: () => void
  onReadText?: () => void
}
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
    onRead: () => hooks.onRead?.(),
  })
  const { sim, sent, clicks, presses, pressed, flicks, drags, typed, elsewhere, keyboard, denied } = made
  const phone = made.phone as Record<string, any>
  sim.connected = connected
  Object.assign(phone.link as object, { before: connected, way: connected })
  if (scene.unknownLink) phone.link = undefined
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
    readText: async (view) => (hooks.onReadText?.(), [label(view)]),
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
  const from = {
    sent: sent.length, clicks: clicks.length, presses: presses.length, pressed: pressed.length, flicks: flicks.length, drags: drags.length,
    a: (typed[A] ?? "").length, b: (typed[B] ?? "").length, field: keyboard.field.length, elsewhere: elsewhere.length, denied: denied.length,
  }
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
    wrote: keyboard.field.slice(from.field),
    pointerB: elsewhere.slice(from.elsewhere).filter((line) => /^(click|press|flick)/.test(line)).length,
    denied: denied.length - from.denied,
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
  else if (command === "type han" && effect.wrote !== "你好") why = `wrote "${effect.wrote}"`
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
  const acted = (o: Outcome) => o.effect.clicks > 0 || o.effect.presses > 0 || o.effect.drag || o.effect.flick || o.effect.typedA || o.effect.typedB || o.effect.pointerB
  if (mine.effect.typedB && !main.effect.typedB) return `this typed "${mine.effect.typedB}" into another device`
  if (mine.effect.pointerB && !main.effect.pointerB) return `this clicked, pressed or flicked ${mine.effect.pointerB}× on another device`
  if (scene.sameDenial && Boolean(mine.effect.denied) !== Boolean(main.effect.denied)) return `main ${main.effect.denied ? "turned the device away" : "kept the device"}, this did not`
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
  // the tap's first picture is taken), the picture after it 40 ms late; a helper started again would take 11 s.
  for (const when of ["as the pointer arrives", "on the tap's first picture"] as const)
    scenes.push({
      name: `r14.4/15.4 the same phone connects again ${when}, the picture after it late`,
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
            if (done || !now || !phone.connected) return
            done = true
            const radio = phone.radio as { status: { connects: number } }
            radio.status.connects++
            made.sim.delayNext = 40
            phone.connected(radio)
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

/** The keyboard and pointer go to `who` from now on: the radio says so, and the simulated phone delivers there. */
const listen = (made: Made, phone: Record<string, any>, who: string) => void ([(phone.radio as { status: { phone: string } }).status.phone, made.sim.receiver] = [who, who])
const armed = (made: Made) => Boolean((made as { armed?: boolean }).armed)

/**
 * Round 16's sequences, each with its upright counterpart (the same events at the same step, the phone upright
 * throughout) and what that is on main: "a", main upright protects and so must this sideways; "b", main upright fails
 * the same way (a limit of both, not of this change); "c", the phone is upright or the connection fine, and main does
 * it (this must too).
 */
function round16(): { finding: string; kind: "a" | "b" | "c"; upright: Scene; sideways: Scene }[] {
  const rows: ReturnType<typeof round16> = []
  // 1: B listens; A takes over as the check's motion probe begins (its 7th home sideways; upright, main's first) and
  // B again at its last home (sideways the 8th; upright the 3rd, the last before main's check looks the last time).
  const switching = (from: number, back: number): Pick<Scene, "before" | "hook"> => ({
    before: async (made, phone) => listen(made, phone, B),
    hook: (made, phone) => {
      let homes = 0
      return { onInput: (line) => void (armed(made) && line === "home" && ++homes && (homes === from ? listen(made, phone, A) : homes === back && listen(made, phone, B))) }
    },
  })
  rows.push({
    finding: "1 another device passes the check",
    kind: "a",
    upright: { name: "r16.1 upright", ways: ["upright", "upright"], command: "type", ...switching(1, 3) },
    sideways: { name: "r16.1 sideways", ways: ["topLeft", "sideways"], command: "type", ...switching(7, 8) },
  })
  // 2: A checked; B takes over right after: in the keyboard's read (type), in the last read of the label (tap
  // --text, 960 x 540 sideways with a 34 px pointer; upright at the usual size), after the last look that tells which way (sideways: the gesture's
  // second home; upright, where main has no such look, its first).
  const verified: Scene["before"] = async (_made, phone) => void (await phone.verify())
  for (const [command, sideways] of [["type", {}], ["tap text", { across: 34, exact: true, sideSize: [960, 540] as [number, number], target: [480, 270] as [number, number] }]] as const) {
    const hook: Scene["hook"] = (made, phone) => {
      let moved = false
      return {
        onInput: (line) => void (armed(made) && line.startsWith("move ") && (moved = true)),
        onRead: () => void (armed(made) && command === "type" && listen(made, phone, B)),
        onReadText: () => void (armed(made) && command === "tap text" && moved && listen(made, phone, B)),
      }
    }
    rows.push({
      finding: `2 another device after the check: ${command}`,
      kind: "b",
      upright: { name: `r16.2 upright ${command}`, ways: ["upright", "upright"], command, before: verified, hook, ...(command === "tap text" ? { exact: true, target: [240, 520] } : {}) },
      sideways: { name: `r16.2 sideways ${command}`, ways: ["topLeft", "sideways"], command, before: verified, hook, ...sideways },
    })
  }
  for (const command of ["swipe", "back"] as const) {
    const after = (n: number): Scene["hook"] => (made, phone) => {
      let homes = 0
      return { onInput: (line) => void (armed(made) && line === "home" && ++homes === n && listen(made, phone, B)) }
    }
    rows.push({
      finding: `2 another device after the check: ${command}`,
      kind: "b",
      upright: { name: `r16.2 upright ${command}`, ways: ["upright", "upright"], command, before: verified, hook: after(1) },
      sideways: { name: `r16.2 sideways ${command}`, ways: ["topLeft", "sideways"], command, before: verified, hook: after(2) },
    })
  }
  // 3: turned over (the picture the same size) once the check passed, right before the move toward the place:
  // sideways after the last look that tells which way (the 6th move), upright at main's first.
  for (const command of ["tap", "press", "drag"] as const) {
    const over = (n: number, to: Turn): Scene["hook"] => (made, phone) => {
      let moves = 0
      return { onInput: (line) => void (armed(made) && phone.checked && line.startsWith("move ") && moves++ === n && (made.sim.turn = to)) }
    }
    rows.push({
      finding: `3 turned over before the move: ${command}`,
      kind: "b",
      upright: { name: `r16.3 upright ${command}`, ways: ["upright", "upright"], command, before: verified, hook: over(0, "upsideDown") },
      sideways: { name: `r16.3 sideways ${command}`, ways: ["topLeft", "sideways"], command, target: [780, 288], hook: over(5, "topRight") },
    })
  }
  // 4: checked upright, a sideways picture read, upright again on the same connection, then no picture: the video
  // helper stops answering, or stops.
  for (const command of ["home", "back"] as const)
    for (const fault of ["silent", "helperGone"] as const) {
      const scene: Scene = {
        name: `r16.4 a sideways picture read, upright again, video ${fault}: ${command}`,
        ways: ["upright", "upright"],
        command,
        meanwhile: command,
        before: async ({ sim }, phone, request) => {
          await phone.verify()
          ;[sim.turn, sim.size] = ["topLeft", [1040, 480]]
          await request("screen")
          ;[sim.turn, sim.size] = ["upright", [480, 1040]]
          sim[fault] = true
        },
      }
      rows.push({ finding: `4 an old sideways picture, no new one: ${command}, ${fault}`, kind: "c", upright: scene, sideways: scene })
    }
  // 5: connected sideways before mirroring (the way not known), a helper started again would take more than 10 s:
  // `screen`, then `tap` the middle. And: connected sideways (known), the same phone connects again at the aim's
  // looks, twice, each of its first pictures after 1.1 s.
  const unknown: Scene = {
    name: "r16.5 connected before mirroring, tap the middle",
    ways: ["topLeft", "sideways"],
    command: "tap",
    across: 28,
    exact: true,
    target: [520, 240],
    unknownLink: true,
    before: async (_made, _phone, request) => void (await request("screen")),
    hook: (made) => {
      made.phone.makeRadio = () => ({ status: { phone: A, ready: false, connects: 1 }, deny: () => {}, stop: async () => {}, accept: () => {} })
      return {}
    },
  }
  rows.push({ finding: "5 the way it connected not known", kind: "c", upright: unknown, sideways: unknown })
  const again: Scene = {
    name: "r16.5 the same phone connects again at the aim's looks, its pictures 1.1 s late",
    ways: ["topLeft", "sideways"],
    command: "tap",
    across: 28,
    exact: true,
    target: [520, 240],
    before: verified,
    hook: (made, phone) => {
      let times = 0
      return {
        visible: (x, y) => {
          if (!armed(made) || times === 2 || Math.hypot(x - 520, y - 240) > 30) return
          times++
          const radio = phone.radio as { status: { connects: number } }
          radio.status.connects++
          made.sim.delayNext = 1100
          phone.connected?.(radio)
        },
      }
    },
  }
  rows.push({ finding: "5 the same phone connects again", kind: "c", upright: again, sideways: again })
  // 6: connected sideways, upright now (a picture read), the pointer hidden before the first check: main turns the
  // device away. And connected before mirroring, sideways, `type` first: main turns it away too.
  const upright: Scene = {
    name: "r16.6 connected sideways, upright now, the pointer hidden: type",
    ways: ["topLeft", "sideways"],
    command: "type",
    sameDenial: true,
    before: async ({ sim }, phone) => {
      ;[sim.turn, sim.size] = ["upright", [480, 1040]]
      await phone.frame()
      sim.hidden = true
    },
  }
  rows.push({ finding: "6 the check on upright pictures", kind: "c", upright, sideways: upright })
  const first: Scene = { name: "r16.6 connected before mirroring, sideways, type first", ways: ["topLeft", "sideways"], command: "type", unknownLink: true, sameDenial: true }
  rows.push({ finding: "6 the check before any picture", kind: "c", upright: first, sideways: first })
  return rows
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
    if (process.env.MANINA_DIFF_DUMP && !sabotage) appendFileSync(process.env.MANINA_DIFF_DUMP, JSON.stringify({ scene: scene.name, main: [main.answer, main.right], mine: [mine.answer, mine.right, mine.why], problem }) + "\n")
    if (problem) problems.push(`${scene.name}: ${problem}`)
    else if (main.right && mine.right) tally.same++
    else if (mine.right) tally.better++
    else if (main.answer === "ok") tally.mainWrong++
    else tally.both++
  }
  return { problems, tally }
}

test.skipIf(!on)("through the routes, this iPhone driver does what main's does upright, and at least that sideways, by effect", async () => {
  const sideways = round16().filter((row) => row.kind !== "b").map((row) => row.sideways)
  const { problems, tally } = await compare([...matrix(), ...repros(), ...sideways])
  console.log(`differential: ${JSON.stringify(tally)}, problems: ${problems.length}`)
  expect(problems).toEqual([])
}, 1_800_000)

test.skipIf(!on)("round 16: each sequence upright on main, and sideways here, at least as safe", async () => {
  const Main = await mainIPhone()
  const { IPhone: This } = await import("../../../packages/core/src/device/iphone/phone.ts")
  const said = (o: Outcome) =>
    `${o.answer}${o.effect.typedA ? ` typed "${o.effect.typedA}"` : ""}${o.effect.typedB ? ` B got "${o.effect.typedB}"` : ""}${o.effect.pointerB ? ` B got ${o.effect.pointerB} click/press/flick` : ""}` +
    `${o.effect.denied ? " turned away" : ""}${o.right ? " (done)" : o.answer === "ok" ? ` (${o.why})` : ""}`
  const harm = (o: Outcome) => Boolean(o.effect.typedB || o.effect.pointerB || (o.answer === "ok" && !o.right))
  const rows: string[] = []
  const wrong: string[] = []
  for (const row of round16()) {
    const main = await run(Main, "main", row.upright)
    const mine = await run(This, "this", row.sideways)
    rows.push(`${row.finding} | ${row.kind} | main upright: ${said(main)} | this sideways: ${said(mine)}`)
    // (a) and (c): main upright does it or refuses unharmed, and so must this. (b): main upright does harm, and this
    // does no more than that.
    const denial = row.sideways.sameDenial && Boolean(main.effect.denied) !== Boolean(mine.effect.denied)
    if (row.kind !== "b" && (harm(main) || harm(mine) || (main.right && !mine.right) || denial)) wrong.push(rows.at(-1)!)
    if (row.kind === "b" && !harm(main)) wrong.push(`${rows.at(-1)!}: main upright is not harmed, so this is not a shared limit`)
  }
  console.log(`round 16:\n${rows.join("\n")}`)
  expect(wrong).toEqual([])
}, 600_000)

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
