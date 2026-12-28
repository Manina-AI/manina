import { expect, test } from "bun:test"
import type { IPhoneStatus, MacState } from "@manina/contracts"
import { PairPage, pageState } from "../src/pair-page.ts"
import { connectSteps } from "@manina/client"
import { blockedScreen, bluetoothBlocked, bluetoothOff, doneLine, hintFor, mirrorHint, noteOf, notThese, pairFailed, redrawn, render, Screen, shown, statusLine, styleFor, type PairView } from "../src/pair.ts"
import { Output } from "../src/output.ts"
import { describeOthers, holdingIphone, otherManinas } from "../../../packages/core/src/device/iphone/others.ts"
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
  expect(text).toContain("Always Show Menu")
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

test("this computer's other phones' receivers are not its own AirPlay, a PC has none, and no name is said twice", () => {
  const receivers = [
    { name: "Manina", deviceId: "02:aa:aa:aa:aa:aa", host: "Test-PC.local" },
    { name: "Manina work", deviceId: "02:cc:cc:cc:cc:cc", host: "Test-PC.local" },
    { name: "Test Mac", deviceId: "E2:00:00:00:00:01", host: "Test-PC.local" },
  ]
  expect(seenAs(receivers, "02:aa:aa:aa:aa:aa", "Manina", "Test-PC.local", false).own).toBe("Test Mac")
  expect(seenAs(receivers.slice(0, 2), "02:aa:aa:aa:aa:aa", "Manina", "Test-PC.local", false).own).toBeUndefined()
  expect(seenAs(receivers, "02:aa:aa:aa:aa:aa", "Manina", "Test-PC.local", true).own).toBeUndefined()
  const not = notThese({ status: phone({ receiver: "Manina", computerReceiver: "Manina work", receiversAlike: ["Manina work"] }), mac, otherPhones: [{ receiver: "Manina work", name: "work" }] })
  expect(not).toEqual(["“Manina work” (iphone:work's)"])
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
    "  598     1 powershell.exe -NoProfile -Command bun run D:/app/manina/apps/cli/src/index.ts serve",
    "  599   598 bun.exe run D:/app/manina/apps/cli/src/index.ts serve",
    "  600   599 /Users/x/.manina/versions/0.2.7/manina-darwin-arm64/manina serve --background",
    "  601   600 /Users/x/.manina/versions/0.2.7/manina-darwin-arm64/native/Manina.app/Contents/MacOS/manina-helper radio",
    "  602   601 /Users/x/.manina/versions/0.2.7/manina-darwin-arm64/native/Manina.app/Contents/MacOS/manina-helper video",
    "  700   650 /Users/x/.manina/versions/0.2.7/manina-darwin-arm64/manina serve --stop",
    "  800     1 /usr/bin/vim notes-about-manina serve",
  ].join("\n")
  expect(otherManinas(listing, 600).map((o) => [o.pid, o.what, o.version, o.identity])).toEqual([
    [500, "server", "0.2.0", undefined],
    [501, "radio", "0.2.0", undefined],
    // A receiver says whose it is: one of this computer's own left running is ended before its phone's starts.
    [502, "receiver", "0.2.0", "02:aa:aa:aa:aa:aa"],
  ])
})

