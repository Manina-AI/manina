import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pollDelay } from "../src/poll.ts"

test("only repeated missing links slow a scripted check, and recovery clears the delay", () => {
  const previous = process.env.MANINA_CONFIG_DIR
  const dir = mkdtempSync(join(tmpdir(), "poll-"))
  process.env.MANINA_CONFIG_DIR = dir
  try {
    const doctor = { command: "doctor", form: "doctor", failure_code: "bluetooth_not_connected" } as const
    const android = { command: "android", failure_code: "no_phone" } as const
    expect(pollDelay(doctor)).toBe(0)
    expect(pollDelay(android)).toBe(0)
    expect(pollDelay(doctor)).toBe(2000)
    expect(pollDelay(android, "connect")).toBe(0)
    expect(pollDelay(android, "status")).toBe(2000)
    expect(pollDelay({ command: "android", ok: true })).toBe(0)
    expect(pollDelay(android)).toBe(0)
    expect(pollDelay({ ...doctor, form: "doctor_ask" })).toBe(0)
  } finally {
    if (previous === undefined) delete process.env.MANINA_CONFIG_DIR
    else process.env.MANINA_CONFIG_DIR = previous
    rmSync(dir, { recursive: true, force: true })
  }
})
