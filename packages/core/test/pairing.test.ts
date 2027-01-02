import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { firstIphone, IPhone, iphoneNames, loadIphone, pairedIphones } from "../src/device/iphone/phone.ts"
import { codeOf } from "../src/stats.ts"
import { fastClockInTests } from "./clock.ts"

fastClockInTests()

// Pairing beside phones that are already paired, forgetting one of several, and iphone.json as an older Manina reads
// it. No phone and no native program: an IPhone's radio, receiver and looks are stand-ins.
const before = process.env.MANINA_CONFIG_DIR
beforeEach(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-pairing-"))
})
afterAll(() => {
  if (before === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = before
})
const file = () => join(process.env.MANINA_CONFIG_DIR!, "iphone.json")
const raw = () => JSON.parse(readFileSync(file(), "utf8"))
const write = (body: object) => writeFileSync(file(), JSON.stringify(body))
const MAIN = { identity: "02:00:00:00:00:01", owner: "A", phoneIp: "192.168.1.9" }
const TWELVE = { name: "twelve", identity: "02:00:00:00:00:02", owner: "B", phoneIp: "192.168.1.10" }

type Fake = Record<string, any> & Pick<IPhone, "pair" | "forget" | "verify" | "setPointer" | "status" | "swipe" | "exclusive" | "gone">

/**
 * The phone `name` as iphone.json has it. `listening`: the Bluetooth device that listens now (by default its own,
 * null for none);
 * `moves`: its pointer shows on the picture.
 */
function phone(name: string, { listening, moves = false, mirroring = true }: { listening?: string | null; moves?: boolean; mirroring?: boolean } = {}) {
  // As the phone reads it: an older Manina's changes and their clashes taken into account.
  const me = loadIphone(name)
  const log = { denied: [] as string[], admitted: [] as string[], checks: 0, gone: 0, input: [] as string[], unpaired: [] as string[] }
  let shown = 0
  const fake = Object.create(IPhone.prototype) as Fake
  const radio = {
    status: { ready: true, phone: undefined as string | undefined, radio: "powered on", advertising: true, stage: "" },
    deny: (id: string) => log.denied.push(id),
    unpair: (ids: string[], why: string) => log.unpaired.push(...ids.map((id) => `${why} ${id}`)),
    owners: () => {},
    accept: () => {},
  }
  const now = () => (listening === undefined ? fake.saved.owner : (listening ?? undefined))
  Object.defineProperty(radio.status, "phone", { get: now })
  Object.defineProperty(radio.status, "ready", { get: () => Boolean(now()) })
  Object.assign(radio, { listens: (id: string) => now() === id })
  Object.assign(fake, {
    saved: me,
    first: firstIphone() === name,
    receiver: name === "main" ? "Manina" : `Manina ${name}`,
    mirroring,
    session: 1,
    checkNote: "",
    pairingUntil: 0,
    candidates: [],
    radio,
    air: { admit: (ip: string) => log.admitted.push(ip), close: () => log.admitted.push("closed"), stop: async () => void log.admitted.push("stopped") },
    input: async (line: string) => void log.input.push(line),
    point: async () => {},
    frame: async () => new Uint8Array(),
    gray: async () => ({ width: 100, height: 200, data: new Uint8Array(100 * 200).fill(moves ? shown++ * 50 : 0) }),
    gone: () => log.gone++,
  })
  return {
    fake,
    log,
    listen: (id: string | null) => (listening = id),
  }
}

test("one phone is written as the file it was before there could be several, so an older Manina reads it", () => {
  write(MAIN)
  const main = phone("main")
  main.fake.setPointer([-64, 493, 1066])
  expect(raw()).toEqual({ ...MAIN, pointer: [-64, 493, 1066] })
  main.fake.forget()
  // Its receiver stops: nothing stays listed under Screen Mirroring for a forgotten phone.
  expect(main.log.admitted.slice(-2)).toEqual(["closed", "stopped"])
  // Forgotten: its device is remembered as main's, beside the fields an older Manina reads.
  expect(raw()).toEqual({ identity: MAIN.identity, pointer: [-64, 493, 1066], former: { A: "main" } })
})

test("with a second phone, the first stays the file's own fields, the second is in `phones`, and what an older Manina writes is read back", () => {
  // The list an earlier build of this wrote is read as it is.
  write({ phones: [{ name: "main", ...MAIN }, TWELVE] })
  expect([iphoneNames(), pairedIphones()]).toEqual([["main", "twelve"], ["main", "twelve"]])
  phone("twelve").fake.setPointer([-64, 493, 1066])
  expect(raw()).toEqual({ ...MAIN, phones: [{ ...TWELVE, pointer: [-64, 493, 1066] }] })
  // An older Manina reads main's fields and writes them back with what it changed, and the rest as it found it.
  write({ ...raw(), owner: "Z", phoneIp: "192.168.1.20" })
  expect(phone("main").fake.saved).toMatchObject({ owner: "Z", phoneIp: "192.168.1.20" })
  expect(pairedIphones()).toEqual(["main", "twelve"])
})

test("forgetting one of two: it leaves the file, its receiver stops, and its device is never taken by the other's pairing", async () => {
  write({ ...MAIN, phones: [TWELVE] })
  const twelve = phone("twelve")
  twelve.fake.forget()
  expect(twelve.log.gone).toBe(1)
  expect(raw()).toEqual({ ...MAIN, former: { B: "twelve" } })

  // Paired again under its own name, it is taken, and no longer remembered as forgotten.
  write({ ...raw(), phones: [{ name: "twelve", identity: "02:00:00:00:00:02" }] })
  const again = phone("twelve", { listening: "B" })
  ;(again.fake as any).offered("B")
  expect(again.fake.saved.pending).toBe("B")
  expect(raw().former).toBeUndefined()

  // The first phone forgotten beside another keeps its identity at the top (unpaired), and is let go too.
  write({ ...MAIN, phones: [TWELVE] })
  const main = phone("main")
  main.fake.forget()
  expect([main.log.gone, raw().identity, raw().owner, pairedIphones()]).toEqual([1, MAIN.identity, undefined, ["twelve"]])
})

test("an iPhone forgotten under one name pairs again under another on its old bond, checked against the picture; a device that never listens does not hold its place", async () => {
  // twelve was forgotten. The same iPhone, on this Mac's Apple Account, can only come back on its old bond B.
  write({ ...MAIN, phones: [TWELVE] })
  phone("twelve").fake.forget()
  write({ ...raw(), phones: [{ name: "work", identity: "02:00:00:00:00:03" }] })
  const work = phone("work", { listening: null, moves: true })
  work.fake.pair()
  // B comes back, then a watch on the same Apple Account (W) bonds too and never listens (its host stays suspended).
  ;(work.fake as any).offered("B")
  ;(work.fake as any).offered("W")
  work.listen("B")
  // The window's timed check, every two seconds: the device that listens is the one checked.
  ;(work.fake as any).nextCandidate()
  expect(await work.fake.verify(true)).toBe(true)
  expect([work.fake.saved.owner, work.fake.saved.pending, raw().former]).toEqual(["B", undefined, undefined])
  // Taken, it is not checked again as a new device.
  ;(work.fake as any).nextCandidate()
  expect(work.fake.saved.pending).toBeUndefined()
  ;(work.fake as any).closeWindow()
})

test("only the newest pairing counts: one made now on the iPhone is taken over an old pairing that listens", () => {
  // A phone whose old device only listens takes a new pairing made now in its place (until it mirrors, as any).
  write({ ...MAIN, owner: "A" })
  const main = phone("main", { listening: "A" })
  ;(main.fake as any).offered("C")
  expect(main.fake.saved.pending).toBeUndefined()
  ;(main.fake as any).offered("C", true)
  expect(main.fake.saved.pending).toBe("C")
})

test("pairing again checks the next touch even if touch worked before Zoom was turned off", () => {
  write(MAIN)
  const { fake } = phone("main")
  const state = Object.assign(fake, { touchChecked: "A|1" })
  fake.pair()
  expect(state.touchChecked).toBeUndefined()
  expect(fake.saved.owner).toBe("A")
  ;(fake as any).closeWindow()
})

test("pairing a phone that is paired and works: its device keeps its place, its address is kept, and the timed check leaves it alone", async () => {
  write(MAIN)
  const main = phone("main")
  let checks = 0
  main.fake.exclusive = async (check) => (checks++, check())
  main.fake.pair()
  // Mirroring from its own address: not opened to any sender, which would drop the picture.
  expect(main.log.admitted).toEqual([])
  // Another device paired meanwhile (one on the same Apple Account): the one that listens stays.
  ;(main.fake as any).offered("X")
  expect(main.fake.saved.owner).toBe("A")
  await Bun.sleep(2300)
  expect(checks).toBe(0)
  ;(main.fake as any).closeWindow()
  expect(main.log.admitted).toEqual(["192.168.1.9"])
  expect([main.fake.saved.owner, main.log.gone, main.log.denied]).toEqual(["A", 0, []])
}, 20_000)

test("a phone that pairs over Bluetooth late in the window still has two minutes to be mirrored", async () => {
  write({ identity: MAIN.identity })
  const main = phone("main", { listening: null, mirroring: false })
  main.fake.pair()
  await Bun.sleep(870_000)
  expect(main.fake.status().pairingSeconds).toBe(30)
  ;(main.fake as any).offered("X")
  expect(main.fake.status().pairingSeconds).toBe(120)
  ;(main.fake as any).closeWindow()
})

test("a second phone that starts mirroring late in its first window still has two minutes to pair over Bluetooth", async () => {
  write({ ...MAIN, phones: [{ name: "work", identity: "02:00:00:00:00:03" }] })
  const work = phone("work", { listening: null, mirroring: false })
  Object.assign(work.fake, { video: { reset: () => {} } })
  work.fake.pair()
  await Bun.sleep(890_000)
  ;(work.fake as any).heard({ type: "mirror", on: true })
  await Bun.sleep(60_000)
  // Past the 15 minutes its name is kept, and the picture with it.
  expect([work.log.gone, work.fake.status().pairingSeconds]).toEqual([0, 60])
  ;(work.fake as any).closeWindow()
}, 20_000)

test("the window stays open 15 minutes; while `manina iphone pair` waits, up to 30; once it stops waiting past the 15, it closes", async () => {
  write({ identity: MAIN.identity })
  const main = phone("main", { listening: null, mirroring: false })
  main.fake.pair()
  expect(main.fake.status().pairingSeconds).toBe(900)
  main.fake.holdPairing()
  expect(main.fake.status().pairingSeconds).toBe(1800)
  // Held every second, it is still open after the 15 minutes, counting down to 30.
  for (let s = 0; s < 1000; s++) {
    await Bun.sleep(1000)
    main.fake.holdPairing()
  }
  expect(main.fake.status().pairingSeconds).toBe(800)
  // The command stops: the window closes soon after.
  await Bun.sleep(20_000)
  expect(main.fake.status().pairingSeconds).toBe(0)
  // Held to the end, it closes at 30 minutes.
  main.fake.pair()
  for (let s = 0; s < 1800; s++) {
    await Bun.sleep(1000)
    main.fake.holdPairing()
  }
  expect(main.fake.status().pairingSeconds).toBe(0)
  ;(main.fake as any).closeWindow()
}, 20_000)

test("a receiver browser cannot keep the first phone from mirroring during pairing", async () => {
  write({ identity: MAIN.identity })
  const main = phone("main", { listening: null, mirroring: false })
  main.fake.pair()
  const heard = (event: object) => (main.fake as any).heard(event)
  try {
    main.log.admitted.length = 0
    heard({ type: "owner", ip: "192.0.2.1" })
    expect(main.fake.saved.phoneIp).toBeUndefined()
    expect(main.fake.status().receiverStarting).toBeUndefined()
    await new Promise((resolve) => setTimeout(resolve, 5200))
    expect(main.log.admitted).toEqual(["any"])
    heard({ type: "owner", ip: "192.0.2.2" })
    heard({ type: "sender", id: "B" })
    expect(main.fake.saved.phoneIp).toBe("192.0.2.2")
    expect(main.fake.status().receiverStarting).toBe(true)
  } finally {
    ;(main.fake as any).closeWindow()
  }
}, 10000)

test("a phone paired over Bluetooth and never mirrored is still let in to mirror after the window closed", () => {
  write({ identity: MAIN.identity })
  const main = phone("main", { listening: null, mirroring: false })
  main.fake.pair()
  ;(main.fake as any).offered("X")
  ;(main.fake as any).closeWindow()
  expect(main.log.admitted.at(-1)).toBe("any")
  ;(main.fake as any).heard({ type: "owner", ip: "192.168.1.20" })
  expect(main.fake.saved.phoneIp).toBeUndefined()
  ;(main.fake as any).heard({ type: "sender", id: "A" })
  expect(main.fake.saved.phoneIp).toBe("192.168.1.20")
})

test("the first phone's window closes with nothing paired: its receiver is no longer announced", () => {
  write({ identity: MAIN.identity })
  const main = phone("main", { listening: null, mirroring: false })
  main.fake.pair()
  ;(main.fake as any).closeWindow()
  expect(main.log.admitted).toContain("stopped")
})

test("a new device in the window: a miss of its pointer is only 'not yet' for 20 s; a miss after that turns it away and gives the phone back its own", async () => {
  write(MAIN)
  // The phone's own device does not listen (out of range): another that paired in the window takes its place.
  const main = phone("main", { listening: null })
  main.fake.pair()
  ;(main.fake as any).offered("X")
  // Its own device stays saved until the new one passes its check.
  expect([main.fake.saved.owner, main.fake.saved.pending]).toEqual(["A", "X"])
  main.listen("X")
  expect(await main.fake.verify(true)).toBe(false)
  expect([main.log.denied, main.fake.saved.pending, main.fake.status().stage]).toEqual([[], "X", expect.stringContaining("did not show on the picture yet: looking again")])
  // Missed again soon after (a phone that has just paired may bond again first): still only "not yet".
  expect(await main.fake.verify(true)).toBe(false)
  expect(main.log.denied).toEqual([])
  await Bun.sleep(20_000)
  expect(await main.fake.verify(true)).toBe(false)
  expect(main.log.denied).toEqual(["X"])
  expect(raw()).toMatchObject({ owner: "A", denied: ["X"] })
  // No third look at it.
  expect(await main.fake.verify(true)).toBe(false)
  ;(main.fake as any).closeWindow()
}, 30_000)

test("a phone paired before this server started is never turned away by a check: the command is refused saying what was seen, and the pairing stays", async () => {
  // As twelve after a restart, with its Screen Mirroring list still open: the pointer does not show.
  write({ ...MAIN, mirrors: ["M1"], phones: [{ ...TWELVE, mirrors: ["T1"] }] })
  const file = readFileSync(join(process.env.MANINA_CONFIG_DIR!, "iphone.json"), "utf8")
  const twelve = phone("twelve")
  ;(twelve.fake as any).sender = "T1"
  const refused = await twelve.fake.verify().catch((error: Error & { code?: string }) => error)
  expect(refused).toBeInstanceOf(Error)
  expect([codeOf(refused), (refused as Error).message]).toEqual([{ code: "pointer_unseen", stage: "phones.ready" }, expect.stringContaining("Nothing was done, and the pairing is kept")])
  expect((refused as Error).message).toContain("the picture did not change where the pointer went")
  // Nothing changed anywhere, so no AssistiveTouch button lit up: turning it on is said first.
  expect((refused as Error).message).toContain("Turn AssistiveTouch on first")
  expect([twelve.log.denied, readFileSync(join(process.env.MANINA_CONFIG_DIR!, "iphone.json"), "utf8")]).toEqual([[], file])
  expect(twelve.fake.status()).toMatchObject({ paired: true, stage: expect.stringContaining("the pointer of iphone:twelve did not show") })
  // The same with one phone, the screen moving meanwhile: said so, and nothing turned away either.
  write(MAIN)
  const main = phone("main")
  // Nothing changes where the pointer went, and the screen is another when it comes back home.
  let looks = 0
  ;(main.fake as any).gray = async () => ({ width: 100, height: 200, data: new Uint8Array(100 * 200).fill(looks++ % 3 === 2 ? 200 : 0) })
  const moving = await main.fake.verify().catch((error: Error) => error)
  expect([main.log.denied, raw().owner]).toEqual([[], "A"])
  expect(String(moving)).toContain("the screen changed by itself meanwhile")
  expect(String(moving)).not.toContain("Turn AssistiveTouch on first")
  // The AssistiveTouch button lights up while the pointer is away (about 1% of the picture), the pointer itself unseen:
  // AssistiveTouch is on, so it is not what is said first.
  looks = 0
  ;(main.fake as any).gray = async () => {
    const data = new Uint8Array(100 * 200)
    if (looks++ % 3 === 1) for (let y = 150; y < 170; y++) data.fill(200, y * 100 + 85, y * 100 + 95)
    return { width: 100, height: 200, data }
  }
  const lit = await main.fake.verify().catch((error: Error) => error)
  expect(String(lit)).toContain("the picture did not change where the pointer went")
  expect(String(lit)).not.toContain("Turn AssistiveTouch on first")
}, 30_000)

test("a paired phone that comes back from a new address mirrors again, and another sender is turned away", () => {
  write({ ...MAIN, mirrors: ["AA:AA:AA:AA:AA:AA"] })
  const main = phone("main", { mirroring: false })
  const heard = (event: object) => (main.fake as any).heard(event)
  heard({ type: "ready", port: 7000 })
  expect(main.log.admitted).toEqual(["any"])
  // The phone joined another network: its id says it is this phone, and its new address is kept.
  heard({ type: "owner", ip: "192.168.1.77" })
  heard({ type: "sender", id: "AA:AA:AA:AA:AA:AA" })
  expect(raw().phoneIp).toBe("192.168.1.77")
  // Another sender on the network is dropped, and the phone may come again.
  main.log.admitted.length = 0
  heard({ type: "owner", ip: "192.168.1.50" })
  heard({ type: "sender", id: "BB:BB:BB:BB:BB:BB" })
  expect(main.log.admitted).toEqual(["closed", "any"])
  expect(raw().phoneIp).toBe("192.168.1.77")
})

test("a phone back on another phone's old address is let in by its id, and a sender turned away is told what to do", () => {
  write({ ...MAIN, mirrors: ["AA:AA:AA:AA:AA:AA"], phones: [{ ...TWELVE, mirrors: ["CC:CC:CC:CC:CC:CC"] }] })
  const main = phone("main", { mirroring: false })
  const heard = (event: object) => (main.fake as any).heard(event)
  // The router gave main the address twelve had.
  heard({ type: "owner", ip: TWELVE.phoneIp })
  heard({ type: "sender", id: "AA:AA:AA:AA:AA:AA" })
  expect(raw().phoneIp).toBe(TWELVE.phoneIp)
  heard({ type: "owner", ip: "192.168.1.50" })
  heard({ type: "sender", id: "BB:BB:BB:BB:BB:BB" })
  expect(main.fake.status().stage).toContain("manina iphone pair main")
  clearTimeout((main.fake as any).looking)
})

test("a pointer not shown yet right after mirroring starts is looked for once more before the command is refused", async () => {
  write(MAIN)
  const main = phone("main")
  // The first pass (three looks at each of two places) sees no change; the pointer shows from the second pass on.
  let looks = 0
  ;(main.fake as any).gray = async () => ({ width: 100, height: 200, data: new Uint8Array(100 * 200).fill(looks++ < 6 ? 0 : looks * 50) })
  expect(await main.fake.verify()).toBe(true)
  expect(looks).toBeGreaterThan(6)
  expect(main.log.denied).toEqual([])
}, 20_000)

test("forgetting removes the computer's own pairing with the phone, and a window opened later removes the one it kept, not one that listens", () => {
  write(MAIN)
  const main = phone("main", { listening: null })
  main.fake.forget()
  // A forgotten phone that pairs again: Windows' old pairing with it would make the new one fail without a word.
  main.fake.pair()
  expect(main.log.unpaired).toEqual(["forget A", "pair A"])
  ;(main.fake as any).closeWindow()

  write(TWELVE)
  const twelve = phone("twelve")
  twelve.fake.pair()
  expect(twelve.log.unpaired).toEqual([])
  // Closed, as each test here leaves it: an open window's checks would go on in the test files after this one.
  ;(twelve.fake as any).closeWindow()
})

test("a device the pointer check turned away loses Windows' pairing when the phone is forgotten, so it can pair again", () => {
  write({ ...MAIN, denied: ["D"] })
  const main = phone("main", { listening: null })
  main.fake.forget()
  expect(main.log.unpaired).toEqual(["forget A", "forget D"])
})