test("a Mac shared by several servers: only one holding a radio or receiver keeps an iPhone from pairing, and it is named by its server", () => {
  const sims = [
    "  400     1 /opt/homebrew/bin/bun /Users/x/tasks/a/apps/cli/src/index.ts serve --background",
    "  401   400 /Users/x/native/Manina.app/Contents/MacOS/manina-helper-sim sim 00000000-1111-2222-3333-444444444444",
    "  402   400 /Users/x/.manina/versions/0.2.54/manina-darwin-arm64/native/Manina.app/Contents/MacOS/manina-helper ocr-serve",
    "  410     1 /Users/x/.manina/versions/0.2.54/manina-darwin-arm64/manina serve --background",
    // An Android phone's screen is decoded by the video helper too.
    "  411   410 /Users/x/.manina/versions/0.2.54/manina-darwin-arm64/native/Manina.app/Contents/MacOS/manina-helper video",
  ]
  // Servers for simulators and Android phones, none with a radio: nothing holds the Bluetooth name.
  expect(otherManinas(sims.join("\n"), 600).map((o) => o.what)).toEqual(["server", "server", "video"])
  expect(holdingIphone(otherManinas(sims.join("\n"), 600))).toEqual([])
  const radio = [
    ...sims,
    "  500     1 /Users/x/.manina/versions/0.2.54/manina-darwin-arm64/manina serve --background",
    "  501   500 /Applications/Manina.app/Contents/MacOS/manina-helper radio",
    "  502   501 /Applications/Manina.app/Contents/MacOS/manina-helper video",
    "  503   500 /Users/x/.manina/versions/0.2.54/manina-darwin-arm64/native/receiver Manina 02:aa:aa:aa:aa:aa /Users/x/.config/manina/airplay.pem 480 1040 5 192.168.1.2",
    // A radio left between servers (its server gone): itself is what to end.
    "  510     1 /Applications/Manina.app/Contents/MacOS/manina-helper radio --pipe",
  ].join("\n")
  const held = holdingIphone(otherManinas(radio, 600))
  expect(held.map((o) => [o.pid, o.what, o.server])).toEqual([[501, "radio", 500], [503, "receiver", 500], [510, "radio", undefined]])
  const said = describeOthers(held, "Test Mac")
  expect(said).toContain("pid 501  its Bluetooth radio (of manina serve pid 500)  /Applications/Manina.app/Contents/MacOS/manina-helper")
  expect(said).not.toContain("pid 400")
  expect(said).not.toContain("pid 410")
  if (process.platform !== "win32") expect(said).toEndWith("Stop it, then pair again:  kill 500 510")
})

test("on Windows, a receiver and radio started through WMI (every argument quoted) are found", () => {
  const listing = [
    '  900     4 "C:\\Users\\x\\.manina\\versions\\0.2.6\\native\\receiver.exe" "--pipe" "\\\\.\\pipe\\manina-receiver-1" "Manina" "02:AA:bb:cc:dd:ee" "C:\\Users\\x\\.config\\manina\\airplay.pem" "480" "1040" "5"',
    '  901     4 "C:\\Users\\x\\.manina\\versions\\0.2.6\\native\\manina-helper.exe" "radio" "--pipe" "\\\\.\\pipe\\manina-radio"',
  ].join("\n")
  expect(otherManinas(listing, 600).map((o) => [o.pid, o.what, o.version, o.identity])).toEqual([
    [900, "receiver", "0.2.6", "02:aa:bb:cc:dd:ee"],
    [901, "radio", "0.2.6", undefined],
  ])
})

// Each state that keeps a phone from pairing: what is wrong, the one thing to do, and the step ticks once it is fixed.
const screen = (v: PairView) => render({ ...v, notes: [hintFor(v, plain)].filter((n): n is string => Boolean(n)) }, plain).join("\n")
const waiting = phone({ paired: false, keyboard: false, stage: "waiting for the iPhone to connect and pair" })

test("state: no Accessibility permission, then given", () => {
  const without = screen(view(waiting, { mac: { ...mac, accessibility: false, appPath: "/Applications/Utilities/Terminal.app" } }))
  expect(without).toContain("! Mac: System Settings → Privacy & Security → Accessibility → turn on “Terminal”")
  expect(without).toContain("click Connect on the Mac's Bluetooth prompt for you")
  expect(without).toContain("drag in /Applications/Utilities/Terminal.app")
  expect(screen(view(waiting))).toContain("✓ Mac: Terminal may click Connect for you")
})

