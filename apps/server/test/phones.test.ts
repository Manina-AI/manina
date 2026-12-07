import { afterAll, beforeEach, expect, mock, test } from "bun:test"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { firstIphone, IPhone, iphoneHost, iphoneId, iphoneName, iphoneNames, loadIphone, setStatsSink, type IPhoneStatus } from "@manina/core"
import { createApp } from "../src/app.ts"
import { iphoneOf, IPhoneWatch, missing, Phones, phoneSpec } from "../src/phones.ts"
import { localName, runRecord } from "../src/runs.ts"

// Each test has a config dir of its own: what iPhones this computer has is read from iphone.json there.
const before = process.env.MANINA_CONFIG_DIR
beforeEach(() => {
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-phones-"))
})
afterAll(() => {
  if (before === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = before
})
const iphoneFile = () => join(process.env.MANINA_CONFIG_DIR!, "iphone.json")
const twoPhones = () =>
  writeFileSync(iphoneFile(), JSON.stringify({ phones: [
    { name: "main", identity: "02:00:00:00:00:01", owner: "A", phoneIp: "192.168.1.9" },
    { name: "work", identity: "02:00:00:00:00:02", owner: "B", phoneIp: "192.168.1.10" },
  ] }))

/** Phones whose iPhones are stand-ins, by name, so that no native program is started; `unlike` changes one's status. */
function standIns(phones: Phones, unlike: Record<string, Partial<IPhoneStatus>> = {}) {
  const made = new Map<string, IPhone>()
  const status = (name: string): IPhoneStatus => ({ name, receiver: name === "main" ? "Manina" : `Manina ${name}`, bluetooth: "powered on", advertising: true, paired: true, keyboard: true, stage: "", mirroring: true, model: "", phoneIp: null, pairingSeconds: 0, ...unlike[name] })
  Object.assign(phones, {
    hold: (name: string) => {
      if (!made.has(name)) made.set(name, Object.assign(Object.create(IPhone.prototype), { id: iphoneId(name), status: () => status(name) }))
      // Held, as Phones holds a real one: whatever the computer, it is one of this server's iPhones.
      const held = (phones as unknown as { held: Map<string, unknown> }).held
      if (!held.has(name)) held.set(name, { phone: made.get(name), watch: { drop() {}, paired() {}, forgotten() {} } })
      return made.get(name)!
    },
  })
  return phones
}

test("an iphone.json from before there could be several is one phone, main, plain `iphone`; it is rewritten only when saved", async () => {
  const old = JSON.stringify({ identity: "02:aa:bb:cc:dd:ee", owner: "A", phoneIp: "192.168.1.9" })
  writeFileSync(iphoneFile(), old)
  const phones = standIns(new Phones(() => { throw new Error("no brain") }))
  expect(iphoneNames()).toEqual(["main"])
  expect(phones.named()).toBe("main")
  expect((await phones.pick("iphone")).id).toBe("iphone")
  expect((await phones.pick("iphone:main")).id).toBe("iphone")
  expect(readFileSync(iphoneFile(), "utf8")).toBe(old)
  // Forgotten, as before: nobody is let in, and the identity stays, in the shape an older Manina reads.
  const phone = Object.assign(Object.create(IPhone.prototype), {
    saved: { name: "main", identity: "02:aa:bb:cc:dd:ee", owner: "A", phoneIp: "192.168.1.9" },
    radio: { owners: () => {}, accept: () => {} },
    air: { close: () => {} },
  }) as IPhone
  phone.forget()
  expect(JSON.parse(readFileSync(iphoneFile(), "utf8"))).toEqual({ identity: "02:aa:bb:cc:dd:ee", former: { A: "main" } })
})

test("an iPhone's name is up to 20 letters, digits and -, not beginning with -; Work and work are one; anything else is refused with what is allowed", () => {
  expect(iphoneName("Work-2b")).toBe("work-2b")
  expect(iphoneName("12")).toBe("12")
  for (const bad of ["", "-x", "--phone", "a:b", "a_b", "my phone", "手机", "x".repeat(21), "a/b", "a.b"]) expect(() => iphoneName(bad)).toThrow("use 1 to 20 letters, digits or -, beginning with a letter or a digit")
  expect(iphoneOf("iphone")).toBeUndefined()
  expect(iphoneOf("iphone:Work")).toBe("work")
  expect(() => iphoneOf("iphone:")).toThrow("cannot name an iPhone")
  expect(() => iphoneOf("android:abc")).toThrow("not an iPhone")
})

test("a name nothing paired as (mistyped, or being paired) blocks nothing: `pair`, `forget` and `--phone iphone` mean the paired one", async () => {
  writeFileSync(iphoneFile(), JSON.stringify({ identity: "02:00:00:00:00:01", owner: "A", phoneIp: "192.168.1.9", phones: [{ name: "wrok", identity: "02:00:00:00:00:09" }] }))
  const phones = standIns(new Phones(() => { throw new Error("no brain") }))
  const paired: string[] = []
  Object.assign(phones, { hold: (name: string) => Object.assign(Object.create(IPhone.prototype), { id: iphoneId(name), pair: () => paired.push(name), status: () => ({ name, pairingSeconds: 0 }) }) })
  expect(phones.named()).toBe("main")
  expect(phones.pair()).toMatchObject({ name: "main" })
  expect(paired).toEqual(["main"])
  // Asked for by its name, it is still there to pair.
  expect(phones.named("wrok")).toBe("wrok")
})

test("this Mac takes four iPhones at most: a fifth is refused with what to do, one of the four pairs again", () => {
  writeFileSync(iphoneFile(), JSON.stringify({ identity: "02:00:00:00:00:01", owner: "A", phones: ["b", "c", "d"].map((name, i) => ({ name, identity: `02:00:00:00:00:0${i + 2}`, owner: name.toUpperCase() })) }))
  const phones = new Phones(() => { throw new Error("no brain") })
  Object.assign(phones, { hold: (name: string) => Object.assign(Object.create(IPhone.prototype), { pair: () => {}, status: () => ({ name, pairingSeconds: 0 }) }) })
  expect(() => phones.pair("e")).toThrow("this Mac drives 4 iPhones at most (main, b, c, d): forget one first, `manina iphone forget NAME`")
  expect(phones.pair("c")).toMatchObject({ name: "c" })
})

test("with several iPhones, the picture for a page that names none is refused as such, not said to be missing", async () => {
  twoPhones()
  const phones = new Phones(() => { throw new Error("no brain") })
  await expect(phones.screen()).rejects.toThrow("several phones: say which with --phone (iphone:main, iphone:work)")
  expect(await phones.screen("work")).toBeUndefined()
  const { app } = createApp({ token: "t" })
  const answer = await app.request("/iphone/screen", { headers: { authorization: "Bearer t" } })
  expect([answer.status, ((await answer.json()) as { code: string }).code]).toEqual([409, "several_phones"])
})

test("`--phone iphone` is the only iPhone; with several paired it is refused, for a run and a direct command alike; iphone:NAME picks one", async () => {
  twoPhones()
  const phones = standIns(new Phones(() => { throw new Error("no brain") }))
  const several = "several phones: say which with --phone (iphone:main, iphone:work)"
  await expect(phones.pick("iphone")).rejects.toThrow(several) // a run
  await expect(phones.one("iphone")).rejects.toThrow(several) // a direct command
  expect(() => phones.forget()).toThrow("several iPhones: say which, `manina iphone forget NAME` (main, work)")
  expect((await phones.pick("iphone:work")).id).toBe("iphone:work")
  expect((await phones.pick("iphone:main")).id).toBe("iphone")
  expect(await phones.one("iphone:work")).toMatchObject({ phone: "iphone:work" })
  await expect(phones.pick("iphone:home")).rejects.toThrow('unknown phone "iphone:home" (this Mac\'s iPhones: iphone:main, iphone:work)')
})

test("iphone:any and iphone:all name no phone: refused as a name, and where one phone is meant, with why", async () => {
  twoPhones()
  const phones = standIns(new Phones(() => { throw new Error("no brain") }))
  for (const spec of ["iphone:any", "iphone:ALL"]) expect(() => iphoneOf(spec)).toThrow("cannot name an iPhone: iphone:any and iphone:all stand for a choice among the iPhones")
  const { app } = createApp({ token: "t" })
  const pair = await app.request("/iphone/pair", { method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json" }, body: JSON.stringify({ phone: "iphone:any" }) })
  expect([pair.status, ((await pair.json()) as { code: string }).code]).toEqual([422, "input_invalid"])
  // A direct command, or find: a place on the screen is one phone's.
  const place = "iphone:any is for `manina run` only: a place on the screen belongs to the phone it was read from, so name the phone (`manina devices` lists them)"
  await expect(phones.one("iphone:any")).rejects.toThrow(place)
  await expect(phones.pick("iphone:Any")).rejects.toThrow(place)
  await expect(phones.one("iphone:all")).rejects.toThrow("iphone:all is not built yet: name each phone")
  await expect(phones.pick("iphone:all")).rejects.toThrow("iphone:all is not built yet")
})

test("the iPhones iphone:any chooses from: the paired ones in the order they were added, by the --phone value devices lists, with why one is not ready", () => {
  writeFileSync(iphoneFile(), JSON.stringify({ phones: [
    { name: "main", identity: "02:00:00:00:00:01", owner: "A" },
    { name: "spare", identity: "02:00:00:00:00:03" },
    { name: "twelve", identity: "02:00:00:00:00:02", owner: "B" },
    { name: "mini", identity: "02:00:00:00:00:04", owner: "C" },
  ] }))
  const phones = standIns(new Phones(() => { throw new Error("no brain") }), { main: { mirroring: false }, mini: { keyboard: false } })
  if (!iphoneHost()) return expect(() => phones.anyIphones()).toThrow("no iPhone has paired")
  expect(phones.anyIphones().map(({ phone, device, why }) => [phone, device?.id ?? why])).toEqual([
    ["iphone:main", "not mirroring"],
    ["iphone:twelve", "iphone:twelve"],
    ["iphone:mini", "not connected over Bluetooth"],
  ])
  // Another phone's picture on twelve's receiver: twelve is passed over, and why is said.
  const wrong = standIns(new Phones(() => { throw new Error("no brain") }), { twelve: { mirroring: false, otherPicture: "main" } })
  expect(wrong.anyIphones().find(({ phone }) => phone === "iphone:twelve")).toEqual({ phone: "iphone:twelve", why: "showing the picture of iphone:main" })
  // One paired: it is plain `iphone`, as `manina devices` lists it.
  writeFileSync(iphoneFile(), JSON.stringify({ phones: [{ name: "main", identity: "02:00:00:00:00:01", owner: "A" }] }))
  const one = standIns(new Phones(() => { throw new Error("no brain") }))
  expect(one.anyIphones().map(({ phone, device }) => [phone, device?.id])).toEqual([["iphone", "iphone"]])
  writeFileSync(iphoneFile(), JSON.stringify({ phones: [] }))
  expect(() => phones.anyIphones()).toThrow("no iPhone has paired with this Mac")
})

test("two iPhones are held apart: one command on each at once, never two on the same one", async () => {
  twoPhones()
  let release = () => {}
  const going: string[] = []
  const { app } = createApp({
    token: "t",
    iphoneInput: (line) => (going.push(line), new Promise<void>((resolve) => (release = resolve))),
  })
  const input = (body: object) => app.request("/iphone/input", { method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json" }, body: JSON.stringify(body) })
  const first = input({ line: "key esc", phone: "iphone:work" })
  await Bun.sleep(10)
  const releaseWork = release
  const second = input({ line: "key esc", phone: "iphone:main" })
  await Bun.sleep(10)
  expect(going).toEqual(["key esc", "key esc"]) // both are being sent at once
  const again = await input({ line: "key tab", phone: "iphone:work" })
  expect([again.status, ((await again.json()) as { code: string }).code]).toEqual([409, "busy"])
  const unnamed = await input({ line: "key tab" })
  expect([unnamed.status, ((await unnamed.json()) as { code: string }).code]).toEqual([409, "several_phones"])
  releaseWork()
  release()
  expect([(await first).status, (await second).status]).toEqual([200, 200])
})

test("a phone is a kind and an id, and a serial reached over Wi-Fi keeps its port", () => {
  expect(phoneSpec("")).toEqual(["", ""])
  expect(phoneSpec("iphone")).toEqual(["iphone", ""])
  expect(phoneSpec("android:R58M1234")).toEqual(["android", "R58M1234"])
  expect(phoneSpec("android:192.168.1.5:5555")).toEqual(["android", "192.168.1.5:5555"])
  expect(phoneSpec("simulator:00000000-0000-4000-8000-000000000001")).toEqual(["simulator", "00000000-0000-4000-8000-000000000001"])
})

test("looking at the iPhone's screen never starts one: with none held there is no picture", async () => {
  const phones = new Phones(() => {
    throw new Error("no brain is needed to look")
  })
  expect(await phones.screen()).toBeUndefined()
  // nothing was made to hold an iPhone (its Bluetooth and its receiver start with it)
  expect((phones as unknown as { held: Map<string, unknown> }).held.size).toBe(0)
})

test("a preview only returns a picture from the same mirroring session", async () => {
  const phones = new Phones(() => { throw new Error("no brain is needed to look") })
  const jpeg = Uint8Array.of(1, 2, 3)
  const frame = mock((): Promise<Uint8Array | undefined> => Promise.resolve(undefined))
  // Use the real preview method with a scripted decoder. Constructing an IPhone would start native helpers.
  const receiver = { mirroring: false, session: 0, video: { frame } }
  Object.assign(phones, { held: new Map([["main", { phone: Object.setPrototypeOf(receiver, IPhone.prototype) }]]) })
  expect(await phones.screen()).toBeUndefined()
  expect(frame).not.toHaveBeenCalled()

  receiver.mirroring = true
  expect(await phones.screen()).toBeUndefined() // before the first decoded frame
  frame.mockResolvedValue(jpeg)
  expect(await phones.screen()).toEqual(jpeg)

  const last = Promise.withResolvers<Uint8Array>()
  frame.mockReturnValueOnce(last.promise)
  const pending = phones.screen()
  receiver.mirroring = false
  expect(await phones.screen()).toBeUndefined()
  expect(frame).toHaveBeenCalledTimes(3)
  receiver.mirroring = true
  receiver.session++
  last.resolve(jpeg)
  expect(await pending).toBeUndefined()
  expect(await phones.screen()).toEqual(jpeg)
})

test("manual selection refuses ambiguity, missing phones and an invalid explicit iPhone", async () => {
  const phones = new Phones(() => { throw new Error("manual selection needs no brain") })
  phones.list = async () => ({ devices: [
    { platform: "iphone", id: "iphone", state: "device" },
    { platform: "android", id: "192.168.1.5:5555", state: "device" },
  ], problems: [] })
  await expect(phones.one()).rejects.toThrow("iphone, android:192.168.1.5:5555")
  await expect(phones.one("iphone:wrong")).rejects.toThrow("unknown phone")
  await expect(phones.one("")).rejects.toThrow("unknown phone")
  phones.list = async () => ({ devices: [], problems: [] })
  await expect(phones.one()).rejects.toThrow("no phone available")
})

test("the iPhone's links and pairing are followed as kinds and spans, and stop counting when the server stops", () => {
  const sent: [string, object][] = []
  setStatsSink((event, props) => sent.push([event, props]))
  try {
    let now = 0
    const status: IPhoneStatus = { name: "main", receiver: "Manina", bluetooth: "powered on", advertising: true, paired: true, keyboard: false, stage: "connecting", mirroring: false, model: "iPhone16,2", phoneIp: "192.168.1.9", pairingSeconds: 0 }
    const watch = new IPhoneWatch(() => status, () => now)
    watch.check()
    expect(sent).toEqual([])
    // Mirroring chosen again after the server started, with no pairing open.
    status.keyboard = true
    status.mirroring = true
    watch.check()
    expect(sent.splice(0)).toEqual([
      ["iphone_connected", { link: "mirroring", first_since_start: true, while_pairing: false }],
      ["iphone_connected", { link: "bluetooth", first_since_start: true, while_pairing: false }],
    ])
    now = 7 * 60_000
    status.mirroring = false
    watch.check()
    status.mirroring = true
    watch.check()
    expect(sent.splice(0)).toEqual([
      ["iphone_disconnected", { link: "mirroring", lasted: "5_15m", ended: "lost" }],
      ["iphone_connected", { link: "mirroring", first_since_start: false, while_pairing: false }],
    ])
    // A pairing that runs out with the phone not mirroring: what was missing.
    status.mirroring = false
    status.pairingSeconds = 180
    watch.paired()
    watch.check()
    now += 3 * 60_000
    status.pairingSeconds = 0
    watch.check()
    expect(sent.splice(0)).toEqual([
      ["pairing_started", {}],
      ["iphone_disconnected", { link: "mirroring", lasted: "under_1m", ended: "lost" }],
      ["pairing_ended", { result: "timed_out", missing: "not_mirroring", took: "1_5m" }],
    ])
    // One that gets all the way.
    status.pairingSeconds = 180
    watch.paired()
    status.mirroring = true
    watch.check()
    expect(sent.splice(0)).toEqual([
      ["pairing_started", {}],
      ["iphone_connected", { link: "mirroring", first_since_start: false, while_pairing: true }],
      ["pairing_ended", { result: "succeeded", missing: "none", took: "under_1m" }],
    ])
    // The server stops with both links up: each has lasted until now, and ended with the server. Once.
    now += 20 * 60_000
    watch.stop()
    watch.stop()
    expect(sent.splice(0)).toEqual([
      ["iphone_disconnected", { link: "mirroring", lasted: "15_60m", ended: "server_stopped" }],
      ["iphone_disconnected", { link: "bluetooth", lasted: "15_60m", ended: "server_stopped" }],
    ])
    status.mirroring = false
    watch.check()
    expect(sent).toEqual([])
  } finally {
    setStatsSink(undefined)
  }
})

test("what a pairing lacked is a kind, never the status's own words", () => {
  const base: IPhoneStatus = { name: "main", receiver: "Manina", bluetooth: "powered on", advertising: true, paired: true, keyboard: true, stage: "", mirroring: true, model: "", phoneIp: null, pairingSeconds: 0 }
  expect(missing(base)).toBe("none")
  expect(missing({ ...base, bluetooth: "permission denied" })).toBe("bluetooth_permission")
  expect(missing({ ...base, bluetooth: "the Bluetooth helper stopped" })).toBe("bluetooth_off")
  expect(missing({ ...base, paired: false })).toBe("not_paired")
  expect(missing({ ...base, keyboard: false, stage: "turned away Bluetooth device 1a2b3c4d: its pointer did not move the mirrored picture" })).toBe("other_device")
  expect(missing({ ...base, keyboard: false })).toBe("bluetooth_not_connected")
  expect(missing({ ...base, mirroring: false })).toBe("not_mirroring")
})

test("pairing opened again while it is open is one pairing: one start, one end, timed from the first", () => {
  const sent: [string, object][] = []
  setStatsSink((event, props) => sent.push([event, props]))
  try {
    let now = 0
    const status: IPhoneStatus = { name: "main", receiver: "Manina", bluetooth: "powered on", advertising: true, paired: false, keyboard: false, stage: "", mirroring: false, model: "", phoneIp: null, pairingSeconds: 180 }
    const watch = new IPhoneWatch(() => status, () => now)
    watch.paired()
    now = 3 * 60_000
    watch.paired()
    now = 6 * 60_000
    status.pairingSeconds = 0
    watch.check()
    expect(sent).toEqual([
      ["pairing_started", {}],
      ["pairing_ended", { result: "timed_out", missing: "not_paired", took: "5_15m" }],
    ])
  } finally {
    setStatsSink(undefined)
  }
})

test("a run's iPhone by the name it has here, shown on this computer when there are several; never in the record synced to the account", () => {
  const iphone = { id: "iphone", source: "iphone" }
  const twelve = { id: "iphone:twelve", source: "iphone" }
  expect([localName(iphone, false), localName(twelve, true), localName(iphone, true), localName({ id: "android-R58", source: "adb" }, true)]).toEqual([{}, { local: "iphone:twelve" }, { local: "iphone:main" }, {}])
  const record = runRecord({ id: "1", at: "t", goal: "g", phone: "iPhone (iPhone13,2)", local: "iphone:twelve", planner: "own", plan: "", status: "done", text: "", seconds: 1, steps: [] }, "iphone")
  expect(JSON.stringify(record)).not.toContain("twelve")
  expect(JSON.stringify(record)).not.toContain("iPhone13")
})

/**
 * Phones whose iPhones are stand-ins that keep iphone.json as the real ones do (made in it the first time, renamed
 * in it), with no native program started: by name, as `hold` gives them.
 */
function keeping(phones: Phones) {
  const made = new Map<string, IPhone>()
  Object.assign(phones, {
    hold: (name: string) => {
      if (!made.has(name)) {
        const saved = loadIphone(name)
        const first = firstIphone() === name
        const phone: any = Object.assign(Object.create(IPhone.prototype), {
          saved,
          first,
          id: first ? "iphone" : `iphone:${name}`,
          receiver: saved.receiver ?? (first ? "Manina" : `Manina ${name}`),
          keyName: first ? "airplay.pem" : `airplay-${name}.pem`,
          pair: () => {},
        })
        phone.status = () => ({ name: phone.saved.name, receiver: phone.receiver, paired: Boolean(phone.saved.owner), keyboard: true, mirroring: true, pairingSeconds: 0 })
        made.set(name, phone)
      }
      const phone = made.get(name)!
      made.delete(name)
      made.set(((phone as unknown as { saved: { name: string } }).saved).name, phone)
      return phone
    },
  })
  return phones
}
const json = () => JSON.parse(readFileSync(iphoneFile(), "utf8"))

test("`iphone pair NAME` with no iPhone yet pairs it under that name, as the first phone; with no name it is main, as before", () => {
  const fresh = keeping(new Phones(() => { throw new Error("no brain") }))
  expect(fresh.pair("kitchen")).toMatchObject({ name: "kitchen", receiver: "Manina" })
  expect([iphoneNames(), json().name, json().phones]).toEqual([["kitchen"], "kitchen", undefined])
  // `iphone status` first made the unpaired first phone, main: the name given takes its place.
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-phones-"))
  const looked = keeping(new Phones(() => { throw new Error("no brain") }))
  expect(looked.statuses().map((s) => s.name)).toEqual(["main"])
  const identity = json().identity
  expect(looked.pair("kitchen")).toMatchObject({ name: "kitchen", receiver: "Manina" })
  expect([iphoneNames(), json()]).toEqual([["kitchen"], { name: "kitchen", identity }])
  // No name: main, as on every install before.
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-phones-"))
  expect(keeping(new Phones(() => { throw new Error("no brain") })).pair()).toMatchObject({ name: "main", receiver: "Manina" })
  expect(Object.keys(json())).toEqual(["identity"])
})

test("renamed, the first phone is reached by its new name and by plain `iphone`; a name taken, reserved or malformed is refused", async () => {
  writeFileSync(iphoneFile(), JSON.stringify({ identity: "02:00:00:00:00:01", owner: "A", phoneIp: "192.168.1.9" }))
  const phones = keeping(new Phones(() => { throw new Error("no brain") }))
  expect(phones.rename("main", "Kitchen")).toMatchObject({ name: "kitchen", receiver: "Manina" })
  expect((await phones.pick("iphone:kitchen")).id).toBe("iphone")
  expect((await phones.pick("iphone")).id).toBe("iphone")
  expect(phones.named()).toBe("kitchen")
  await expect(phones.pick("iphone:main")).rejects.toThrow('unknown phone "iphone:main" (this Mac\'s iPhones: iphone:kitchen)')
  // A run on it says the name it has now.
  expect(localName({ id: "iphone", source: "iphone" }, true)).toEqual({ local: "iphone:kitchen" })

  writeFileSync(iphoneFile(), JSON.stringify({ ...json(), phones: [{ name: "work", identity: "02:00:00:00:00:02", owner: "B" }] }))
  expect(() => phones.rename("work", "kitchen")).toThrow('"kitchen" is taken: another iPhone of this Mac is iphone:kitchen')
  expect(() => phones.rename("work", "any")).toThrow("cannot name an iPhone: iphone:any and iphone:all")
  expect(() => phones.rename("work", "my phone")).toThrow("use 1 to 20 letters, digits or -")
  expect(() => phones.rename("nope", "x")).toThrow('unknown phone "iphone:nope"')
  expect(phones.rename("work", "office")).toMatchObject({ name: "office", receiver: "Manina work" })
  // A new phone may not be called work while office still mirrors to "Manina work".
  expect(() => phones.pair("work")).toThrow('"work" is taken: iphone:office still mirrors to the receiver "Manina work"')
  expect(phones.rename("office", "work")).toMatchObject({ name: "work", receiver: "Manina work" })
  expect(json().phones).toEqual([{ name: "work", identity: "02:00:00:00:00:02", owner: "B" }])
})

test("a rename while a run or a command has the phone is refused with why, and the phone keeps its name", async () => {
  twoPhones()
  const { app, runs, phones } = createApp({ token: "t" })
  keeping(phones)
  const rename = (name: string) =>
    app.request("/iphone/rename", { method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json" }, body: JSON.stringify({ phone: "iphone:work", name }) })
  {
    using _ = await runs.hold({ id: "iphone:work" }, "run")
    const refused = await rename("office")
    expect([refused.status, ((await refused.json()) as { error: string }).error]).toEqual([409, expect.stringMatching(/^iphone:work is not renamed: a run is using it/)])
    expect(iphoneNames()).toEqual(["main", "work"])
  }
  const done = await rename("office")
  expect([done.status, ((await done.json()) as IPhoneStatus).name, iphoneNames()]).toEqual([200, "office", ["main", "office"]])
})
