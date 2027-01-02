import { expect, jest, spyOn, test } from "bun:test"
import { isAndroid, adb, adbNoted, adbSaid, androidDevices, IDLE_MS, otherAdbLately, openAndroid, pictureSize, type Adb, type Connect, type Link } from "../src/device/android.ts"
import { message, Scrcpy, Taken, VideoReader, type Decoder } from "../src/device/android/scrcpy.ts"
import { keyReport, swipeSteps, touchReport } from "../src/device/android/touch.ts"
import { UnsupportedError } from "../src/device/types.ts"
import { adbCommand, codeOf, invalid } from "../src/stats.ts"

function fake(devices: string, replies: Record<string, string> = {}) {
  const calls: string[] = []
  const run: Adb = async (args) => {
    calls.push(args.join(" "))
    if (args[0] === "devices") return Buffer.from(devices)
    const hit = Object.keys(replies).find((key) => args.join(" ").includes(key))
    return Buffer.from(hit ? replies[hit]! : "", "latin1")
  }
  return { run, calls }
}
const one = "List of devices attached\nabc123   device usb:1 product:x model:Mi_14 device:y\n"

/** A JPEG header that says 1080 x 2400, as the stream's frames are. */
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x09, 0x60, 0x04, 0x38, 0x03, 0, 0, 0, 0, 0, 0, 0, 0])

/** A live link that records what is sent, and says the log lines it is given when a message asks. */
function link(lines: Record<number, string> = {}) {
  const sent: Buffer[] = []
  let waiter: ((line: string) => boolean) | undefined
  const fakeLink: Link = {
    log: [],
    alive: true,
    send: (bytes) => {
      sent.push(Buffer.from(bytes))
      const line = lines[bytes[0]!]
      if (line && waiter?.(line)) waiter = undefined
    },
    frame: async () => JPEG,
    fresh: async () => true,
    settle: async () => "limit" as const,
    changed: async () => true,
    setClipboard: async (text, paste) => void sent.push(Buffer.concat([Buffer.from([9]), Buffer.from(`${paste}:${text}`)])),
    clipboard: async () => "what was there",
    nextLine: (match) => new Promise((resolve) => {
      waiter = (line) => (match(line) ? (resolve(line), true) : false)
      setTimeout(() => resolve(undefined), 30)
    }),
    close: async () => {},
  }
  const connect: Connect = async () => fakeLink
  return { sent, connect, types: () => sent.map((b) => b[0]) }
}
const TOUCHSCREEN_DUMP = "Input Reader State:\n  Device 9: Touchscreen\n    Sources: KEYBOARD | TOUCHSCREEN\n  Device 3: gpio-keys\n    Sources: KEYBOARD\n"

test("adb's list is read, with the model as the name", async () => {
  expect(await androidDevices(fake(one + "zzz  unauthorized usb:2\n").run)).toEqual([
    { id: "abc123", platform: "android", name: "Mi 14", state: "device" },
    { id: "zzz", platform: "android", name: undefined, state: "unauthorized" },
  ])
})

test("without a stream, taps, swipes, drags and ASCII text go through `input`", async () => {
  const { run, calls } = fake(one)
  const phone = await openAndroid("", run)
  expect([phone.id, phone.name, phone.source]).toEqual(["android-abc123", "Android Mi 14", "adb"])
  await phone.tap(10, 20)
  await phone.press(10, 20, 800)
  await phone.swipe("up", 1000, 2000)
  await phone.type("a b$c")
  await phone.drag!(100.4, 200, 300, 400, 1000)
  expect(calls.slice(1)).toEqual([
    "-s abc123 shell getprop ro.build.version.sdk",
    "-s abc123 shell input tap 10 20",
    "-s abc123 shell input swipe 10 20 10 20 800",
    "-s abc123 shell input swipe 500 1560 500 460 320",
    "-s abc123 shell dumpsys package com.android.adbkeyboard | grep -m1 versionName",
    "-s abc123 shell dumpsys input_method | grep -m1 mCurMethodId",
    "-s abc123 shell settings get secure default_input_method",
    "-s abc123 shell input text a%sb\\$c",
    // A drag is a swipe as slow as its hold and its move: what it presses comes along.
    "-s abc123 shell input swipe 100 200 300 400 1400",
  ])
})

