import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test"
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Connection } from "@manina/client"
import { VERSION } from "@manina/core"
import type { DeviceInfo, IPhoneStatus } from "@manina/contracts"
import { iphoneChecks } from "../src/doctor.ts"
import { Output } from "../src/output.ts"
import { lookUp, wait } from "../src/phone.ts"

// `tap --text`, `wait`, `drag` and `doctor` against a stand-in server: what they ask it, and what they say.

const dir = mkdtempSync(join(tmpdir(), "manina-cli-look-"))
const piece = (text: string, x: number, y: number) => ({ text, x, y, left: x - 10, top: y - 10, right: x + 10, bottom: y + 10 })
/** What the screen reads, one list per look: the last one stays. */
let looks: ReturnType<typeof piece>[][] = []
let acted: unknown[] = []
/** What the stand-in server answers a POST /phones/act with: a status other than 200 makes it a refusal. */
let actReply: { status?: number; [key: string]: unknown } = {}
let iphone: Partial<IPhoneStatus> = {}
/** What the iPhone's status becomes once a screen read is refused: the check made while holding it may change it. */
let afterRefusal: Partial<IPhoneStatus> | undefined
let devices: DeviceInfo[] | undefined
let statusUnavailable = false
let reads: (string | null)[] = []
let readDelay = 0
let readFailure: { code: string; stage: string; error: string } | undefined
/** The picture `GET /iphone/frame` answers with. */
let frame = new Uint8Array([0xff, 0xd8, 0xff])
let server: ReturnType<typeof Bun.serve>

beforeAll(() => {
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/health") return Response.json({ version: VERSION })
    if (url.pathname === "/phones/screen") {
      reads.push(url.searchParams.get("phone"))
      if (readFailure) {
        if (afterRefusal) iphone = { ...iphone, ...afterRefusal }
        return Response.json(readFailure, { status: 409 })
      }
      const text = looks.length > 1 ? looks.shift()! : looks[0] ?? []
      if (readDelay) await Bun.sleep(readDelay)
      return Response.json({ phone: "iphone", name: "test", width: 720, height: 1560, picture: "YWJj", text: url.searchParams.get("text") ? text : undefined })
    }
    if (url.pathname === "/phones/act") {
      acted.push(await request.json())
      const { status = 200, ...reply } = actReply
      return Response.json(status === 200 ? { ok: true, phone: "iphone", ...reply } : reply, { status })
    }
    if (url.pathname === "/devices") return Response.json({ devices: devices ?? [{ id: "iphone", platform: "iphone", name: "test", state: iphone.mirroring ? "device" : "not mirroring" }], problems: [] })
    if (url.pathname === "/iphone/frame") return new Response(frame, { headers: { "Content-Type": "image/jpeg" } })
    if (url.pathname === "/iphone" && statusUnavailable) return Response.json({ error: "status unavailable" }, { status: 503 })
    if (url.pathname === "/iphone") return Response.json({ bluetooth: "powered on", advertising: true, paired: true, keyboard: true, stage: "", mirroring: true, model: "iPhone16,2", phoneIp: null, pairingSeconds: 0, ...iphone })
    if (url.pathname === "/auth") return Response.json({ providers: [{ id: "manina", name: "Manina", connected: true, models: 1 }], config: {} })
    if (url.pathname === "/account") return Response.json({ env: "live", balanceMicroUsd: 0, freeCredit: { remainingMicroUsd: 760_000 } })
    return Response.json({ error: "not here" }, { status: 404 })
  } })
  writeFileSync(join(dir, "server.json"), JSON.stringify({ port: server.port, pid: process.pid, version: VERSION, token: "test" }))
})
afterAll(async () => {
  await server.stop(true)
  rmSync(dir, { recursive: true, force: true })
})
beforeEach(() => {
  looks = []
  acted = []
  actReply = {}
  iphone = {}
  devices = undefined
  statusUnavailable = false
  reads = []
  readDelay = 0
  readFailure = undefined
  afterRefusal = undefined
})

async function manina(...args: string[]) {
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, "../src/index.ts"), ...args], {
    env: { ...process.env, MANINA_CONFIG_DIR: dir, DO_NOT_TRACK: "1" }, stdout: "pipe", stderr: "pipe",
  })
  const [code, out, err] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  return { code, out, err }
}

