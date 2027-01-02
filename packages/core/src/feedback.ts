import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { FeedbackError } from "@manina/contracts"
import { configDir, writePrivate } from "./paths.ts"
import { VERSION } from "./version.ts"

const lastFailure = () => join(configDir(), "feedback-status")
const validStatus = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599

/** Keep only the last failed delivery's endpoint and HTTP status, never request or response text. */
export function deliveryFailure(endpoint: "feedback" | "report", status = 0): FeedbackError {
  try {
    writePrivate(lastFailure(), JSON.stringify({ endpoint, status: validStatus(status) ? status : 0 }))
  } catch {}
  return new FeedbackError(status)
}

/** Rebuild the attachment from allowed fields even when the local file has been edited. */
export function exportFeedbackLog(): string {
  let last = "No delivery failure recorded"
  try {
    const { endpoint, status } = JSON.parse(readFileSync(lastFailure(), "utf8"))
    if (endpoint === "feedback" || endpoint === "report") {
      last = endpoint + " " + (validStatus(status) ? "HTTP " + status : "no confirmed response")
    }
  } catch {}
  const file = "manina-feedback-" + Date.now() + ".log"
  try {
    writeFileSync(file, `Manina ${VERSION} (${process.platform}, ${process.arch})\nLast failed delivery: ${last}\n`, { flag: "wx", mode: 0o600 })
  } catch {
    throw new Error("Could not export the diagnostic log. Run manina feedback --export in a writable folder.")
  }
  return file
}