// On our Mi Note with its video encoder stuck, the stream sent nothing and every look waited 3 s before a screenshot.
test("a stream that sends no picture is let go, and the next looks are screenshots at once", async () => {
  const { connect } = link()
  let asked = 0
  const silent: Connect = async (serial) => ({ ...(await connect(serial))!, frame: async () => void asked++ })
  const PNG_ONE = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(16)])
  const { run, calls } = fake(one, { screencap: PNG_ONE.toString("latin1") })
  const phone = await openAndroid("", run, undefined, silent)
  spyOn(console, "error").mockImplementation(() => {})
  await phone.frame()
  await phone.frame()
  expect([asked, calls.filter((call) => call.includes("screencap")).length]).toEqual([1, 2])
})

// On our Mi Note with Sogou as its keyboard, typed letters stayed in the candidate bar and the field stayed empty.
test("with a pinyin keyboard, ADBKeyBoard takes the keys and the keyboard is put back after, or the text is pasted without it", async () => {
  const sogou = "com.sohu.inputmethod.sogou.xiaomi/.SogouIME"
  const withIt = link()
  const { run, calls } = fake(one, { "versionName": "    versionName=2.0\n", "mCurMethodId": `  mCurMethodId=${sogou}\n`, "ime set": "Input method com.android.adbkeyboard/.AdbIME selected\n", "sdk": "23\n" })
  const phone = await openAndroid("", run, undefined, withIt.connect)
  await phone.type("brightness")
  expect(withIt.types()).toContain(message.text("x")[0])
  expect(calls.some((call) => call.includes("ime set com.android.adbkeyboard/.AdbIME"))).toBe(true)
  await Bun.sleep(400)
  expect(calls.at(-1)).toContain(`ime set ${sogou}`)
  const without = link()
  const other = await openAndroid("", fake(one, { "mCurMethodId": `  mCurMethodId=${sogou}\n`, "sdk": "30\n" }).run, undefined, without.connect)
  await other.type("brightness")
  expect(without.sent.map(String)).toContain("\x09true:brightness")
})

test("without a stream, an app the table does not know is opened by its name in the phone's package names", async () => {
  const { run, calls } = fake(one, { "pm list packages": "package:com.android.settings\npackage:ai.test.feed\npackage:ai.test.feed.debug\n" })
  const phone = await openAndroid("", run)
  await phone.open!("Test Feed")
  expect(calls.at(-1)).toBe("-s abc123 shell monkey -p ai.test.feed -c android.intent.category.LAUNCHER 1")
  expect(phone.open!("测试视频")).rejects.toThrow(UnsupportedError)
})

// On our test Android phone, "Open Play Store" with no Play Store said the raw adb command and went round six steps.
test("an app is reported missing when the stream finds neither its package nor its name", async () => {
  const { connect } = link({ 16: "No app found" })
  const phone = await openAndroid("", fake(one).run, undefined, connect)
  const error = await phone.open!("Play Store").catch((e: Error) => e)
  expect(codeOf(error)?.code).toBe("app_not_found")
})

test("without a stream, a missing package leaves the planner free to find another maker's Messages", async () => {
  const { run } = fake(one, { "monkey -p com.android.mms": "** No activities found to run, monkey aborted.\n" })
  const phone = await openAndroid("", run)
  await expect(phone.open!("Messages")).rejects.toThrow(UnsupportedError)
  // Android 7 and later: monkey fails, its words not in adb's error; the package manager has no path for it.
  const failing: Adb = async (args) => {
    if (args[0] === "devices") return Buffer.from(one)
    if (args.includes("monkey")) throw new Error("adb shell monkey: exit 252")
    if (args.includes("pm")) throw new Error("adb shell pm path: exit 1")
    return Buffer.from("")
  }
  const newer = await openAndroid("", failing)
  await expect(newer.open!("短信")).rejects.toThrow(UnsupportedError)
})

test("a swipe goes over half the screen and lifts still moving, so a full-screen video feed turns to the next one", () => {
  const steps = swipeSteps("up", 1080, 1920, () => 0.5)
  const moves = steps.filter((step) => step.down)
  const ms = moves.reduce((sum, step) => sum + step.wait, 0)
  const tail = moves.slice(-6)
  const tailSpeed = (tail[0]!.y - tail.at(-1)!.y) / tail.slice(1).reduce((sum, step) => sum + step.wait, 0)
  expect(moves[0]!.y - moves.at(-1)!.y).toBeGreaterThan(1920 / 2)
  // Lifted at about its mean speed (one that eased to a stop lifted at a few percent of it, and the feed sprang back).
  expect(tailSpeed).toBeGreaterThan((0.9 * (moves[0]!.y - moves.at(-1)!.y)) / ms)
  expect(steps.at(-1)).toMatchObject({ down: false, wait: 0 })
})