test("state: Bluetooth off, then on", () => {
  const off = screen(view(phone({ ...waiting, bluetooth: "powered off" })))
  expect(off).toContain("Mac: Control Centre → Bluetooth → turn it on")
  expect(screen(view(waiting))).not.toContain("turn it on")
})

test("state: another Manina running on this computer", () => {
  const text = blockedScreen('another Manina is running on this Mac (another version or config): it holds the Bluetooth name.\n  pid 500  manina serve 0.2.0  /x/manina\nStop it, then pair again:  kill 500', "demo", plain).join("\n")
  expect(text).toContain("✕ Another Manina is running on this Mac")
  expect(text).toContain("pid 500  manina serve 0.2.0")
  expect(text).toContain("◐ Stop it:  kill 500")
})

test("state: a receiver of the same name elsewhere on the network", () => {
  const text = screen(view(phone({ receiver: "Manina (2)", receiversAlike: ["Manina"] })))
  expect(text).toContain("Screen Mirroring → “Manina (2)”")
  expect(text).toContain("not “Manina” (another computer running Manina)")
  expect(text).toContain("Another computer on this network also runs Manina")
})

test("state: a phone paired before holds the radio while a new name waits", () => {
  const text = screen(view(waiting, { otherPhones: [{ receiver: "Manina", name: "main", keyboard: true }] }))
  expect(text).toContain("An iPhone is connected as iphone:main, paired with this computer before")
  expect(text).toContain("`manina iphone forget main`")
})

test("state: pairing a second phone while the first stays connected does not blame the first", () => {
  const text = screen(view(waiting, { otherPhones: [{ receiver: "Manina", name: "main", keyboard: true }], connectedBefore: ["main"] }))
  expect(text).not.toContain("manina iphone forget main")
  expect(text).toContain("Nothing has paired over Bluetooth yet")
})

test("state: nothing pairs (the wrong entry tapped)", () => {
  const text = screen(view(waiting))
  expect(text).toContain("Nothing has paired over Bluetooth yet")
  expect(text).toContain("tap “Test Mac” and then Pair, not “Mac”")
})

test("state: not mirroring (another Wi-Fi, or this Mac's own AirPlay chosen), then mirroring", () => {
  const text = screen(view(phone({ computerReceiver: "Test Mac" })))
  expect(text).toContain("Put the iPhone on the same Wi-Fi as this Mac")
  expect(text).toContain("Mirroring to “Test Mac” is this Mac's own AirPlay: stop it and choose “Manina demo”")
  expect(screen(view(phone({ mirroring: true, pointerSeen: true })))).toContain("✓ iphone:demo is paired and mirroring")
})

test("state: another of this computer's phones mirrors to this receiver", () => {
  const stage = 'the picture on "Manina demo" is the iPhone "main": on that iPhone, choose Screen Mirroring > Manina; on this one ("demo"), Manina demo'
  const text = render(view(phone({ stage }), { notes: [noteOf(phone({ stage }))!] }), plain).join("\n")
  expect(text).toContain('! The picture on "Manina demo" is the iPhone "main"')
})

test("state: the pairing window closed", () => {
  expect(screen(view(phone({ ...waiting, pairingSeconds: 0 })))).toContain("✕ The pairing window closed. Run `manina iphone pair demo` to open it again.")
})

