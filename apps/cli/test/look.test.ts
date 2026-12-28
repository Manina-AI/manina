import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Connection } from "@manina/client"
import { HELPER_OUTDATED, VERSION } from "@manina/core"
import type { DeviceInfo, IPhoneStatus } from "@manina/contracts"
import { iphoneChecks, localAddresses } from "../src/doctor.ts"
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
/** What POST /find answers: by default the model cannot be used (signed out), so a tap goes by the screen's text. */
let findReply: { status?: number; [key: string]: unknown } = {}
let found: unknown[] = []
let iphone: Partial<IPhoneStatus> = {}
/** What the iPhone's status becomes once a screen read is refused: the check made while holding it may change it. */
let afterRefusal: Partial<IPhoneStatus> | undefined
let devices: DeviceInfo[] | undefined
let statusUnavailable = false
let balance = 0
let free = 760_000
let actor: string | undefined
let reads: (string | null)[] = []
let readDelay = 0
let readFailure: { code: string; stage: string; error: string } | undefined
/** The picture `GET /iphone/frame` answers with. */
let frame = new Uint8Array([0xff, 0xd8, 0xff])
let server: ReturnType<typeof Bun.serve>

beforeAll(() => {
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/health") return Response.json({ version: VERSION, iphones: true })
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
    if (url.pathname === "/find") {
      found.push(await request.json())
      const { status = 200, ...reply } = findReply
      return Response.json(reply, { status })
    }
    if (url.pathname === "/phones/act") {
      acted.push(await request.json())
      const { status = 200, ...reply } = actReply
      return Response.json(status === 200 ? { ok: true, phone: "iphone", ...reply } : reply, { status })
    }
    if (url.pathname === "/devices") return Response.json({ devices: devices ?? [{ id: "iphone", platform: "iphone", name: "test", state: iphone.mirroring ? "device" : "not mirroring" }], problems: [] })
    if (url.pathname === "/iphone/input") return Response.json({ ok: true })
    if (url.pathname === "/iphone/frame") return new Response(frame, { headers: { "Content-Type": "image/jpeg" } })
    if (url.pathname === "/iphone" && statusUnavailable) return Response.json({ error: "status unavailable" }, { status: 503 })
    if (url.pathname === "/iphone") return Response.json({ name: "main", receiver: "Manina", bluetooth: "powered on", advertising: true, paired: true, keyboard: true, stage: "", mirroring: true, model: "iPhone16,2", phoneIp: null, pairingSeconds: 0, ...iphone })
    if (url.pathname === "/android") return Response.json({ phone: "android:test", name: "test", sdk: 33, input: true, screen: "stream", touchscreen: true })
    if (url.pathname === "/runs") return Response.json({ runs: [{ id: "3779a56a0000", at: "2026-12-08T07:14:00Z", goal: "Open Maps", phone: "test", steps: 12 }] })
    if (url.pathname === "/auth") return Response.json({ providers: [{ id: "manina", name: "Manina", connected: true, models: 1 }, { id: "typesafe", connected: true }], config: { actor } })
    if (url.pathname === "/account") return Response.json({ env: "live", balanceMicroUsd: balance, freeCredit: { remainingMicroUsd: free } })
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
  findReply = { status: 409, error: "signed out of the Manina account", code: "signed_out" }
  found = []
  iphone = {}
  devices = undefined
  balance = 0
  free = 760_000
  actor = undefined
  statusUnavailable = false
  reads = []
  readDelay = 0
  readFailure = undefined
  afterRefusal = undefined
  rmSync(join(dir, "model-unusable.json"), { force: true })
})