test("with a stream and the phone's own touch screen, gestures and keys are its reports", async () => {
  const { sent, connect, types } = link()
  const { run } = fake(one, { "/dev/uhid": "yes\n", "dumpsys input": TOUCHSCREEN_DUMP })
  const phone = await openAndroid("", run, undefined, connect)
  expect(pictureSize(await phone.frame())).toEqual([1080, 2400])
  // The picture is given while the touch screen is still being made; the first tap waits for it.
  await phone.tap(540, 1200)
  expect(types().slice(0, 2)).toEqual([12, 12])
  sent.splice(0, 2)
  expect(types()).toEqual([13, 13, 13])
  const down = sent[0]!.subarray(5)
  expect([down[0], down[1], Math.abs(down.readUInt16LE(3) - 16391) < 40, sent[2]!.subarray(5)[1]]).toEqual([1, 3, true, 0])
  sent.length = 0
  await phone.back()
  await phone.home()
  expect(sent.map((b) => [b.readUInt16BE(1), b[6]])).toEqual([[2, 2], [2, 0], [2, 1], [2, 0]])
  await phone.drag!(100, 100, 500, 500, 200)
})

test("Android status preserves focused text through startup, reuse, reconnect and permission changes", async () => {
  let field = "sample"
  let denied = false
  let probes = 0
  let starts = 0
  let alive = true
  const run: Adb = async (args) => {
    if (args[0] === "devices") return Buffer.from(one)
    if (args.includes("getprop")) return Buffer.from("23")
    const key = args.indexOf("keyevent")
    if (key >= 0) {
      probes++
      const name = args[key + 1]!
      if (/^\d+$/.test(name)) field += name
      if (denied) return Buffer.from("java.lang.SecurityException: Injecting to another application requires INJECT_EVENTS permission")
    }
    return Buffer.from("")
  }
  const phone = await openAndroid("abc123", run, undefined, async (id) => {
    starts++
    alive = true
    return { ...(await link().connect(id))!, get alive() { return alive } }
  })
  if (!isAndroid(phone)) throw new Error("expected Android")
  const status = async (expectedStarts: number, expectedProbes: number) => {
    const result = await phone.report()
    expect(result.input).toBe(!denied)
    expect(Boolean(result.help)).toBe(denied)
    expect([starts, probes, field]).toEqual([expectedStarts, expectedProbes, "sample"])
  }
  await status(1, 2)
  await status(1, 3)
  alive = false
  await status(2, 5)
  denied = true
  alive = false
  await status(3, 7)
  await status(3, 8)
  denied = false
  await status(3, 9)
})

test("a phone that refuses input says so: Android 6's `input` killed with the reason in the crash log, a later one's error, and the stream", async () => {
  const codeIn = (promise: Promise<unknown>) => promise.then(() => "none", (error) => codeOf(error)?.code)
  const CRASH = "E AndroidRuntime: java.lang.SecurityException: Injecting to another application requires INJECT_EVENTS permission"
  // Android 6 (as our MIUI test phone did): `input` prints nothing and is killed; the crash log is read in the same shell.
  const six = fake(one, { getprop: "23\n", "logcat -d -b crash": CRASH })
  expect(await codeIn((await openAndroid("", six.run)).tap(1, 2))).toBe("inject_refused")
  expect(six.calls.at(-1)).toBe("-s abc123 shell input tap 1 2 || { [ $? = 137 ] && logcat -d -b crash -t 20 | grep -m1 INJECT_EVENTS; }")
  expect(await codeIn((await openAndroid("", fake(one, { getprop: "23\n" }).run)).tap(1, 2))).toBe("none")
  // Android 7 and later pass on the exit code: adb's error holds what `input` said.
  const later: Adb = async (args) => {
    if (args[0] === "devices") return Buffer.from(one)
    if (args.includes("getprop")) return Buffer.from("34\n")
    throw new Error(`adb ${args.join(" ")}: exit 255 Exception occurred while executing 'tap': ${CRASH.split(": ").slice(1).join(": ")}`)
  }
  expect(await codeIn(openAndroid("", later).then((phone) => phone.tap(1, 2)))).toBe("inject_refused")
  // The stream injects without an answer: refused at its start, each injected gesture asks `input` again until it is allowed.
  const { connect } = link()
  const replies: Record<string, string> = { "keyevent KEYCODE_UNKNOWN": CRASH }
  const phone = await openAndroid("", fake(one, replies).run, undefined, connect)
  await phone.frame()
  expect(await codeIn(phone.tap(1, 2))).toBe("inject_refused")
  delete replies["keyevent KEYCODE_UNKNOWN"]
  expect(await codeIn(phone.tap(1, 2))).toBe("none")
  expect(await codeIn(phone.tap(1, 2))).toBe("none")
})

