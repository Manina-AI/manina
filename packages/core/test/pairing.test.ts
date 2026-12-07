import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { firstIphone, IPhone, iphoneId, iphoneNames, iphoneNameTaken, iphoneReceiver, loadIphone, pairedIphones } from "../src/device/iphone/phone.ts"
import { codeOf } from "../src/stats.ts"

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
  const log = { denied: [] as string[], admitted: [] as string[], checks: 0, gone: 0, input: [] as string[] }
  let shown = 0
  const fake = Object.create(IPhone.prototype) as Fake
  const radio = {
    status: { ready: true, phone: undefined as string | undefined, radio: "powered on", advertising: true, stage: "" },
    deny: (id: string) => log.denied.push(id),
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
    radio,
    air: { admit: (ip: string) => log.admitted.push(ip), close: () => log.admitted.push("closed") },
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

test("a first phone paired under a name of its own leaves an identity at the top, so an older Manina never writes the file anew", () => {
  write({ phones: [TWELVE] })
  phone("twelve").fake.setPointer(undefined)
  const body = raw()
  expect(body).toMatchObject({ identity: expect.stringMatching(/^02:/), phones: [TWELVE] })
  expect(body.owner).toBeUndefined()
  // That placeholder is no phone to choose from.
  expect([iphoneNames(), pairedIphones()]).toEqual([["main", "twelve"], ["twelve"]])
})

test("forgetting one of two: it leaves the file, its receiver stops, and its device is never taken by the other's pairing", async () => {
  write({ ...MAIN, phones: [TWELVE] })
  const twelve = phone("twelve")
  twelve.fake.forget()
  expect(twelve.log.gone).toBe(1)
  expect(raw()).toEqual({ ...MAIN, former: { B: "twelve" } })

  // Later a third phone pairs while twelve's old device, still bonded with this Mac, listens: not taken.
  write({ ...raw(), phones: [{ name: "work", identity: "02:00:00:00:00:03" }] })
  const work = phone("work", { listening: "B" })
  ;(work.fake as any).offered("B")
  expect(work.fake.saved.owner).toBeUndefined()
  expect(work.fake.status().stage).toContain('was the iPhone "twelve", which was forgotten')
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

test("a new device in the window: a first miss of its pointer is only 'not yet'; the second turns it away and gives the phone back its own", async () => {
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
  expect(await main.fake.verify(true)).toBe(false)
  expect(main.log.denied).toEqual(["X"])
  expect(raw()).toMatchObject({ owner: "A", denied: ["X"] })
  // No third look at it.
  expect(await main.fake.verify(true)).toBe(false)
  ;(main.fake as any).closeWindow()
}, 30_000)

test("another of this Mac's phones that takes the receiver in the window (its address changed) does not become this phone's address", () => {
  write({ ...MAIN, mirrors: ["M1"], phones: [{ ...TWELVE, mirrors: ["T1"] }] })
  const twelve = phone("twelve", { mirroring: false })
  twelve.fake.pair()
  // The receiver reports the sender that became its owner, then the session's AirPlay id: main's.
  ;(twelve.fake as any).took = { ip: "192.168.1.33", before: "192.168.1.10" }
  ;(twelve.fake as any).saved.phoneIp = "192.168.1.33"
  ;(twelve.fake as any).senderIs("M1")
  expect(twelve.fake.saved.phoneIp).toBe("192.168.1.10")
  expect(twelve.log.admitted.at(-1)).toBe("any")
  // Said once main's picture is gone from this receiver (until then, which name to choose on each).
  expect(twelve.fake.status().stage).toContain('the picture on "Manina twelve" is the iPhone "main"')
  expect((twelve.fake as any).checkNote).toContain('192.168.1.33 is the iPhone "main": on the iPhone being paired, choose Screen Mirroring > Manina twelve')
  ;(twelve.fake as any).closeWindow()
})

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
}, 20_000)

test("at first use, a device that paired in this window is turned away at once when its pointer does not show, and the phone gets its own back", async () => {
  write(MAIN)
  const main = phone("main", { listening: null })
  main.fake.pair()
  ;(main.fake as any).offered("X")
  main.listen("X")
  expect(await main.fake.verify()).toBe(false)
  expect(main.log.denied).toEqual(["X"])
  expect(raw()).toMatchObject({ owner: "A", denied: ["X"] })
  ;(main.fake as any).closeWindow()
}, 20_000)

test("a name that nothing paired as is let go when its window closes; the first phone's is kept", () => {
  write({ ...MAIN, phones: [{ name: "wrok", identity: "02:00:00:00:00:09" }] })
  const wrok = phone("wrok", { mirroring: false })
  wrok.fake.pair()
  ;(wrok.fake as any).closeWindow()
  expect([wrok.log.gone, raw().phones, iphoneNames()]).toEqual([1, undefined, ["main"]])

  write({ identity: MAIN.identity })
  const main = phone("main", { mirroring: false })
  main.fake.pair()
  ;(main.fake as any).closeWindow()
  expect([main.log.gone, raw()]).toEqual([0, { identity: MAIN.identity }])
})

test("swipes and the edge swipe back scale with the phone's pointer travel; the first phone's stay as they were", async () => {
  write({ ...MAIN, phones: [{ ...TWELVE, pointer: [-64, 493, 1066] }] })
  const twelve = phone("twelve")
  await twelve.fake.swipe("up")
  await twelve.fake.swipe("left")
  const main = phone("main")
  await main.fake.swipe("up")
  expect([...twelve.log.input, ...main.log.input]).toEqual(["flick 0 -408 10", "flick -318 0 10", "flick 0 -450 10"])
})

test("an iPhone's pointer travel is three whole numbers that can be a screen's", () => {
  write(MAIN)
  const main = phone("main")
  for (const bad of [[0, 0, 0], [600, 543, 1177], [-71.5, 543, 1177]] as [number, number, number][]) expect(() => main.fake.setPointer(bad)).toThrow("three whole numbers")
  expect(main.fake.status().pointer).toEqual({ travel: [-71, 543, 1177], from: "default" })
})

/** A phone of `phone`'s, with what the constructor works out: whether it is the first, its receiver and key file. */
function named(name: string, first: boolean) {
  const p = phone(name)
  Object.assign(p.fake, {
    first,
    id: first ? "iphone" : `iphone:${name}`,
    receiver: first ? "Manina" : `Manina ${name}`,
    keyName: first ? "airplay.pem" : `airplay-${name}.pem`,
  })
  return p
}

test("renamed, the first phone keeps the file's shape, with its name at the top; named back, the file is as it was", () => {
  write(MAIN)
  expect([iphoneNames(), firstIphone(), iphoneId("main")]).toEqual([["main"], "main", "iphone"])
  const main = named("main", true)
  main.fake.rename("kitchen")
  expect(raw()).toEqual({ name: "kitchen", ...MAIN })
  // Still the first phone: held as plain `iphone`, mirroring to plain "Manina".
  expect([iphoneNames(), pairedIphones(), firstIphone(), iphoneId("kitchen"), iphoneReceiver("kitchen"), main.fake.id]).toEqual([["kitchen"], ["kitchen"], "kitchen", "iphone", "Manina", "iphone"])
  // "main" is free now: a second phone may be called so, and is not the first.
  expect([iphoneNameTaken("main"), iphoneId("main")]).toEqual([undefined, "iphone:main"])
  main.fake.rename("main")
  expect(raw()).toEqual(MAIN)
})

test("renamed, another phone takes all it has with it and keeps its receiver; its old name stays taken until it is named back", () => {
  const twelve = { ...TWELVE, pointer: [-50, 481, 1034], measured: [-50, 480, 1036], ways: { back: "arrow" }, mirrors: ["T1"] }
  write({ ...MAIN, former: { Z: "twelve", Y: "old" }, phones: [twelve] })
  const p = named("twelve", false)
  p.fake.rename("kitchen")
  expect(raw()).toEqual({ ...MAIN, former: { Z: "kitchen", Y: "old" }, phones: [{ ...twelve, name: "kitchen", receiver: "Manina twelve", key: "airplay-twelve.pem" }] })
  expect([p.fake.id, iphoneId("kitchen"), iphoneReceiver("kitchen"), p.fake.status().name]).toEqual(["iphone:kitchen", "iphone:kitchen", "Manina twelve", "kitchen"])
  // The pointer travel and where it comes from go with it.
  expect(p.fake.status().pointer).toMatchObject({ travel: [-50, 481, 1034], from: "saved" })
  // A new phone called twelve would mirror to the same receiver.
  expect(iphoneNameTaken("twelve")).toContain('iphone:kitchen still mirrors to the receiver "Manina twelve"')
  expect(iphoneNameTaken("twelve", "kitchen")).toBeUndefined()
  expect(iphoneNameTaken("main", "kitchen")).toContain("another iPhone of this Mac is iphone:main")
  p.fake.rename("twelve")
  expect(raw()).toEqual({ ...MAIN, former: { Z: "twelve", Y: "old" }, phones: [twelve] })
})

test("in a new config dir the first phone made is the first whatever its name; with no name it is main", () => {
  loadIphone("kitchen")
  expect(raw()).toEqual({ name: "kitchen", identity: expect.stringMatching(/^02:/) })
  expect([firstIphone(), iphoneId("kitchen")]).toEqual(["kitchen", "iphone"])
  loadIphone("work")
  expect([iphoneNames(), iphoneId("work")]).toEqual([["kitchen", "work"], "iphone:work"])
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-pairing-"))
  loadIphone("main")
  expect(Object.keys(raw())).toEqual(["identity"])
  expect(firstIphone()).toBe("main")
})
