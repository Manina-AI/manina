// A run's record of its model calls, and what the Manina account's act answers said of themselves. It only watches:
// a call is counted by the run when it makes it, and nothing here throws into the run or changes what it does.
//
// What an act answer says (its id, the balance and free credit after it) is tied to the answer itself: Manina's own
// client keeps it here (`keep`), by the very object it returns, or the very error it throws; the run looks up the
// object its actor gave it back (`Tally.answered`). Nothing depends on when or where the work was done: an answer
// handed to another run is found there, and one the run never gets is never in its record.

import type { RunCalls } from "@manina/contracts"
import type { Device } from "./device/types.ts"

/** What one act answer said of itself, as it came, from the parsed answer. */
export interface Said {
  id?: unknown
  balanceMicroUsd?: unknown
  freeCreditMicroUsd?: unknown
}

/** The id of a Manina act or act-predict answer, as the service makes it ("act_" or "actp_" + secrets.token_hex(8)). */
const ACT_ID = /^actp?_[0-9a-f]{16}$/

/** A reading of the account in whole millionths of a dollar, 0 to 2^53 - 1; anything else is undefined. */
const reading = (value: unknown): number | undefined => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : undefined)

/** What is kept of an answer: each value read once, then checked. */
interface Receipt {
  id?: string
  balance?: number
  free?: number
}
const receipts = new WeakMap<object, Receipt>()

/**
 * Keep what `read` finds in an act answer, for `answer`: the object Manina's client returns for it, or the error it
 * throws. Nothing `read` does reaches the client.
 */
export function keep(answer: unknown, read: () => Said): void {
  if (answer === null || (typeof answer !== "object" && typeof answer !== "function")) return
  try {
    // One read of each value, here, and nothing more from the object given.
    const { id, balanceMicroUsd, freeCreditMicroUsd } = read()
    receipts.set(answer, {
      id: typeof id === "string" && ACT_ID.test(id) ? id : undefined,
      balance: reading(balanceMicroUsd),
      free: reading(freeCreditMicroUsd),
    })
  } catch {}
}

export type CallKind = "act" | "plan" | "replan" | "check" | "type" | "open"

/** A run's calls, as it makes them. */
export class Tally {
  private counts = { act: 0, locate: 0, plan: 0, replan: 0, check: 0, type: 0, open: 0 }
  private ids: string[] = []
  private balance?: { first: number; last: number }
  private free?: { first: number; last: number }

  /** A call of `kind` is being made. */
  count(kind: CallKind): void {
    this.counts[kind]++
  }

  /** An iPhone's lookup is asking a model. */
  lookup(): void {
    this.counts.locate++
  }

  /** The calls made to the model that looks at the screen: its acts and its lookups, each try counted. */
  actorCalls(): number {
    return this.counts.act + this.counts.locate
  }

  /** What the actor gave the run back, an answer or an error: what Manina's client kept for that very object, if anything. */
  answered(answer: unknown): void {
    if (answer === null || (typeof answer !== "object" && typeof answer !== "function")) return
    const kept = receipts.get(answer)
    if (!kept) return
    if (kept.id !== undefined) this.ids.push(kept.id)
    if (kept.balance !== undefined) this.balance = { first: this.balance?.first ?? kept.balance, last: kept.balance }
    if (kept.free !== undefined) this.free = { first: this.free?.first ?? kept.free, last: kept.free }
  }

  /** The record's `calls`, written once at the end. */
  written(): RunCalls {
    return {
      ...this.counts,
      act_ids: [...this.ids],
      ...(this.balance ? { balance_micro_usd: { ...this.balance } } : {}),
      ...(this.free ? { free_credit_micro_usd: { ...this.free } } : {}),
    }
  }
}

/** Told of model calls made for a phone outside the run's own (an iPhone's lookups), while a run holds it. */
export interface Meter {
  /** A lookup is asking a model. */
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
