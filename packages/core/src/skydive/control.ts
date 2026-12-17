// A Skydive session driving a phone: the task goes up, and each command that comes down is carried out when the
// screen it was made on is still the screen now. A command made on an older screen is dropped and Skydive is told
// to look again, so nothing is done twice and nothing lands on a page that has moved on.

import type { SkydiveEnd, SkydiveEvent } from "@manina/contracts"
import { InputError } from "../device/iphone/hid.ts"
import { NoEffectError, UnsupportedError, type DirectDevice } from "../device/types.ts"
import { codeOf } from "../stats.ts"
import { Decoder, Halt, label, phoneGesture, swipe, valid, type Action, type Command } from "./actions.ts"
import { NTP_EPOCH } from "./codec.ts"
import { act, deviceContext } from "./hands.ts"
import { difference, matches, observe } from "./see.ts"
import type { Media } from "./session.ts"

/** The command was made on a screen that is not the screen now: it is dropped, and the session goes on. */
class Stale extends Error {}

const NAVIGATION = new Set(["home", "apps", "back", "spotlight"])
const SECONDS = () => Date.now() / 1000
const LOOK_AGAIN =
  "The phone's screen changed. An outdated input was skipped. Look at the current screen and continue only the unfinished part of the same request. Do not repeat completed steps. If the goal is already visible, stop."

export interface ControlOptions {
  device: DirectDevice
  media: Media
  /** The task, in the person's words. */
  text: string
  notify: (event: SkydiveEvent) => void
  /** Aborted when the person stops the session. */
  signal: AbortSignal
  /** Texts sent after the task, as they come: each is taken once. */
  messages?: () => string | undefined
  /** How many actions at most: the session ends as `idle` after that many. */
  most?: number
  /**
   * A voice session: it goes on from one thing said to the next, and ends when it is stopped or Skydive hangs up.
   * What it cannot do it leaves out and says so, where a task's session stops.
   */
  live?: boolean
}