test("a label is the piece of text that is it, else the pieces that have it in them; case, width and spaces aside", () => {
  const seen = [piece("通用", 1, 1), piece("General >", 2, 2), piece("Wi-Fi", 3, 3), piece("Ｗｉ－Ｆｉ Settings", 4, 4)]
  expect(lookUp(seen, "general").map((s) => s.x)).toEqual([2])
  expect(lookUp(seen, "wi-fi").map((s) => s.x)).toEqual([3])
  expect(lookUp(seen, "WiFi")).toEqual([])
  expect(lookUp(seen, "通 用").map((s) => s.x)).toEqual([1])
  expect(lookUp(seen, "  ")).toEqual([])
})

test("tap --text is one request: the server reads, checks and taps; the CLI says what it tapped or why not", async () => {
  actReply = { ok: true, phone: "iphone", text: "设置", x: 607, y: 458 }
  const tapped = await manina("tap", "--text", "设置", "--json")
  expect(tapped.code).toBe(0)
  expect(JSON.parse(tapped.out)).toEqual({ status: "ok", data: { ok: true, phone: "iphone", text: "设置", x: 607, y: 458 } })
  expect(acted).toEqual([{ op: "tap", text: "设置" }])
  // nothing is read off the screen by the CLI: a read and a tap in separate requests could see different pages
  expect(reads).toEqual([])
  expect((await manina("tap", "--text", "设置")).out).toContain('tapped "设置" at 607 458')

  acted = []
  actReply = { status: 422, error: '"Open" left the screen right before the tap, and nothing was tapped: look with `manina screen FILE --text`' }
  const gone = await manina("tap", "--text=Open", "--phone", "iphone")
  expect([gone.code, acted]).toEqual([1, [{ op: "tap", text: "Open", phone: "iphone" }]])
  expect(gone.err).toContain("nothing was tapped")
  // A place and a label at once, or no label, is not a tap.
  acted = []
  expect((await manina("tap", "1", "2", "--text", "Done")).code).toBe(1)
  expect((await manina("tap", "--text")).code).toBe(1)
  expect((await manina("tap", "--text", "  ")).code).toBe(1)
  expect(acted).toEqual([])
})

test("wait looks until the text is there, or gone, and says what to do when time is up", async () => {
  // Looking again is not paused here (it is 700 ms in the command line), so the looks it takes cost no time.
  const api = new Connection({ url: `http://127.0.0.1:${server.port}`, token: "test" })
  const printed = spyOn(console, "log").mockImplementation(() => {})
  try {
    looks = [[], [piece("Loading", 1, 1)], [piece("Tokyo 14°", 360, 300)]]
    await wait(api, new Output(true), ["tokyo"], 0)
    expect(JSON.parse(printed.mock.calls[0]![0]).data).toMatchObject({ phone: "iphone", text: "Tokyo 14°", x: 360, y: 300 })
    expect(looks).toHaveLength(1)

    looks = [[piece("Loading", 1, 1)], []]
    await wait(api, new Output(false), ["Loading", "--gone"], 0)
    expect(printed.mock.calls[1]![0]).toContain('"Loading" is gone')
    expect(printed).toHaveBeenCalledTimes(2)
  } finally {
    printed.mockRestore()
  }

  looks = [[piece("Loading", 1, 1)]]
  const late = await manina("wait", "Tokyo", "--timeout", "0.2")
  expect(late.code).toBe(1)
  expect(late.err).toContain("after 0.2 s")
  expect(late.err).toContain("--timeout")
  for (const wrong of [["wait"], ["wait", "x", "--timeout", "0"], ["wait", "x", "--timeout", "121"], ["wait", "x", "--for", "3"]]) {
    expect((await manina(...wrong)).code).toBe(1)
  }
})

test("wait cannot succeed from a late poll or a slow OCR response", async () => {
  looks = [[], [piece("Ready", 1, 1)]]
  const late = await manina("wait", "Ready", "--timeout", "0.1", "--json")
  expect([late.code, JSON.parse(late.out).status, reads]).toEqual([1, "error", [null]])
  readDelay = 300
  const slow = await manina("wait", "Ready", "--timeout", "0.1", "--json")
  expect([slow.code, JSON.parse(slow.out).status]).toEqual([1, "error"])
})

