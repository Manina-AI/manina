import { coded, type FailureCode } from "@manina/core"

/**
 * For the usage stats: whether the interface was what ran (said in place of a command), and what made the
 * command fail (as codes, never its message).
 */
export const ran: { interface: boolean; failed?: unknown } = { interface: false }

/** A command that ends with a non-zero code without throwing says why, as a code (never its words). */
export const failedAs = (code: FailureCode) => void (ran.failed = coded(new Error(code), code, "cli"))
