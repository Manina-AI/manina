// A run's record of its model calls and what the Manina account's answers said of them. It only watches: a call is
// counted when the run makes it, and what its answer says of itself is copied (each value read once), checked, and
// kept or left out; nothing here throws into the run or changes what it does.
//
// What an answer says reaches the run by the call's own context, never by what an actor or a planner is given: the
// run makes each call inside `observing`, and only Manina's own client (manina/client.ts) calls `tell`. Neither is
// exported from the package, so another actor or planner is given exactly what it was given before, and has no way
// to put anything in the record.

import { AsyncLocalStorage } from "node:async_hooks"
import type { RunCalls } from "@manina/contracts"
import type { Device } from "./device/types.ts"

/**
 * What one answer of the Manina account said of itself: an act answer its id and the balance and free credit after
 * it, the planner its price. Values are as they came, from a parsed answer: the run copies each once and keeps only
 * those that pass its check.
 */
export interface Spent {
  actId?: unknown
  balanceMicroUsd?: unknown
  freeCreditMicroUsd?: unknown
  microUsd?: unknown
}

/** Who is told, for the call being made: set by `observing`, for that call alone. */
const observers = new AsyncLocalStorage<(spent: Spent) => unknown>()

/** Make the call `fn` with `observer` told what Manina's client reads in its answers (`tell`). */
export function observing<T>(observer: (spent: Spent) => unknown, fn: () => T): T {
  return observers.run(observer, fn)
}

/**
 * Tell the call's observer what `read` finds in an answer, from Manina's client, once its own handling of the answer
 * is over (in a `finally`). Nothing `read` or the observer does reaches the call: a throw is dropped, and so is the
 * rejection of a promise it returns, which is never awaited.
 */
export function tell(read: () => Spent): void {
  const observer = observers.getStore()
  if (!observer) return
  try {
    const out = observer(read())
    if (out !== null && (typeof out === "object" || typeof out === "function") && typeof (out as PromiseLike<unknown>).then === "function") {
      ;(out as PromiseLike<unknown>).then(undefined, () => {})
    }
  } catch {}
}

/** The id of a Manina act answer, as the service makes it ("act_" + secrets.token_hex(8)). */
const ACT_ID = /^act_[0-9a-f]{16}$/
/** The most the planner can be taken to charge for one answer, in millionths of a dollar ($1000): past it, not data. */
const MAX_PRICE = 1_000_000_000

/** A whole number of millionths of a dollar, 0 to `max`; anything else (a fraction, a string, past `max`) is undefined. */
const micro = (value: unknown, max: number): number | undefined => (Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= max ? (value as number) : undefined)

/** What one answer said of itself, copied: each value read once, then checked. Undefined for what did not pass. */
function copy(spent: Spent): { actId?: string; balance?: number; free?: number; price?: number } {
  // One read of each value, here, and nothing more from the object given.
  const { actId, balanceMicroUsd, freeCreditMicroUsd, microUsd } = spent
  return {
    actId: typeof actId === "string" && ACT_ID.test(actId) ? actId : undefined,
    balance: micro(balanceMicroUsd, Number.MAX_SAFE_INTEGER),
    free: micro(freeCreditMicroUsd, Number.MAX_SAFE_INTEGER),
    price: micro(microUsd, MAX_PRICE),
  }
}

export type CallKind = "act" | "plan" | "replan" | "check" | "type" | "open"

/** A run's calls, as they are made. */
export class Tally {
  private counts = { act: 0, locate: 0, plan: 0, replan: 0, check: 0, type: 0, open: 0 }
  private ids: string[] = []
  private balance?: { first: number; last: number }
  private free?: { first: number; last: number }
  private price?: number

  /**
   * Make a call of `kind` (`fn`, the call itself): it is counted now, and what Manina's client reads in its answer is
   * told to this run: of a call, its first valid act id and its first valid price count; every valid reading of the
   * account does.
   */
  call<T>(kind: CallKind, fn: () => T): T {
    this.counts[kind]++
    let id = false
    let priced = false
    return observing((spent) => {
      try {
        const c = copy(spent)
        if (c.actId !== undefined && !id) {
          id = true
          this.ids.push(c.actId)
        }
        if (c.balance !== undefined) this.balance = { first: this.balance?.first ?? c.balance, last: c.balance }
        if (c.free !== undefined) this.free = { first: this.free?.first ?? c.free, last: c.free }
        // Whole numbers, added as whole numbers: exact while the total stays at or under 2^53 - 1 (nine million answers at $1000).
        if (c.price !== undefined && kind !== "act" && !priced) {
          priced = true
          this.price = (this.price ?? 0) + c.price
        }
      } catch {}
    }, fn)
  }

  /** An iPhone's lookup is being made: a model is asked. */
  lookup(): void {
    this.counts.locate++
  }

  /** The record's `calls`, written once at the end. */
  written(): RunCalls {
    return {
      ...this.counts,
      act_ids: [...this.ids],
      ...(this.balance ? { balance_micro_usd: { ...this.balance } } : {}),
      ...(this.free ? { free_credit_micro_usd: { ...this.free } } : {}),
      // A total past 2^53 - 1 could not be written exactly as a JSON number, and is left out.
      ...(this.price !== undefined && Number.isSafeInteger(this.price) ? { planner_micro_usd: this.price } : {}),
    }
  }
}

/** Told of model calls made for a phone outside the run's own (an iPhone's lookups), while a run holds it. */
export interface Meter {
  /** A lookup is being made: a model is asked. */
  call(): void
}
const meters = new WeakMap<Device, Meter>()

/** The meter of the run that holds this phone now, if one does. */
export function meterOf(device: Device): Meter | undefined {
  return meters.get(device)
}

/** While `meter`'s run holds `device`: until the function returned is called. */
export function metering(device: Device, meter: Meter): () => void {
  meters.set(device, meter)
  return () => {
    if (meters.get(device) === meter) meters.delete(device)
  }
}