test("drag sends both places and the hold; anything but four places is refused", async () => {
  expect((await manina("drag", "660", "216", "660", "900")).code).toBe(0)
  expect((await manina("drag", "1", "2", "3", "4", "--hold", "800")).code).toBe(0)
  expect(acted).toEqual([
    { op: "drag", x: 660, y: 216, toX: 660, toY: 900 },
    { op: "drag", x: 1, y: 2, toX: 3, toY: 4, hold: 800 },
  ])
  for (const wrong of [["drag", "1", "2", "3"], ["drag", "1", "2", "3", "4", "5"], ["drag", "1", "2", "3", "-4"], ["drag", "1", "2", "3", "4", "--for", "800"]]) {
    expect((await manina(...wrong)).code).toBe(1)
  }
  expect(acted).toHaveLength(2)
})

test("doctor says each check, and the next step for each that fails", async () => {
  iphone = { mirroring: true }
  looks = [[piece("设置", 1, 1)]]
  const fine = await manina("doctor")
  expect(fine.code).toBe(0)
  expect(fine.out).toContain("ok    mirroring")
  expect(fine.out).toContain("1 pieces of text read")
  expect(fine.out).toContain("$0.76 left")

  iphone = { mirroring: false }
  const off = await manina("doctor", "--json")
  expect(off.code).toBe(1)
  const { status, data } = JSON.parse(off.out)
  expect(status).toBe("error")
  expect(data.ready).toBe(false)
  expect(data.checks.find((c: { name: string }) => c.name === "mirroring")).toMatchObject({ ok: false, next: expect.stringContaining("Screen Mirroring > Manina") })
  expect(data.checks.some((c: { name: string }) => c.name === "screen")).toBe(false)
})

test("doctor checks only the named phone and reports an absent phone or unreadable status", async () => {
  iphone = { mirroring: true }
  devices = [{ id: "iphone", platform: "iphone", state: "device" }, { id: "test", platform: "android", state: "unauthorized" }]
  expect((await manina("doctor", "--phone", "iphone")).code).toBe(0)
  expect(reads).toEqual(["iphone"])
  const offline = await manina("doctor", "--phone", "android:test", "--json")
  expect([offline.code, JSON.parse(offline.out).status]).toEqual([1, "error"])
  expect(reads).toEqual(["iphone"])
  devices = [{ id: "iphone", platform: "iphone", state: "not connected" }]
  statusUnavailable = true
  const failed = await manina("doctor", "--json")
  expect([failed.code, JSON.parse(failed.out).data.ready]).toEqual([1, false])
  devices = []
  const empty = await manina("doctor", "--json")
  expect([empty.code, JSON.parse(empty.out).data.ready]).toEqual([1, false])
})

test("a busy phone refuses OCR commands, while a missing OCR helper still permits coordinate control", async () => {
  iphone = { mirroring: true }
  readFailure = { code: "busy", stage: "server", error: "another run is using this phone" }
  actReply = { status: 409, ...readFailure }
  for (const args of [["tap", "--text", "Open"], ["wait", "Open", "--gone"], ["doctor"]]) {
    const result = await manina(...args, "--phone", "iphone", "--json")
    expect([result.code, JSON.parse(result.out).status]).toEqual([1, "error"])
  }
  expect(acted).toEqual([{ op: "tap", text: "Open", phone: "iphone" }])
  devices = [{ id: "test", platform: "android", state: "device" }]
  readFailure = { code: "unsupported", stage: "iphone.ocr", error: "this computer cannot read the text on a picture" }
  const report = await manina("doctor", "--phone", "android:test", "--json")
  expect(report.code).toBe(0)
  expect(JSON.parse(report.out).data.checks).toContainEqual(expect.objectContaining({ name: "screen", ok: false, optional: true }))
})

test("each way the iPhone can be not ready has its own next step", () => {
  const base: IPhoneStatus = { bluetooth: "powered on", advertising: true, paired: true, keyboard: true, stage: "", mirroring: true, model: "", phoneIp: null, pairingSeconds: 0 }
  const failing = (s: Partial<IPhoneStatus>) => iphoneChecks({ ...base, ...s }).filter((c) => !c.ok).map((c) => [c.name, c.next])
  expect(failing({})).toEqual([])
  expect(failing({ bluetooth: "powered off" })).toEqual([["bluetooth", expect.stringContaining("Bluetooth on")]])
  expect(failing({ paired: false, keyboard: false })[0]).toEqual(["iphone", expect.stringContaining("manina iphone pair")])
  expect(failing({ keyboard: false })[0]).toEqual(["iphone", expect.stringContaining("wait ten seconds")])
})


