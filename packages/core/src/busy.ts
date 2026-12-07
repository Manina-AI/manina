// The actor's look that Manina's model was too busy to answer: whether to look again, and how long to wait first.

import { ApiError } from "./manina/client.ts"

/** One step asks Manina's own actor again at most this many times... */
export const LOOKS_AGAIN = 3
/**
 * ...and starts no ask later than this after its first busy answer, on a monotonic clock; a Retry-After that would
 * end past it is not waited.
 */
export const BUSY_WAIT_MS = 20_000

/**
 * The model was busy: an HTTP 502, 503 or 504 that was the direct answer to the request `Client.call` made (its
 * `answer`; not one after a redirect). A token refresh fails with another error, and a call that timed out or could
 * not connect has no answer.
 */
export function isBusy(error: unknown): error is ApiError & { answer: { retryAfter: string | null } } {
  return error instanceof ApiError && error.answer !== undefined && [502, 503, 504].includes(error.status)
}

/**
 * How long to wait before the `repeats`-th look again (from 0): the answer's Retry-After when it is decimal digits
 * (leading zeros allowed: "025" is 25 s), else about 1, 2 and 4 s with up to a quarter more; `random` is in [0, 1).
 */
export function busyWait(error: { answer: { retryAfter: string | null } }, repeats: number, random: () => number): number {
  return retryAfter(error.answer.retryAfter) ?? Math.round(1000 * 2 ** repeats * (1 + 0.25 * random()))
}

/** Retry-After in ms when it is decimal digits only; a date, a sign, a fraction, several values or junk: undefined. */
export function retryAfter(header: string | null): number | undefined {
  const value = header?.trim() ?? ""
  return /^\d+$/.test(value) ? Number(value) * 1000 : undefined
}

/** Wait `ms`; stopping the signal ends the wait at once, with its reason. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason)
    const stop = () => {
      clearTimeout(timer)
      reject(signal!.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", stop)
      resolve()
    }, ms)
    signal?.addEventListener("abort", stop, { once: true })
  })
}
