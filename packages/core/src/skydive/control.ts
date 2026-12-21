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
import { difference, matches, observe, still } from "./see.ts"
import type { Media } from "./session.ts"

/** The command was made on a screen that is not the screen now: it is dropped, and the session goes on. */
class Stale extends Error {}

const NAVIGATION = new Set(["home", "apps", "back", "spotlight"])
/**
 * How long after an input is over its effect is looked for (ms): the phone's picture shows it a moment later (an
 * Android phone's stream, an iPhone's mirroring). A change that shows sooner ends the look at once.
 */
const SHOWS = 350
/**
 * How long after an input is over a tap decided before then waits (s), so that what the input brought (an app
 * opening, a page coming) shows before the tap is judged against the screen: else it lands on the new page.
 */
const LANDS = 0.6
const SECONDS = () => Date.now() / 1000
/** How much of the screen changes for a new page, from 0 to 1. */
const NEW_PAGE = 0.16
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
  /** Each action waits, 14 s at most, until `confirmed` gives the code its `confirm` event had: the person confirmed it. */
  confirm?: boolean
  confirmed?: () => string | undefined
  /**
   * A voice session: it goes on from one thing said to the next, and ends when it is stopped or Skydive hangs up.
   * What it cannot do it leaves out and says so, where a task's session stops.
   */
  live?: boolean
  /** How long a voice session goes on with no action or listening from Skydive (ms): 5 minutes; tests give their own. */
  idle?: number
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
  /**
   * The screen before the last action that showed no new page by the time it was over, and when it was over: a new
   * page that comes later still makes what was decided before then outdated.
   */
  let pending: { before: Uint8Array; at: number } | undefined
  /**
   * Where Skydive put the pointer with nothing after it yet (on the phone's frame), and when: a phone with a pointer
   * takes it there meanwhile, so a click that follows is made at once.
   */
  let hover: { at: number; x: number; y: number } | undefined
  /** The place (as the decoder keeps it) the phone's pointer was taken to by the last hover: it is there still. */
  let hovered: unknown
  /**
   * The pointer on its way there (a second or two on an iPhone): what Skydive sends meanwhile is taken as it comes,
   * so it is not outdated by the time it is looked at, and the next action waits for the pointer to arrive.
   */
  let hovering: Promise<void> | undefined
  /** When Skydive began checking an action for safety, while it does: the session waits for it, a minute at most. */
  let checking: number | undefined
  let afterCheck = false
  let request = options.text.trim()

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
  const perform = async (action: Action, frame: Uint8Array, seen?: number): Promise<boolean> => {
    safe()
    const { width: w, height: h } = await new Bun.Image(frame).metadata()
    await hovering
    safe()
    const before = await source()
    if (!(await matches(frame, before, action))) throw new Stale()
    safe()
    const step = actions + 1
    notify({ type: "acting", step, label: label(action), ...(seen === undefined ? {} : { seen: Math.round(seen * 10) / 10 }) })
    const started = Date.now()
    let came = true
    /** What the action's effect is told against: the screen before it, or the Home Screen it starts from. */
    let base = before
    if (action.op === "spotlight" && device.chord) {
      // Cmd+Space brings Spotlight up on the Home Screen only (iOS 26): Home first, once it stands still.
      await act(device, { op: "home" }, [w, h], signal).catch((error) => {
        if (!(error instanceof NoEffectError)) throw error
      })
      safe()
      base = await still(source, 1500)
    }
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
      ;({ after, effect } = await observe(source, before, came ? SHOWS : 0))
      effect &&= came
    } else ({ after, effect } = await observe(source, base))
    if (action.op === "spotlight" && !effect && device.chord) {
      // Cmd+Space opened nothing on the Home Screen (at times it does not): Search is pulled down there. Not on a
      // phone with no keyboard: Spotlight was Home there, and a pull down would open its notifications.
      after = await source()
      if ((await difference(base, after)) < 0.012) {
        safe()
        await act(device, swipe(0, h * 0.42, [w, h]), [w, h], signal)
        cooldown = SECONDS()
        ;({ after, effect } = await observe(source, base))
      } else effect = true
    }
    safe()
    // After a new page, what was decided before the input was over was decided on the old one.
    if (NAVIGATION.has(action.op) || (after !== before && (await difference(before, after)) > NEW_PAGE)) {
      boundary = Math.max(boundary, cooldown)
      pending = undefined
    } else pending = { before, at: cooldown }
    refreshAt = undefined
    refreshes = 0
    since = performance.now()
    afterCheck = false
    notify({ type: "done", step, op: action.op, effect, ms: Date.now() - started })
    return effect
  }

  /** A command on an outdated frame: it and what it was part of are dropped, and another look is asked for, twice at most. */
  const refreshTarget = (ts: number) => {
    if (ts < followupAt || ts <= discardedUntil) return
    if (dec.last && dec.last[1] / 1000 - NTP_EPOCH > ts) return
    discardedUntil = ts
    dec = new Decoder()
    hover = undefined
    if (refreshAt === undefined && refreshes < 2) {
      refreshAt = performance.now()
      since = refreshAt
      notify({ type: "refresh" })
    }
  }

  /** Once a frame newer than everything dropped has gone up, Skydive is told to look at it: commands that come by themselves need no telling. */
  const checkProgress = () => {
    if (checking !== undefined || refreshAt === undefined || performance.now() - refreshAt < 600) return
    const last = media.frames.at(-1)
    if (!last || last.at <= Math.max(boundary, discardedUntil)) return
    safe()
    // A generic text can displace the spoken instruction. Voice carries audio without a transcript,
    // so even the last typed message could describe a task the speaker has since changed.
    if (afterCheck && options.live) {
      notify({ type: "notice", text: "The screen changed after a safety check. Repeat your request if needed." })
    } else media.text(afterCheck ? `${LOOK_AGAIN} The latest request was “${request}”` : LOOK_AGAIN)
    refreshAt = undefined
    refreshes++
    since = performance.now()
  }

  try {
    // A phone with no picture to send says so itself, before anything is opened.
    await source()
    // A stop while the session opens ends the opening at once, before a frame goes up.
    signal.addEventListener("abort", () => media.fail("Stopped."), { once: true })
    await media.open()
    safe()
    notify({ type: "ready" })
    media.text(deviceContext(device) + (request || "Wait for my spoken instructions before taking any action."))
    since = performance.now()
    const live = options.live === true
    /** A voice session after something it leaves out, or once a task is done: what was under way is forgotten. */
    const fresh = () => {
      afterCheck = false
      dec = new Decoder()
      hover = undefined
      refreshAt = undefined
      refreshes = 0
    }
    for (;;) {
      safe()
      if (options.most !== undefined && actions >= options.most) {
        notify({ type: "notice", text: `Stopped after ${options.most} actions, the most allowed.` })
        return end("idle")
      }
      // Skydive says when it is done, but not always: it is also done when it has stopped acting.
      if (checking !== undefined && performance.now() - checking > 60_000) throw new Halt("Skydive's safety check did not end within a minute: stopped.")
      // A voice session left open ends too, so the screen is not sent on and the phone is not kept.
      if (checking === undefined && performance.now() - since > (live ? (options.idle ?? 300_000) : refreshes ? 8000 : actions ? 5000 : 18_000)) {
        if (live) notify({ type: "notice", text: "Skydive did nothing for 5 minutes, so the voice session ended." })
        return end(actions ? "idle" : "nothing")
      }
      const more = options.messages?.()
      if (more) {
        // A new text starts over: what was under way belonged to the old one.
        boundary = followupAt = SECONDS()
        fresh()
        request = more.trim()
        media.text(request)
        since = performance.now()
      }
      const event = await media.next(hover ? 65 : 100)
      if (!event) {
        if (hover && device.hover && !options.confirm && !dec.drag && performance.now() - hover.at >= 60) {
          // Nothing came after the move: the pointer goes there now, and is there when the click comes.
          const { x, y } = hover
          const take = device.hover.bind(device)
          hover = undefined
          hovered = dec.last
          // Only a way to be quicker: when it fails, the tap after it aims as it always does.
          hovering = (hovering ?? Promise.resolve()).then(() => take(x, y, signal)).catch(() => {})
        }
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
      if (event.type === "safety") {
        // Skydive checks an action before it sends it, and goes on once it is allowed; it says what it does if not.
        afterCheck = !event.checking && event.outcome === "allowed"
        if (!event.checking && !afterCheck) refreshAt = undefined
        checking = event.checking ? performance.now() : undefined
        since = performance.now()
        if (event.checking) notify({ type: "notice", text: "Skydive is checking this action for safety." })
        else if (event.outcome && event.outcome !== "allowed") notify({ type: "notice", text: `Skydive's safety check: ${event.outcome.replace(/_/g, " ")}.` })
        continue
      }
      const c: Command = event.command
      const kind = c.type
      if (live && kind === "computer.finish") {
        fresh()
        boundary = followupAt = SECONDS()
        since = performance.now()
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
      if (pending && ts < pending.at && ts >= boundary) {
        // Made before the last action was over, which may have brought a new page since.
        const { before, at } = pending
        if ((await difference(before, await source())) > NEW_PAGE) {
          boundary = Math.max(boundary, at)
          pending = undefined
        }
      }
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
      const aimless = ["computer.drag", "computer.click", "computer.double_click", "computer.tap", "computer.double_tap", "computer.long_press"].includes(String(kind)) && !("x" in c)
      // Skydive watched the pointer get there (a second or two on an iPhone) before it clicked: the pointer is there,
      // however long ago the move was decided.
      if (aimless && dec.last && dec.last === hovered) dec.last = [dec.last[0], ntp]
      // A click whose move was decided too long before (3.2 s) has no sure place: another look, not the end.
      if (aimless && dec.last && Math.abs(ntp - dec.last[1]) > 3200) {
        refreshTarget(ts)
        continue
      }
      // A click or a move by so much, after the move before it was dropped, has no place of its own.
      const orphan = aimless && ["computer.drag", "computer.click", "computer.double_click"].includes(String(kind)) && !dec.last
      const relative = kind === "computer.move" && !dec.cursor && [c.x, c.y].some((axis) => axis && typeof axis === "object" && "relative" in axis)
      if ((orphan || relative) && (boundary || discardedUntil)) {
        refreshTarget(ts)
        continue
      }
      hover = undefined
      let action: Action | undefined
      try {
        action = dec.decode(c, ntp, size, original)
      } catch (error) {
        if (!(error instanceof Halt)) throw error
        // What a phone cannot take is left out: Skydive is told why (a voice session's spoken request is not displaced).
        fresh()
        if (!live) media.text(error.message)
        notify({ type: "notice", text: live ? `${error.message} Still listening.` : `Skydive asked for something Manina cannot do, and was told: ${error.message}` })
        continue
      }
      if (dec.moved) {
        refreshAt = undefined
        const [x, y] = [Math.round((dec.moved[0] * original[0]) / size[0]), Math.round((dec.moved[1] * original[1]) / size[1])]
        notify({ type: "move", x, y })
        if (!action && !dec.drag) hover = { at: performance.now(), x, y }
      }
      if (!action) continue
      action = phoneGesture(action, original)
      if (action.op === "pause") {
        // A stop ends the pause at once: the phone is not held for the rest of it.
        await new Promise<void>((done) => {
          const over = () => (clearTimeout(timer), signal.removeEventListener("abort", over), done())
          const timer = setTimeout(over, action.ms)
          signal.addEventListener("abort", over, { once: true })
        })
        safe()
        since = performance.now()
        continue
      }
      if (action.op === "end") {
        if (!live || kind !== "computer.finish") return end("finished")
        continue
      }
      if (action.op === "overlay") {
        if (action.drawing) notify({ type: "drawing", drawing: action.drawing })
        since = performance.now()
        continue
      }
      if (action.op === "system") {
        if (action.name === "confirm" || action.name === "cancel_confirmation") throw new Halt("Skydive asks for a confirmation: look at the phone.")
        if (action.name !== "inspect") notify({ type: "notice", text: "Skydive asked for something only a computer has." })
        continue
      }
      // Where the finger will go, shown before it is asked about.
      if (action.op === "drag" || action.op === "swipe") notify({ type: "path", points: action.path })
      if (options.confirm) {
        // Nothing is done until the person says so: what Skydive sends meanwhile waits. Each question has its own
        // code, so a yes given to one action is never taken for another one at the same step.
        const code = crypto.randomUUID().slice(0, 12)
        notify({ type: "confirm", step: actions + 1, label: label(action), code })
        const until = performance.now() + 14_000
        while (options.confirmed?.() !== code && performance.now() < until) {
          safe()
          await Bun.sleep(80)
        }
        since = performance.now()
        if (options.confirmed?.() !== code) {
          if (!live) throw new Halt(`${label(action)} was not confirmed within 14 s: the session stopped.`)
          fresh()
          notify({ type: "notice", text: `${label(action)} was not confirmed, and was left out. Still listening.` })
          continue
        }
      }
      if ((action.op === "tap" || action.op === "double" || action.op === "hold") && ts < cooldown) {
        // Decided before the last action was over: on our test Android phone, the same icon tapped twice, the
        // second time into the app the first had opened. The screen it lands on is waited for, then looked at.
        const wait = cooldown + LANDS - SECONDS()
        if (wait > 0) await Bun.sleep(wait * 1000)
        safe()
        if (pending && ts < pending.at && (await difference(pending.before, await source())) > NEW_PAGE) {
          boundary = Math.max(boundary, pending.at)
          pending = undefined
          refreshTarget(ts)
          continue
        }
      }
      let effect: boolean
      try {
        effect = await perform(action, sent.picture, actions ? ts - cooldown : undefined)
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
  } finally {
    // The phone is let go once the pointer is no longer on its way.
    await hovering
  }
}

/** The person stopped the session. */
class Stopped extends Error {}
