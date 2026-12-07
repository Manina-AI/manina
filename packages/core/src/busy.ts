// The actor's look that Manina's model was too busy to answer: whether to look again, and how long to wait first.

import { ApiError } from "./manina/client.ts"

/** One step asks the actor again at most this many times... */
export const LOOKS_AGAIN = 3
/** ...within this long of its first busy answer, in real time; a Retry-After that would go past it is not waited. */
export const BUSY_WAIT_MS = 20_000

/**
 * The model was busy: an HTTP 502, 503 or 504 that answered the actor's own request. Only `Client.call` throws an
 * ApiError with an HTTP status, for its own response; a token refresh fails with another error, and a call that timed
 * out has no status. A connection failure is not one.
 */
export function isBusy(error: unknown): error is ApiError {
  return error instanceof ApiError && !error.timedOut && [502, 503, 504].includes(error.status)
}

/**
 * How long to wait before the `repeats`-th look again (from 0): the answer's Retry-After when it is decimal digits
 * (leading zeros allowed: "025" is 25 s), else about 1, 2 and 4 s with up to a quarter more; `random` is in [0, 1).
 */
export function busyWait(error: ApiError, repeats: number, random: () => number): number {
  return retryAfter(error.retryAfter) ?? Math.round(1000 * 2 ** repeats * (1 + 0.25 * random()))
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
