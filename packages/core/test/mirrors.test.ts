import { afterAll, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { IPhone, pointerTravel } from "../src/device/iphone/phone.ts"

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

test("main's phone chosen under twelve's name: no picture for twelve, nothing turned away, and the person is told which name to choose", async () => {
  two()
  const { phone, denied } = phone_("twelve", "M1")
  expect(phone.status()).toMatchObject({ mirroring: false, stage: expect.stringContaining('the picture on "Manina twelve" is the iPhone "main": on that iPhone, choose Screen Mirroring > Manina') })
  await expect(IPhone.prototype.frame.call(phone)).rejects.toThrow('is the iPhone "main"')
  await expect(phone.verify()).rejects.toThrow('is the iPhone "main"')
  expect(denied).toEqual([])
  expect(saved()[1]).toMatchObject({ owner: "B" })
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

test("a picture from this phone's own id: a device new in this pairing is turned away when the pointer does not show, as with one phone; one paired before is not; seen, its id is kept", async () => {
  two(["M1"], ["T1"])
  const own = phone_("twelve", "T1", { fresh: true })
  expect(await own.phone.verify()).toBe(false)
  expect(own.denied).toEqual(["B"])
  two(["M1"], ["T1"])
  const before = phone_("twelve", "T1")
  await expect(before.phone.verify()).rejects.toThrow("the pairing is kept")
  expect([before.denied, saved()[1].owner]).toEqual([[], "B"])
  two(["M1"], [])
  const seen = phone_("twelve", "T2", { moves: true })
  expect(await seen.phone.verify()).toBe(true)
  expect(saved()[1].mirrors).toEqual(["T2"])
}, 20_000)

test("one phone alone, its device new in this pairing, is turned away as before, whatever the receiver says", async () => {
  writeFileSync(file(), JSON.stringify({ phones: [{ name: "main", identity: "02:00:00:00:00:01", owner: "A", phoneIp: "192.168.1.9" }] }))
  const { phone, denied } = phone_("main", undefined, { fresh: true })
  expect(await phone.verify()).toBe(false)
  expect(denied).toEqual(["A"])
}, 20_000)

test("the pointer's travel: the phone's own MANINA_POINTER_NAME, else MANINA_POINTER, else set by hand, else measured, else the 15 Pro Max's", () => {
  const keep = { ...process.env }
  const travel = (name: string, saved?: number[]) => pointerTravel(name, saved).travel
  try {
    delete process.env.MANINA_POINTER
    delete process.env.MANINA_POINTER_TWELVE
    expect(pointerTravel("twelve")).toEqual({ travel: [-71, 543, 1177], from: "default" })
    expect(pointerTravel("twelve", undefined, [-50, 481, 1034])).toEqual({ travel: [-50, 481, 1034], from: "measured" })
    // Set by hand comes before measured.
    expect(pointerTravel("twelve", [-64, 493, 1066], [-50, 481, 1034])).toEqual({ travel: [-64, 493, 1066], from: "saved" })
    // A saved value that cannot be a screen's is not used.
    expect(travel("twelve", [0, 0, 0])).toEqual([-71, 543, 1177])
    expect(pointerTravel("twelve", [0, 0, 0], [-50, 481, 1034]).from).toBe("measured")
    process.env.MANINA_POINTER = "-70 540 1170"
    expect(pointerTravel("twelve", [-64, 493, 1066], [-50, 481, 1034])).toEqual({ travel: [-70, 540, 1170], from: "env" })
    process.env.MANINA_POINTER_TWELVE = "-64 493 1066"
    expect([travel("twelve"), travel("main")]).toEqual([[-64, 493, 1066], [-70, 540, 1170]])
    process.env.MANINA_POINTER_MY_PHONE = "-60 480 1000"
    expect(travel("my-phone")).toEqual([-60, 480, 1000])
  } finally {
    for (const key of ["MANINA_POINTER", "MANINA_POINTER_TWELVE", "MANINA_POINTER_MY_PHONE"]) {
      if (keep[key] === undefined) delete process.env[key]
      else process.env[key] = keep[key]
    }
  }
}, 20_000)

const phone_ = phone
