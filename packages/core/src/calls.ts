// A run's record of its model calls and what their answers said they cost. It only watches: a call is counted when
// the run makes it, and what its answer says of itself is copied (each value read once), checked, and kept or left
// out; nothing here throws into the run or changes what it does.

import type { RunCalls, Tokens } from "@manina/contracts"
import type { Spent } from "./brain/types.ts"
import type { Device } from "./device/types.ts"

/** The Manina account's models: what they cost is in the account's own fields (its planner's price, its balance), not in tokens. */
const ACCOUNT = "manina"

/** The id of a Manina act answer, as the service makes it ("act_" + secrets.token_hex(8)). */
const ACT_ID = /^act_[0-9a-f]{16}$/
/** The most one call can be taken to have used or cost: past these an answer's numbers are not data. */
const MAX_TOKENS = 1e9
const MAX_CALL_USD = 1000
const MAX_CALL_MICRO_USD = MAX_CALL_USD * 1e6
/** Sums are kept in picodollars (10^-12 US dollars): whole numbers, small enough for a millionth of a cent per million tokens. */
const PICO_PER_USD = 1_000_000_000_000n
const PICO_PER_MICRO = 1_000_000n

/** A whole number of tokens, 0 to MAX_TOKENS; else undefined. */
const tokens = (value: unknown): bigint | undefined => (Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= MAX_TOKENS ? BigInt(value as number) : undefined)
/** An amount of `unit`s, 0 to `max`, in picodollars; else undefined. */
const pico = (value: unknown, max: number, unit: number): bigint | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max ? BigInt(Math.round(value * unit)) : undefined
/** A reading of the account (balance, free credit) in millionths of a dollar: a whole number, 0 to 2^53; else undefined. */
const reading = (value: unknown): number | undefined => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : undefined)

/** A whole number as written: a JSON number up to 2^53, past it a decimal string (never null, never rounded). */
const whole = (value: bigint): number | string => (value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value.toString())
/** `value` of `per` units as an exact decimal string. */
function decimal(value: bigint, per: bigint): string {
  const digits = per.toString().length - 1
  const fraction = (value % per).toString().padStart(digits, "0").replace(/0+$/, "")
  return (value / per).toString() + (fraction ? "." + fraction : "")
}

/** What one answer said of itself, copied: each value read once, then checked. Undefined for what did not pass. */
interface Copy {
  actId?: string
  balance?: number
  free?: number
  price?: bigint
  usage?: { input: bigint; output: bigint; cacheRead: bigint; cacheWrite: bigint; usd: bigint; billed: boolean }
}

function copy(spent: Spent): Copy {
  // One read of each value, here, and nothing more from the object given.
  const { actId, balanceMicroUsd, freeCreditMicroUsd, microUsd, tokens: told } = spent
  let usage: Copy["usage"]
  if (told !== null && typeof told === "object") {
    const { input, output, cacheRead, cacheWrite, usd, fromProvider } = told
    const counts = [input, output, cacheRead, cacheWrite].map(tokens)
    const cost = pico(usd, MAX_CALL_USD, 1e12)
    // pi-ai's source of a cost: billed (true), its catalog (false), or not said (its catalog too).
    const source = fromProvider === undefined || fromProvider === true || fromProvider === false
    // A usage that read no prompt tokens at all is pi-ai's placeholder for one the provider did not send.
    if (counts.every((count) => count !== undefined) && cost !== undefined && source && counts[0]! + counts[2]! + counts[3]! > 0n) {
      const [i, o, r, w] = counts as bigint[]
      usage = { input: i!, output: o!, cacheRead: r!, cacheWrite: w!, usd: cost, billed: fromProvider === true }
    }
  }
  return {
    actId: typeof actId === "string" && ACT_ID.test(actId) ? actId : undefined,
    balance: reading(balanceMicroUsd),
    free: reading(freeCreditMicroUsd),
    price: pico(microUsd, MAX_CALL_MICRO_USD, 1e6),
    usage,
  }
}

