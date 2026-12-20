import { afterAll, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Radio, stopResident } from "../src/device/iphone/radio.ts"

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
  // `owner` too, for a helper from before there could be several: with two owners, none.
  expect(sent.find((m) => m.op === "init")).toEqual({ op: "init", name: "Manina", owners: ["A", "B"], owner: null, accepting: false, denied: [] })
  expect(sent.filter((m) => m.op === "hid").map((m) => [m.to, m.report])).toEqual([["A", 2], ["B", 1]])
  expect(sent.filter((m) => m.op === "accept")).toEqual([{ op: "accept", on: true }, { op: "accept", on: false }])
  expect(sent.at(-1)).toEqual({ op: "stop" })
})

test("a helper from before there could be several phones drives the one phone as before; beside a second, it is out of date and gets no report", async () => {
  // As that helper is: `owner` alone, `ready` as true or false with its one device, and every report to that device.
  writeFileSync(join(dir, "old-helper"), `#!/bin/sh
echo '{"event":"hid","ready":true,"id":"A","detail":"the iPhone is listening to the keyboard and pointer"}'
while IFS= read -r line; do
  echo "$line" >> "${dir}/old-sent"
  case "$line" in
    *'"op":"hid"'*) echo "{\\"event\\":\\"ack\\",\\"ticket\\":$(echo "$line" | sed 's/.*"ticket":\\([0-9]*\\).*/\\1/'),\\"ok\\":true}" ;;
    *'"op":"stop"'*) exit 0 ;;
  esac
done
`)
  chmodSync(join(dir, "old-helper"), 0o755)
  const radio = new Radio({ host: { helper: "old-helper", receiver: "receiver", pictureLag: 100, lanAddress: () => undefined }, name: "Manina", owners: ["A"] })
  const a = radio.view({ owner: () => "A", paired: () => {} })
  for (let i = 0; i < 500 && !a.status.ready; i++) await Bun.sleep(10)
  expect(a.status).toMatchObject({ ready: true, phone: "A" })
  await a.report(2, new Uint8Array(5))
  const sent = readFileSync(join(dir, "old-sent"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
  expect(sent[0]).toMatchObject({ op: "init", owner: "A" })
  expect(sent.filter((m) => m.op === "hid")).toHaveLength(1)

  // A second phone: that helper would send its reports to the first one's device. Neither gets any.
  const b = radio.view({ owner: () => "B", paired: () => {} })
  expect([a.status, b.status]).toMatchObject([
    { radio: expect.stringContaining("the Bluetooth helper is older than this Manina and drives one iPhone only: build it again (./native/build.sh)"), ready: false },
    { ready: false },
  ])
  await expect(a.report(2, new Uint8Array(5))).rejects.toThrow("restart the server (`manina serve --stop`)")
  await Promise.all([a.stop(), b.stop()])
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
  expect(sent.findLast((m) => m.op === "init")).toEqual({ op: "init", name: "Manina", owners: ["A", "B"], owner: null, accepting: false, denied: [] })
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
  // Started at once, then after 1 s and 2 s more: three in 4.5 s (restarted every second, it was five).
  await Bun.sleep(4500)
  await a.stop()
  expect(readFileSync(join(dir, "dying-starts"), "utf8").trim().split("\n")).toHaveLength(3)
})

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
    // As a Mac's helper is started, and as a Windows PC's: `unpairs` is the Windows host's.
    const host = { helper: "bond-helper", receiver: "receiver", pictureLag: 100, lanAddress: () => undefined, ...(unpairs ? { unpairs } : {}) }
    const radio = new Radio({ host, name: "Manina", owners: [] })
    const a = radio.view({ owner: () => undefined, paired: () => {} })
    a.unpair(["A"], "pair")
    a.unpair([], "forget")
    for (let i = 0; i < 300 && unpairs && !a.status.stage.includes("old Bluetooth pairing"); i++) await Bun.sleep(10)
    await Bun.sleep(300)
    if (unpairs) expect(a.status.stage).toContain("still held an old Bluetooth pairing with the iPhone")
    await a.stop()
    sent[String(unpairs)] = readFileSync(join(dir, "bond-sent"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
    writeFileSync(join(dir, "bond-sent"), "")
  }
  expect(sent.false!.map((m) => m.op)).toEqual(["init", "stop"])
  expect(sent.true!.filter((m) => m.op === "unpair")).toEqual([{ op: "unpair", ids: ["A"], why: "pair" }])
})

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

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test("stopping after a helper exited leaves a different process with its old pid alone", async () => {
  const config = process.env.MANINA_CONFIG_DIR
  const other = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)"])
  try {
    process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-config-"))
    const socket = process.platform === "win32" ? "\\\\.\\pipe\\manina-radio-000000000000" : join(dir, "gone.sock")
    writeFileSync(join(process.env.MANINA_CONFIG_DIR, "radio.json"), JSON.stringify({ pid: other.pid, socket, sha256: "old" }))
    await stopResident()
    expect(await Promise.race([other.exited.then(() => false), Bun.sleep(200).then(() => true)])).toBe(true)
  } finally {
    other.kill()
    await other.exited
    if (config === undefined) delete process.env.MANINA_CONFIG_DIR
    else process.env.MANINA_CONFIG_DIR = config
  }
}, 15_000)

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