test("control messages are framed as scrcpy 3.3.3 reads them", () => {
  expect(message.touch(0, 10, 20, 1080, 2400, 1).length).toBe(32)
  expect([...message.key(1, 4)]).toEqual([0, 1, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0])
  expect([...message.uhidCreate(1, "T", new Uint8Array([7]))]).toEqual([12, 0, 1, 0, 0, 0, 0, 1, 84, 0, 1, 7])
  expect([...message.startApp("?计算器")].slice(0, 2)).toEqual([16, 10])
  expect([...keyReport(2)]).toEqual([2, 2])
  expect([...touchReport(true, 1079, 0, 1080, 2400)].slice(0, 7)).toEqual([1, 3, 0, 0xff, 0x7f, 0, 0])
})

test("adb runs without a console window of its own on Windows (it is polled every few seconds)", async () => {
  const spawn = spyOn(Bun, "spawn").mockImplementation((() => ({ stdout: new Response("").body, stderr: new Response("").body, exited: Promise.resolve(0) })) as never)
  const which = spyOn(Bun, "which").mockImplementation(() => "/bin/adb")
  try {
    await adb(["devices", "-l"])
    expect(spawn.mock.calls[0]![1]).toMatchObject({ windowsHide: true })
  } finally {
    spawn.mockRestore()
    which.mockRestore()
  }
})