/** One model's calls in one role, and what they said they used. */
class Model {
  calls = 0
  told = 0
  billed = 0
  input = 0n
  output = 0n
  cacheRead = 0n
  cacheWrite = 0n
  usd = 0n

  written(): Tokens {
    const without = this.calls - this.told
    const from = without > 0 ? "partial" : this.billed === this.told ? "provider" : this.billed === 0 ? "catalog" : "mixed"
    return {
      calls: this.calls,
      without_usage: without,
      input: whole(this.input),
      output: whole(this.output),
      cache_read: whole(this.cacheRead),
      cache_write: whole(this.cacheWrite),
      usd: decimal(this.usd, PICO_PER_USD),
      usd_from: from,
    }
  }
}

export type CallKind = "act" | "locate" | "plan" | "replan" | "check" | "type" | "open"

/** A run's calls, as they are made. */
export class Tally {
  private counts = { act: 0, locate: 0, plan: 0, replan: 0, check: 0, type: 0, open: 0 }
  private ids: string[] = []
  private balance?: { first: number; last: number }
  private free?: { first: number; last: number }
  private price?: bigint
  private models = { planner: new Map<string, Model>(), actor: new Map<string, Model>() }

  /**
   * A call of `kind` is being made to `model` (the id of the planner or actor making it): it is counted now, and
   * belongs to that model whatever the run uses later. What its answer says of itself goes to the function returned:
   * of a call, its first valid act id, price and usage count; every valid balance reading does.
   */
  call(kind: CallKind, model: string): (spent: Spent) => void {
    this.counts[kind]++
    const role = kind === "act" || kind === "locate" ? "actor" : "planner"
    let own: Model | undefined
    if (model !== ACCOUNT) {
      own = this.models[role].get(model) ?? new Model()
      this.models[role].set(model, own)
      own.calls++
    }
    let id = false
    let priced = false
    let used = false
    return (spent) => {
      try {
        const c = copy(spent)
        if (c.actId !== undefined && !id) {
          id = true
          this.ids.push(c.actId)
        }
        if (c.balance !== undefined) this.balance = { first: this.balance?.first ?? c.balance, last: c.balance }
        if (c.free !== undefined) this.free = { first: this.free?.first ?? c.free, last: c.free }
        if (c.price !== undefined && role === "planner" && !priced) {
          priced = true
          this.price = (this.price ?? 0n) + c.price
        }
        if (c.usage && own && !used) {
          used = true
          own.told++
          if (c.usage.billed) own.billed++
          own.input += c.usage.input
          own.output += c.usage.output
          own.cacheRead += c.usage.cacheRead
          own.cacheWrite += c.usage.cacheWrite
          own.usd += c.usage.usd
        }
      } catch {}
    }
  }

  /** The record's `calls`, written once at the end. */
  written(): RunCalls {
    const byModel = (models: Map<string, Model>) => (models.size ? Object.fromEntries([...models].map(([id, model]) => [id, model.written()])) : undefined)
    const planner = byModel(this.models.planner)
    const actor = byModel(this.models.actor)
    return {
      ...this.counts,
      act_ids: [...this.ids],
      ...(this.balance ? { balance_micro_usd: { ...this.balance } } : {}),
      ...(this.free ? { free_credit_micro_usd: { ...this.free } } : {}),
      ...(this.price !== undefined ? { planner_micro_usd: decimal(this.price, PICO_PER_MICRO) } : {}),
      ...(planner ? { planner_tokens: planner } : {}),
      ...(actor ? { actor_tokens: actor } : {}),
    }
  }
}

/** Told of model calls made for a phone outside the run's own (an iPhone's lookups), while a run holds it. */
export interface Meter {
  /** A lookup is being made by the model `model`: counted now; its answer's usage goes to the function returned. */
  call(model: string): (spent: Spent) => void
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
