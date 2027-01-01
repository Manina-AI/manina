import { expect, test } from "bun:test"
import type { DeviceList, IPhoneStatus } from "@manina/contracts"
import { checksText, connectSteps, guideSteps, hintAfterMs, iphoneChecks, phoneSummary } from "../src/index.ts"

const iphone = (change: Partial<IPhoneStatus> = {}): IPhoneStatus => ({
  name: "main", receiver: "Manina", bluetooth: "powered on", advertising: true, paired: true, keyboard: true, stage: "", mirroring: true, model: "iPhone16,2", phoneIp: "192.168.1.9", pairingSeconds: 0, pointerSeen: true, ...change,
})
const listed = (s: IPhoneStatus, mac = { app: "Terminal" } as DeviceList["mac"]): DeviceList => ({
  devices: [{ id: "iphone", platform: "iphone", state: !s.keyboard ? "not connected" : !s.mirroring ? "not mirroring" : "device", iphone: s }],
  problems: [],
  mac,
})
const marks = (s: IPhoneStatus | undefined, mac?: DeviceList["mac"]) => connectSteps(s, mac).map((step) => `${step.mark} ${step.where}: ${step.what}`)

test("the steps to connect an iPhone, each marked as it stands, and the one thing to do next", () => {
  expect(marks(undefined, { app: "Terminal", accessibility: false })).toEqual([
    "now Mac: Bluetooth on, permission given",
    "warn Mac: System Settings → Privacy & Security → Accessibility → turn on Terminal",
    "todo iPhone: Settings → Accessibility → Zoom on at 1.0×, before mirroring",
    "todo iPhone: Control Centre → Screen Mirroring → Manina",
    "todo iPhone: Settings → Bluetooth → Manina → Pair",
  ])
  const off = iphone({ bluetooth: "powered off", paired: false, keyboard: false, mirroring: false, pointerSeen: false, pairingSeconds: 170 })
  expect(connectSteps(off, { app: "Terminal" })[0]).toMatchObject({ mark: "now", what: "Control Centre → Bluetooth → turn it on", pane: "bluetooth" })
  expect(phoneSummary(listed(off)).text).toBe("iPhone: Bluetooth off")

  // Paired, connected, and the server started again: mirroring is to be chosen again, and it says so.
  const restarted = iphone({ mirroring: false, mirroringLost: "restart" })
  expect(marks(restarted).slice(1)).toEqual([
    "done iPhone: Settings → Bluetooth → Manina → Pair",
    "done iPhone: Settings → Accessibility → Zoom on at 1.0×, before mirroring",
    "now iPhone: Control Centre → Screen Mirroring → Manina",
  ])
  expect(checksText("iPhone", iphoneChecks(restarted))).toEqual([
    "iPhone  ✓ Bluetooth   ✓ Keyboard & pointer   ✗ Mirroring",
    "        Next: on the iPhone, Control Centre → Screen Mirroring → Manina (the server restarted: choose it again)",
  ])
  expect(phoneSummary(listed(restarted))).toEqual({ text: "iPhone: not mirroring", ready: false, any: true })
  expect(phoneSummary(listed(iphone()))).toEqual({ text: "iPhone ready", ready: true, any: true })
  // The only iPhone is listed as "iphone", and named by `phone`: --phone iphone:main finds it.
  expect(phoneSummary({ ...listed(iphone()), devices: [{ ...listed(iphone()).devices[0]!, phone: "iphone:main" }] }, "iphone:main").ready).toBe(true)
  expect(phoneSummary({ devices: [], problems: [], mac: { app: "Terminal" } }).text).toBe("no phone: /connect")

  // Turned away for its pointer: /connect lets it in again.
  const away = iphone({ paired: false, keyboard: false, mirroring: false, pointerSeen: false, stage: "turned away Bluetooth device 1234abcd: its pointer did not move the mirrored picture" })
  expect(connectSteps(away, undefined).find((step) => step.key === "pair")?.mark).toBe("fail")
  expect(iphoneChecks(away).next).toStartWith("/connect lets it in again")
})