test("what fails on the phone or in adb says why for the usage stats, as a code", async () => {
  const codeIn = (promise: Promise<unknown>) => promise.then(() => "none", (error) => codeOf(error) && `${codeOf(error)!.code}@${codeOf(error)!.stage}`)
  const failing = (said: string): Adb => async (args) => (args[0] === "devices" ? Buffer.from(one) : Promise.reject(new Error(`adb ${args.join(" ")}: exit 1 ${said}`)))
  expect(await codeIn(openAndroid("zzz", fake(one + "zzz  unauthorized usb:2\n").run))).toBe("unauthorized@android.adb")
  expect(await codeIn(openAndroid("zzz", fake(one + "zzz  offline usb:2\n").run))).toBe("offline@android.adb")
  expect(await codeIn(openAndroid("", fake("List of devices attached\n").run))).toBe("no_phone@android.adb")
  // The only phone plugged in, not allowed or offline, with none named: what it lacks, not "no phone".
  expect(await codeIn(openAndroid("", fake("List of devices attached\nzzz  unauthorized usb:2\n").run))).toBe("unauthorized@android.adb")
  expect(await codeIn(openAndroid("", fake("List of devices attached\nzzz  offline usb:2\n").run))).toBe("offline@android.adb")
  expect(await codeIn(openAndroid("", fake(one + "def456  device usb:2\n").run))).toBe("several_phones@android.adb")
  // Each phone ready is named with its exact --phone; one offline or not allowed is not among them, and with one ready that one is used.
  const both = openAndroid("", fake(one + "def456  device usb:2 model:Pixel_8\nzzz  offline usb:3\n").run)
  await expect(both).rejects.toThrow("2 Android phones are ready, so this command needs to say which one: add --phone android:abc123 (Mi 14), --phone android:def456 (Pixel 8).")
  expect(await codeIn(openAndroid("", fake(one + "zzz  offline usb:2\nyyy  unauthorized usb:3\n").run))).toBe("none")
  // What adb said when it failed; when it said nothing known, the code of what was asked of it.
  // A phone gone (unplugged) or none plugged in is no phone, not one that is offline.
  expect(["error: device offline", "adb: device 'R5CT' not found", "adb: no devices/emulators found", "error: device unauthorized.", "error: closed"].map(adbSaid)).toEqual(["offline", "no_phone", "no_phone", "unauthorized", undefined])
  const plain = await openAndroid("", failing("error: closed"))
  expect(await codeIn(plain.frame())).toBe("screencap_failed@android.adb")
  expect(await codeIn(plain.tap(1, 2))).toBe("adb_failed@android.adb")
  expect(await codeIn((await openAndroid("", fake(one).run)).frame())).toBe("screencap_failed@android.adb")
  expect(await codeIn((await openAndroid("", fake(one).run)).texts!())).toBe("ui_dump_failed@android.adb")
  const refusing = await openAndroid("", fake(one, { "input tap": "java.lang.SecurityException: Injecting to another application requires INJECT_EVENTS permission" }).run)
  expect(await codeIn(refusing.tap(1, 2))).toBe("inject_refused@android.adb")
  // With the adb command that failed: the program run on the phone, never its arguments.
  const adbIn = (promise: Promise<unknown>) => promise.then(() => "none", (error) => codeOf(error)?.adb)
  expect(await adbIn(openAndroid("missing", fake(one).run))).toBe("devices")
  expect(await adbIn(openAndroid("", fake("List of devices attached\n").run))).toBe("devices")
  expect(await adbIn(openAndroid("", fake("example  offline usb:1\n").run))).toBe("devices")
  expect(await adbIn(plain.tap(1, 2))).toBe("input")
  expect(await adbIn(plain.frame())).toBe("screencap")
  const noList: Adb = async () => Promise.reject(new Error("adb devices -l: exit 1 cannot connect to daemon"))
  expect(codeOf(await openAndroid("", noList).catch((e: unknown) => e))).toEqual({ code: "adb_failed", stage: "android.adb", adb: "devices" })
  expect([["-s", "R5CT", "shell", "input", "tap", "1", "2"], ["shell", "[ -w /dev/uhid ] && echo yes"], ["exec-out", "screencap", "-p"], ["push", "a", "b"], ["reboot"]].map(adbCommand)).toEqual(["input", "shell", "screencap", "push", "other"])
  // Every code is a declared word: a command that failed so can be counted.
  for (const code of ["adb_not_found", "adb_server_failed", "adb_version_mismatch", "unauthorized", "offline", "no_phone", "screencap_failed", "ui_dump_failed", "inject_refused", "adb_failed"] as const) {
    expect(invalid("cli_command", { command: "tap", ok: false, failure_code: code, failure_stage: "android.adb" })).toBeUndefined()
  }
})

test("adb's own troubles are told apart: its server not started, and another adb of a different version stopping it", () => {
  // As adb said them on our test Mac (a port held by another program; 1.0.40 and 1.0.41 asked in turn).
  expect(adbSaid("adb: failed to check server version: protocol fault (couldn't read status): Connection reset by peer")).toBe("adb_server_failed")
  expect(adbSaid("* cannot start server on remote host\nerror: cannot connect to daemon at tcp:5037: Connection refused")).toBe("adb_server_failed")
  expect(adbSaid("adb server version (41) doesn't match this client (40); killing...\n* daemon started successfully")).toBe("adb_version_mismatch")
  // Said on a command that worked: remembered for a while, so the next failure, and `manina doctor`, can say why.
  const now = Date.now()
  expect(otherAdbLately(now + 3_600_000)).toBe(false)
  adbNoted("List of devices attached", now)
  expect(otherAdbLately(now)).toBe(false)
  adbNoted("adb server version (40) doesn't match this client (41); killing...\n* daemon started successfully", now)
  expect(otherAdbLately(now + 60_000)).toBe(true)
  expect(otherAdbLately(now + 3_600_000)).toBe(false)
})

test("the stream is kept through a pause of minutes, and let go after half an hour without a command", async () => {
  let starts = 0
  let closed = 0
  const { connect } = link()
  const counting: Connect = async (serial) => {
    starts++
    const live = (await connect(serial))!
    return { ...live, close: async () => void closed++ }
  }
  jest.useFakeTimers()
  try {
    const phone = await openAndroid("", fake(one).run, undefined, counting)
    await phone.frame()
    jest.advanceTimersByTime(3 * 60_000)
    await phone.frame()
    expect([starts, closed]).toEqual([1, 0])
    jest.advanceTimersByTime(IDLE_MS)
    for (let i = 0; i < 100 && !closed; i++) await Promise.resolve()
    expect(closed).toBe(1)
    await phone.frame()
    expect(starts).toBe(2)
  } finally {
    jest.useRealTimers()
  }
})