// What doctor says with mirroring off: main's next step, then what to do when the iPhone says it could not connect
// (it has moved to another network, where only `manina iphone pair` lets it in again). That one string, and the
// report that holds it, are all that change; with mirroring on, doctor prints what main printed.
const MIRRORING_NEXT_ON_MAIN = "ask the person to open Control Centre on the iPhone and choose Screen Mirroring > Manina (needed again after every server restart)"
const COULD_NOT_CONNECT = "; if the iPhone says it could not connect, the person puts it and this Mac on the same Wi-Fi, runs `manina iphone pair` and chooses Screen Mirroring > Manina again"
const offReport = (next: string) =>
  "ok    server     running\n" +
  "ok    bluetooth  powered on\n" +
  "ok    iphone     paired, listening to the keyboard and pointer\n" +
  "FAIL  mirroring  off: there is no picture\n" +
  `                 → ${next}\n` +
  "ok    account    signed in to Manina, $0.76 left\n" +
  "\n" +
  "Fix the first FAIL, then run `manina doctor` again."
const offChecks = (next: string) => [
  { name: "server", ok: true, saw: "running" },
  { name: "bluetooth", ok: true, saw: "powered on" },
  { name: "iphone", ok: true, saw: "paired, listening to the keyboard and pointer" },
  { name: "mirroring", ok: false, saw: "off: there is no picture", next },
  { name: "account", ok: true, saw: "signed in to Manina, $0.76 left" },
]

test("mirroring off: doctor adds what to do when the iPhone says it could not connect, and changes nothing else", async () => {
  iphone = { mirroring: false, phoneIp: "192.0.2.7" }
  const next = MIRRORING_NEXT_ON_MAIN + COULD_NOT_CONNECT
  const text = await manina("doctor")
  expect(text).toEqual({ code: 1, out: "", err: offReport(next) + "\n" })
  const json = await manina("doctor", "--json")
  expect(json).toEqual({ code: 1, out: JSON.stringify({ status: "error", error: offReport(next), data: { ready: false, checks: offChecks(next) } }) + "\n", err: "" })
  // Without the added sentence, both are main's bytes: the mirroring check's `next`, and the `error` report holding it.
  const asOnMain = (said: { out: string; err: string }) => (said.out + said.err).replaceAll(COULD_NOT_CONNECT, "")
  expect(asOnMain(text)).toBe(offReport(MIRRORING_NEXT_ON_MAIN) + "\n")
  expect(asOnMain(json)).toBe(JSON.stringify({ status: "error", error: offReport(MIRRORING_NEXT_ON_MAIN), data: { ready: false, checks: offChecks(MIRRORING_NEXT_ON_MAIN) } }) + "\n")
  // The saved address is not doctor's to print.
  expect(text.err + json.out).not.toContain("192.0.2.7")
})

test("mirroring on: doctor prints what main printed", async () => {
  iphone = { mirroring: true, phoneIp: "192.0.2.7" }
  const checks = [
    { name: "server", ok: true, saw: "running" },
    { name: "bluetooth", ok: true, saw: "powered on" },
    { name: "iphone", ok: true, saw: "paired, listening to the keyboard and pointer" },
    { name: "mirroring", ok: true, saw: "on (iPhone16,2)" },
    { name: "screen", ok: true, saw: "iphone: 720 x 1560, 0 pieces of text read" },
    { name: "account", ok: true, saw: "signed in to Manina, $0.76 left" },
  ]
  expect(await manina("doctor")).toEqual({ code: 0, err: "", out:
    "ok    server     running\nok    bluetooth  powered on\nok    iphone     paired, listening to the keyboard and pointer\nok    mirroring  on (iPhone16,2)\n" +
    "ok    screen     iphone: 720 x 1560, 0 pieces of text read\nok    account    signed in to Manina, $0.76 left\n\nThe phone is ready for `manina screen`, `tap` and the rest.\n" })
  expect(await manina("doctor", "--json")).toEqual({ code: 0, err: "", out: JSON.stringify({ status: "ok", data: { ready: true, checks } }) + "\n" })
})

const AWAY = "turned away Bluetooth device 1a2b3c4d: its pointer did not move the mirrored picture"
const OTHER_DEVICE = { code: "other_device", stage: "phones.ready", error: "the Bluetooth keyboard and pointer reach another device" }
type Said = { name: string; ok: boolean; next?: string }
async function doctorChecks(): Promise<[number, Said[]]> {
  const report = await manina("doctor", "--json")
  return [report.code, JSON.parse(report.out).data.checks]
}