/** Runs one task to its end, which it tells and gives back. The session is the caller's to close. */
export async function control(options: ControlOptions): Promise<SkydiveEnd> {
  const { device, media, notify, signal } = options
  let actions = 0
  let dec = new Decoder()
  /** Wall-clock seconds: when the last action's input was over, and the time before which every frame is outdated. */
  let cooldown = 0
  let boundary = 0
  let discardedUntil = 0
  /** When a text was last sent after the task: what was decided before it is left out without a word to Skydive. */
  let followupAt = 0
  /** When Skydive was last heard to make progress (monotonic ms), and when a dropped command asked for another look. */
  let since = performance.now()
  let refreshAt: number | undefined
  let refreshes = 0

  const safe = () => {
    if (signal.aborted) throw new Stopped()
    if (media.over) throw new Halt(media.error ?? "Session closed.")
  }
  const source = async () => {
    safe()
    return device.frame(signal)
  }
  const end = (reason: SkydiveEnd["reason"], more: Partial<SkydiveEnd> = {}): SkydiveEnd => {
    const event: SkydiveEnd = { type: "end", reason, actions, ...more }
    notify(event)
    return event
  }

  /** Carries out one action decided on `frame`; a Stale when the screen moved on first. */
  const perform = async (action: Action, frame: Uint8Array): Promise<boolean> => {
    safe()
    const { width: w, height: h } = await new Bun.Image(frame).metadata()
    const before = await source()
    if (!(await matches(frame, before, action))) throw new Stale()
    safe()
    const step = actions + 1
    notify({ type: "acting", step, label: label(action) })
    const started = Date.now()
    let came = true
    try {
      await act(device, action, [w, h], signal)
    } catch (error) {
      if (signal.aborted) throw new Stopped()
      // Nothing came of it, or this phone has no way to do it: said, and Skydive sees the screen as it is.
      if (error instanceof NoEffectError) came = false
      else if (error instanceof UnsupportedError) {
        notify({ type: "notice", text: `${label(action)}: not available on this phone.` })
        came = false
      } else if (error instanceof InputError && /pointer|unseen/i.test(codeOf(error)?.code ?? "")) throw new Stale()
      else throw error
    }
    actions = step
    cooldown = SECONDS()
    safe()
    let after: Uint8Array
    let effect: boolean
    if (!NAVIGATION.has(action.op)) {
      after = await source()
      effect = came && (await difference(before, after)) > 0.003
    } else ({ after, effect } = await observe(source, before))
    if (action.op === "spotlight" && !effect) {
      // Cmd+Space opened nothing (no keyboard shortcut reaches this screen): Search is pulled down on the Home Screen.
      after = await source()
      if ((await difference(before, after)) < 0.012) {
        await act(device, { op: "home" }, [w, h], signal).catch((error) => {
          if (!(error instanceof NoEffectError)) throw error
        })
        await Bun.sleep(450)
        const base = await source()
        await act(device, swipe(0, h * 0.42, [w, h]), [w, h], signal)
        cooldown = SECONDS()
        ;({ after, effect } = await observe(source, base))
      } else effect = true
    }
    safe()
    // After a new page, what was decided before the input was over was decided on the old one.
    if (NAVIGATION.has(action.op) || (after !== before && (await difference(before, after)) > 0.16)) boundary = Math.max(boundary, cooldown)
    refreshAt = undefined
    refreshes = 0
    since = performance.now()
    notify({ type: "done", step, op: action.op, effect, ms: Date.now() - started })
    return effect
  }

  /** A command on an outdated frame: it and what it was part of are dropped, and another look is asked for, twice at most. */
  const refreshTarget = (ts: number) => {
    if (ts < followupAt || ts <= discardedUntil) return
    if (dec.last && dec.last[1] / 1000 - NTP_EPOCH > ts) return
    discardedUntil = ts
    dec = new Decoder()
    if (refreshAt === undefined && refreshes < 2) {
      refreshAt = performance.now()
      since = refreshAt
      notify({ type: "refresh" })
    }
  }

  /** Once a frame newer than everything dropped has gone up, Skydive is told to look at it: commands that come by themselves need no telling. */
  const checkProgress = () => {
    if (refreshAt === undefined || performance.now() - refreshAt < 600) return
    const last = media.frames.at(-1)
    if (!last || last.at <= Math.max(boundary, discardedUntil)) return
    safe()
    media.text(LOOK_AGAIN)
    refreshAt = undefined
    refreshes++
    since = performance.now()
  }

  try {
    // A phone with no picture to send says so itself, before anything is opened.
    await source()
    await media.open()
    safe()
    notify({ type: "ready" })
    media.text(deviceContext(device) + (options.text.trim() || "Wait for my spoken instructions before taking any action."))
    since = performance.now()
    const live = options.live === true
    /** A voice session after something it leaves out, or once a task is done: what was under way is forgotten. */
    const fresh = () => {
      dec = new Decoder()
      refreshAt = undefined
      refreshes = 0
    }
    for (;;) {
      safe()
      if (options.most !== undefined && actions >= options.most) return end("idle")
      // Skydive says when it is done, but not always: it is also done when it has stopped acting.
      if (!live && performance.now() - since > (refreshes ? 8000 : actions ? 5000 : 18_000)) return end(actions ? "idle" : "nothing")
      const more = options.messages?.()
      if (more) {
        // A new text starts over: what was under way belonged to the old one.
        boundary = followupAt = SECONDS()
        dec = new Decoder()
        refreshAt = undefined
        refreshes = 0
        media.text(more.trim())
        since = performance.now()
      }
      const event = await media.next(100)
      if (!event) {
        checkProgress()
        continue
      }
      if (event.type === "accepted") {
        notify({ type: "accepted" })
        continue
      }
      if (event.type === "lost") {
        // Whatever was under way is gone with what was dropped: every frame up to now is outdated.
        refreshTarget(SECONDS())
        continue
      }
      const c: Command = event.command
      const kind = c.type
      if (live && kind === "computer.finish") {
        fresh()
        boundary = SECONDS()
        notify({ type: "listening" })
        continue
      }
      if (kind === "computer.stop" || kind === "computer.hangup" || kind === "computer.finish") return end("finished")
      let ntp = event.ntp
      // These name no frame of their own: they go with the newest one.
      if (ntp === undefined && media.frames.length && ["computer.wait", "computer.sleep", "computer.release", "computer.inspect", "computer.clear"].includes(String(kind))) {
        ntp = Math.round((media.frames.at(-1)!.at + NTP_EPOCH) * 1000)
      }
      if (ntp === undefined && live) {
        fresh()
        notify({ type: "notice", text: "A command named no frame and was left out. Still listening." })
        continue
      }
      valid(ntp !== undefined, "Skydive named no frame for a command.")
      const ts = ntp / 1000 - NTP_EPOCH
      if (kind === "computer.confirm" || kind === "computer.cancel_confirmation") throw new Halt("Skydive asks for a confirmation: look at the phone.")
      if (ts < boundary || ts <= discardedUntil || ts < cooldown - 2.2) {
        refreshTarget(ts)
        continue
      }
      valid(media.frames.length && media.size && media.original, "No frame was sent yet.")
      const [size, original] = [media.size, media.original]
      const sent = media.frames.reduce((best, frame) => (Math.abs(frame.at - ts) < Math.abs(best.at - ts) ? frame : best))
      const age = SECONDS() - ts
      if (Math.abs(sent.at - ts) >= 0.4 || age < -0.5 || age >= 3.8) {
        refreshTarget(ts)
        continue
      }
      // A click or a move by so much, after the move before it was dropped, has no place of its own.
      const orphan = ["computer.drag", "computer.click", "computer.double_click"].includes(String(kind)) && !dec.last && !("x" in c)
      const relative = kind === "computer.move" && !dec.cursor && [c.x, c.y].some((axis) => axis && typeof axis === "object" && "relative" in axis)
      if ((orphan || relative) && (boundary || discardedUntil)) {
        refreshTarget(ts)
        continue
      }
      let action: Action | undefined
      try {
        action = dec.decode(c, ntp, size, original)
      } catch (error) {
        if (!live || !(error instanceof Halt)) throw error
        fresh()
        notify({ type: "notice", text: `${error.message} Still listening.` })
        continue
      }
      if (dec.moved) {
        refreshAt = undefined
        notify({ type: "move", x: Math.round((dec.moved[0] * original[0]) / size[0]), y: Math.round((dec.moved[1] * original[1]) / size[1]) })
      }
      if (!action) continue
      action = phoneGesture(action, original)
      if (action.op === "pause") {
        await Bun.sleep(action.ms)
        since = performance.now()
        continue
      }
      if (action.op === "end") {
        if (!live || kind !== "computer.finish") return end("finished")
        continue
      }
      if (action.op === "overlay") continue
      if (action.op === "system") {
        if (action.name === "confirm" || action.name === "cancel_confirmation") throw new Halt("Skydive asks for a confirmation: look at the phone.")
        if (action.name !== "inspect") notify({ type: "notice", text: "Skydive asked for something only a computer has." })
        continue
      }
      let effect: boolean
      try {
        effect = await perform(action, sent.picture)
      } catch (error) {
        if (!(error instanceof Stale)) throw error
        refreshTarget(ts)
        continue
      }
      // The next gesture starts anew, from where the pointer is; a second click may follow at the same place.
      const prev = dec
      dec = new Decoder()
      if (ts >= boundary) {
        dec.cursor = prev.cursor
        if (action.op === "tap" || action.op === "pointer") dec.last = prev.last
      }
      if (!effect && NAVIGATION.has(action.op)) notify({ type: "notice", text: `${label(action)} was sent, and the screen did not show a change.` })
    }
  } catch (error) {
    if (error instanceof Stopped || signal.aborted) return end("stopped")
    const message = error instanceof Error && error.message ? error.message : "the session failed"
    return end("failed", { error: message, code: codeOf(error)?.code })
  }
}

/** The person stopped the session. */
class Stopped extends Error {}
