import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { codeOf, configDir, intentStore, nextRun, type Intent } from "@manina/core"
import type { Runs } from "./runs.ts"

const file = () => join(configDir(), "schedule-last.json")

/**
 * What the last run is kept under: the intent and its schedule, so a schedule given a new time, or turned off and on
 * again, counts from when it is next seen, as a new one does, not from a run days ago.
 */
const keyOf = (intent: Intent) => `${intent.id} ${JSON.stringify(intent.schedule)}`

/** When each scheduled intent last ran from this computer (or was first seen); one that is no date was not seen. */
export function lastRuns(): Record<string, string> {
  try {
    const all: unknown = JSON.parse(readFileSync(file(), "utf8"))
    return Object.fromEntries(Object.entries(all && typeof all === "object" ? all : {}).filter(([, at]) => typeof at === "string" && !Number.isNaN(Date.parse(at))))
  } catch {
    return {}
  }
}

/** When each enabled, scheduled intent runs next from this computer; absent: not seen yet, it starts counting when first seen. */
export function nextRuns(intents: Intent[]): Record<string, Date> {
  const last = lastRuns()
  const out: Record<string, Date> = {}
  for (const intent of intents) {
    const at = intent.id ? last[keyOf(intent)] : undefined
    const next = intent.schedule && intent.enabled && at ? nextRun(intent.schedule, new Date(at)) : null
    if (next) out[intent.id!] = next
  }
  return out
}

/** --phone, else the intent's platform, else the default phone ("auto"). */
export function phoneFor(intent: Intent, flag = ""): string {
  return flag || (intent.platform === "any" ? "auto" : intent.platform)
}

/** A desktop notification (macOS: Notification Center; Linux: notify-send when present). */
export function notify(title: string, body: string | undefined): void {
  if (!body || process.env.NODE_ENV === "test") return // bun test: no banner on the desktop of whoever runs the tests
  const heading = "Manina AI · " + title
  const command =
    process.platform === "darwin"
      ? ["osascript", "-e", `display notification ${JSON.stringify(body)} with title ${JSON.stringify(heading)}`]
      : process.platform === "linux"
        ? ["notify-send", heading, body]
        : undefined
  try {
    if (command) Bun.spawn(command, { stdio: ["ignore", "ignore", "ignore"] })
  } catch {}
}

/**
 * Every 30 s, run the intent that is due, one at a time. An intent seen for the first time starts counting
 * from then: nothing is caught up.
 */
export class Scheduler {
  private timer?: ReturnType<typeof setInterval>
  private intents: Intent[] = []
  private fetched = 0
  private working = false
  /** Intents already logged as never running. */
  private incomplete = new Set<string>()
  /** Schedules whose phone was busy or missing at their time: when that was first met, and the next try. */
  private waiting = new Map<string, { since: number; next: number }>()

  constructor(private runs: Runs, private log: (line: string) => void = (line) => console.error(new Date().toLocaleString("sv") + " " + line)) {}

  start(): void {
    this.log("checking schedules every 30 s")
    this.timer = setInterval(() => void this.check(), 30_000)
    void this.check()
  }

  stop(): void {
    clearInterval(this.timer)
  }

  /** Intents were saved or deleted: they are read again at the next check. */
  refresh(): void {
    this.fetched = 0
  }

  /** One look at what is due. */
  async check(now = new Date()): Promise<void> {
    if (this.working) return
    this.working = true
    try {
      if (now.getTime() - this.fetched > 2 * 60_000) {
        try {
          this.intents = await intentStore().list()
          this.fetched = now.getTime()
        } catch (error) {
          this.log("couldn't load intents: " + (error as Error).message)
        }
      }
      const last = lastRuns()
      // One record per intent: a schedule changed and changed back counts from now, not from its old record.
      const mark = (id: string, key?: string) => {
        for (const k of Object.keys(last)) if (k.startsWith(id + " ")) delete last[k]
        if (key) last[key] = now.toISOString()
        writeFileSync(file(), JSON.stringify(last), { mode: 0o600 })
      }
      for (const intent of this.intents) {
        if (!intent.schedule || !intent.id) continue
        const key = keyOf(intent)
        if (!intent.enabled) {
          this.waiting.delete(key)
          if (Object.keys(last).some((k) => k.startsWith(intent.id + " "))) mark(intent.id)
          continue
        }
        if (!last[key]) {
          this.waiting.delete(key)
          mark(intent.id, key)
          continue
        }
        const next = nextRun(intent.schedule, new Date(last[key]!))
        if (!next) {
          if (!this.incomplete.has(intent.id)) this.log(`"${intent.title}" has an incomplete schedule and does not run`)
          this.incomplete.add(intent.id)
          continue
        }
        // A retry lives only in memory and only for the hour: after a restart or a long sleep it is dropped, not caught up.
        const waited = this.waiting.get(key)
        const retrying = waited && now.getTime() - waited.since < 60 * 60_000 ? waited : undefined
        this.waiting.delete(key)
        if (retrying ? retrying.next > now.getTime() : next > now) {
          if (retrying) this.waiting.set(key, retrying)
          continue
        }
        if (!retrying) mark(intent.id, key)
        this.log(`running "${intent.title}"`)
        let status = "error"
        let text = ""
        try {
          const live = await this.runs.start({ goal: intent.goal, steps: intent.steps ?? undefined, phone: phoneFor(intent), intentId: intent.id }, { way: "schedule", agent: "none" })
          notify(intent.title, "Running")
          const result = await live.finished
          status = result.status
          text = result.text ?? ""
        } catch (error) {
          text = (error as Error).message
          // The phone busy or not there at its time: tried again every 3 minutes for an hour, said once.
          const since = retrying?.since ?? now.getTime()
          if (["busy", "no_phone"].includes(codeOf(error)?.code ?? "") && now.getTime() - since < 60 * 60_000) {
            this.waiting.set(key, { since, next: now.getTime() + 3 * 60_000 })
            this.log(`"${intent.title}" waits for the phone: ${text}`)
            if (!retrying) notify(intent.title, "Waiting for the phone: " + text)
            break
          }
        }
        this.log(`"${intent.title}" ended: ${status} ${text}`)
        notify(intent.title, status === "done" ? "Done" : status === "needs" ? "Needs you: " + text : "Stopped: " + text)
        break // one at a time; the next due one waits for the next check
      }
    } finally {
      this.working = false
    }
  }
}