test("a picture still on its way when an action was sent counts as taken before it", () => {
  const taken = new Taken()
  taken.saw(0, 10_000)
  // Taken 100 ms later on the phone, 150 ms later here: on its way for 50 ms more than the quickest.
  taken.saw(100_000, 10_150)
  expect(taken.newest).toBe(10_100)
  // The encoder started again: its PTS go back, and its clock is put on ours anew.
  taken.saw(5_000, 12_000)
  expect(taken.newest).toBe(12_000)
})

// On our test Mi Note, a run started 3 s after another ended on Settings > Wallpaper, with the Home key pressed in
// between: its first look was the stream's last picture, of Wallpaper, and the run was taken as done at once.
test("a still screen's picture from before the last action is not given: a keyframe is asked for and waited for", async () => {
  const written: number[] = []
  const decoder: Decoder = { push() {}, reset() {}, frame: async () => JPEG, stop: async () => {} }
  const control = { write: (bytes: Uint8Array) => void written.push(bytes[0]!), destroy() {} }
  const Session = Scrcpy as unknown as new (...args: unknown[]) => Scrcpy
  const session = new Session("abc123", { kill() {} }, 0, { destroy() {} }, control, decoder, new VideoReader(() => {}))
  const start = Date.now()
  const picture = (key: boolean) => (session as unknown as { packet(p: object): void }).packet({ config: false, key, data: new Uint8Array(8), pts: (Date.now() - start) * 1000 })
  picture(true)
  expect(await session.fresh(start - 1, 100)).toBe(true)
  await Bun.sleep(5)
  session.send(message.key(0, 3))
  session.send(message.key(1, 3))
  let answered: boolean | undefined
  const asked = session.fresh(0, 1000).then((fresh) => (answered = fresh))
  await Bun.sleep(150)
  // A newer picture is waited for first: a phone that repeats its picture sends one by itself.
  expect(written.at(-1)).toBe(0)
  await Bun.sleep(250)
  expect(written.at(-1)).toBe(17)
  expect(answered).toBeUndefined()
  picture(true)
  await asked
  expect(answered).toBe(true)
  // Nothing comes: not fresh (the phone is then let go for screenshots).
  await Bun.sleep(5)
  session.send(message.key(0, 4))
  expect(await session.fresh(0, 400)).toBe(false)
})

test("a phone asleep is woken, its PIN lock screen is locked, a swipe one is swiped away, and the camera over it is not locked", async () => {
  const keyguard = (occluded: boolean, secure: boolean) => `    KeyguardServiceDelegate\n      showing=true\n      occluded=${occluded}\n      secure=${secure}\n`
  const { run, calls } = fake(one, { "dumpsys power": "  mWakefulness=Asleep\n", "dumpsys window": keyguard(false, true) })
  expect(await (await openAndroid("", run)).locked!()).toBe(true)
  expect(calls).toContain("-s abc123 shell input keyevent KEYCODE_WAKEUP")
  const swipe = fake(one, { "dumpsys power": "  mWakefulness=Asleep\n", "dumpsys window": keyguard(false, false), screencap: "\x89PNG\r\n\x1a\n" + "\0".repeat(16) })
  expect(await (await openAndroid("", swipe.run)).locked!()).toBe("woke")
  expect(swipe.calls.some((call) => call.includes("input swipe"))).toBe(true)
  const occluded = fake(one, { "dumpsys power": "  mWakefulness=Awake\n", "dumpsys window": keyguard(true, true) })
  expect(await (await openAndroid("", occluded.run)).locked!()).toBe(false)
})

test("a phone adb had ready a moment ago, and lists again a few seconds later, is waited for instead of being missing", async () => {
  const calls: string[] = []
  let listed = 0
  const run: Adb = async (args) => {
    calls.push(args.join(" "))
    if (args[0] === "devices") return Buffer.from(listed++ === 1 ? "List of devices attached\n" : "List of devices attached\nback1   device usb:1 model:Mi_14\n")
    return Buffer.from("")
  }
  await openAndroid("back1", run)
  // Replugged: the next list has no phone, adb's wait sees it come back, and it is opened.
  expect((await openAndroid("back1", run)).id).toBe("android-back1")
  expect(calls).toContain("-s back1 wait-for-device")
  // Not back: said to be lost, with what brings it back, not that there is no phone.
  listed = 1
  const lost = await openAndroid("back1", async (args) => (args[0] === "devices" ? Buffer.from("List of devices attached\n") : Promise.reject(new Error("timed out")))).catch((e: Error) => e.message)
  expect(lost).toContain("unplug it and plug it in again")
})

