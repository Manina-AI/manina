import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { codeOf, IPhone, iphoneId, setStatsSink, UNUSED_LINK, type IPhoneStatus } from "@manina/core"
import { FIRST_LINK_MS, GONE_MS, IPhoneWatch, LATE_MIRROR_MS, NotReadyError, Phones, REOPEN_MS } from "../src/phones.ts"

let sent: [string, Record<string, unknown>][] = []
const before = process.env.MANINA_CONFIG_DIR
beforeEach(() => {
  sent = []
  setStatsSink((event, props) => void sent.push([event, props]))
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-watch-"))
})
afterEach(() => {
  setStatsSink(undefined)
  if (before === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = before
})

const status = (o: Partial<IPhoneStatus> = {}): IPhoneStatus => ({
  name: "main", receiver: "Manina", bluetooth: "powered on", advertising: true, paired: true, keyboard: true, stage: "",
  mirroring: true, model: "", phoneIp: null, pairingSeconds: 0, ...o,
})
const links = () => sent.filter(([event]) => event.startsWith("iphone_")).map(([event, p]) => [event, p.link, p.ended, p.reason, p.idle, p.drops])

test("Bluetooth that drops and comes back within GONE_MS is the same connection: no disconnect, only a drop counted", () => {
  let now = 0
  let s = status()
  const watch = new IPhoneWatch(() => s, () => now, () => 0)
  watch.check()
  // The phone idles, Bluetooth sleeps, the helper links it again: three times, each well under GONE_MS.
  for (let i = 0; i < 3; i++) {
    now += 30_000
    s = status({ keyboard: false })
    watch.check()
    expect(watch.mayComeBack("bluetooth")).toBe(true)
    now += GONE_MS - 1000
    watch.check()
    s = status()
    now += 1000
    watch.check()
  }
  expect(links()).toEqual([
    ["iphone_connected", "mirroring", undefined, undefined, undefined, undefined],
    ["iphone_connected", "bluetooth", undefined, undefined, undefined, undefined],
  ])
  watch.stop()
  expect(links().slice(2)).toEqual([
    ["iphone_disconnected", "mirroring", "server_stopped", undefined, undefined, 0],
    ["iphone_disconnected", "bluetooth", "server_stopped", undefined, undefined, 3],
  ])
})

test("a link down GONE_MS is lost when it dropped, with what was missing and whether the phone was idle", () => {
  let now = 0
  let input: number | undefined = 0
  let s = status()
  const watch = new IPhoneWatch(() => s, () => now, () => input)
  watch.check()
  now = 120_000
  input = 110_000 // used ten seconds before: not idle
  s = status({ keyboard: false, stage: "turned away by the phone" })
  watch.check()
  now += GONE_MS - 1
  watch.check()
  expect(links().length).toBe(2)
  now += 1
  watch.check()
  expect(watch.mayComeBack("bluetooth")).toBe(false)
  const lost = sent.at(-1)!
  expect(lost).toEqual(["iphone_disconnected", { link: "bluetooth", lasted: "1_5m", drops: 0, ended: "lost", reason: "other_device", idle: false }])
  // It comes back later: a new connection, and a reconnect counted with how long it was down.
  s = status()
  watch.check()
  expect(sent.at(-2)).toEqual(["iphone_connected", { link: "bluetooth", first_since_start: false, while_pairing: false }])
  expect(sent.at(-1)).toEqual(["iphone_recovered", { link: "bluetooth", way: "itself", result: "succeeded", failed_step: "none", seconds: 45, attempt: 0, reconnects: 1 }])
  // Mirroring stops with nothing sent for a minute: idle.
  now += 600_000
  s = status({ mirroring: false })
  watch.check()
  now += GONE_MS
  watch.check()
  expect(sent.at(-1)![1]).toMatchObject({ link: "mirroring", ended: "lost", reason: "not_mirroring", idle: true })
})

const failure = (going: Promise<unknown>) => going.then(() => "none", (error) => codeOf(error)?.code)

/** Phones whose one iPhone is a stand-in with the status `s()`, followed by a real watch. */
function oneStandIn(s: () => IPhoneStatus, watch: IPhoneWatch) {
  const phones = new Phones(() => { throw new Error("no brain") })
  const phone = Object.assign(Object.create(IPhone.prototype), { id: iphoneId("main"), status: s, unaided: () => phone })
  Object.assign(phones, { named: () => "main", hold: () => phone })
  ;(phones as unknown as { held: Map<string, unknown> }).held.set("main", { phone, watch })
  return phones
}

test("a command during a short Bluetooth drop waits for it to come back; one long gone fails at once", async () => {
  let s = status()
  const watch = new IPhoneWatch(() => s, () => Date.now())
  watch.check()
  const phones = oneStandIn(() => s, watch)
  phones.linkBackMs = 800
  s = status({ keyboard: false })
  setTimeout(() => (s = status()), 300)
  const started = Date.now()
  expect((await phones.one("iphone")).phone).toBe("iphone")
  expect(Date.now() - started).toBeGreaterThanOrEqual(250)

  // Still down when the wait ends: it fails as before, with bluetooth_not_connected.
  s = status({ keyboard: false })
  expect(await failure(phones.pick("iphone"))).toBe("bluetooth_not_connected")

  // Down longer than GONE_MS (or never up since the phone was held FIRST_LINK_MS ago): nothing is waited for.
  let clock = 0
  const gone = new IPhoneWatch(() => s, () => clock)
  clock = FIRST_LINK_MS
  const never = oneStandIn(() => status({ keyboard: false }), gone)
  never.linkBackMs = 5000
  const at = Date.now()
  expect(await failure(never.pick("iphone"))).toBe("bluetooth_not_connected")
  expect(Date.now() - at).toBeLessThan(1000)
})

test("input lost on a connected iPhone still lets the next command reach the pointer check", async () => {
  const s = status({ keyboard: false, inputLost: true })
  const phones = oneStandIn(() => s, new IPhoneWatch(() => s, () => Date.now()))
  phones.linkBackMs = 0
  expect((await phones.one("iphone")).phone).toBe("iphone")
})

test("Bluetooth gone: the first command fails at once, one asked again soon after waits for it", async () => {
  let s = status({ keyboard: false })
  // Long after the phone was held: its first link is not waited for.
  let clock = 0
  const phones = oneStandIn(() => s, new IPhoneWatch(() => s, () => clock))
  clock = FIRST_LINK_MS
  phones.linkBackMs = 600
  let at = Date.now()
  expect(await failure(phones.pick("iphone"))).toBe("bluetooth_not_connected")
  expect(Date.now() - at).toBeLessThan(300)
  // A caller that tries again at once waits for the link before the same failure.
  at = Date.now()
  expect(await failure(phones.pick("iphone"))).toBe("bluetooth_not_connected")
  expect(Date.now() - at).toBeGreaterThanOrEqual(550)
  // Asked again once more: it waits twice as long, and says how long the next call would wait.
  at = Date.now()
  const third = await phones.pick("iphone").catch((error: NotReadyError) => error)
  expect(Date.now() - at).toBeGreaterThanOrEqual(1150)
  expect((third as NotReadyError).retryAfter).toBe(2)
  // The person unlocks the phone meanwhile: the waiting command goes on.
  setTimeout(() => (s = status()), 200)
  expect(await failure(phones.pick("iphone"))).toBe("none")
})

test("a command right after the server started waits for the phone's first Bluetooth link instead of failing", async () => {
  // The helper is starting and the phone links by itself a moment later (1.5–2 s on our test 13 Pro).
  let s = status({ bluetooth: "starting", keyboard: false })
  const watch = new IPhoneWatch(() => s, () => Date.now())
  const phones = oneStandIn(() => s, watch)
  phones.linkBackMs = 2000
  setTimeout(() => (s = status({ keyboard: false })), 100)
  setTimeout(() => (s = status()), 300)
  expect((await phones.one("iphone")).phone).toBe("iphone")
})

test("a pairing that times out on a PC whose Bluetooth cannot act as a keyboard is not counted as Bluetooth off", () => {
  const ended = (bluetooth: string) => {
    sent = []
    let s = status({ bluetooth, paired: false, keyboard: false, mirroring: false, pairingSeconds: 180 })
    const watch = new IPhoneWatch(() => s, () => 0, () => 0)
    watch.paired()
    watch.check()
    s = { ...s, pairingSeconds: 0 }
    watch.check()
    watch.stop()
    return sent.find(([event]) => event === "pairing_ended")?.[1].missing
  }
  expect(ended("powered off")).toBe("bluetooth_off")
  expect(ended("this PC's Bluetooth radio cannot act as a keyboard (no LE peripheral role)")).toBe("bluetooth_error")
  expect(ended("starting")).toBe("bluetooth_starting")
})

test("a pairing that times out says why: what the pair command found, whether a sender or a central came, what the radio said", () => {
  const ended = (o: Partial<IPhoneStatus>, saw = { contacted: false, bluetoothSeen: false }, told = {}) => {
    sent = []
    let s = status({ pairingSeconds: 180, ...o })
    const watch = new IPhoneWatch(() => s, () => 0, () => 0, () => saw)
    watch.paired()
    watch.told(told)
    s = { ...s, pairingSeconds: 0 }
    watch.check()
    watch.stop()
    const { result, took, ...why } = sent.find(([event]) => event === "pairing_ended")![1]
    return why
  }
  const sat = (o: object) => ({ contacted: "no", bluetooth_seen: "no", mirrored: "no", first: false, windows: 1, qr: "not_shown", ...o })
  expect(ended({ mirroring: false }, { contacted: true, bluetoothSeen: true }, { announced: "yes", firewall: "no_rule", qr: "opened" })).toEqual(sat({ missing: "not_mirroring", announced: "yes", firewall: "no_rule", contacted: "yes", bluetooth_seen: "yes", qr: "opened" }))
  expect(ended({ mirroring: false })).toEqual(sat({ missing: "not_mirroring", announced: "unknown", firewall: "unknown" }))
  // Opened from the page or by an agent: nothing told, so what the server found of the firewall is said.
  expect(ended({ mirroring: false }, { contacted: false, bluetoothSeen: true, firewall: "no_rule" } as never)).toMatchObject({ firewall: "no_rule", contacted: "no" })
  // Not paired yet mirroring (a first pairing mirrors first): what the sitting saw tells it from one that never mirrored.
  expect(ended({ paired: false, keyboard: false, mirroring: true }, { contacted: true, bluetoothSeen: false })).toEqual(sat({ missing: "not_paired", contacted: "yes", mirrored: "yes", first: true }))
  expect(ended({ bluetooth: "this PC has no Bluetooth adapter", paired: false })).toEqual(sat({ missing: "bluetooth_error", radio: "no_adapter", first: true, mirrored: "yes" }))
  expect(ended({ keyboard: false, stage: UNUSED_LINK })).toEqual(sat({ missing: "bluetooth_not_connected", link: "unused", mirrored: "yes" }))
  // Neither said by the radio: how far the sitting got.
  expect(ended({ keyboard: false, stage: "reaching the iPhone" })).toEqual(sat({ missing: "bluetooth_not_connected", link: "no_contact", mirrored: "yes" }))
  expect(ended({ keyboard: false }, { contacted: false, bluetoothSeen: true })).toMatchObject({ link: "no_keyboard" })
})

test("this computer's Bluetooth off: said as off with what turns it on, and asked again soon after it waits as well", async () => {
  const s = status({ bluetooth: "powered off", keyboard: false })
  let clock = 0
  const phones = oneStandIn(() => s, new IPhoneWatch(() => s, () => clock))
  clock = FIRST_LINK_MS
  phones.linkBackMs = 600
  const first = await phones.pick("iphone").catch((error: NotReadyError) => error)
  expect(codeOf(first)?.code).toBe("bluetooth_off")
  expect((first as Error).message).toContain("Bluetooth is off")
  // A script that asks again at once is slowed, as when the phone is away.
  const at = Date.now()
  expect(await failure(phones.pick("iphone"))).toBe("bluetooth_off")
  expect(Date.now() - at).toBeGreaterThanOrEqual(550)
})

test("not mirroring with Bluetooth connected: Manina chooses the receiver again before failing, one try at a time, the next after a wait", async () => {
  let s = status({ mirroring: false })
  const phones = oneStandIn(() => s, new IPhoneWatch(() => s, () => Date.now()))
  const phone = (phones as unknown as { held: Map<string, { phone: { mirrorBack: () => Promise<unknown> } }> }).held.get("main")!.phone
  let tries = 0
  let result: { ok: boolean; step?: string; ms: number } = { ok: false, step: "not_chosen", ms: 9000 }
  phone.mirrorBack = async () => (tries++, await Bun.sleep(20), result.ok && (s = status()), result)
  Object.assign(phone, { doubtWayBack() {} })
  // Two commands at once: one try on the phone, both told it failed and when the next is.
  const [a, b] = await Promise.all([phones.pick("iphone").catch((e) => e), phones.pick("iphone").catch((e) => e)])
  expect(tries).toBe(1)
  for (const error of [a, b]) {
    expect(codeOf(error)?.code).toBe("not_mirroring")
    expect((error as NotReadyError).retryAfter).toBe(30)
  }
  expect(sent.find(([event]) => event === "iphone_recovered")).toEqual(["iphone_recovered", { link: "mirroring", way: "manina", result: "failed", failed_step: "not_chosen", seconds: 9, attempt: 1 }])
  // Asked again before the next try is due: nothing is done on the phone.
  expect(await failure(phones.pick("iphone"))).toBe("not_mirroring")
  expect(tries).toBe(1)
  // Its turn: it mirrors again, and the command goes on.
  const remirrors = (phones as unknown as { remirrors: Map<string, { at: number }> }).remirrors
  remirrors.get("main")!.at -= 30_000
  result = { ok: true, ms: 4000 }
  expect(await failure(phones.pick("iphone"))).toBe("none")
  expect(tries).toBe(2)
  expect(sent.at(-1)).toEqual(["iphone_recovered", { link: "mirroring", way: "manina", result: "succeeded", failed_step: "none", seconds: 4, attempt: 2 }])
})

test("a window the guide opens again after it ran out is the same pairing: ended once, with what any window saw", () => {
  let now = 0
  let s = status({ paired: false, keyboard: false, mirroring: false, pairingSeconds: 180 })
  let saw = { contacted: false, bluetoothSeen: true }
  const watch = new IPhoneWatch(() => s, () => now, () => 0, () => saw)
  watch.paired()
  watch.check()
  // The window runs out, and the guide opens it at once: the phone opening it resets what the window saw.
  now += 180_000
  s = { ...s, pairingSeconds: 0 }
  watch.check()
  now += 1000
  s = { ...s, pairingSeconds: 180 }
  saw = { contacted: false, bluetoothSeen: false }
  watch.paired()
  watch.check()
  // The second runs out too, and nothing opens it again.
  now += 180_000
  s = { ...s, pairingSeconds: 0 }
  watch.check()
  now += 60_000
  watch.check()
  const ends = sent.filter(([event]) => event === "pairing_ended").map(([, p]) => p)
  expect(sent.filter(([event]) => event === "pairing_started").length).toBe(1)
  expect(ends).toEqual([expect.objectContaining({ result: "timed_out", missing: "not_paired", bluetooth_seen: "yes", windows: 2, first: true, took: "5_15m" })])
})

test("a phone that mirrors after the window ran out is a success, with how long after; one that never does ends not mirroring an hour later", () => {
  const sitting = (mirrorsAfter?: number) => {
    sent = []
    let now = 0
    let s = status({ mirroring: false, pairingSeconds: 180 })
    const watch = new IPhoneWatch(() => s, () => now, () => 0)
    watch.paired()
    watch.check()
    now += 180_000
    s = { ...s, pairingSeconds: 0 }
    watch.check()
    // Past the minute in which a window opened again is the same pairing: nothing is said yet.
    now += REOPEN_MS
    watch.check()
    expect(sent.some(([event]) => event === "pairing_ended")).toBe(false)
    if (mirrorsAfter !== undefined) {
      now += mirrorsAfter - REOPEN_MS
      s = { ...s, mirroring: true }
    } else now += LATE_MIRROR_MS - REOPEN_MS
    watch.check()
    watch.stop()
    return sent.filter(([event]) => event === "pairing_ended").map(([, p]) => p)
  }
  expect(sitting(300_000)).toEqual([expect.objectContaining({ result: "succeeded", missing: "none", mirrored: "yes", after_window: "5_15m" })])
  const [never] = sitting()
  expect(never).toMatchObject({ result: "timed_out", missing: "not_mirroring" })
  expect(never).not.toHaveProperty("after_window")
})
