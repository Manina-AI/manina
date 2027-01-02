import { afterAll, beforeEach, expect, mock, test } from "bun:test"
import { mkdtempSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as core from "@manina/core"
import { firstIphone, IPhone, iphoneId, iphoneNames, loadIphone, type IPhoneStatus } from "@manina/core"
import { createApp } from "../src/app.ts"
import { Phones, SeveralError } from "../src/phones.ts"
import { otherManinas } from "../../../packages/core/src/device/iphone/others.ts"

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
      if (!held.has(name)) held.set(name, { phone: made.get(name), watch: { drop() {}, paired() {}, forgotten() {}, mayComeBack: () => false } })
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
    radio: { owners: () => {}, accept: () => {}, unpair: () => {} },
    air: { close: () => {}, stop: async () => {} },
  }) as IPhone
  phone.forget()
  expect(JSON.parse(readFileSync(iphoneFile(), "utf8"))).toEqual({ identity: "02:aa:bb:cc:dd:ee", former: { A: "main" } })
})

test("`--phone iphone` is the only iPhone; with several paired it is refused, for a run and a direct command alike; iphone:NAME picks one", async () => {
  twoPhones()
  const phones = standIns(new Phones(() => { throw new Error("no brain") }))
  const several = "several phones: say which with --phone (iphone:main, iphone:work)"
  await expect(phones.pick("iphone")).rejects.toThrow(several) // a run
  await expect(phones.one("iphone")).rejects.toThrow(several) // a direct command
  expect(() => phones.forget()).toThrow("iPhones, so say which to forget: `manina iphone forget main` (not started yet), `manina iphone forget work` (not started yet)")
  expect((await phones.pick("iphone:work")).id).toBe("iphone:work")
  expect((await phones.pick("iphone:main")).id).toBe("iphone")
  expect(await phones.one("iphone:work")).toMatchObject({ phone: "iphone:work" })
  await expect(phones.pick("iphone:home")).rejects.toThrow('unknown phone "iphone:home" (this Mac\'s iPhones: iphone:main, iphone:work)')
})

test("a run or find prefers the only Android phone, but a direct action needs the phone named", async () => {
  const phones = new Phones(() => { throw new Error("no brain") })
  const devices = [{ platform: "android", id: "R5", state: "device" }, { platform: "iphone", id: "iphone", state: "ready" }]
  Object.assign(phones, { listed: async () => ({ list: { devices, problems: [] } }) })
  expect((await phones.list()).defaultPhone).toBe("android:R5")
  await expect(phones.one()).rejects.toBeInstanceOf(SeveralError)
  devices.push({ platform: "android", id: "R6", state: "device" })
  await expect(phones.pick("")).rejects.toBeInstanceOf(SeveralError)
  devices.pop()
  // An iPhone paired but away (no Bluetooth) is not one of several: the Android phone plugged in is the one.
  devices[1]!.state = "not connected"
  const went = await phones.one().catch((error: Error) => error.message) // the Android phone is absent in this test
  expect(String(went)).not.toContain("several phones")
})

test("a paired iPhone away and a booted simulator: a run that names no phone goes to the simulator, as `tap` does; one that just locked is not passed over", async () => {
  const real = { ...core }
  // A stand-in simulator: a real one would start xcrun.
  mock.module("@manina/core", () => ({ ...real, openSimulator: async (udid: string) => ({ id: `simulator-${udid}` }) }))
  try {
    // A fresh copy of phones.ts, which takes the stand-in.
    const fresh = "../src/phones.ts?simulator-test"
    const { Phones: Fresh } = (await import(fresh)) as typeof import("../src/phones.ts")
    const phones = new Fresh(() => { throw new Error("no brain") })
    const devices = [{ platform: "simulator", id: "U1", state: "device" }, { platform: "iphone", id: "iphone", phone: "iphone:A", state: "not connected" }]
    Object.assign(phones, { listed: async () => ({ list: { devices, problems: [] } }), ready: async () => { throw new Error("went to the iPhone") } })
    expect((await phones.pick("")).id).toBe("simulator-U1")
    // Its link dropped a moment ago (it locked): the paired phone still takes precedence.
    ;(phones as unknown as { held: Map<string, unknown> }).held.set("A", { watch: { mayComeBack: () => true } })
    await expect(phones.pick("")).rejects.toThrow("went to the iPhone")
  } finally {
    mock.module("@manina/core", () => real)
  }
})

