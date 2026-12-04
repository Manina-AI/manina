import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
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
let devices: DeviceInfo[] | undefined
let statusUnavailable = false
let reads: (string | null)[] = []
let readDelay = 0
let readFailure: { code: string; stage: string; error: string } | undefined
let server: ReturnType<typeof Bun.serve>

beforeAll(() => {
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/health") return Response.json({ version: VERSION })
    if (url.pathname === "/phones/screen") {
      reads.push(url.searchParams.get("phone"))
      if (readFailure) return Response.json(readFailure, { status: 409 })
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

test("a pointer that does not show sends the person to AssistiveTouch first, with the other checks after it", async () => {
  const checks = async (failure: NonNullable<typeof readFailure>) => {
    readFailure = failure
    const report = await manina("doctor", "--json")
    expect(report.code).toBe(1)
    return JSON.parse(report.out).data.checks as { name: string; ok: boolean; next?: string }[]
  }
  iphone = { mirroring: true }
  // Holding the iPhone checks its pointer first: today a failed check turns the device away (other_device), and
  // a check that never turns one away says pointer_unseen.
  const away = await checks({ code: "other_device", stage: "phones.ready", error: "the Bluetooth keyboard and pointer reach another device" })
  const pointer = away.find((c) => c.name === "pointer")!
  expect(pointer.ok).toBe(false)
  expect(pointer.next).toMatch(/^the person checks, most likely first: 1\) AssistiveTouch is on \(Settings > Accessibility > Touch > AssistiveTouch\)/)
  expect(pointer.next).toContain("2) the screen is still")
  expect(pointer.next).toContain("3) no other device on the same Apple Account")
  expect(pointer.next).toContain("`manina iphone forget`, `manina serve --stop` and `manina iphone pair`")
  expect(away.some((c) => c.name === "screen")).toBe(false)
  const unseen = (await checks({ code: "pointer_unseen", stage: "iphone.input", error: "the Bluetooth pointer was not seen" })).find((c) => c.name === "pointer")!
  expect(unseen.next).toContain("1) AssistiveTouch is on")
  expect(unseen.next).toContain("Then run `manina doctor` again")
  expect(unseen.next).not.toContain("forget")

  const human = await manina("doctor")
  expect(human.out + human.err).toContain("FAIL  pointer    the Bluetooth pointer was moved and did not show on the mirrored picture")

  // Anything else that keeps the screen from being read says nothing of AssistiveTouch.
  for (const failure of [
    { code: "busy", stage: "server", error: "another run is using this phone" },
    { code: "mirroring_lost", stage: "iphone.frame", error: "no picture from the iPhone" },
    { code: "not_mirroring", stage: "phones.ready", error: "the iPhone is not mirroring" },
  ]) {
    const said = await checks(failure)
    expect(said.some((c) => c.name === "pointer")).toBe(false)
    expect(JSON.stringify(said)).not.toContain("AssistiveTouch")
  }
  // An Android phone has no pointer to see.
  devices = [{ id: "test", platform: "android", state: "device" }]
  const android = await checks({ code: "other_device", stage: "phones.ready", error: "stand-in" })
  expect(JSON.stringify(android)).not.toContain("AssistiveTouch")
})

test("doctor names AssistiveTouch only for a device turned away for its pointer, not when unpaired, unconnected or not mirroring", () => {
  const base: IPhoneStatus = { bluetooth: "powered on", advertising: true, paired: true, keyboard: true, stage: "", mirroring: true, model: "", phoneIp: null, pairingSeconds: 0 }
  const failing = (s: Partial<IPhoneStatus>) => iphoneChecks({ ...base, ...s }).filter((c) => !c.ok)
  const away = "turned away Bluetooth device 1a2b3c4d: its pointer did not move the mirrored picture"
  // The turned-away device's pairing is dropped with it: the pointer, not pairing, is the first thing to see to.
  for (const s of [{ paired: false, keyboard: false, stage: away }, { keyboard: false, stage: away }]) {
    const [first, ...rest] = failing(s)
    expect(first).toMatchObject({ name: "pointer", next: expect.stringContaining("1) AssistiveTouch is on") })
    expect(rest.some((c) => c.name === "iphone")).toBe(false)
  }
  // Another device turned away earlier, and the phone listens now: nothing to see to.
  expect(failing({ stage: away })).toEqual([])
  for (const s of [{ paired: false, keyboard: false }, { keyboard: false, stage: "connecting" }, { mirroring: false }, { bluetooth: "powered off" }]) {
    expect(JSON.stringify(failing(s))).not.toContain("AssistiveTouch")
  }
})
