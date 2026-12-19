import type { Account } from "@manina/contracts"

const amount = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined

/** Show at least cents, keeping any smaller fraction down to the last millionth. */
export function usd(value: unknown): string {
  const n = amount(value)
  return n === undefined ? "unavailable" : "$" + (n / 1e6).toFixed(6).replace(/(\.\d\d\d*?)0+$/, "$1")
}

/** A Step or Find needs one source to cover it. Older servers omit the price (see manina.ai/pricing). */
export function credit(account?: Account) {
  const price = amount(account?.pricePerCallMicroUsd) ?? 300
  const paid = amount(account?.balanceMicroUsd)
  const free = amount(account?.freeCredit?.remainingMicroUsd)
  const declined = free === undefined && account?.freeCreditDeclined
  const status = (paid ?? 0) >= price || (free ?? 0) >= price ? "available"
    : paid === undefined || (free === undefined && !declined) ? "unavailable" : "insufficient"
  const text = `balance ${usd(paid)} · free credit ${declined ? "declined" : usd(free)}`
  const summary = status === "insufficient" ? text + " · insufficient for one Step or Find" : text
  return { status, price, text, summary }
}