async function manina(...args: string[]) {
  const proc = Bun.spawn([process.execPath, join(import.meta.dir, "../src/index.ts"), ...args], {
    env: { ...process.env, MANINA_CONFIG_DIR: dir, DO_NOT_TRACK: "1", CI: "1" }, stdout: "pipe", stderr: "pipe",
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

test("tap --text: Manina-4B-Lite finds the label and taps it; not found there, the text read on the screen is tapped", async () => {
  findReply = { x: 360, y: 458, on_screen: true, present_prob: 0.97, tapped: true }
  const tapped = await manina("tap", "--text", "General", "--json")
  expect(tapped.code).toBe(0)
  expect(JSON.parse(tapped.out).data).toMatchObject({ x: 360, y: 458, tapped: true, text: "General" })
  expect([found, acted]).toEqual([[{ what: "General", tap: true, text: true }], []])

  // The model says it is not there: the server reads the screen for it and taps that.
  findReply = { x: 0, y: 0, on_screen: false, present_prob: 0.1, tapped: false }
  actReply = { ok: true, phone: "iphone", text: "General", x: 361, y: 459 }
  expect((await manina("tap", "--text", "General")).out).toContain('tapped "General" at 361 459')
  expect(acted).toEqual([{ op: "tap", text: "General" }])

  // Any other refusal of the model's is the command's.
  acted = []
  findReply = { status: 409, error: "the iPhone is not mirroring", code: "not_mirroring" }
  const refused = await manina("tap", "--text", "General")
  expect([refused.code, acted]).toEqual([1, []])
  expect(refused.err).toContain("not mirroring")
})

test("out of credit, find --tap and a tap --text not found say the credit is used up and how to top up", async () => {
  findReply = { status: 402, error: "out of credit", code: "out_of_credit" }
  actReply = { status: 422, error: '"General" is not on the screen as text, and nothing was tapped', code: "text_not_found" }
  for (const args of [["tap", "--text", "General"], ["find", "General", "--tap"]]) {
    const { code, err } = await manina(...args)
    expect(code).toBe(1)
    expect(err).toContain("credit is used up")
    expect(err).toContain("account/billing")
    expect(err).not.toMatch(/tap X Y|x y|x, y/)
  }
})

test("tap --text without the model is one request: the server reads, checks and taps; the CLI says what it tapped or why not", async () => {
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

// A system slider's knob is never seen to come along, and a drag that sees nothing come along goes back before it lets
// go (on our test iPhone 15, every slide of Idle Opacity was undone): --slider says it is one.
test("drag sends both places, the hold and whether it moves a slider; anything but four places is refused", async () => {
  expect((await manina("drag", "660", "216", "660", "900")).code).toBe(0)
  expect((await manina("drag", "1", "2", "3", "4", "--hold", "800")).code).toBe(0)
  expect((await manina("drag", "1", "2", "3", "4", "--slider")).code).toBe(0)
  expect(acted).toEqual([
    { op: "drag", x: 660, y: 216, toX: 660, toY: 900 },
    { op: "drag", x: 1, y: 2, toX: 3, toY: 4, hold: 800 },
    { op: "drag", x: 1, y: 2, toX: 3, toY: 4, slider: true },
  ])
  for (const wrong of [["drag", "1", "2", "3"], ["drag", "1", "2", "3", "4", "5"], ["drag", "1", "2", "3", "-4"], ["drag", "1", "2", "3", "4", "--for", "800"]]) {
    expect((await manina(...wrong)).code).toBe(1)
  }
  expect(acted).toHaveLength(3)
})

test("doctor says each check, and the next step for each that fails", async () => {
  iphone = { mirroring: true }
  looks = [[piece("设置", 1, 1)]]
  const fine = await manina("doctor")
  expect(fine.code).toBe(0)
  expect(fine.out).toContain("ok    mirroring")
  expect(fine.out).toContain("1 pieces of text read")
  expect(fine.out).toContain("$0.76")
  expect(fine.out).toContain("Ready. Run `manina` and type a goal, or `manina run \"GOAL\"`.")

  iphone = { mirroring: false }
  const off = await manina("doctor", "--json")
  expect(off.code).toBe(1)
  const { status, data } = JSON.parse(off.out)
  expect(status).toBe("error")
  expect(data.ready).toBe(false)
  expect(data.checks.find((c: { name: string }) => c.name === "mirroring")).toMatchObject({ ok: false, next: expect.stringContaining("on the iPhone: Control Centre → Screen Mirroring → Manina") })
  expect(data.checks.some((c: { name: string }) => c.name === "screen")).toBe(false)
})

test("doctor checks one source can pay for a call only when the selected model needs it", async () => {
  devices = [{ id: "test", platform: "android", name: "test", state: "device" }]
  balance = free = 150
  const split = await manina("doctor", "--json")
  expect(split.code).toBe(1)
  expect(JSON.parse(split.out).data).toMatchObject({ ready: false, phoneReady: true })
  balance = 300
  expect((await manina("doctor")).code).toBe(0)
  balance = free = 0
  expect((await manina("doctor")).code).toBe(1)
  actor = "typesafe"
  expect((await manina("doctor")).code).toBe(0)
})

test("each way the iPhone can be not ready has its own next step", () => {
  const base: IPhoneStatus = { name: "main", receiver: "Manina", bluetooth: "powered on", advertising: true, paired: true, keyboard: true, stage: "", mirroring: true, model: "", phoneIp: null, pairingSeconds: 0 }
  const failing = (s: Partial<IPhoneStatus>) => iphoneChecks({ ...base, ...s }).filter((c) => !c.ok).map((c) => [c.name, c.next])
  expect(failing({})).toEqual([])
  expect(failing({ bluetooth: "powered off" })).toEqual([["bluetooth", expect.stringContaining("Bluetooth on")]])
  expect(failing({ paired: false, keyboard: false })[0]).toEqual(["iphone", expect.stringContaining("manina iphone pair")])
  // An old entry under AssistiveTouch hides this computer from Settings → Bluetooth: where to forget it is said too.
  expect(failing({ paired: false, keyboard: false })[0]?.[1]).toContain("AssistiveTouch → Devices → Bluetooth Devices")
  expect(failing({ keyboard: false })[0]).toEqual(["iphone", expect.stringContaining("unlocked near")])
  // Mirroring seen without Bluetooth: also hints how to pair an additional iPhone without unbinding the existing one.
  expect(failing({ keyboard: false, mirroring: true })[0]?.[1]).toContain("manina iphone pair <name>")
  expect(failing({ keyboard: false, mirroring: true })[0]?.[1]).toContain("--phone iphone:<name>")
  // Several iPhones: what to choose on each, by its own name.
  expect(failing({ name: "twelve", receiver: "Manina twelve", mirroring: false })).toEqual([["mirroring", expect.stringContaining("Screen Mirroring → Manina twelve")]])
  expect(iphoneChecks({ ...base, name: "twelve", receiver: "Manina twelve", mirroring: false, otherPicture: "main" }).find((c) => c.name === "mirroring")).toMatchObject({
    ok: false,
    saw: 'the picture on "Manina twelve" is the iPhone "main"',
    next: 'on the iPhone "main": Control Centre → Screen Mirroring → Manina; on this one: Control Centre → Screen Mirroring → Manina twelve',
  })
  // Mirroring off: the same Wi-Fi is asked for, with this computer's address; no address at all is said as the cause.
  const off = { ...base, mirroring: false }
  expect(iphoneChecks(off, ["192.168.1.20"]).find((c) => c.name === "mirroring")?.next).toContain("same Wi-Fi")
  expect(iphoneChecks(off, ["192.168.1.20"]).find((c) => c.name === "mirroring")?.next).toContain("192.168.1.20")
  expect(iphoneChecks(off, []).find((c) => c.name === "mirroring")?.saw).toContain("on no Wi-Fi or local network")
  expect(localAddresses({
    lo0: [{ address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", mac: "", internal: true, cidr: null }],
    en0: [{ address: "192.168.1.20", netmask: "255.255.255.0", family: "IPv4", mac: "", internal: false, cidr: null }],
    utun3: [{ address: "10.8.0.2", netmask: "255.255.255.0", family: "IPv4", mac: "", internal: false, cidr: null }],
    en5: [{ address: "100.101.1.2", netmask: "255.192.0.0", family: "IPv4", mac: "", internal: false, cidr: null }],
  })).toEqual(["192.168.1.20"])
  expect(failing({ bluetooth: HELPER_OUTDATED, keyboard: false })[0]).toEqual(["bluetooth", "build it again (./native/build.sh) or install Manina again, then restart the server (`manina serve --stop`)"])
  // The pointer travel still another iPhone's: a note (not a FAIL), with the command that measures it.
  expect(failing({ pointer: { travel: [-71, 543, 1177], from: "default" } })).toEqual([["pointer", "on the iPhone, go to the Home Screen, then run `manina iphone pointer main measure`"]])
  expect(failing({ pointer: { travel: [-50, 481, 1034], from: "measured" } })).toEqual([])
})

// Each answer that leaves the next action to the agent says the way through the model, in --json too, where only
// stdout is read.
test("screen --text, tap X Y, press, drag and swipe say how to go on through the model, in --json as next", async () => {
  looks = [[piece("General", 361, 459)]]
  const screen = JSON.parse((await manina("screen", join(dir, "s.jpg"), "--text", "--json")).out)
  expect(screen.data.next).toContain('manina find "LABEL" --tap')
  // The text leads with how to act on it; its places only with --places.
  const text = (await manina("screen", join(dir, "s.jpg"), "--text")).out
  expect(text).toContain('manina find "LABEL" --tap')
  expect(text).toContain("\n  General")
  expect(text).not.toContain("361")
  expect((await manina("screen", join(dir, "s.jpg"), "--text", "--places")).out).toContain("  361   459  General")
  expect(screen.data.text[0]).toMatchObject({ text: "General", x: 361, y: 459 })
  for (const command of [["tap", "1", "2"], ["press", "1", "2"], ["drag", "1", "2", "3", "4"], ["swipe", "up"]]) {
    const said = await manina(...command)
    expect(said.code).toBe(0)
    expect(said.err).toContain("without Manina's model")
    expect(JSON.parse((await manina(...command, "--json")).out).data.next).toContain('manina run "GOAL"')
  }
  // A picture without its text, and the iPhone's raw keys and pointer, say it too: else the next tap is at a place.
  looks = [[]]
  expect((await manina("screen", join(dir, "p.jpg"))).out).toContain('manina find "LABEL" --tap')
  expect(JSON.parse((await manina("screen", join(dir, "p.jpg"), "--json")).out).data.next).toContain('manina run "GOAL"')
  expect((await manina("iphone", "shot", join(dir, "q.jpg"))).out).toContain('manina find "LABEL" --tap')
  const raw = await manina("iphone", "input", "move", "10", "10")
  expect(raw.out.trim()).toBe("ok")
  expect(raw.err).toContain("without Manina's model")
  // Back, home and type need no model: nothing more is said.
  expect((await manina("back")).err).not.toContain("Manina's model")
  expect(JSON.parse((await manina("home", "--json")).out).data.next).toBeUndefined()
})

test("after the model could not be used, screen --text leads with the account, not with taps through the model", async () => {
  looks = [[piece("General", 361, 459)]]
  expect((await manina("find", "Continue", "--tap")).code).toBe(1)
  const text = (await manina("screen", join(dir, "s.jpg"), "--text")).out
  expect(text).toContain("Manina's model could not be used just now (signed_out): `manina auth`")
  expect(text).not.toContain('manina find "LABEL" --tap for one control')
})

// An agent that finds without --tap and then taps the place found is told to tap through the model instead.
test("find without --tap that found the thing ends with the same find with --tap, in --json as next", async () => {
  findReply = { x: 360, y: 458, on_screen: true, present_prob: 0.97 }
  expect((await manina("find", "the Calculator app")).out).toContain('To tap it: manina find "the Calculator app" --tap')
  expect(JSON.parse((await manina("find", "the Calculator app", "--json")).out).data.next).toContain('manina find "the Calculator app" --tap')
  findReply = { x: 360, y: 458, on_screen: true, present_prob: 0.97, tapped: true }
  expect((await manina("find", "Continue", "--tap")).out).not.toContain("To tap it")
  findReply = { x: 0, y: 0, on_screen: false, present_prob: 0.1 }
  expect(JSON.parse((await manina("find", "Continue", "--json")).out).data.next).toBeUndefined()
})
