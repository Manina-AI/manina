import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { configDir, intentStore, nextRun, type Intent } from "@manina/core"
import type { Runs } from "./runs.ts"

const file = () => join(configDir(), "schedule-last.json")

/** When each scheduled intent last ran from this computer (or was first seen). */
export function lastRuns(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(file(), "utf8"))
  } catch {
    return {}
  }
}

/** When each enabled, scheduled intent runs next from this computer; absent: not seen yet, it starts counting when first seen. */
export function nextRuns(intents: Intent[]): Record<string, Date> {
  const last = lastRuns()
  const out: Record<string, Date> = {}
  for (const intent of intents) {
    if (intent.schedule && intent.enabled && intent.id && last[intent.id]) out[intent.id] = nextRun(intent.schedule, new Date(last[intent.id]!))
  }
  return out
}

/** --phone, else the intent's platform, else the default phone. */
export function phoneFor(intent: Intent, flag = ""): string {
  return flag || intent.platform === "any" ? flag : intent.platform
}

/** A desktop notification (macOS: Notification Center; Linux: notify-send when present). */
export function notify(title: string, body: string | undefined): void {
  if (!body) return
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

  constructor(private runs: Runs, private log: (line: string) => void = (line) => console.error(new Date().toLocaleString("sv") + " " + line)) {}

  start(): void {
    this.log("checking schedules every 30 s")
    this.timer = setInterval(() => void this.check(), 30_000)
    void this.check()
  }

  stop(): void {
    clearInterval(this.timer)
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
      const mark = (id: string) => {
        last[id] = now.toISOString()
        writeFileSync(file(), JSON.stringify(last), { mode: 0o600 })
      }
      for (const intent of this.intents) {
        if (!intent.schedule || !intent.enabled || !intent.id) continue
        if (!last[intent.id]) {
          mark(intent.id)
          continue
        }
        if (nextRun(intent.schedule, new Date(last[intent.id]!)) > now) continue
        mark(intent.id)
        this.log(`running "${intent.title}"`)
        notify(intent.title, "Running")
        let status = "error"
        let text = ""
        try {
          const live = await this.runs.start({ goal: intent.goal, steps: intent.steps ?? undefined, phone: phoneFor(intent), intentId: intent.id }, { way: "schedule", agent: "none" })
          const result = await live.finished
          status = result.status
          text = result.text ?? ""
        } catch (error) {
          text = (error as Error).message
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
