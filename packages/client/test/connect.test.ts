import { expect, test } from "bun:test"
import type { DeviceList, IPhoneStatus } from "@manina/contracts"
import { checksText, connectSteps, iphoneChecks, phoneSummary, Session, type Connection } from "../src/index.ts"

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
    "todo iPhone: Settings → Bluetooth → Manina → Pair",
    "todo iPhone: Settings → Accessibility → Touch → AssistiveTouch on, before mirroring",
    "todo iPhone: Control Centre → Screen Mirroring → Manina",
  ])
  const off = iphone({ bluetooth: "powered off", paired: false, keyboard: false, mirroring: false, pointerSeen: false, pairingSeconds: 170 })
  expect(connectSteps(off, { app: "Terminal" })[0]).toMatchObject({ mark: "now", what: "Control Centre → Bluetooth → turn it on", pane: "bluetooth" })
  expect(phoneSummary(listed(off)).text).toBe("iPhone: Bluetooth off")

  // Paired, connected, and the server started again: mirroring is to be chosen again, and it says so.
  const restarted = iphone({ mirroring: false, mirroringLost: "restart" })
  expect(marks(restarted).slice(1)).toEqual([
    "done iPhone: Settings → Bluetooth → Manina → Pair",
    "done iPhone: Settings → Accessibility → Touch → AssistiveTouch on, before mirroring",
    "now iPhone: Control Centre → Screen Mirroring → Manina",
  ])
  expect(checksText("iPhone", iphoneChecks(restarted))).toEqual([
    "iPhone  ✓ Bluetooth   ✓ Keyboard & pointer   ✗ Mirroring",
    "        Next: on the iPhone, Control Centre → Screen Mirroring → Manina (the server restarted: choose it again)",
  ])
  expect(phoneSummary(listed(restarted))).toEqual({ text: "iPhone: not mirroring", ready: false, any: true })
  expect(phoneSummary(listed(iphone()))).toEqual({ text: "iPhone ready", ready: true, any: true })
  expect(phoneSummary({ devices: [], problems: [], mac: { app: "Terminal" } }).text).toBe("no phone: /connect")

  // Turned away for its pointer: /connect lets it in again.
  const away = iphone({ paired: false, keyboard: false, mirroring: false, pointerSeen: false, stage: "turned away Bluetooth device 1234abcd: its pointer did not move the mirrored picture" })
  expect(connectSteps(away, undefined).find((step) => step.key === "pair")?.mark).toBe("fail")
  expect(iphoneChecks(away).next).toStartWith("/connect lets it in again")
})

test("with no phone ready on a Mac, the steps come by themselves, tick as the phone connects, and go when it is ready", async () => {
  let state: IPhoneStatus | undefined
  const posts: [string, unknown][] = []
  const api = {
    async get(path: string) {
      if (path === "/auth") return { providers: [], config: {} }
      if (path === "/runs") return { runs: [] }
      if (path === "/devices") return state ? listed(state, { app: "Terminal", accessibility: true }) : { devices: [], problems: [], mac: { app: "Terminal", accessibility: true } }
      throw new Error(path)
    },
    async post(path: string, body: unknown) {
      posts.push([path, body])
      if (path === "/iphone/pair") state = iphone({ bluetooth: "powered off", paired: false, keyboard: false, mirroring: false, pointerSeen: false, pairingSeconds: 180 })
      return state
    },
  } as unknown as Connection
  let clock = 0
  const session = new Session(api, { version: "1", now: () => clock, pollMs: 5 })
  await session.open()
  expect(posts[0]).toEqual(["/iphone/pair", { phone: undefined }])
  expect(session.view.setup?.phone).toBe("iPhone: Bluetooth off")
  // Bluetooth is off: its pane opens, once.
  await Bun.sleep(30)
  expect(posts.filter(([path]) => path === "/mac/settings")).toEqual([["/mac/settings", { pane: "bluetooth" }]])

  state = { ...state!, bluetooth: "powered on" }
  await Bun.sleep(30)
  expect(session.view.connect?.steps.find((step) => step.mark === "now")?.key).toBe("pair")
  clock = 31_000
  await Bun.sleep(30)
  expect(session.view.connect?.stuck).toBe("Manina not listed? Keep Settings → Bluetooth open on the iPhone, near this Mac.")

  state = iphone()
  await Bun.sleep(30)
  expect(session.view.connect).toBeUndefined()
  expect(session.view.lines.at(-1)?.text).toBe("iPhone is ready: type a goal to start.")
  expect(session.view.setup).toMatchObject({ phone: "iPhone ready", phoneReady: true })
  await session.quit()
})

test("from a Windows PC the steps say PC, its Settings, and the name the iPhone lists it under", () => {
  const pc = { app: "Terminal", windows: { name: "DESK-7" } }
  const off = iphone({ bluetooth: "powered off", paired: false, keyboard: false, mirroring: false, pointerSeen: false, pairingSeconds: 170 })
  expect(marks(off, pc)).toEqual([
    "now PC: Settings → Bluetooth & devices → turn Bluetooth on",
    "todo iPhone: Settings → Bluetooth → DESK-7 → Pair",
    "todo iPhone: Settings → Accessibility → Touch → AssistiveTouch on, before mirroring",
    "todo iPhone: Control Centre → Screen Mirroring → Manina",
  ])
  expect(connectSteps(off, pc)[0]!.pane).toBeUndefined()
  expect(connectSteps(iphone({ mirroring: false }), pc).at(-1)!.stuck).toBe("Manina not listed? The iPhone and this PC must be on the same Wi-Fi.")
})
