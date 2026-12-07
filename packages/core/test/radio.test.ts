import { afterAll, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Radio } from "../src/device/iphone/radio.ts"

// A stand-in for the helper's `radio`: it writes down every line it is sent, says phones A and B listen, takes
// every report, and when a window opens says that A (a phone already) and then C paired.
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
  const radio = new Radio({ host: { helper: "fake-helper", receiver: "receiver", lanAddress: () => undefined }, name: "Manina", owners: ["A", "B"] })
  const offered: string[] = []
  const a = radio.view({ owner: () => "A", paired: () => {} })
  const b = radio.view({ owner: () => "B", paired: () => {} })
  let mine: string | undefined
  const c = radio.view({ owner: () => mine, paired: (id) => (offered.push(id), (mine = id)) })
  for (let i = 0; i < 100 && !a.status.ready; i++) await Bun.sleep(10)
  expect([a.status.ready, b.status.ready, c.status.ready]).toEqual([true, true, false])

  await Promise.all([a.report(2, new Uint8Array(5)), b.report(1, new Uint8Array(8))])
  await expect(c.report(2, new Uint8Array(5))).rejects.toThrow("not connected as a keyboard and pointer")
  c.accept(true)
  for (let i = 0; i < 100 && !mine; i++) await Bun.sleep(10)
  // A is another phone's: never taken for this one.
  expect(offered).toEqual(["C"])
  await Promise.all([a.stop(), b.stop(), c.stop()])

  const sent = readFileSync(join(dir, "sent"), "utf8").trim().split("\n").map((line) => JSON.parse(line))
  expect(sent[0]).toEqual({ op: "init", name: "Manina", owners: ["A", "B"], accepting: false, denied: [] })
  expect(sent.filter((m) => m.op === "hid").map((m) => [m.to, m.report])).toEqual([["A", 2], ["B", 1]])
  expect(sent.filter((m) => m.op === "accept")).toEqual([{ op: "accept", on: true }, { op: "accept", on: false }])
  expect(sent.at(-1)).toEqual({ op: "stop" })
})

test("a helper from before there could be several phones (ready: true) is said to be out of date, and gets no report", async () => {
  writeFileSync(join(dir, "old-helper"), `#!/bin/sh
echo '{"event":"hid","ready":true,"id":"A"}'
while IFS= read -r line; do case "$line" in *'"op":"stop"'*) exit 0 ;; esac; done
`)
  chmodSync(join(dir, "old-helper"), 0o755)
  const radio = new Radio({ host: { helper: "old-helper", receiver: "receiver", lanAddress: () => undefined }, name: "Manina", owners: ["A"] })
  const a = radio.view({ owner: () => "A", paired: () => {} })
  for (let i = 0; i < 100 && !a.status.radio.includes("older"); i++) await Bun.sleep(10)
  expect(a.status).toMatchObject({ radio: expect.stringContaining("the Bluetooth helper is older than this Manina"), ready: false })
  await expect(a.report(2, new Uint8Array(5))).rejects.toThrow("not connected as a keyboard and pointer")
  await a.stop()
})