test("next to servers that only drive simulators, an iPhone pairs; a server that holds the radio is named instead", async () => {
  const real = { ...core }
  const listing = [
    `  400     1 /opt/homebrew/bin/bun /Users/x/tasks/a/apps/cli/src/index.ts serve --background`,
    `  401   400 /Users/x/native/Manina.app/Contents/MacOS/manina-helper-sim sim 00000000-1111-2222-3333-444444444444`,
  ]
  const withRadio = [...listing, `  500     1 /Users/x/manina serve --background`, `  501   500 /Applications/Manina.app/Contents/MacOS/manina-helper radio`]
  let shown = listing
  mock.module("@manina/core", () => ({ ...real, runningManinas: async () => otherManinas(shown.join("\n"), 600) }))
  try {
    const fresh = "../src/phones.ts?others-test"
    const { Phones: Fresh } = (await import(fresh)) as typeof import("../src/phones.ts")
    const phones = new Fresh(() => { throw new Error("no brain") })
    Object.assign(phones, { pair: (name?: string) => ({ name: name ?? "main", pairingSeconds: 180 }) })
    expect(await phones.openPairing("main")).toMatchObject({ name: "main", pairingSeconds: 180 })
    shown = withRadio
    const refused = await phones.openPairing("main").catch((error: Error) => error.message)
    expect(refused).toContain("pid 501  its Bluetooth radio (of manina serve pid 500)")
    expect(refused).not.toContain("pid 400")
  } finally {
    mock.module("@manina/core", () => real)
  }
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

test("a fifth iPhone and more pair too: past four, the pairing says once that four is what is recommended", () => {
  writeFileSync(iphoneFile(), JSON.stringify({ phones: ["main", "a", "b", "c"].map((name, i) => ({ name, identity: `02:00:00:00:00:0${i + 1}`, owner: `O${i}` })) }))
  const phones = keeping(new Phones(() => { throw new Error("no brain") }))
  // One of the four paired again: nothing said.
  expect(phones.pair("a").advice).toBeUndefined()
  const fifth = phones.pair("e")
  expect(fifth).toMatchObject({ name: "e", receiver: "Manina e" })
  expect(fifth.advice).toContain("iPhone number 5")
  expect(fifth.advice).toContain("up to 4 on one computer is what is recommended")
  // The stand-in does not pair: the fifth is written as paired, as a real one would be, and a sixth pairs as well.
  const file = json()
  file.phones.find((p: { name: string }) => p.name === "e").owner = "O4"
  writeFileSync(iphoneFile(), JSON.stringify(file))
  expect(phones.pair("f").advice).toContain("iPhone number 6")
  expect(iphoneNames()).toEqual(["main", "a", "b", "c", "e", "f"])
})

test("ready refreshes keep-awake and adds a second-iPhone pairing hint when mirroring is seen without Bluetooth", async () => {
  let used = 0
  const phones = new Phones(() => { throw new Error("no brain") })
  phones.linkBackMs = 0
  const stub = {
    id: "iphone",
    used: () => void used++,
    status: () => ({ name: "main", receiver: "Manina", bluetooth: "powered on", advertising: true, paired: true, keyboard: false, stage: 'an iPhone at 192.168.1.9 chose "Manina" and was not let in', mirroring: true, model: "", phoneIp: null, pairingSeconds: 0 }),
  }
  Object.assign(phones, { named: () => "main", hold: () => stub })
  const err = (await phones.pick("iphone").catch((e: unknown) => e)) as Error
  expect(err).toBeInstanceOf(Error)
  expect(used).toBeGreaterThanOrEqual(1)
  expect(err.message).toContain("manina iphone pair <name>")
  expect(err.message).toContain("--phone iphone:<name>")
})

test("forget binds the selected pairing across confirmation, lock acquisition and server replacement", async () => {
  const original = { name: "work", identity: "first", owner: "A" }
  const other = { name: "other", identity: "second", owner: "B" }
  const save = (...phones: object[]) => {
    writeFileSync(iphoneFile() + ".next", JSON.stringify({ phones }))
    renameSync(iphoneFile() + ".next", iphoneFile())
  }
  const calls: string[] = []
  let cached = original
  const server = () => {
    const { app, phones, runs } = createApp({ token: "fixture" })
    Object.assign(phones, { hold: () => ({ saved: cached, forget: () => calls.push(cached.owner), status: () => ({ name: cached.name }) }) })
    const post = (suffix: string, body: unknown) => app.request("/iphone/forget" + suffix, {
      method: "POST", headers: { authorization: "Bearer fixture", "content-type": "application/json" }, body: JSON.stringify(body),
    })
    return { post, runs }
  }
  const { post, runs } = server()
  const named = { phone: "iphone:work" }
  const prepare = async () => {
    const result = await post("/prepare", named)
    expect(result.status).toBe(200)
    return await result.json() as { name: string; id: string }
  }
  save(original)
  for (const body of [{}, named]) expect((await post("", body)).status).toBe(409)
  for (const records of [[], [original, original], [original, other], [{ ...original, pending: "B" }]]) {
    save(...records)
    expect((await post("/prepare", {})).ok).toBe(false)
  }
  save(original, other)
  const first = await prepare()
  expect((await server().post("/commit", first)).ok).toBe(false)
  expect((await post("/commit", { ...first, name: "other" })).ok).toBe(false)
  save({ ...original, owner: "C" }, other)
  expect((await post("/commit", first)).ok).toBe(false)
  save(original)
  const again = await prepare()
  save(other)
  save(original)
  expect((await post("/commit", again)).ok).toBe(false)
  const stale = await prepare()
  cached = { ...original, owner: "C" }
  expect((await post("/commit", stale)).ok).toBe(false)
  cached = original
  const hold = runs.hold.bind(runs)
  runs.hold = async (...args) => {
    const release = await hold(...args)
    save({ ...original, owner: "D" })
    return release
  }
  expect((await post("/commit", await prepare())).ok).toBe(false)
  runs.hold = hold
  expect(calls).toEqual([])
  save(original, other)
  const confirmed = await prepare()
  expect((await post("/commit", confirmed)).ok).toBe(true)
  expect((await post("/commit", confirmed)).ok).toBe(false)
  expect(calls).toEqual(["A"])
})
