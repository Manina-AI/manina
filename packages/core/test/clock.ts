import { afterEach, beforeEach } from "bun:test"

/**
 * The iPhone's real waits (the screen to settle, Spotlight to come up, the pointer to show) on a clock of the test's
 * own: `Bun.sleep` moves `Date.now` on at once instead of waiting. Returns the function that puts both back.
 */
export function fastClock(): () => void {
  const { sleep } = Bun
  const { now } = Date
  let ahead = 0
  Bun.sleep = (async (ms: number | Date) => {
    ahead += typeof ms === "number" ? ms : Math.max(0, ms.getTime() - Date.now())
    await new Promise((resolve) => setImmediate(resolve))
  }) as typeof Bun.sleep
  Date.now = () => now() + ahead
  return () => {
    Bun.sleep = sleep
    Date.now = now
  }
}

/** `fastClock` around every test of the file that calls this. */
export function fastClockInTests(): void {
  let restore = () => {}
  beforeEach(() => void (restore = fastClock()))
  afterEach(() => restore())
}
