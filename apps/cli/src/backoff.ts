/** First waits stay short (0.5, 1, 2, 4 s) so a phone that links in a few seconds is found at once. */
const FIRST_MS = 500

/**
 * How long to wait before check number `n` (0 is the first, which is not delayed) when the one before it found the
 * same thing: 0.5 s, doubling, up to `cap`, then `cap`, with up to a quarter more so that scripts started together
 * do not ask together. `random` is in [0, 1). It is a pause between tries, never a limit on them.
 */
export function backoffMs(n: number, cap: number, random: () => number = Math.random): number {
  if (n <= 0) return 0
  const base = Math.min(cap, FIRST_MS * 2 ** Math.min(n - 1, 20))
  return Math.min(cap, Math.round(base * (1 + 0.25 * random())))
}