for (const scenario of ["same size", "rotated", "reconnected", "capture failed", "still live"]) {
  test(`a decoded frame arrives after a delay: ${scenario}`, async () => {
    const rotated = scenario === "rotated" || scenario === "reconnected"
    const [w, h] = rotated ? [2400, 1080] as const : [1080, 2400] as const
    const png = Buffer.alloc(24)
    png.write("\x89PNG\r\n\x1a\n", "latin1")
    png.writeUInt32BE(w, 16)
    png.writeUInt32BE(h, 20)
    const { run, calls } = fake(one, { screencap: scenario === "capture failed" ? "" : png.toString("latin1") })
    const first = link(), next = link()
    const reading = Promise.withResolvers<void>(), decoded = Promise.withResolvers<Buffer>()
    let alive = true
    const original = {
      ...(await first.connect("abc123"))!,
      get alive() { return alive },
      frame: () => { reading.resolve(); return decoded.promise },
    }
    const replacement = { ...(await next.connect("abc123"))!, frame: async () => png }
    const phone = await openAndroid("abc123", run, undefined, async () => alive ? original : replacement)
    const pending = phone.frame()
    await reading.promise
    expect(await phone.live!()).toBe(true)
    alive = scenario === "still live"
    if (scenario === "reconnected") expect(await phone.frame()).toEqual(png)
    decoded.resolve(JPEG)

    const act = async () => {
      const picture = await pending
      // A target moved to the right even when the screen size stayed the same.
      await phone.tap(Buffer.from(picture).equals(JPEG) ? 100 : 700, 200)
      return Buffer.from(picture)
    }
    if (scenario === "capture failed") {
      await expect(act()).rejects.toThrow("screencap")
      expect(next.sent).toHaveLength(0)
    } else {
      expect(await act()).toEqual(alive ? JPEG : png)
      const down = (alive ? first : next).sent[0]!
      expect([down[0], down[1], down.readUInt16BE(18), down.readUInt16BE(20)]).toEqual([2, 0, w, h])
      expect(Math.abs(down.readInt32BE(10) - (alive ? 100 : 700))).toBeLessThanOrEqual(1)
    }
    if (!alive) expect(first.sent).toHaveLength(0)
    expect(calls.filter(call => call.includes("screencap"))).toHaveLength(alive ? 0 : 1)
  })
}

for (const [first, last] of [
  ["allowed", "denied"], ["denied", "allowed"],
  ["allowed", "allowed"], ["denied", "denied"],
  ["allowed", "offline"], ["allowed", "empty error"],
] as const) {
  test(`Android status uses the last input check on startup and reconnect: ${first} then ${last}`, async () => {
    const probes: string[] = []
    let alive = false
    let starts = 0
    const run: Adb = async args => {
      if (args[0] === "devices") return Buffer.from(one)
      if (args.includes("getprop")) return Buffer.from("23")
      const at = args.indexOf("keyevent")
      if (at !== -1) {
        probes.push(args[at + 1]!)
        const outcome = probes.length % 2 ? first : last
        if (outcome === "denied") return Buffer.from("SecurityException: Injecting input requires INJECT_EVENTS")
        if (outcome === "offline") throw new Error("device offline")
        if (outcome === "empty error") throw new Error()
      }
      return Buffer.alloc(0)
    }
    const phone = await openAndroid("abc123", run, undefined, async id => {
      starts++
      alive = true
      return { ...(await link().connect(id))!, get alive() { return alive } }
    })
    if (!isAndroid(phone)) throw new Error("expected Android")
    for (const generation of [1, 2]) {
      alive = false
      const status = await phone.report()
      expect(starts).toBe(generation)
      expect(probes).toEqual(Array(2 * generation).fill("KEYCODE_UNKNOWN"))
      expect(status.input).toBe(last === "allowed")
      if (last === "allowed") expect(status.help).toBeUndefined()
      else if (last === "offline") expect(status.help).toBe("device offline")
      else if (last === "denied") expect(status.help).toContain("refuses")
      else expect(status.help).toBeTruthy()
    }
  })
}
