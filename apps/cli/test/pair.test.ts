import { expect, test } from "bun:test"
import type { IPhoneStatus, MacState } from "@manina/contracts"
import { mirrorHint, render, statusLine, styleFor } from "../src/pair.ts"
import { otherManinas } from "../../../packages/core/src/device/iphone/others.ts"
import { parseReplies, seenAs } from "../../../packages/core/src/device/iphone/bonjour.ts"

const plain = styleFor(false)
const mac: MacState = { app: "Terminal", accessibility: true, bluetoothName: "Test Mac" }
const phone = (change: Partial<IPhoneStatus> = {}): IPhoneStatus => ({
  name: "demo", receiver: "Manina demo", bluetooth: "powered on", advertising: true, paired: true, keyboard: true, stage: "the iPhone subscribed to report 3",
  mirroring: false, model: "", phoneIp: null, pairingSeconds: 150, ...change,
})
const view = (s: IPhoneStatus, more = {}) => ({ status: s, mac, retry: "manina iphone pair demo", ...more })

test("the pair screen names what the iPhone shows under Bluetooth and Screen Mirroring, and what not to choose", () => {
  const text = render(view(phone({ paired: false, keyboard: false, receiversAlike: ["Manina demo (2)"], computerReceiver: "Test Mac" }), { otherPhones: [{ receiver: "Manina", name: "main" }] }), plain).join("\n")
  expect(text).toContain("Settings → Bluetooth → tap “Test Mac” → Pair")
  expect(text).toContain("Screen Mirroring → “Manina demo”")
  expect(text).toContain("“Manina” (iphone:main's)")
  expect(text).toContain("“Test Mac” (this Mac's own AirPlay)")
  expect(text).toContain("“Manina demo (2)” (another computer running Manina)")
  expect(text).toContain("Same Wi-Fi as this Mac")
  // The radio's own stages are not repeated as status lines.
  expect(text).not.toContain("subscribed to report")
})

test("a Windows PC is named by its own name under Bluetooth", () => {
  const text = render(view(phone({ paired: false, keyboard: false }), { mac: { app: "Windows Terminal", windows: { name: "TEST-PC" } } }), plain).join("\n")
  expect(text).toContain("tap “TEST-PC” → Pair")
  expect(text).toContain("Same Wi-Fi as this PC")
})

test("connected over Bluetooth and not mirroring: one status line, and the next step names the receiver and the other computer", () => {
  expect(statusLine(view(phone(), { clock: true }), plain)).toBe("◐ Bluetooth connected · waiting for Screen Mirroring → “Manina demo” (step 4)  ·  pairing open · 2:30 left")
  expect(mirrorHint(view(phone({ receiver: "Manina (2)", receiversAlike: ["Manina"] })), plain)).toContain("Another computer on this network also runs Manina (“Manina”): this Mac is “Manina (2)”")
  expect(statusLine(view(phone({ paired: false, keyboard: false, pairingSeconds: 0 })), plain)).toContain("The pairing window closed. Run `manina iphone pair demo` to open it again.")
})

test("the receiver's name is the one the network lists for its own device id, with others named alike", () => {
  const seen = seenAs(
    [
      { name: "Manina", deviceId: "02:AA:AA:AA:AA:AA", host: "manina-02aaaaaaaaaa.local" },
      { name: "Manina (2)", deviceId: "02:bb:bb:bb:bb:bb", host: "manina-02bbbbbbbbbb.local" },
      { name: "Test Mac", deviceId: "E2:00:00:00:00:01", host: "Test-Mac.local" },
    ],
    "02:BB:BB:BB:BB:BB",
    "Manina",
    "Test-Mac.local",
  )
  expect(seen).toEqual({ name: "Manina (2)", alike: ["Manina"], own: "Test Mac" })
})

test("an mDNS answer is read: instance names, device ids and hosts", () => {
  const name = (...labels: string[]) => [...labels.flatMap((l) => [Buffer.byteLength(l), ...Buffer.from(l)]), 0]
  const record = (owner: number[], type: number, data: number[]) => [...owner, 0, type, 0, 1, 0, 0, 0, 10, data.length >> 8, data.length & 255, ...data]
  const instance = name("Manina (2)", "_airplay", "_tcp", "local")
  const txt = Buffer.from("deviceid=02:BB:BB:BB:BB:BB")
  const packet = Uint8Array.from([
    0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 2,
    ...record(name("_airplay", "_tcp", "local"), 12, instance),
    ...record(instance, 16, [txt.length, ...txt]),
    ...record(instance, 33, [0, 0, 0, 0, 0x1b, 0x58, ...name("manina-02bbbbbbbbbb", "local")]),
  ])
  expect(parseReplies([packet, Uint8Array.from([1, 2, 3])])).toEqual([{ name: "Manina (2)", deviceId: "02:BB:BB:BB:BB:BB", host: "manina-02bbbbbbbbbb.local" }])
})

test("another Manina left running on this computer is found, and this server's own processes are not", () => {
  const listing = [
    "  500     1 /Users/x/.manina/versions/0.2.0/manina-darwin-arm64/manina serve --background",
    "  501   500 /Users/x/.manina/versions/0.2.0/manina-darwin-arm64/native/Manina.app/Contents/MacOS/manina-helper radio",
    "  502   500 /Users/x/.manina/versions/0.2.0/manina-darwin-arm64/native/receiver Manina 02:aa:aa:aa:aa:aa /Users/x/.config/manina/airplay.pem 480 1040 5 192.168.1.2",
    "  600     1 /Users/x/.manina/versions/0.2.7/manina-darwin-arm64/manina serve --background",
    "  601   600 /Users/x/.manina/versions/0.2.7/manina-darwin-arm64/native/Manina.app/Contents/MacOS/manina-helper radio",
    "  700   650 /Users/x/.manina/versions/0.2.7/manina-darwin-arm64/manina serve --stop",
    "  800     1 /usr/bin/vim notes-about-manina serve",
  ].join("\n")
  expect(otherManinas(listing, 600).map((o) => [o.pid, o.what, o.version])).toEqual([
    [500, "server", "0.2.0"],
    [501, "radio", "0.2.0"],
    [502, "receiver", "0.2.0"],
  ])
})