test("a phone turned away for its pointer while doctor looks: AssistiveTouch first, then what lets it in again", async () => {
  // The driver's check failed, put the device on the refusal list and dropped the pairing (main's `check`).
  iphone = { mirroring: true }
  readFailure = OTHER_DEVICE
  afterRefusal = { paired: false, keyboard: false, stage: AWAY }
  const [code, checks] = await doctorChecks()
  expect(code).toBe(1)
  const pointer = checks.find((c) => c.name === "pointer")!
  expect(pointer.ok).toBe(false)
  expect(pointer.next).toMatch(/^the person checks, most likely first: 1\) AssistiveTouch is on \(Settings > Accessibility > Touch > AssistiveTouch\)/)
  expect(pointer.next).toContain("2) the screen is still")
  expect(pointer.next).toContain("3) no other device on the same Apple Account")
  expect(pointer.next).toContain("`manina iphone forget`, `manina serve --stop` and `manina iphone pair`")
  expect(checks.some((c) => c.name === "screen")).toBe(false)

  iphone = { paired: false, keyboard: false, stage: AWAY, mirroring: true }
  afterRefusal = undefined
  const human = await manina("doctor")
  expect(human.out + human.err).toContain("FAIL  pointer    the Bluetooth pointer did not show on the mirrored picture when it was checked")
  // The report is the checks as they are, the first one too: not "manina: ok    server".
  expect([human.code, human.err.split("\n")[0]]).toEqual([1, "ok    server     running"])
})

test("a failed pointer check that turned nothing away keeps main's next step, and never says to forget the pairing", async () => {
  // The Bluetooth device changed while the check looked: `other_device`, but no refusal and the pairing kept.
  iphone = { mirroring: true }
  readFailure = OTHER_DEVICE
  const [code, checks] = await doctorChecks()
  expect(code).toBe(1)
  expect(checks.some((c) => c.name === "pointer")).toBe(false)
  expect(checks.find((c) => c.name === "screen")).toMatchObject({ ok: false, next: expect.stringContaining("run `manina doctor` again in ten seconds") })
  expect(JSON.stringify(checks)).not.toContain("forget")
  // Anything else that keeps the screen from being read says nothing of AssistiveTouch.
  for (const failure of [
    { code: "busy", stage: "server", error: "another run is using this phone" },
    { code: "mirroring_lost", stage: "iphone.frame", error: "no picture from the iPhone" },
    { code: "pointer_unseen", stage: "iphone.input", error: "the Bluetooth pointer was not seen" },
  ]) {
    readFailure = failure
    const [, said] = await doctorChecks()
    expect(said.some((c) => c.name === "pointer")).toBe(false)
    expect(JSON.stringify(said)).not.toContain("AssistiveTouch")
  }
  // An Android phone has no pointer, whatever the status of an iPhone says.
  devices = [{ id: "test", platform: "android", state: "device" }]
  readFailure = OTHER_DEVICE
  afterRefusal = { paired: false, stage: AWAY }
  const [, android] = await doctorChecks()
  expect(JSON.stringify(android)).not.toContain("AssistiveTouch")
})

test("doctor claims only a failed check the server reports: a screen read that answers is ready", async () => {
  // A check that passed earlier in this Bluetooth connection and mirroring session is not made again (the driver
  // keeps it), and a screen read that does not check the pointer (#102) answers too: doctor cannot see the
  // pointer then, and says nothing of it. What it says is what the README promises.
  looks = [[piece("设置", 1, 1)]]
  for (const stage of ["", "the pointer was not seen reaching the mirrored picture: try again on a still screen"]) {
    iphone = { mirroring: true, stage }
    const [code, checks] = await doctorChecks()
    expect(code).toBe(0)
    expect(checks.some((c) => c.name === "pointer")).toBe(false)
  }
})

