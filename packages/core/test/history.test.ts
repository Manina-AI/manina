import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { listRuns, RUNS_KEEP, RUNS_MAX, saveRun, type RunResult } from "../src/index.ts"

const dir = mkdtempSync(join(tmpdir(), "manina-history-"))
const before = process.env.MANINA_CONFIG_DIR
process.env.MANINA_CONFIG_DIR = dir
afterAll(() => {
  if (before === undefined) delete process.env.MANINA_CONFIG_DIR
  else process.env.MANINA_CONFIG_DIR = before
  rmSync(dir, { recursive: true, force: true })
})

test("a schedule's runs over months leave the record at its last 1,000 runs or so, not growing", () => {
  const run = (n: number) => ({ id: `run-${n}`, at: "2026-12-22T10:00:00.000Z", goal: "check the weather ".repeat(100), phone: "Pixel", planner: "auto", plan: "", status: "done", seconds: 30, steps: [] }) as unknown as RunResult
  for (let n = 1; n <= 2500; n++) saveRun(run(n))
  const runs = listRuns()
  expect(statSync(join(dir, "runs.jsonl")).size).toBeLessThanOrEqual(RUNS_MAX)
  expect(runs[0]!.id).toBe("run-2500")
  expect(runs.length).toBeGreaterThanOrEqual(RUNS_KEEP)
  expect(runs.length).toBeLessThan(2500)
  expect(listRuns(8).map((r) => r.id)).toEqual(runs.slice(0, 8).map((r) => r.id))
})
