import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, utimesSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { POLL_CAP_MS, pollDelay, scriptedCheck } from "../src/poll.ts"

test("only plain scripted checks can share a retry count", () => {
  expect(scriptedCheck(["android"], false)).toBe("android")
  expect(scriptedCheck(["android", "status"], false)).toBe("android")
  expect(scriptedCheck(["doctor"], false)).toBe("doctor")
  expect(scriptedCheck(["doctor"], true)).toBeUndefined()
  for (const args of [["android", "connect"], ["android", "--phone", "android:demo"], ["doctor", "--ask"], ["telemetry", "on"]])
    expect(scriptedCheck(args, false)).toBeUndefined()
  expect(scriptedCheck(["tap"], false)).toBe("other")
  expect(scriptedCheck(["tap"], true)).toBeUndefined()
})

test("only repeated missing links slow a scripted check, and recovery clears the delay", () => {
  const previous = process.env.MANINA_CONFIG_DIR
  const dir = mkdtempSync(join(tmpdir(), "poll-"))
  process.env.MANINA_CONFIG_DIR = dir
  try {
    const doctor = { command: "doctor", form: "doctor", failure_code: "bluetooth_not_connected" } as const
    const android = { command: "android", failure_code: "no_phone" } as const
    const delay = (...a: Parameters<typeof pollDelay>) => pollDelay(a[0], a[1], () => 0).delay
    expect(delay(doctor)).toBe(0)
    expect(delay(android)).toBe(0)
    expect(delay(doctor)).toBe(500)
    expect(delay(android, "connect")).toBe(0)
    expect(delay(android, "status")).toBe(500)
    expect(delay({ command: "android", ok: true })).toBe(0)
    expect(delay(android)).toBe(0)
    const several = { ...android, failure_code: "several_phones" } as const
    expect(delay(several)).toBe(0)
    expect(delay(several)).toBe(500)
    expect(delay(several, "pair")).toBe(0)
    expect(delay({ ...doctor, form: "doctor_ask" })).toBe(0)
    expect(delay({ command: "tap", failure_code: "several_phones" })).toBe(0)
    expect(delay({ command: "tap", failure_code: "several_phones" })).toBe(500)
  } finally {
    if (previous === undefined) delete process.env.MANINA_CONFIG_DIR
    else process.env.MANINA_CONFIG_DIR = previous
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a script that keeps asking waits longer each time up to the cap, is told twice, and a pause or recovery starts it over", () => {
  const previous = process.env.MANINA_CONFIG_DIR
  const dir = mkdtempSync(join(tmpdir(), "poll-"))
  process.env.MANINA_CONFIG_DIR = dir
  try {
    let at = Date.now()
    const miss = { command: "screen", failure_code: "bluetooth_not_connected" } as const
    const run = (result: Parameters<typeof pollDelay>[0]) => {
      // The file's time is the real one: the fake clock moves from there, as the script does (its wait, then the run).
      const r = pollDelay(result, undefined, () => 0, () => at)
      at += r.delay + 300
      utimesSync(join(dir, `last-${result.command}-miss`), at / 1000, at / 1000)
      return r
    }
    const seen = Array.from({ length: 12 }, () => run(miss))
    expect(seen.map((r) => r.delay)).toEqual([0, 500, 1000, 2000, 4000, 8000, 16_000, POLL_CAP_MS, POLL_CAP_MS, POLL_CAP_MS, POLL_CAP_MS, POLL_CAP_MS])
    expect(seen.filter((r) => r.say).length).toBe(1)
    expect(seen[1]!.say).toContain("bluetooth not connected")
    // The kind changes: a new start. After a long pause: a new start.
    expect(run({ ...miss, failure_code: "no_phone" }).delay).toBe(0)
    at += 10 * 60_000
    expect(run({ ...miss, failure_code: "no_phone" }).delay).toBe(0)
    expect(run({ ...miss, failure_code: "no_phone" }).delay).toBe(500)
    // Recovery is not delayed, says so once, and the next miss starts at the beginning.
    expect(run({ command: "screen", ok: true })).toEqual({ delay: 0, say: "the phone check works again" })
    expect(run({ command: "screen", ok: true })).toEqual({ delay: 0 })
    expect(run(miss).delay).toBe(0)
  } finally {
    if (previous === undefined) delete process.env.MANINA_CONFIG_DIR
    else process.env.MANINA_CONFIG_DIR = previous
    rmSync(dir, { recursive: true, force: true })
  }
})
