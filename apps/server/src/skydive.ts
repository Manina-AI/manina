// The Skydive sessions going on: each holds its phone from its start to its end, keeps what it told so that a
// client can read it from any point, and is kept a while after it ended so that its end can still be read.

import type { SkydiveEnd, SkydiveEvent, SkydiveList, SkydiveProgress } from "@manina/contracts"
import { codexSignIn, logLine, type DirectDevice, type SkydiveMedia } from "@manina/core"

/** How long a session that ended can still be read, in ms. */
const KEPT_MS = 30 * 60_000

/** No session has this id (404). */
export class NoSkydiveError extends Error {}

export interface LiveSkydive {
  id: string
  phone: string
  text: string
  voice: boolean
  started: number
  events: SkydiveEvent[]
  end?: SkydiveEnd
  /** A voice session's way to connect a microphone and a speaker (`SkydiveMedia.hear`). */
  hear?: (offer: string) => Promise<string>
  /** The frame last sent to Skydive, while the session goes on. */
  frame: () => Uint8Array | undefined
  /** Texts sent after the task that the session has not taken yet. */
  messages: string[]
  /** The code of the question the person last said yes to, in a session that asks before each action. */
  confirmed?: string
  stop: AbortController
  /** Called when an event came. */
  waiting: (() => void)[]
  /** Settled when the session is over and its phone let go. */
  over: Promise<void>
}

export interface SkydiveDeps {
  /** The session's connection to Skydive (tests give their own); `log`: where it says how it goes. */
  media?: (device: DirectDevice, voice: boolean, log: (line: string) => void) => Promise<SkydiveMedia>
}

export class Skydives {
  private live = new Map<string, LiveSkydive>()

  constructor(private deps: SkydiveDeps = {}) {}

  /**
   * Starts a session on a phone that is held for it: `held` is let go when it ends. Refused before anything is
   * opened when no ChatGPT account is signed in.
   */
  async start(given: { phone: string; device: DirectDevice; text: string; voice?: boolean; most?: number; confirm?: boolean; held: Disposable }): Promise<LiveSkydive> {
    const { device } = given
    const voice = given.voice === true
    // Loaded now, not with the server: WebRTC is some megabytes that every other command would start with.
    const { skydive, SkydiveSession } = await import("@manina/core/skydive")
    const id = crypto.randomUUID()
    const media = await (this.deps.media ?? (async (device, voice, log) => new SkydiveSession({ source: () => device.frame(), signIn: await codexSignIn(), voice, log })))(device, voice, (line) => logLine(`skydive ${id.slice(0, 8)}: ${line}`))
    for (const [id, old] of this.live) if (old.end && Date.now() - old.started > KEPT_MS) this.live.delete(id)
    const live: LiveSkydive = { id, phone: given.phone, text: given.text, voice, started: Date.now(), events: [], messages: [], stop: new AbortController(), waiting: [], over: Promise.resolve(), hear: media.hear && ((offer) => media.hear!(offer)), frame: () => media.frames.at(-1)?.picture }
    const notify = (event: SkydiveEvent) => {
      live.events.push(event)
      if (event.type === "end") live.end = event
      if (event.type !== "move" && event.type !== "drawing" && event.type !== "path") logLine(`skydive ${live.id.slice(0, 8)}: ${event.type === "acting" ? `${event.step} ${event.label}${event.seen === undefined ? "" : `, on a frame ${Math.abs(event.seen)} s ${event.seen < 0 ? "before" : "after"} the last action was over`}` : event.type === "done" ? `${event.step} done in ${event.ms} ms${event.effect ? "" : ", no change seen"}` : event.type === "end" ? `ended ${event.reason} after ${event.actions}${event.error ? `: ${event.error}` : ""}` : event.type === "notice" ? event.text : event.type}`)
      for (const done of live.waiting.splice(0)) done()
    }
    logLine(`skydive ${live.id.slice(0, 8)}: on ${given.phone}${voice ? ", by voice" : ""}: ${JSON.stringify(given.text)}`)
    live.over = skydive({ device, media, text: given.text, notify, signal: live.stop.signal, messages: () => live.messages.shift(), most: given.most, live: voice, confirm: given.confirm, confirmed: () => live.confirmed })
      .catch((error) => notify({ type: "end", reason: "failed", actions: 0, error: error instanceof Error ? error.message : String(error) }))
      .then(() => media.close().catch(() => {}))
      .finally(() => given.held[Symbol.dispose]())
    this.live.set(live.id, live)
    return live
  }

  /** The session an id names, which may be the first letters of it. */
  get(id: string): LiveSkydive {
    const found = this.live.get(id) ?? (id.length >= 4 ? [...this.live.values()].filter((live) => live.id.startsWith(id)) : [])
    const one = Array.isArray(found) ? (found.length === 1 ? found[0] : undefined) : found
    if (!one) throw new NoSkydiveError("no such Skydive session")
    return one
  }

  going(): SkydiveList {
    return { sessions: [...this.live.values()].filter((live) => !live.end).map(({ id, phone, text, started, voice }) => ({ id, phone, text, started, ...(voice ? { voice } : {}) })) }
  }

  /** The events from the `after`th on: when there are none yet and it has not ended, waited for, `wait` ms at most. */
  async progress(live: LiveSkydive, after: number, wait: number, signal?: AbortSignal): Promise<SkydiveProgress> {
    const from = Number.isInteger(after) && after > 0 ? after : 0
    if (live.events.length <= from && !live.end && wait > 0) {
      await new Promise<void>((done) => {
        const timer = setTimeout(done, wait)
        const wake = () => (clearTimeout(timer), done())
        live.waiting.push(wake)
        signal?.addEventListener("abort", wake, { once: true })
      })
    }
    return { id: live.id, phone: live.phone, text: live.text, ...(live.voice ? { voice: true } : {}), started: live.started, events: live.events.slice(from), next: live.events.length, ...(live.end ? { end: live.end } : {}) }
  }

  /** A text for the session to take next; false when it has ended. */
  message(live: LiveSkydive, text: string): boolean {
    if (live.end) return false
    live.messages.push(text)
    return true
  }

  /** The action a `confirm` event asked about, by its code, made; false when the session has ended. */
  confirm(live: LiveSkydive, code: string): boolean {
    if (live.end) return false
    live.confirmed = code
    return true
  }

  /** Stops a session; false when it had ended already. Its end is told once the phone is let go. */
  stop(live: LiveSkydive): boolean {
    if (live.end) return false
    live.stop.abort()
    return true
  }

  /** Every session stopped, and waited for: the server is ending. */
  async close(): Promise<void> {
    for (const live of this.live.values()) live.stop.abort()
    await Promise.all([...this.live.values()].map((live) => live.over))
  }
}
