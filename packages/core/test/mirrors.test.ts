import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { IPhone } from "../src/device/iphone/phone.ts"
import { codeOf } from "../src/stats.ts"
import { fastClockInTests } from "./clock.ts"

fastClockInTests()

// Which phone a picture on a receiver belongs to: another phone's picture never costs this phone its keyboard.
const before = process.env.MANINA_CONFIG_DIR
beforeEach(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-mirrors-"))
})
afterAll(() => {
  if (before === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = before
})
const file = () => join(process.env.MANINA_CONFIG_DIR!, "iphone.json")
/** The phones as iphone.json has them now: the first one is the file's own fields (as an older Manina reads it). */
const saved = () => {
  const { phones = [], former: _, ...first } = JSON.parse(readFileSync(file(), "utf8"))
  const isMain = (p: { name: string }) => p.name === "main"
  return [...(first.identity ? [{ ...first, name: "main" }] : phones.filter(isMain)), ...phones.filter((p: { name: string }) => !isMain(p))]
}

/**
 * The phone `name` as iphone.json has it, with no phone behind it: Bluetooth device `owner` listens, the receiver
 * says a session began from `sender`, and the pointer never shows on the picture (`moves`: it does).
 */
function phone(name: string, sender: string | undefined, { moves = false, pairing = false, fresh = pairing }: { moves?: boolean; pairing?: boolean; fresh?: boolean } = {}) {
  const me = saved().find((p: { name: string }) => p.name === name)
  const phone = Object.create(IPhone.prototype) as IPhone & Record<string, unknown>
  const denied: string[] = []
  let shown = 0
  Object.assign(phone, {
    // `fresh`: its device paired as this phone and has not passed its check yet (`pending`), so a check may turn it away.
    saved: fresh ? { ...me, owner: undefined, pending: me.owner } : me,
    receiver: name === "main" ? "Manina" : `Manina ${name}`,
    first: name === "main",
    mirroring: true,
    decodable: true,
    session: 1,
    checkNote: "",
    pairingUntil: pairing ? Date.now() + 60_000 : 0,
    radio: { status: { ready: true, phone: me.owner, radio: "powered on", advertising: true, stage: "" }, deny: (id: string) => denied.push(id), owners: () => {} },
    input: async () => {},
    point: async () => {},
    frame: async () => new Uint8Array(),
    // every look differs where the pointer went only when it moves this picture
    gray: async () => ({ width: 100, height: 200, data: new Uint8Array(100 * 200).fill(moves ? shown++ * 50 : 0) }),
  })
  if (sender) (phone as unknown as { senderIs(id: string): void }).senderIs(sender)
  return { phone, denied }
}

const two = (main: string[] = ["M1"], twelve: string[] = []) =>
  writeFileSync(file(), JSON.stringify({ phones: [
    { name: "main", identity: "02:00:00:00:00:01", owner: "A", phoneIp: "192.168.1.9", mirrors: main },
    { name: "twelve", identity: "02:00:00:00:00:02", owner: "B", phoneIp: "192.168.1.10", mirrors: twelve },
  ] }))

test("an AirPlay id filed under main on twelve's receiver: let in, the pointer says whose picture it is, and the id moves to twelve", async () => {
  // Two iPhones on one Apple Account came with one id: the receiver named for the phone must still take it.
  two()
  const other = phone_("twelve", "M1")
  expect(other.phone.status()).toMatchObject({ mirroring: true })
  await expect(other.phone.verify()).rejects.toThrow('did not show on the picture on "Manina twelve": if that is another iPhone\'s screen')
  expect(other.denied).toEqual([])
  const mine = phone_("twelve", "M1", { moves: true })
  expect(await mine.phone.verify()).toBe(true)
  expect(saved().map((p: { mirrors: string[] }) => p.mirrors)).toEqual([[], ["M1"]])
}, 20_000)

test("with several phones, a pointer not seen on a picture from a phone not known to be this one turns nothing away", async () => {
  two()
  for (const sender of ["X9", undefined]) {
    const { phone, denied } = phone_("twelve", sender)
    await expect(phone.verify()).rejects.toThrow('did not show on the picture on "Manina twelve"')
    expect(denied).toEqual([])
  }
  // While it pairs for the first time, with main's id known and this one not main's: turned away, as with one phone.
  const pairing = phone_("twelve", "X9", { pairing: true })
  expect(await pairing.phone.verify()).toBe(false)
  expect(pairing.denied).toEqual(["B"])
  // But not while main's id is not known yet.
  two([])
  const early = phone_("twelve", "X9", { pairing: true })
  await expect(early.phone.verify()).rejects.toThrow("did not show")
  expect(early.denied).toEqual([])
}, 20_000)

test("one phone alone, its device new in this pairing, is turned away as before, whatever the receiver says", async () => {
  writeFileSync(file(), JSON.stringify({ phones: [{ name: "main", identity: "02:00:00:00:00:01", owner: "A", phoneIp: "192.168.1.9" }] }))
  const { phone, denied } = phone_("main", undefined, { fresh: true })
  expect(await phone.verify()).toBe(false)
  expect(denied).toEqual(["A"])
}, 20_000)

const phone_ = phone

test("once the receiver ended, the last picture it decoded is not taken for the phone's screen", async () => {
  const phone = Object.create(IPhone.prototype) as IPhone & Record<string, unknown>
  let picture: Uint8Array | undefined = Uint8Array.of(1, 2, 3)
  Object.assign(phone, { mirroring: true, receiver: "Manina", video: { frame: async () => picture, reset: () => (picture = undefined) } })
  expect(await phone.frame()).toEqual(Uint8Array.of(1, 2, 3))
  ;(phone as unknown as { heard(event: { type: string; code: number | null }): void }).heard({ type: "exit", code: null })
  expect(codeOf(await phone.frame().catch((e: unknown) => e))?.code).toBe("mirroring_lost")
  // Not mirroring, a picture still held is not given either.
  Object.assign(phone, { mirroring: false, video: { frame: async () => Uint8Array.of(1), reset: () => {} } })
  expect(codeOf(await phone.frame().catch((e: unknown) => e))?.code).toBe("mirroring_lost")
})

test("the pointer is checked as soon as the phone mirrors with its own device, once a session, and a command waits for that same check", async () => {
  writeFileSync(file(), JSON.stringify({ phones: [{ name: "main", identity: "02:00:00:00:00:01", owner: "A", phoneIp: "192.168.1.9" }] }))
  const { phone } = phone_("main", undefined, { moves: true })
  let points = 0
  Object.assign(phone, { point: async () => void points++ })
  phone.checkAhead()
  // A command that comes meanwhile is given the check going on, not a second one.
  const first = phone.verify()
  expect(await first).toBe(true)
  const one = points
  expect(one).toBeGreaterThan(0)
  phone.checkAhead()
  expect(await phone.verify()).toBe(true)
  expect(points).toBe(one)
  // A device that has not passed a check yet is left to the pairing window's own checks.
  const fresh = phone_("main", undefined, { fresh: true })
  let moved = 0
  Object.assign(fresh.phone, { point: async () => void moved++ })
  fresh.phone.checkAhead()
  await Bun.sleep(0)
  expect(moved).toBe(0)
  expect(fresh.denied).toEqual([])
}, 20_000)

test("a check ahead that misses is not made again in that session: the command checks, and is refused saying why", async () => {
  writeFileSync(file(), JSON.stringify({ phones: [{ name: "main", identity: "02:00:00:00:00:01", owner: "A", phoneIp: "192.168.1.9" }] }))
  const { phone, denied } = phone_("main", undefined)
  let points = 0
  Object.assign(phone, { point: async () => void points++ })
  phone.checkAhead()
  await expect(phone.verify()).rejects.toThrow()
  const one = points
  phone.checkAhead()
  await Bun.sleep(0)
  expect(points).toBe(one)
  await expect(phone.verify()).rejects.toThrow()
  expect(points).toBeGreaterThan(one)
  expect(denied).toEqual([])
}, 20_000)

test("a receiver that ends by itself is started again, sooner the longer it ran; not once the phone is stopped", async () => {
  const phone = Object.create(IPhone.prototype) as IPhone & Record<string, unknown>
  let started = 0
  const dead = { admit() {}, close() {}, async stop() {} }
  Object.assign(phone, {
    mirroring: true, receiver: "Manina", saved: { name: "main", identity: "02:00:00:00:00:01" }, airOptions: {}, air: dead,
    airStartedAt: Date.now() - 120_000, airRestarts: 0, airStopped: false,
    video: { reset() {} }, startAir: () => (started++, { ...dead }),
  })
  const ended = () => (phone as unknown as { heard(event: { type: string; code: number | null }): void }).heard({ type: "exit", code: 1 })
  ended()
  // Real time: the file's clock moves `Bun.sleep` on, not timers.
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  await wait(1100)
  expect(started).toBe(1)
  // Stopped with the server: an end then is the server's doing.
  Object.assign(phone, { air: { ...dead } })
  ;(phone as unknown as { airStopped: boolean }).airStopped = true
  ended()
  await wait(2100)
  expect(started).toBe(1)
})

test("a silent receiver with an old picture survives a fresh frame, but drops a frozen one", async () => {
  two()
  for (const fresh of [true, false]) {
    const { phone } = phone_("main", "M1")
    let restarted = false
    Object.assign(phone, {
      checked: "A|1", lastVideoAt: Date.now() - 90_000,
      input: async () => { if (fresh) Object.assign(phone, { lastVideoAt: Date.now() }) },
      video: { reset() {} }, air: { async stop() {} },
      startAir: () => { restarted = true },
    })
    expect((await phone.mirrorBack()).ok).toBe(fresh)
    expect(restarted).toBe(!fresh)
    expect(phone.status().mirroring).toBe(fresh)
  }
})

test("a still screen whose sender still says it is there is not probed; one gone silent is", async () => {
  two()
  for (const silent of [false, true]) {
    const { phone } = phone_("main", "M1")
    let probed = false
    Object.assign(phone, {
      checked: "A|1", lastVideoAt: Date.now() - 90_000,
      input: async () => { probed = true; Object.assign(phone, { lastVideoAt: Date.now() }) },
      video: { reset() {} }, air: { async stop() {} }, startAir: () => {},
    })
    const heard = (event: object) => (phone as unknown as { heard(event: object): void }).heard(event)
    heard({ type: "heartbeat" })
    if (silent) Object.assign(phone, { lastHeartbeatAt: Date.now() - 20_000 })
    expect(phone.pictureIdle()).toBe(silent)
    expect((await phone.mirrorBack()).ok).toBe(true)
    expect(probed).toBe(silent)
  }
})

test("a phone that mirrors here with no picture to decode is not said to mirror, once its picture is late", () => {
  const phone = Object.create(IPhone.prototype) as IPhone & Record<string, unknown>
  Object.assign(phone, {
    saved: { name: "main", owner: "A", phoneIp: "192.168.1.9" },
    receiver: "Manina",
    session: 0,
    checkNote: "",
    radio: { status: { ready: true, radio: "powered on", advertising: true, stage: "" } },
    lookAround: () => {},
    secondsLeft: () => 0,
    travelNow: () => ({}),
    video: { push: () => {}, reset: () => {} },
  })
  const heard = (event: object) => (phone as unknown as { heard(event: object): void }).heard(event)
  // A receiver taken over after `serve --restart`: the session goes on, but no keyframe was kept.
  heard({ type: "mirror", on: true })
  expect(phone.status()).toMatchObject({ mirroring: true })
  Object.assign(phone, { mirrorSince: Date.now() - 6_000 })
  heard({ type: "video", data: Uint8Array.of(0, 0, 0, 1, 0x41, 7) })
  expect(phone.status()).toMatchObject({ mirroring: false, mirroringLost: "no_picture" })
  heard({ type: "video", data: Uint8Array.of(0, 0, 0, 1, 0x67, 1, 0, 0, 0, 1, 0x68, 2, 0, 0, 0, 1, 0x65, 3) })
  expect(phone.status()).toMatchObject({ mirroring: true })
  expect(phone.status().mirroringLost).toBeUndefined()
})

test("a receiver taken over after serve --restart withholds pictures until it decodes live video", async () => {
  const phone = Object.create(IPhone.prototype) as IPhone & Record<string, unknown>
  let decoded!: (picture?: Uint8Array) => void
  Object.assign(phone, {
    saved: { name: "main", owner: "A", phoneIp: "192.168.1.9" },
    receiver: "Manina",
    session: 0,
    checkNote: "",
    radio: { status: { ready: true, radio: "powered on", advertising: true, stage: "" } },
    lookAround: () => {},
    admitKnown: () => {},
    secondsLeft: () => 0,
    travelNow: () => ({}),
    catchingUp: true,
    video: { push: () => {}, reset: () => {}, frame: () => new Promise<Uint8Array | undefined>((resolve) => (decoded = resolve)) },
  })
  const heard = (event: object) => (phone as unknown as { heard(event: object): void }).heard(event)
  // The receiver's replay: the session, the video it kept from the session's start, then ready.
  heard({ type: "mirror", on: true })
  heard({ type: "video", data: Uint8Array.of(0, 0, 0, 1, 0x67, 1, 0, 0, 0, 1, 0x68, 2, 0, 0, 0, 1, 0x65, 3) })
  heard({ type: "ready", port: 7000 })
  expect(phone.status()).toMatchObject({ mirroring: false, mirroringLost: "catching_up" })
  expect(await phone.mirroredFrame()).toBeUndefined()
  await expect(phone.frame()).rejects.toThrow()
  // Silence times out without opening the gate. A later change can still supply the first live picture.
  Object.assign(phone, { mirrorSince: Date.now() - 301_000 })
  expect(phone.status()).toMatchObject({ mirroring: false, mirroringLost: "no_picture" })
  await expect(phone.frame()).rejects.toThrow()
  const live = { type: "video", data: Uint8Array.of(0, 0, 1, 0x41, 1) }
  heard(live)
  heard(live)
  decoded()
  await Bun.sleep(0)
  expect(phone.status().mirroring).toBe(false)
  decoded(Uint8Array.of(1))
  await Bun.sleep(0)
  expect(phone.status()).toMatchObject({ mirroring: true })
  const pending = phone.frame()
  heard({ type: "mirror", on: false })
  heard({ type: "mirror", on: true })
  decoded(Uint8Array.of(43))
  await expect(pending).rejects.toThrow()

  // A legacy helper ignores the probe payload and may answer with the last replay JPEG.
  Object.assign(phone, { catchingUp: true, replayed: false })
  heard({ type: "mirror", on: true })
  heard({ type: "ready", port: 7000 })
  heard(live)
  decoded(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9))
  await Bun.sleep(0)
  expect(phone.status()).toMatchObject({ mirroring: false, mirroringLost: "no_picture" })
  await expect(phone.frame()).rejects.toThrow()
})

test("an unknown iPhone hitting a bound receiver is told how to pair as an additional iPhone without replacing the existing one", () => {
  two(["M1"], [])
  const { phone } = phone_("main", undefined)
  const internal = phone as unknown as { arriving?: string; air: { close(): void; admit(ip: string): void }; senderIs(id: string): void; checkNote: string }
  internal.arriving = "192.168.1.44"
  internal.air = { close() {}, admit() {} }
  internal.senderIs("UNKNOWN_SENDER")
  expect(internal.checkNote).toContain("manina iphone pair <name>")
  expect(internal.checkNote).toContain("--phone iphone:<name>")
})
