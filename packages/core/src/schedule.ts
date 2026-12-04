// When saved intents run. The same rules as the web app's site/src/lib/app-schedule.ts.

import type { Schedule } from "./manina/client.ts"

const clock = (text: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(text)

function at(day: Date, hhmm: string): Date {
  const [h = 0, m = 0] = hhmm.split(":").map(Number)
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m, 0, 0)
}

/** Whether a schedule has what its kind needs: one from the account has not been through the server's schema. */
function complete(s: Schedule): boolean {
  if (s.kind === "interval") return (s.minutes ?? 0) >= 5
  return clock(s.time ?? "") && (s.kind === "daily" || (s.days ?? []).length > 0)
}

/**
 * The first run strictly after `after` (the last run, or when the schedule was first seen), local time; null for
 * a schedule that misses what its kind needs, which never runs.
 */
export function nextRun(s: Schedule, after: Date): Date | null {
  if (!complete(s)) return null
  if (s.kind === "interval") return new Date(after.getTime() + s.minutes! * 60_000)
  for (let offset = 0; offset <= 7; offset++) {
    const day = new Date(after.getFullYear(), after.getMonth(), after.getDate() + offset)
    const candidate = at(day, s.time!)
    if (candidate <= after) continue
    if (s.kind === "weekly" && !s.days!.includes(candidate.getDay())) continue
    return candidate
  }
  return new Date(after.getTime() + 7 * 24 * 3600_000)
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

/** "Daily 08:30", "Mon, Wed 09:00", "Every 30 min". */
export function describeSchedule(s: Schedule | null | undefined): string {
  if (!s) return ""
  if (!complete(s)) return "Incomplete schedule"
  if (s.kind === "interval") return `Every ${s.minutes} min`
  if (s.kind === "daily") return "Daily " + s.time
  return [...s.days!].sort((a, b) => a - b).map((d) => DAYS[d]).join(", ") + " " + s.time
}

/** Read --every / --daily / --weekly into a schedule: "30m", "08:30", "mon,wed@09:00". */
export function parseSchedule(flags: { every?: string; daily?: string; weekly?: string }): Schedule | null {
  if (flags.every) {
    const m = /^(\d+)(m|h)$/.exec(flags.every)
    const minutes = m ? Number(m[1]) * (m[2] === "h" ? 60 : 1) : 0
    if (minutes < 5 || minutes > 7 * 24 * 60) throw new Error("--every takes 5m to 168h, e.g. 30m or 2h")
    return { kind: "interval", minutes }
  }
  if (flags.daily) {
    if (!clock(flags.daily)) throw new Error("--daily takes HH:MM, e.g. 08:30")
    return { kind: "daily", time: flags.daily }
  }
  if (flags.weekly) {
    const [list = "", time = ""] = flags.weekly.split("@")
    if (!clock(time)) throw new Error("--weekly takes DAYS@HH:MM, e.g. mon,wed@09:00")
    const days = list.split(",").map((name) => {
      const day = DAYS.findIndex((d) => d.toLowerCase() === name.trim().toLowerCase().slice(0, 3))
      if (day < 0) throw new Error(`unknown day "${name}" in --weekly`)
      return day
    })
    return { kind: "weekly", time, days }
  }
  return null
}
