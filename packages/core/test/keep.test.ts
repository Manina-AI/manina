import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { keepReceiver, keptReceiver, stamp } from "../src/device/iphone/keep.ts"

const before = process.env.MANINA_CONFIG_DIR
process.env.MANINA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "manina-keep-"))
afterAll(() => (before === undefined ? delete process.env.MANINA_CONFIG_DIR : (process.env.MANINA_CONFIG_DIR = before)))

test("a receiver kept through a restart is taken over only when it is the same build, wherever it is: an update that changed it, and the phone chooses again", async () => {
  const program = join(process.env.MANINA_CONFIG_DIR!, "receiver")
  writeFileSync(program, "build 1")
  // This test process stands for the receiver that waits: it is running.
  keepReceiver("02:00:00:00:AE:02", process.pid, program, stamp(program)!)
  expect(keptReceiver("02:00:00:00:AE:02", program).kept?.pid).toBe(process.pid)
  // Read once: a second server finds nothing to take over.
  expect(keptReceiver("02:00:00:00:AE:02", program)).toEqual({})

  keepReceiver("02:00:00:00:AE:02", process.pid, program, stamp(program)!)
  writeFileSync(program, "build 2, a little longer")
  expect(keptReceiver("02:00:00:00:AE:02", program)).toEqual({ replaced: true })

  // An update that did not change the receiver: the new version's copy is the same build.
  const updated = join(process.env.MANINA_CONFIG_DIR!, "receiver-0.2.19")
  writeFileSync(updated, "build 2, a little longer")
  keepReceiver("02:00:00:00:AE:02", process.pid, program, stamp(program)!)
  expect(keptReceiver("02:00:00:00:AE:02", updated).kept?.pid).toBe(process.pid)
})