test("on a terminal the colour codes reach it whole: every [..m follows an ESC, and a name's own control characters are taken out", () => {
  const lines = render(view(phone({ receiver: "Manina\u0007 demo" })), styleFor(true)).map(shown)
  const text = lines.join("\n")
  expect(text).toContain("\x1b[1m")
  expect(text.replace(/\x1b\[[0-9;]*m/g, "")).not.toMatch(/\[[0-9;]+m/)
  expect(text).not.toContain("\u0007")
})

test("TERM=dumb: no redraw, the plain lines once each", () => {
  const term = process.env.TERM
  process.env.TERM = "dumb"
  try {
    expect(redrawn({ isTTY: true })).toBe(false)
  } finally {
    if (term === undefined) delete process.env.TERM
    else process.env.TERM = term
  }
  let said = ""
  const plainScreen = new Screen(false, false, (text) => void (said += text))
  plainScreen.draw(["Pair", "", "◐ waiting"])
  plainScreen.draw(["Pair", "", "◐ waiting"])
  expect(said).toBe("Pair\n\n◐ waiting\n")
})

test("piped stdout gets the last line when the phone mirrors, even with the block on a terminal", () => {
  const done = view(phone({ mirroring: true, pointerSeen: true }))
  expect(doneLine(done, true, false)).toBe("✓ iphone:demo is paired and mirroring.")
  expect(doneLine(done, true, true)).toBe("")
  expect(doneLine(done, false, true)).toContain("is paired and mirroring")
})

test("connected with no picture: what is wrong on this computer comes first, with what to do about it", async () => {
  const { mirrorDiagnosis } = await import("../src/mirrorcheck.ts")
  const lines = mirrorDiagnosis(
    {
      windows: true,
      receiver: "Manina",
      listed: true,
      addresses: [{ name: "WLAN", address: "10.0.0.5" }],
      network: { name: "Home", category: "Public" },
      receiverPath: "C:\\manina\\native\\receiver.exe",
      firewall: "blocked",
    },
    12,
  )
  expect(lines[0]).toBe("No picture 12 s after Bluetooth connected. Checked on this PC:")
  expect(lines[1]).toStartWith("  1. ✕ Windows Firewall blocks the receiver on this Public network")
  expect(lines[1]).toContain("-Program 'C:\\manina\\native\\receiver.exe' -Action Allow")
  expect(lines.join("\n")).toContain("this PC is at 10.0.0.5 (WLAN), on the network “Home”")
  expect(lines.at(-1)).toContain("Control Centre → Screen Mirroring → “Manina”")
})

test("connected with no picture on a Mac: a receiver the firewall blocks, a look that heard nothing and a VPN are each said", async () => {
  const { mirrorDiagnosis } = await import("../src/mirrorcheck.ts")
  const text = mirrorDiagnosis({ windows: false, receiver: "Manina", unheard: true, app: "Terminal", addresses: [], blockAll: false, firewallOff: false, receiverBlocked: true, vpn: true }, 12).join("\n")
  expect(text).toContain("✕ The Mac's firewall blocks the receiver")
  expect(text).toContain("Local Network → turn on Terminal")
  expect(text).toContain("✕ A VPN is on")
  expect(text).not.toContain("does not block all incoming connections")
})

test("state: the window closed while Manina may not use this Mac's Bluetooth: that is said, not the hint to tap the Mac", () => {
  const text = screen(view(phone({ ...waiting, bluetooth: "permission denied", pairingSeconds: 0 })))
  expect(text).toContain("Manina may not use this Mac's Bluetooth, so no iPhone could pair. System Settings → Privacy & Security → Bluetooth → turn on Terminal")
  expect(text).not.toContain("to open it again")
})

test("pair --json that ends without a phone is an error with its code and the words that say what to turn on", () => {
  const lines: string[] = []
  const log = console.log
  console.log = (line: string) => void lines.push(line)
  try {
    expect(pairFailed(new Output(true), phone({ paired: false, keyboard: false, bluetooth: "permission denied" }), "bluetooth_permission", "Manina may not use this Mac's Bluetooth, so no iPhone could pair. System Settings → Privacy & Security → Bluetooth → turn on Terminal, then run `manina serve --stop` and `manina iphone pair demo` again.")).toBe(1)
  } finally {
    console.log = log
  }
  const answer = JSON.parse(lines[0]!)
  expect(answer.status).toBe("error")
  expect(answer.code).toBe("bluetooth_permission")
  expect(answer.error).toContain("turn on Terminal")
  expect(answer.data.bluetooth).toBe("permission denied")
})

test("a PC whose Bluetooth could not advertise is told to turn Bluetooth off and on, not to restart the server again", () => {
  const pc = { app: "Windows Terminal", windows: { name: "TEST-PC" } }
  expect(bluetoothBlocked(view(phone({ paired: false, keyboard: false, bluetooth: "could not advertise: Aborted" }), { mac: pc }))?.said).toBe("This PC's Bluetooth could not show Manina to phones (could not advertise: Aborted), so no iPhone could pair. Settings → Bluetooth & devices → turn Bluetooth off, then on again, then run `manina iphone pair demo` again. If it says this again, restart this PC, then run it again.")
})

test("a PC whose Bluetooth cannot act as a keyboard ends the pairing at once, with its own code", () => {
  const pc = { app: "Windows Terminal", windows: { name: "TEST-PC" } }
  const s = phone({ paired: false, keyboard: false, bluetooth: "this PC's Bluetooth radio cannot act as a keyboard (no LE peripheral role)" })
  expect(connectSteps(s, pc)[0]!.mark).toBe("fail")
  expect(bluetoothBlocked(view(s, { mac: pc }))?.code).toBe("bluetooth_unsupported")
  // One that is only turned off or has no driver is not found either: Device Manager comes first then.
  const none = bluetoothBlocked(view(phone({ paired: false, keyboard: false, bluetooth: "this PC has no Bluetooth adapter" }), { mac: pc }))
  expect(none?.code).toBe("bluetooth_unsupported")
  expect(none?.said).toContain("Device Manager")
})

test("an iPhone paired before and not connected, with Bluetooth not allowed: the pairing stops and names the setting", () => {
  const away = phone({ keyboard: false, bluetooth: "permission denied" })
  expect(bluetoothOff(away)).toBe(true)
  expect(bluetoothBlocked(view(away))?.said).toBe("Manina may not use this Mac's Bluetooth, so iphone:demo cannot connect. System Settings → Privacy & Security → Bluetooth → turn on Terminal, then run `manina serve --stop` and `manina iphone pair demo` again.")
  // Connected, it is not in the way.
  expect(bluetoothOff(phone({ bluetooth: "permission denied" }))).toBe(false)
})

test("the pairing page opens only at its own token and only while the window is open, and says once that the iPhone reached it", () => {
  let reached = 0
  const page = new PairPage(pageState(phone({ paired: false, keyboard: false }), mac, "Test Mac"), () => reached++)
  const get = (path: string) => page.handle(new Request(`http://192.168.1.9:5000${path}`))
  expect(page.token.length).toBeGreaterThanOrEqual(22)
  expect(new PairPage(pageState(phone(), mac, "Test Mac")).token).not.toBe(page.token)
  expect(get(`/p/${page.token.slice(1)}x`).status).toBe(404)
  expect(reached).toBe(0)
  expect(get(page.path).status).toBe(200)
  expect(get(page.path).status).toBe(200)
  expect(reached).toBe(1)
  expect(page.opened).toBe(true)
  page.close()
  expect(get(page.path).status).toBe(404)
  expect(get(page.path + "/state").status).toBe(404)
})

test("the pairing page ticks the steps as the phone does them", async () => {
  const page = new PairPage(pageState(phone({ paired: false, keyboard: false }), mac, "Test Mac"))
  const state = async () => (await page.handle(new Request(`http://192.168.1.9:5000${page.path}/state`)).json()) as Record<string, unknown>
  expect(await state()).toEqual({ bluetooth: "Test Mac", receiver: "Manina demo", here: "this Mac", pair: false, assistive: false, mirroring: false })
  page.show(pageState(phone(), mac, "Test Mac"))
  expect(await state()).toMatchObject({ pair: true, assistive: false, mirroring: false })
  page.show(pageState(phone({ mirroring: true, pointerSeen: true }), mac, "Test Mac"))
  expect(await state()).toMatchObject({ pair: true, assistive: true, mirroring: true })
})
