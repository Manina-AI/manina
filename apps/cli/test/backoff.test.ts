import { expect, test } from "bun:test"
import { backoffMs } from "../src/backoff.ts"

test("waits start short, double, stop growing at the cap and never go over it", () => {
  const no = () => 0
  expect([0, 1, 2, 3, 4, 5, 6, 7, 100].map((n) => backoffMs(n, 30_000, no))).toEqual([0, 500, 1000, 2000, 4000, 8000, 16_000, 30_000, 30_000])
  expect(backoffMs(3, 30_000, () => 0.999)).toBeLessThanOrEqual(2500)
  expect(backoffMs(100, 15_000, () => 0.999)).toBe(15_000)
})
