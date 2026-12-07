// A look at the screen that Manina's model was too busy to answer: how long the run waits before it looks again.

import { ApiError } from "./manina/client.ts"

/** Answers that mean the model is busy or down for a moment. */
const BUSY = [502, 503, 504]
/** A connection that could not be made (refused, no such host, no route): nothing reached Manina. */
const UNREACHED = ["ConnectionRefused", "ECONNREFUSED", "FailedToOpenSocket", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"]
/** One step looks again at most this many times... */
export const LOOKS_AGAIN = 3
/** ...and its waits add up to at most this; a Retry-After that would go past it is not waited. */
export const BUSY_WAIT_MS = 20_000

/**
 * How long to wait before looking again after the actor's call failed with `error`, the `repeats`-th time on this
 * step (from 0); undefined when it is not a failure to look again after: anything but 502, 503, 504 or a connection
 * that could not be made. A call that timed out is not one. The answer's Retry-After when it is whole seconds, else
 * about 1, 2 and 4 s with up to a quarter more; `random` is in [0, 1).
 */
export function busyWait(error: unknown, repeats: number, random: () => number): number | undefined {
  if (error instanceof ApiError) {
    if (error.timedOut || !BUSY.includes(error.status)) return undefined
    const after = retryAfter(error.retryAfter)
    if (after !== undefined) return after
  } else if (!(error instanceof TypeError && UNREACHED.includes(String((error as { code?: unknown }).code)))) return undefined
  return Math.round(1000 * 2 ** repeats * (1 + 0.25 * random()))
}

/**
 * How long a Retry-After header asks to wait, in ms: only whole seconds are read. A date, a negative number,
 * several values ("1, 2") or anything else is not, and the wait is as with none.
 */
export function retryAfter(header: string | null): number | undefined {
  const value = header?.trim() ?? ""
  return /^(0|[1-9]\d*)$/.test(value) ? Number(value) * 1000 : undefined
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
