import { expect, test } from "bun:test"
import { bench } from "../src/replay-bench.ts"

test("the two offline gates run separately and only dev names failed examples", async () => {
  for (const split of ["dev", "blind"] as const) {
    const result = await bench(split)
    expect(result.passed).toBe(result.total)
    expect(result.total).toBeGreaterThan(0)
    expect("failed" in result).toBe(split === "dev")
  }
})