test("doctor names AssistiveTouch only for a phone turned away for its pointer, not when unpaired, unconnected or not mirroring", () => {
  const base: IPhoneStatus = { bluetooth: "powered on", advertising: true, paired: true, keyboard: true, stage: "", mirroring: true, model: "", phoneIp: null, pairingSeconds: 0 }
  const failing = (s: Partial<IPhoneStatus>) => iphoneChecks({ ...base, ...s }).filter((c) => !c.ok)
  // The refused phone's pairing is dropped with it: the pointer, not pairing, is the first thing to see to.
  for (const s of [{ paired: false, keyboard: false, stage: AWAY }, { paired: false, stage: AWAY }]) {
    const [first, ...rest] = failing(s)
    expect(first).toMatchObject({ name: "pointer", next: expect.stringContaining("1) AssistiveTouch is on") })
    expect(rest.some((c) => c.name === "iphone")).toBe(false)
  }
  // Another device was turned away and the pairing kept: the paired phone listens, or main's next step if it does not.
  expect(failing({ stage: AWAY })).toEqual([])
  expect(failing({ keyboard: false, stage: AWAY })).toEqual([["iphone", expect.stringContaining("wait ten seconds")]].map(([name, next]) => expect.objectContaining({ name, next })))
  for (const s of [{ paired: false, keyboard: false }, { keyboard: false, stage: "connecting" }, { keyboard: false, stage: AWAY }, { mirroring: false }, { bluetooth: "powered off" }]) {
    expect(JSON.stringify(failing(s))).not.toContain("AssistiveTouch")
    expect(JSON.stringify(failing(s))).not.toContain("forget")
  }
})

const FRAME = [0xff, 0xd8, 0xff]
const mode = (file: string) => statSync(file).mode & 0o777

// `manina screen` keeps its picture of the phone for this account alone; `manina iphone shot` wrote the same kind
// of picture readable by every account on the computer. It is still written where it is told, as before: the
// review of #107 found a pipe and a link replaced by a file, and a file that may be written but not read refused.
test("iphone shot keeps a picture in a file of this account's for it alone, and writes where it is told as before", async () => {
  const shots = join(dir, "shots")
  mkdirSync(shots)
  try {
    const fresh = join(shots, "fresh.jpg")
    expect((await manina("iphone", "shot", fresh)).code).toBe(0)
    expect([[...readFileSync(fresh)], mode(fresh)]).toEqual([FRAME, 0o600])
    const open = join(shots, "open.jpg")
    writeFileSync(open, "old", { mode: 0o644 })
    chmodSync(open, 0o644)
    expect((await manina("iphone", "shot", open)).code).toBe(0)
    expect([[...readFileSync(open)], mode(open)]).toEqual([FRAME, 0o600])
    // A link: the file it names is written, and the link stays.
    const fixed = join(shots, "fixed.jpg")
    const link = join(shots, "current.jpg")
    writeFileSync(fixed, "old")
    symlinkSync(fixed, link)
    expect((await manina("iphone", "shot", link)).code).toBe(0)
    expect([lstatSync(link).isSymbolicLink(), [...readFileSync(fixed)]]).toEqual([true, FRAME])
    // A pipe: what reads it gets the picture, and the pipe stays.
    const pipe = join(shots, "frame.pipe")
    expect(Bun.spawnSync(["mkfifo", "-m", "600", pipe]).exitCode).toBe(0)
    const reader = Bun.spawn(["cat", pipe], { stdout: "pipe" })
    const [shot, read] = await Promise.all([manina("iphone", "shot", pipe), new Response(reader.stdout).arrayBuffer()])
    expect([shot.code, [...new Uint8Array(read)], lstatSync(pipe).isFIFO()]).toEqual([0, FRAME, true])
    // A pipe for one picture, its name taken away once its reader has it open (the review of #107): the reader gets
    // the whole picture, and the command succeeds. The picture is larger than a pipe holds, so the writing waits
    // until the name is gone.
    const once = join(shots, "once.pipe")
    expect(Bun.spawnSync(["mkfifo", "-m", "600", once]).exitCode).toBe(0)
    frame = new Uint8Array(256 * 1024).fill(7)
    try {
      const taker = Bun.spawn(["sh", "-c", 'exec 3<"$1"; rm "$1"; cat <&3', "sh", once], { stdout: "pipe" })
      const [sent, got] = await Promise.all([manina("iphone", "shot", once), new Response(taker.stdout).arrayBuffer()])
      expect([sent.code, sent.err, got.byteLength, existsSync(once)]).toEqual([0, "", frame.length, false])
    } finally {
      frame = new Uint8Array(FRAME)
    }
    // A file this account may write and not read, in a folder it may not add to.
    const blind = join(shots, "blind.jpg")
    writeFileSync(blind, "old")
    chmodSync(blind, 0o200)
    chmodSync(shots, 0o500)
    expect((await manina("iphone", "shot", blind)).code).toBe(0)
    chmodSync(blind, 0o600)
    expect([...readFileSync(blind)]).toEqual(FRAME)
  } finally {
    chmodSync(shots, 0o700)
  }
})