test("from a Windows PC the steps are on the PC, in its Settings, and the iPhone pairs with the PC's own name", () => {
  const pc = { app: "Terminal", windows: { name: "DESK-7" } }
  const steps = connectSteps(iphone({ bluetooth: "powered off", paired: false, keyboard: false, mirroring: false, pointerSeen: false, pairingSeconds: 170 }), pc)
  expect(steps[0]).toMatchObject({ key: "bluetooth", where: "PC", mark: "now" })
  expect(steps[0]!.pane).toBeUndefined()
  expect(steps.find((step) => step.key === "pair")?.what).toContain("DESK-7")
})

test("a failed Mac pairing moves the guide from automatic reconnection back to Pair", () => {
  const mac = { app: "Terminal", bluetoothName: "Test Mac" }
  const step = (stage: string) => guideSteps(connectSteps(iphone({ keyboard: false, pairingSeconds: 90, stage }), mac), mac)[0]
  expect(step("starting")?.reconnect).toBe(true)
  expect(step("Bluetooth pairing failed: Unknown error.")).toMatchObject({ key: "pair", mark: "now" })
  expect(step("Bluetooth pairing failed: Unknown error.")?.reconnect).toBeUndefined()
  expect(step("the iPhone had forgotten this Mac: its old pairing is removed here, pair again on the iPhone")?.reconnect).toBeUndefined()
})

test("Windows waits for the keyboard advertisement before asking to pair a new phone", () => {
  const pc = { app: "Terminal", windows: { name: "DESK-7" } }
  const step = (advertising: boolean, paired = false) => guideSteps(connectSteps(iphone({ paired, advertising, keyboard: false, pairingSeconds: 90 }), pc), pc)[0]?.key
  expect(step(false)).toBe("bluetooth")
  expect(step(true)).toBe("pair")
  expect(step(false, true)).toBe("pair")
})

test("a Mac that keeps the server off the local network: the mirroring step names the app and opens Local Network", () => {
  const offNetwork = iphone({ mirroring: false, localNetwork: "denied" })
  expect(connectSteps(offNetwork, { app: "iTerm" }).find((step) => step.key === "mirroring")).toMatchObject({ mark: "now", pane: "local-network" })
  expect(iphoneChecks(offNetwork, { app: "iTerm" }).next).toContain("Privacy & Security → Local Network → turn on iTerm")
})

test("a first pairing goes Zoom, mirroring, then Bluetooth; a phone paired before only has to mirror", () => {
  const mac = { app: "Terminal", accessibility: false }
  const show = (s?: IPhoneStatus) => guideSteps(connectSteps(s, mac), mac)
  const now = (s: IPhoneStatus) => show(s).find((step) => step.mark === "now")!
  expect(show().map((s) => s.key)).toEqual(["bluetooth"])
  const fresh = { paired: false, keyboard: false, pointerSeen: false, mirroring: false, pairingSeconds: 90 }
  expect(show(iphone(fresh)).map((s) => s.key)).toEqual(["assistive", "mirroring"])
  // Zoom is turned on meanwhile: help is not said after five seconds.
  expect(hintAfterMs(now(iphone(fresh)))).toBe(20000)
  expect(iphoneChecks(iphone(fresh), mac).next).toStartWith("on the iPhone, turn Zoom on at 1.0×")
  // Mirroring: Bluetooth is next, with Zoom still said, since a phone without it is turned away.
  expect(show(iphone({ ...fresh, mirroring: true })).map((s) => s.key)).toEqual(["assistive", "pair"])
  // Paired first all the same: mirroring is what is left.
  expect(now(iphone({ ...fresh, paired: true, keyboard: true })).key).toBe("mirroring")
  // The window ran out before mirroring: that is said, not the Wi-Fi.
  expect(now(iphone({ ...fresh, pairingSeconds: 0 })).stuck).toContain("/connect opens it again")
  const again = show(iphone({ mirroring: false }))
  expect(again.map((s) => s.key)).toEqual(["mirroring"])
  expect(hintAfterMs(again[0]!)).toBe(5000)
})

test("a paired iPhone not connected to a Mac is never told to tap the Mac's row: iOS would forget the pairing", () => {
  const mac = { app: "Terminal", bluetoothName: "Test Mac" }
  for (const s of [iphone({ keyboard: false, mirroring: false }), iphone({ keyboard: false, mirroring: false, advertising: false })]) {
    const step = connectSteps(s, mac).find((one) => one.key === "pair")!
    expect(step.stuck).toContain("Do not tap “Test Mac”")
    expect(step.stuck).not.toMatch(/tap it if not|if it says Not Connected/)
  }
})
