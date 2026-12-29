import { UPLOAD_MAX_BASE64 } from "../shot.ts"

/**
 * What the account's planner (`POST /api/playground/plan`) accepts, field by field. The request is checked strictly:
 * a field beyond its limit, or one it does not know, is refused whole (400). Every field the client sends goes
 * through `fitPlan` so that a long goal, plan, step, history or app name, or a run id that is not a UUID, can
 * never turn into a refused planner call. test/plan-contract.test.ts holds the client to these.
 */
export const PLAN_LIMITS = { image: UPLOAD_MAX_BASE64, goal: 1000, plan: 4000, history: 8000, step: 1000, ways: 2000, app: 120 }

/** A run id the planner accepts: an RFC UUID, version 1 to 8. */
export const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/** At most `max` UTF-16 units, without leaving half a surrogate pair at the end. */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const end = text.charCodeAt(max - 1)
  return text.slice(0, end >= 0xd800 && end <= 0xdbff ? max - 1 : max)
}

/** A multi-line text cut to whole leading lines within `max` (one line longer than that is cut). */
export function clipLines(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.lastIndexOf("\n", max)
  return cut > 0 ? text.slice(0, cut) : clip(text, max)
}

/** The app in front, as the planner takes it: trimmed, 1 to 120 characters; null when there is none or it is too long. */
export function appName(app: string | undefined): string | null {
  const name = app?.trim() ?? ""
  return name && name.length <= PLAN_LIMITS.app ? name : null
}

/** A run id as sent to the planner: itself if it is a UUID, else nothing (the other calls leave a bad one out too). */
export function runIdOf(runId: string): string | undefined {
  return RUN_ID.test(runId) ? runId : undefined
}

/** Cut a long goal to its limit, trimmed. */
export function goalOf(goal: string): string {
  return clip(goal.trim(), PLAN_LIMITS.goal).trim()
}

/** A frame as base64 JPEG that fits `limit` characters: itself when it does, else scaled down in steps until it does. */
export async function fitImage(base64: string, limit = PLAN_LIMITS.image): Promise<string> {
  if (base64.length <= limit) return base64
  const bytes = Buffer.from(base64, "base64")
  const { width, height } = await new Bun.Image(bytes).metadata()
  let scale = Math.sqrt(limit / base64.length) * 0.9
  for (let quality = 70; ; quality = 60) {
    const w = Math.max(1, Math.round(width * scale))
    const h = Math.max(1, Math.round(height * scale))
    const out = await new Bun.Image(bytes).resize(w, h, { fit: "fill" }).jpeg({ quality }).toBase64()
    if (out.length <= limit || (w <= 64 && h <= 64)) return out
    scale *= 0.8
  }
}
