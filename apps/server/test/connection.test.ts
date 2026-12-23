import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { connectionLines, crashes } from "../src/connection.ts"
import { draftConnection } from "../src/index.ts"

const before = process.env.MANINA_CONFIG_DIR
beforeAll(() => void (process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-"))))
afterAll(() => void (before === undefined ? delete process.env.MANINA_CONFIG_DIR : (process.env.MANINA_CONFIG_DIR = before)))

const LOG = `2026-12-23 21:41:00 manina 0.2.45 (darwin arm64) serving on http://127.0.0.1:7317
21:41:01.120 listening: [annas-phone 6F1C2D3E-0000-4000-8000-00000000ABCD]
2026-12-23 21:41:09 iphone:annas-phone: bluetooth dropped (bluetooth_not_connected)
3f2a9c1e step 1 TAP "Open the chat with Anna"
2026-12-23 21:41:10 typing: read back see you at six@0.31
<key>name</key>
airplay[3] new request, connection 1, socket 9 type AIRPLAY from 192.168.1.23
airplay[3] DACP-ID: 1A2B3C4D5E6F7A8B
21:41:12.000 reach BluetoothLE#BluetoothLE3c:0a:f3:11:22:33-7c:9a:1d:44:55:66: ${homedir()}/x
`

test("the log's lines about the connection go without a run's lines, what is on the screen, names, addresses or identities", () => {
  const lines = connectionLines(LOG, ["annas-phone"])
  expect(lines.split("\n")).toEqual([
    "2026-12-23 21:41:00 manina 0.2.45 (darwin arm64) serving on http://127.0.0.1:7317",
    "21:41:01.120 listening: [<name> <id 1>]",
    "2026-12-23 21:41:09 iphone:<name>: bluetooth dropped (bluetooth_not_connected)",
    "airplay[3] new request, connection 1, socket 9 type AIRPLAY from <address 2>",
    "21:41:12.000 reach BluetoothLE#BluetoothLE<id 3>-<id 4>: ~/x",
  ])
})

test("feedback about a connection holds the phones' state and those lines, and no run", () => {
  writeFileSync(join(process.env.MANINA_CONFIG_DIR!, "server.log"), LOG)
  const { body, draft } = draftConnection({ words: "never listed", phones: { phones: [{ platform: "iphone", iphone: { paired: false } }] } })
  expect(body).toMatchObject({ comment: "never listed", status: "connection", log: expect.stringContaining("bluetooth dropped") })
  expect(JSON.parse(body.details!)).toMatchObject({ kind: "connection", phones: { phones: [{ iphone: { paired: false } }] } })
  expect([body.run_id, body.image]).toEqual([undefined, undefined])
  expect(draft).toMatchObject({ logLines: 5, screenshot: false })
})

test("a crash macOS reported says who ended the program and why; another program's report is left out", () => {
  const dir = mkdtempSync(join(tmpdir(), "manina-crash-"))
  const report = (name: string, parentProc: string) =>
    JSON.stringify({ name, timestamp: "2026-12-23 21:42:31.00 +0900" }) + "\n" +
    JSON.stringify({ parentProc, responsibleProc: "claude", exception: { signal: "SIGABRT" }, termination: { namespace: "TCC", details: ["no usage description"] }, osVersion: { train: "macOS 26.7.3" } })
  writeFileSync(join(dir, "manina-helper-2026-12-23-214231.ips"), report("manina-helper", "manina"))
  writeFileSync(join(dir, "receiver-2026-12-23-214231.ips"), report("receiver", "another-app"))
  expect(crashes(dir, Date.now(), "darwin")).toEqual([
    { program: "manina-helper", at: "2026-12-23 21:42:31.00 +0900", signal: "SIGABRT", by: "TCC", why: "no usage description", responsible: "claude", os: "macOS 26.7.3" },
  ])
  expect(crashes(dir, Date.now(), "win32")).toEqual([])
})
