// What an error is, for the usage stats: a code from stats.ts, where it was said (or told from our own error
// classes), and the class of the error as one word from a fixed list. Never its message, never a stack.

import { InvalidAnswerError } from "./act.ts"
import { ProviderError } from "./brain/types.ts"
import { InputError } from "./device/iphone/hid.ts"
import { UnsupportedError } from "./device/types.ts"
import { ApiError, SignedOutError } from "./manina/client.ts"
import { codeOf, type ErrorClass, type FailureCode, type FailureInfo, type Stage } from "./stats.ts"

/** The error's class, from a fixed list: ours by `instanceof` (names do not survive the release build's minifying). */
export function errorClass(error: unknown, more: [new (...args: never[]) => unknown, ErrorClass][] = []): ErrorClass {
  const ours: [new (...args: never[]) => unknown, ErrorClass][] = [
    ...more,
    [InputError, "InputError"],
    [ProviderError, "ProviderError"],
    [ApiError, "ApiError"],
    [InvalidAnswerError, "InvalidAnswerError"],
    [SignedOutError, "SignedOutError"],
    [UnsupportedError, "UnsupportedError"],
  ]
  for (const [kind, name] of ours) if (error instanceof kind) return name
  if (typeof DOMException === "function" && error instanceof DOMException) return "DOMException"
  if (error instanceof TypeError) return "TypeError"
  if (error instanceof Error && Object.getPrototypeOf(error) === Error.prototype) return "Error"
  return "other"
}

/** The error that started it: the innermost `cause`. */
function root(error: unknown): unknown {
  for (let at = error, depth = 0; depth < 5; depth++) {
    const cause = (at as { cause?: unknown } | undefined)?.cause
    if (!cause) return at
    at = cause
  }
  return error
}

/**
 * What failed: what was said where the error was thrown or caught (on it or on its causes), else what our own
 * classes tell, else `otherwise`. With the error's class.
 */
export function describeFailure(error: unknown, otherwise: { code: FailureCode; stage: Stage }, more?: Parameters<typeof errorClass>[1]): FailureInfo & { errorClass: ErrorClass } {
  const first = root(error)
  const errorClassOf = errorClass(first, more)
  for (let at = error, depth = 0; at && depth < 5; at = (at as { cause?: unknown }).cause, depth++) {
    const info = codeOf(at)
    if (info) return { ...info, errorClass: errorClassOf }
  }
  const e = first as { timedOut?: unknown; name?: unknown } | undefined
  if (e?.timedOut === true || e?.name === "TimeoutError") return { code: "timeout", stage: otherwise.stage, errorClass: errorClassOf }
  if (first instanceof SignedOutError) return { code: "signed_out", stage: "manina.session", errorClass: errorClassOf }
  if (first instanceof InvalidAnswerError) return { code: "model_output_unreadable", stage: "provider.answer", errorClass: errorClassOf }
  if (first instanceof UnsupportedError) return { code: "unsupported", stage: otherwise.stage, errorClass: errorClassOf }
  return { ...otherwise, errorClass: errorClassOf }
}

/** The codes a request that never reached its server ends with (Node's and Bun's). */
const NET_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "ConnectionRefused", "ConnectionClosed", "FailedToOpenSocket", "UND_ERR_CONNECT_TIMEOUT"])

/**
 * The server this computer could not reach, and how it failed, when `error` (or one of its causes) is such a network
 * error: the host only, never the address's path or query (a key may be in it).
 */
export function unreachable(error: unknown): { host: string; code: string } | undefined {
  for (let at = error, depth = 0; at && depth < 5; at = (at as { cause?: unknown }).cause, depth++) {
    const e = at as { code?: unknown; path?: unknown; url?: unknown; hostname?: unknown }
    if (typeof e.code !== "string" || !NET_CODES.has(e.code)) continue
    const where = [e.path, e.url].find((v): v is string => typeof v === "string" && /^https?:\/\//.test(v))
    let host = typeof e.hostname === "string" ? e.hostname : ""
    try {
      if (where) host = new URL(where).host
    } catch {}
    return { host: host || "the server", code: e.code }
  }
  return undefined
}

/** A network error, said with the host this computer could not reach; it may be tried again once that host is reachable. */
export class UnreachableError extends Error {
  readonly retryable = true
  constructor(readonly host: string, readonly code: string, options?: { cause?: unknown }) {
    super(`this computer could not reach ${host} (${code}): check its network or proxy; it can be tried again once ${host} is reachable`, options)
  }
}
