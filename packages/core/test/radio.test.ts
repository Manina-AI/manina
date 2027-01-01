import { afterAll, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { stamp } from "../src/device/iphone/keep.ts"
import type { Pairing } from "../src/device/iphone/host.ts"
import { Radio, stopResident, takeOverRadios, UNUSED_LINK } from "../src/device/iphone/radio.ts"

// A stand-in for the helper's `radio`: it writes down every line it is sent, says phones A and B listen, takes
// every report, and when a window opens says that A (a phone already) and then C paired. A stand-in started while
// many other tests run can take over a second to say its first line: it is given five.
const dir = mkdtempSync(join(tmpdir(), "manina-radio-"))
writeFileSync(
  join(dir, "fake-helper"),
  `#!/bin/sh
echo '{"event":"hid","ready":["A","B"]}'
while IFS= read -r line; do
  echo "$line" >> "${dir}/sent"
  case "$line" in
    *'"op":"hid"'*) echo "{\\"event\\":\\"ack\\",\\"ticket\\":$(echo "$line" | sed 's/.*"ticket":\\([0-9]*\\).*/\\1/'),\\"ok\\":true}" ;;
    *'"op":"accept","on":true'*) echo '{"event":"paired","id":"A"}'; echo '{"event":"paired","id":"C"}' ;;
    *'"op":"stop"'*) exit 0 ;;
  esac
done
`,
)
chmodSync(join(dir, "fake-helper"), 0o755)
const native = process.env.MANINA_NATIVE
process.env.MANINA_NATIVE = dir
afterAll(() => {
  if (native === undefined) delete process.env.MANINA_NATIVE
  else process.env.MANINA_NATIVE = native
})

test("one radio for several phones: each report goes to its own phone, and a new device to the phone whose window is open", async () => {
  const radio = new Radio({ host: { helper: "fake-helper", receiver: "receiver", pictureLag: 100, lanAddress: () => undefined }, name: "Manina", owners: ["A", "B"] })
  const offered: string[] = []
  const a = radio.view({ owner: () => "A", paired: () => {} })
  const b = radio.view({ owner: () => "B", paired: () => {} })
  let mine: string | undefined
  const c = radio.view({ owner: () => mine, paired: (id) => (offered.push(id), (mine = id)) })
  for (let i = 0; i < 500 && !a.status.ready; i++) await Bun.sleep(10)
  expect([a.status.ready, b.status.ready, c.status.ready]).toEqual([true, true, false])

  await Promise.all([a.report(2, new Uint8Array(5)), b.report(1, new Uint8Array(8))])
  await expect(c.report(2, new Uint8Array(5))).rejects.toThrow("not connected as a keyboard and pointer")
  c.accept(true)
  for (let i = 0; i < 100 && !mine; i++) await Bun.sleep(10)
  // A is another phone's: never taken for this one.
  expect(offered).toEqual(["C"])
  await Promise.all([a.stop(), b.stop(), c.stop()])

  const sent = readFileSync(join(dir, "sent"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
  expect(sent.find((m) => m.op === "init")).toEqual({ op: "init", name: "Manina", owners: ["A", "B"], accepting: false, denied: [] })
  expect(sent.filter((m) => m.op === "hid").map((m) => [m.to, m.report])).toEqual([["A", 2], ["B", 1]])
  expect(sent.filter((m) => m.op === "accept")).toEqual([{ op: "accept", on: true }, { op: "accept", on: false }])
  expect(sent.at(-1)).toEqual({ op: "stop" })
})

test("a stale helper that says `ready` as true or false is not used: the phone is told to build it again", async () => {
  writeFileSync(join(dir, "old-helper"), `#!/bin/sh
echo '{"event":"hid","ready":true,"id":"A"}'
while IFS= read -r line; do case "$line" in *'"op":"stop"'*) exit 0 ;; esac; done
`)
  chmodSync(join(dir, "old-helper"), 0o755)
  const radio = new Radio({ host: { helper: "old-helper", receiver: "receiver", pictureLag: 100, lanAddress: () => undefined }, name: "Manina", owners: ["A"] })
  const a = radio.view({ owner: () => "A", paired: () => {} })
  for (let i = 0; i < 500 && a.status.radio === "starting"; i++) await Bun.sleep(10)
  expect(a.status).toMatchObject({ radio: expect.stringContaining("./native/build.sh"), ready: false })
  await expect(a.report(2, new Uint8Array(5))).rejects.toThrow("./native/build.sh")
  await a.stop()
})

test("started again, the helper is told the phones and refusals there are now, and says again who listens", async () => {
  const radio = Radio.shared({ host: { helper: "fake-helper", receiver: "receiver", lanAddress: () => undefined, pictureLag: 100 }, name: "Manina", owners: ["A"], denied: ["X"] })
  const a = radio.view({ owner: () => "A", paired: () => {} })
  for (let i = 0; i < 500 && !a.status.ready; i++) await Bun.sleep(10)
  writeFileSync(join(dir, "sent"), "")
  await Radio.restart(["A", "B"], [])
  expect(a.status.ready).toBe(false)
  for (let i = 0; i < 500 && !a.status.ready; i++) await Bun.sleep(10)
  expect(a.status.ready).toBe(true)
  await a.stop()
  const sent = readFileSync(join(dir, "sent"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
  // The last init: the first helper may write its own after the file was emptied, if it reads it late.
  expect(sent.findLast((m) => m.op === "init")).toEqual({ op: "init", name: "Manina", owners: ["A", "B"], accepting: false, denied: [] })
})

test("a stage said for one phone is that phone's alone: another phone keeps the radio's own, and it ends once the phone listens", async () => {
  writeFileSync(join(dir, "stage-helper"), `#!/bin/sh
echo '{"event":"setup","stage":"reaching the iPhone"}'
echo '{"event":"setup","stage":"drops the link without listening","id":"B"}'
echo '{"event":"hid","ready":["A"]}'
while IFS= read -r line; do
  case "$line" in
    *'"op":"accept","on":true'*) echo '{"event":"hid","ready":["A","B"]}' ;;
    *'"op":"stop"'*) exit 0 ;;
  esac
done
`)
  chmodSync(join(dir, "stage-helper"), 0o755)
  const radio = new Radio({ host: { helper: "stage-helper", receiver: "receiver", pictureLag: 100, lanAddress: () => undefined }, name: "Manina", owners: ["A", "B"] })
  const a = radio.view({ owner: () => "A", paired: () => {} })
  const b = radio.view({ owner: () => "B", paired: () => {} })
  for (let i = 0; i < 500 && !a.status.ready; i++) await Bun.sleep(10)
  expect([a.status.stage, b.status.stage]).toEqual(["reaching the iPhone", "drops the link without listening"])
  b.accept(true)
  for (let i = 0; i < 100 && !b.status.ready; i++) await Bun.sleep(10)
  expect(b.status.stage).toBe("reaching the iPhone")
  await Promise.all([a.stop(), b.stop()])
})

test("with a phone paired and no window open, the Mac's pairing prompt is answered only once that phone asks to pair again", async () => {
  // The helper lets an owner's pairing request through (and says so) once it is told the phone's identity.
  writeFileSync(join(dir, "rebond-helper"), `#!/bin/sh
echo '{"event":"hid","ready":["A"]}'
while IFS= read -r line; do
  case "$line" in
    *'"op":"identity"'*) echo '{"event":"setup","stage":"accepting Bluetooth pairing"}' ;;
    *'"op":"stop"'*) exit 0 ;;
  esac
done
`)
  chmodSync(join(dir, "rebond-helper"), 0o755)
  let pairing: Pairing | undefined
  const host = { helper: "rebond-helper", receiver: "receiver", pictureLag: 100, lanAddress: () => undefined, followPairing: (p: Pairing) => ((pairing = p), () => {}) }
  const radio = new Radio({ host, name: "Manina", owners: ["A"] })
  const a = radio.view({ owner: () => "A", paired: () => {} })
  for (let i = 0; i < 500 && !a.status.ready; i++) await Bun.sleep(10)
  // A stranger's device asking to pair now would get its prompt clicked if this were true.
  expect(pairing!.wanted()).toBe(false)
  pairing!.identity("A")
  for (let i = 0; i < 500 && !pairing!.wanted(); i++) await Bun.sleep(10)
  expect(pairing!.wanted()).toBe(true)
  // Its prompt clicked, the next one (a stranger's keyboard still asking) is not.
  pairing!.clicked()
  expect(pairing!.wanted()).toBe(false)
  await a.stop()
})

test("in an open window, the phone linking again without pairing anew ends the clicking, another device does not", async () => {
  // Each window opened (`accept` on) makes one more device listen: another one first, then the phone itself.
  writeFileSync(join(dir, "relink-helper"), `#!/bin/sh
n=0
while IFS= read -r line; do
  case "$line" in
    *'"op":"accept","on":true'*) n=$((n+1)); if [ $n = 1 ]; then echo '{"event":"hid","ready":["B"]}'; else echo '{"event":"hid","ready":["A","B"]}'; fi ;;
    *'"op":"stop"'*) exit 0 ;;
  esac
done
`)
  chmodSync(join(dir, "relink-helper"), 0o755)
  let pairing: Pairing | undefined
  const host = { helper: "relink-helper", receiver: "receiver", pictureLag: 100, lanAddress: () => undefined, followPairing: (p: Pairing) => ((pairing = p), () => {}) }
  const radio = new Radio({ host, name: "Manina", owners: ["A", "B"] })
  const a = radio.view({ owner: () => "A", verified: () => "A", paired: () => {} })
  a.accept(true)
  for (let i = 0; i < 500 && !a.listens("B"); i++) await Bun.sleep(10)
  expect(a.listens("B")).toBe(true)
  expect(pairing!.wanted()).toBe(true)
  a.accept(true)
  for (let i = 0; i < 500 && !a.listens("A"); i++) await Bun.sleep(10)
  expect(a.listens("A")).toBe(true)
  expect(pairing!.wanted()).toBe(false)
  await a.stop()
})

test("a link the iPhone holds unused is that phone's stage, with the step that brings it back, until it listens", async () => {
  writeFileSync(join(dir, "unused-helper"), `#!/bin/sh
echo '{"event":"setup","stage":"reaching the iPhone"}'
echo '{"event":"hid","ready":["A"]}'
echo '{"event":"unused","id":"B"}'
while IFS= read -r line; do
  case "$line" in
    *'"op":"accept","on":true'*) echo '{"event":"hid","ready":["A","B"]}' ;;
    *'"op":"stop"'*) exit 0 ;;
  esac
done
`)
  chmodSync(join(dir, "unused-helper"), 0o755)
  const radio = new Radio({ host: { helper: "unused-helper", receiver: "receiver", pictureLag: 100, lanAddress: () => undefined }, name: "Manina", owners: ["A", "B"] })
  const a = radio.view({ owner: () => "A", paired: () => {} })
  const b = radio.view({ owner: () => "B", paired: () => {} })
  for (let i = 0; i < 500 && b.status.stage !== UNUSED_LINK; i++) await Bun.sleep(10)
  expect([a.status.stage, b.status.stage]).toEqual(["reaching the iPhone", UNUSED_LINK])
  expect(UNUSED_LINK).toContain("turn Bluetooth off, then on again")
  b.accept(true)
  for (let i = 0; i < 100 && !b.status.ready; i++) await Bun.sleep(10)
  expect(b.status.stage).toBe("reaching the iPhone")
  await Promise.all([a.stop(), b.stop()])
})

test("a failed pairing said before is not the stage once the phone pairs and listens", async () => {
  writeFileSync(join(dir, "failed-helper"), `#!/bin/sh
echo '{"event":"setup","stage":"Bluetooth pairing failed: Unknown error."}'
echo '{"event":"hid","ready":["A"]}'
while IFS= read -r line; do
  case "$line" in *'"op":"stop"'*) exit 0 ;; esac
done
`)
  chmodSync(join(dir, "failed-helper"), 0o755)
  const radio = new Radio({ host: { helper: "failed-helper", receiver: "receiver", pictureLag: 100, lanAddress: () => undefined }, name: "Manina", owners: ["A"] })
  const a = radio.view({ owner: () => "A", paired: () => {} })
  for (let i = 0; i < 500 && !a.status.ready; i++) await Bun.sleep(10)
  expect(a.status.stage).not.toContain("failed")
  await a.stop()
})

test("a report while the phone stopped listening a moment ago (it slept) waits for it to listen again; one that never listened fails at once", async () => {
  // The first report puts the phone to sleep: it stops listening. Opening a window wakes it: it listens again.
  writeFileSync(join(dir, "sleepy-helper"), `#!/bin/sh
echo '{"event":"hid","ready":["A"]}'
while IFS= read -r line; do
  echo "$line" >> "${dir}/sleepy-sent"
  case "$line" in
    *'"op":"hid"'*) echo "{\\"event\\":\\"ack\\",\\"ticket\\":$(echo "$line" | sed 's/.*"ticket":\\([0-9]*\\).*/\\1/'),\\"ok\\":true}"; echo '{"event":"hid","ready":[]}' ;;
    *'"op":"accept","on":true'*) echo '{"event":"hid","ready":["A"]}' ;;
    *'"op":"stop"'*) exit 0 ;;
  esac
done
`)
  chmodSync(join(dir, "sleepy-helper"), 0o755)
  const radio = new Radio({ host: { helper: "sleepy-helper", receiver: "receiver", pictureLag: 100, lanAddress: () => undefined }, name: "Manina", owners: ["A", "B"] })
  const a = radio.view({ owner: () => "A", paired: () => {} })
  const b = radio.view({ owner: () => "B", paired: () => {} })
  for (let i = 0; i < 500 && !a.status.ready; i++) await Bun.sleep(10)
  await a.report(2, new Uint8Array(5))
  for (let i = 0; i < 500 && a.status.ready; i++) await Bun.sleep(10)
  expect(a.status.ready).toBe(false)
  const waiting = a.report(2, new Uint8Array(5))
  await Bun.sleep(300)
  a.accept(true)
  await waiting
  const at = Date.now()
  await expect(b.report(2, new Uint8Array(5))).rejects.toThrow("not connected as a keyboard and pointer")
  expect(Date.now() - at).toBeLessThan(500)
  await Promise.all([a.stop(), b.stop()])
  const sent = readFileSync(join(dir, "sleepy-sent"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
  expect(sent.filter((m) => m.op === "hid").map((m) => m.to)).toEqual(["A", "A"])
})

test("a helper that says the radio is on and ends again is started again later each time, not every second", async () => {
  writeFileSync(join(dir, "dying-helper"), `#!/bin/sh
echo start >> "${dir}/dying-starts"
echo '{"event":"radio","state":5}'
exit 1
`)
  chmodSync(join(dir, "dying-helper"), 0o755)
  const radio = new Radio({ host: { helper: "dying-helper", receiver: "receiver", pictureLag: 100, lanAddress: () => undefined }, name: "Manina", owners: ["A"] })
  const a = radio.view({ owner: () => "A", paired: () => {} })
  // Started at once, then after 1 s and 2 s more (restarted every second, the third came 1 s after the second). When
  // each start is seen here: a start comes later on a busy computer, never sooner.
  const starts: number[] = []
  for (const end = Date.now() + 15_000; starts.length < 3 && Date.now() < end; await Bun.sleep(10)) {
    const seen = existsSync(join(dir, "dying-starts")) ? readFileSync(join(dir, "dying-starts"), "utf8").split("\n").length - 1 : 0
    while (starts.length < seen) starts.push(Date.now())
  }
  await a.stop()
  expect(starts).toHaveLength(3)
  expect(starts[2]! - starts[1]!).toBeGreaterThan(1500)
}, 30_000)

test("removing the computer's own pairing is asked of a Windows helper only, and an old one it found is what status says", async () => {
  writeFileSync(join(dir, "bond-helper"), `#!/bin/sh
while IFS= read -r line; do
  echo "$line" >> "${dir}/bond-sent"
  case "$line" in
    *'"op":"unpair"'*) echo '{"event":"bond","id":"A","removed":true,"status":"Unpaired"}'; echo '{"event":"setup","stage":"Bluetooth pairing complete"}' ;;
    *'"op":"stop"'*) exit 0 ;;
  esac
done
`)
  chmodSync(join(dir, "bond-helper"), 0o755)
  // Said after it, another phone's stage does not hide it.
  const sent: Record<string, any[]> = {}
  for (const unpairs of [false, true]) {
    // As a Mac's helper is started, and as a Windows PC's: a host without `unpairs`, and one with it (Windows, a Mac).
    const host = { helper: "bond-helper", receiver: "receiver", pictureLag: 100, lanAddress: () => undefined, ...(unpairs ? { unpairs } : {}) }
    const radio = new Radio({ host, name: "Manina", owners: [] })
    const a = radio.view({ owner: () => undefined, paired: () => {} })
    a.unpair(["A"], "pair")
    a.unpair([], "forget")
    // Stopped only once the stand-in is reading: one still starting on a busy computer would be ended before it read.
    for (const end = Date.now() + 10_000; Date.now() < end; await Bun.sleep(10)) {
      const said = existsSync(join(dir, "bond-sent")) ? readFileSync(join(dir, "bond-sent"), "utf8") : ""
      if (said.includes('"op":"init"') && (!unpairs || a.status.stage.includes("old Bluetooth pairing"))) break
    }
    await Bun.sleep(300)
    if (unpairs) expect(a.status.stage).toContain("still held an old Bluetooth pairing with the iPhone")
    await a.stop()
    sent[String(unpairs)] = readFileSync(join(dir, "bond-sent"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
    writeFileSync(join(dir, "bond-sent"), "")
  }
  // Besides the radio's state, asked every second while it runs.
  expect(sent.false!.map((m) => m.op).filter((op) => op !== "state")).toEqual(["init", "stop"])
  expect(sent.true!.filter((m) => m.op === "unpair")).toEqual([{ op: "unpair", ids: ["A"], why: "pair" }])
}, 30_000)

test("a helper that stays between servers (Windows) is reached again by the next server, with nothing published anew, and ends once no phone is paired", async () => {
  // As the Windows helper is with `radio --pipe`: it serves the pipe, says who listens once told the phones, and
  // stays when its server goes while a phone is paired. It writes down each start and each line.
  const log = join(dir, "resident-log")
  writeFileSync(join(dir, "resident-helper"), `#!${process.execPath}
const { appendFileSync } = require("node:fs")
const note = (s) => appendFileSync(${JSON.stringify(log)}, s + "\\n")
note("start")
let owners = []
let buffer = ""
Bun.listen({ unix: process.argv[4], socket: {
  data(s, d) {
    buffer += d.toString()
    const lines = buffer.split("\\n")
    buffer = lines.pop()
    for (const line of lines) {
      const m = JSON.parse(line)
      note(m.op)
      if (m.op === "init") (owners = m.owners), s.write(JSON.stringify({ event: "hid", ready: owners }) + "\\n")
      if (m.op === "owners") owners = m.ids
      if (m.op === "stop") process.exit(0)
    }
  },
  close() { if (!owners.length) process.exit(0) },
} })
`)
  chmodSync(join(dir, "resident-helper"), 0o755)
  const config = process.env.MANINA_CONFIG_DIR
  process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-config-"))
  try {
    const host = { helper: "resident-helper", receiver: "receiver", pictureLag: 100, lanAddress: () => undefined, residentRadio: true }
    const serve = async (owners: string[]) => {
      const a = new Radio({ host, name: "Manina", owners }).view({ owner: () => "A", paired: () => {} })
      for (let i = 0; i < 500 && !a.status.ready; i++) await Bun.sleep(10)
      return a
    }
    // A server, then the next: the helper the first one started answers the second, and is started once.
    const first = await serve(["A"])
    expect(first.status.ready).toBe(true)
    await first.stop()
    const { pid } = JSON.parse(readFileSync(join(process.env.MANINA_CONFIG_DIR!, "radio.json"), "utf8"))
    expect(() => process.kill(pid, 0)).not.toThrow()
    const second = await serve(["A"])
    expect(second.status.ready).toBe(true)
    await second.stop()
    // `manina serve --stop`: it ends.
    await stopResident()
    expect(alive(pid)).toBe(false)
    // The last phone forgotten: it ends with its server.
    const third = await serve(["A"])
    const { pid: next } = JSON.parse(readFileSync(join(process.env.MANINA_CONFIG_DIR!, "radio.json"), "utf8"))
    third.owners([])
    await third.stop()
    for (let i = 0; i < 100 && alive(next); i++) await Bun.sleep(20)
    expect(alive(next)).toBe(false)
    expect(readFileSync(log, "utf8").trim().split("\n").filter((l) => l !== "state")).toEqual(["start", "init", "init", "stop", "start", "init", "owners"])
  } finally {
    if (config === undefined) delete process.env.MANINA_CONFIG_DIR
    else process.env.MANINA_CONFIG_DIR = config
  }
}, 20_000)

test("a second server finds another helper already advertising: takes it over (same build), ends it (another build), or says how to stop it", async () => {
  // The reproduction on our test PC: a server stopped with `keep` leaves its helper, a server of another config dir
  // does not know it and would start a second one, and the two advertise the same name.
  const script = (tag: string) => `#!${process.execPath}
// ${tag}
Bun.listen({ unix: process.argv[4], socket: { data(s, d) { if (d.toString().includes('"op":"stop"')) process.exit(0) }, close() {} } })
`
  const start = async (file: string, tag: string) => {
    writeFileSync(join(dir, file), script(tag))
    chmodSync(join(dir, file), 0o755)
    const socket = join(dir, `${file}.sock`)
    const child = Bun.spawn([join(dir, file), "radio", "--pipe", socket], { stdout: "ignore", stderr: "ignore" })
    for (let i = 0; i < 200 && !existsSync(socket); i++) await Bun.sleep(10)
    return { pid: child.pid, socket, path: join(dir, file), what: "radio" as const, pipe: socket }
  }
  writeFileSync(join(dir, "mine"), script("this build"))
  const sha = stamp(join(dir, "mine"))!.sha256
  // Same build: reached and kept, not started twice.
  const same = await start("same-build", "this build")
  const a = await takeOverRadios([same], sha, () => {}, () => {})
  expect(a.blocked).toBeUndefined()
  expect(a.taken?.pid).toBe(same.pid)
  expect(alive(same.pid)).toBe(true)
  a.taken!.to.end()
  process.kill(same.pid)
  // Another build: told to stop, and nothing is left in the way.
  const older = await start("older-build", "an older build")
  const b = await takeOverRadios([older], sha, () => {}, () => {})
  expect(b).toEqual({ taken: undefined })
  expect(alive(older.pid)).toBe(false)
  // One that is its server's own child has no pipe to take: the person is told what to stop.
  const c = await takeOverRadios([{ pid: process.pid, what: "radio", path: "/x/manina-helper", ppid: 1 }], sha, () => {}, () => {})
  expect(c.taken).toBeUndefined()
  expect(c.blocked).toContain(`pid ${process.pid}`)
  expect(c.blocked).toContain(process.platform === "win32" ? "taskkill" : "kill ")
}, 20_000)

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test.skipIf(process.platform !== "darwin" || !Bun.which("swiftc"))("Mac suspend refuses pending mouse input once and keeps a release", async () => {
  const mac = join(import.meta.dir, "../../../native/macos")
  const program = join(dir, "suspend")
  await Bun.$`swiftc ${mac}/Radio.swift ${mac}/test/main.swift -o ${program}`
  const output = await Bun.$`${program}`.text()
  expect(output.trim().split("\n").map((line) => JSON.parse(line))).toEqual([
    { event: "ack", ticket: 1, ok: false },
    { event: "ack", ticket: 2, ok: false },
  ])
}, 30_000)

// A Mac only: macOS ends a helper with SIGABRT when the app the server was started from does not say why it uses Bluetooth.
test.if(process.platform === "darwin")("a helper macOS ends before it says anything is started again at once as Manina itself, and the phone connects", async () => {
  writeFileSync(join(dir, "private-helper"), `#!/bin/sh
echo "$*" >> "${dir}/private-args"
[ "$2" = --own ] || kill -ABRT $$
echo '{"event":"radio","state":5}'
echo '{"event":"hid","ready":["A"]}'
while IFS= read -r line; do case "$line" in *'"op":"stop"'*) exit 0 ;; esac; done
`)
  chmodSync(join(dir, "private-helper"), 0o755)
  const radio = new Radio({ host: { helper: "private-helper", receiver: "receiver", pictureLag: 100, lanAddress: () => undefined }, name: "Manina", owners: ["A"] })
  const a = radio.view({ owner: () => "A", paired: () => {} })
  const said = new Set<string>()
  for (let i = 0; i < 1000 && !a.status.ready; i++) said.add(a.status.radio), await Bun.sleep(5)
  expect(a.status).toMatchObject({ radio: "powered on", ready: true, own: true })
  // It is never said to have stopped: the person has nothing to turn on.
  expect([...said].filter((radio) => radio.includes("stopped"))).toEqual([])
  expect(readFileSync(join(dir, "private-args"), "utf8").trim().split("\n")).toEqual(["radio", "radio --own"])
  await a.stop()
})
