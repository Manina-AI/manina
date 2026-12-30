// A phone can stop mirroring while its Bluetooth pointer still works. Use Control Centre to reconnect.
// Bonjour can tell us which receivers are present, but not the order iOS puts them in. Never use a saved
// row among several receivers. A test bench can supply a fresh picture to check the row instead.

import type { Gray } from "../../pixels.ts"
import type { Token } from "../view.ts"
import { screens, type Receiver } from "./bonjour.ts"
import { pointerAt } from "./pointing.ts"

/** Where Control Centre's Screen Mirroring button and this phone's receiver in its list are, in thousandths. */
export interface WayBack {
  tile: [number, number]
  row: [number, number]
  /** Was this the only receiver when the row was read? */
  alone: boolean
  /**
   * The receivers the network listed that can show a screen when the row was read (`receiverKey`), sorted. Kept with
   * `alone` (the phone's list showed this row and no other): while the network lists the same ones, the phone's list
   * is the same one row, even beside receivers it does not show (another Apple Account's Mac, say). Absent in a way
   * read by an earlier version: then only a network listing this receiver alone is trusted.
   */
  listed?: string[]
}

/** A receiver as `WayBack.listed` keeps it: its device id, else its name. */
export const receiverKey = (r: Receiver) => (r.deviceId ?? r.name).toLowerCase()

/** The screen receivers the network lists now, as `WayBack.listed` keeps them. */
export const listedNow = (receivers: Receiver[]) => [...new Set(screens(receivers).map(receiverKey))].sort()

/** Why mirroring was not chosen again, as a word for the usage stats. */
export const REMIRROR_STEPS = ["not_learned", "receiver_unlisted", "list_changed", "unverified", "busy", "not_chosen", "not_let_in", "error"] as const
export type RemirrorStep = (typeof REMIRROR_STEPS)[number]

export type Remirrored = { ok: true; ms: number } | { ok: false; step: RemirrorStep; ms: number }

/** What `mirrorBack` does the phone with: input as `Pointer.run` takes it, a blind aim, and what the receiver saw. */
export interface Hands {
  input(line: string): Promise<void>
  /** The pointer to a place in thousandths, from its corner and by its travel: nothing is looked at. */
  aim(x: number, y: number): Promise<void>
  mirroring(): boolean
  /** An AirPlay sender reached this receiver since `since` (ms since the epoch). */
  contactedSince(since: number): boolean
  receivers(): Promise<Receiver[]>
  /** With an independent view of the screen, aim at the current row and verify the pointer before clicking. */
  aimRow?(name: string): Promise<boolean>
  /**
   * With an independent view of the screen, where Screen Mirroring's button is on Control Centre now, in thousandths.
   * The one learned while the phone mirrored is another button (a wide one, with the receiver's name) than the one
   * a phone that does not mirror shows.
   */
  findTile?(): Promise<[number, number] | undefined>
  /** Opens Control Centre with a picture to check it by (the phone's own way: `IPhone.openCentre`); absent: the pointer's pull alone. */
  openCentre?(): Promise<void>
  sleep(ms: number): Promise<void>
  now(): number
}

/** The consumer key Menu: Home on iOS; it also wakes the screen. */
const MENU = "consumer 64"
/** How long the phone is given to mirror after its receiver was tapped, in ms (2–5 s on our test phones). */
export const MIRROR_WAIT_MS = 12_000

/**
 * Control Centre opened by the pointer: pressed at the top right corner and drawn down. The same from an app, the
 * Home Screen and the Lock Screen.
 */
export async function openControlCentre(hands: Pick<Hands, "input" | "aim" | "sleep" | "openCentre">): Promise<void> {
  if (hands.openCentre) return hands.openCentre()
  return pullControlCentre(hands)
}

/** The pull alone, nothing looked at. */
export async function pullControlCentre(hands: Pick<Hands, "input" | "aim" | "sleep">): Promise<void> {
  await hands.aim(940, 4)
  await hands.input("press")
  try {
    for (let i = 0; i < 6; i++) await hands.input("move 0 40 4")
  } finally {
    await hands.input("release")
  }
  await hands.sleep(1200)
}

// The text reader takes a small x beside a digit for the multiplication sign ("Manina x3" read "Manina ×3").
/** Whether these words are Control Centre's (its fixed tiles' labels), not an app's. */
export function controlCentreOpen(words: Token[]): boolean {
  return words.some((t) => t.top > 0.05 && /^(focus|screen mirroring|mirroring|do not disturb|屏幕镜像|专注|勿扰模式|螢幕鏡像輸出|專注)$/i.test(t.text.trim()))
}

/** Whether these words are the AssistiveTouch menu's (its top level: Notification Center, Custom, Device, Gestures, Control Center, Home). */
export function assistiveMenuOpen(words: Token[]): boolean {
  const has = (re: RegExp) => words.some((t) => re.test(t.text.trim()))
  return has(/^notification(\s*cent(er|re))?$/i) && (has(/^gestures$/i) || has(/^custom$/i) || has(/^device$/i))
}

/**
 * The AssistiveTouch menu's Control Center item: its label read as one line, or as "Control" with "Center" under it
 * (a reader that gives each word alone does that). The middle of the label, a little up (the icon is above it).
 */
export function assistiveControlItem(words: Token[]): [number, number] | undefined {
  const one = words.find((t) => /^control\s*cent(er|re)$/i.test(t.text.trim()))
  const first = one ?? words.find((t) => /^control$/i.test(t.text.trim()) && words.some((u) => /^cent(er|re)$/i.test(u.text.trim()) && u.top >= t.top && u.top - t.top < 0.06 && Math.abs((u.left + u.right) / 2 - (t.left + t.right) / 2) < 0.1))
  return first && [Math.round(((first.left + first.right) / 2) * 1000), Math.round(((first.top + first.bottom) / 2 - 0.01) * 1000)]
}

const plain = (s: string) => s.normalize("NFC").toLowerCase().replace(/×/g, "x").replace(/\s+/g, "")

/**
 * This receiver's row in the Screen Mirroring list read off the screen, in thousandths: the text that is its name
 * (`Manina work`), below the top tenth (not the status bar). Undefined when it is not there, or there twice.
 */
export function rowOf(tokens: Token[], receiver: string): [number, number] | undefined {
  const want = plain(receiver)
  // Windows reads each word separately. "Manina" followed by "office" on the same line belongs to
  // "Manina office", even when the receiver we want is called just "Manina".
  const rows = tokens.filter((t) => t.top > 0.1 && want.startsWith(plain(t.text)) && plain(t.text)).filter((t) => {
    const rest = tokens.filter((r) => r.left > t.left && Math.abs(r.top - t.top) < (t.bottom - t.top) * 0.55).sort((a, b) => a.left - b.left)
    let right = t.right
    let name = plain(t.text)
    for (const r of rest) {
      if (r.left - right > (t.bottom - t.top) * 2) break
      name += plain(r.text)
      right = r.right
    }
    return name === want
  })
  if (rows.length !== 1) return undefined
  const t = rows[0]!
  return [Math.round(((t.left + t.right) / 2) * 1000), Math.round(((t.top + t.bottom) / 2) * 1000)]
}

/** When iOS highlights the adjacent row, aim once more, then check the name and position again before clicking. */
export async function aimAtReceiver(hands: Hands, look: () => Promise<{ gray: Gray; row: [number, number] | undefined }>, step?: number): Promise<boolean> {
  await hands.input("home")
  await hands.sleep(250)
  const before = await look()
  if (!before.row || hands.mirroring()) return false
  const [x, y] = before.row
  const { width, height, data } = before.gray
  let aim = y
  for (let attempt = 0; attempt < 2; attempt++) {
    await hands.aim(700, aim)
    await hands.sleep(200)
    const after = await look()
    if (hands.mirroring() || !after.row || Math.abs(after.row[0] - x) > 10 || Math.abs(after.row[1] - y) > 6) return false
    if (width !== after.gray.width || height !== after.gray.height) return false
    const at = pointerAt(before.gray, after.gray, 700, y, undefined, step)
    if (at) return Math.abs(at[1] - y) < 17
    // iOS can highlight an entire row instead of showing the pointer disc.
    const changed = (line: number) => {
      const top = Math.round(line * height / 1000) * width
      let count = 0
      for (let i = top + Math.round(width * 0.2); i < top + width * 0.8; i++) {
        if (Math.abs(data[i]! - after.gray.data[i]!) > 10) count++
      }
      return count > width * 0.3
    }
    const above = changed(y - 45)
    const below = changed(y + 45)
    if (changed(y)) return !above && !below
    if (above === below) return false
    // A long move can undershoot by half a row. Move from the corner again with that much compensation.
    aim = y + (above ? 24 : -24)
    if (aim < 0 || aim > 1000) return false
  }
  return false
}

/** Screen Mirroring's button when its label is read (a large button): its middle, in thousandths. */
export function tileOf(tokens: Token[]): [number, number] | undefined {
  const t = tokens.find((t) => /^(screen mirroring|屏幕镜像|螢幕鏡像輸出)$/i.test(t.text.trim()))
  return t && [Math.round(((t.left + t.right) / 2) * 1000), Math.round(((t.top + t.bottom) / 2) * 1000)]
}

/**
 * The active Screen Mirroring icon on a white Control Centre button. Look for the four edges of the
 * front rectangle, and the lighter top and left edges of the one behind it. Coordinates at 720 px wide.
 * A direct command can learn the button locally, without sending the screen to a model.
 */
export function mirrorIcon({ width, height, data }: Gray): [number, number] | undefined {
  const scale = width / 720
  const hits: [number, number][] = []
  for (let y = Math.ceil(height * 0.1); y < height - 35 * scale; y++) {
    for (let x = Math.ceil(38 * scale); x < width - 38 * scale; x++) {
      const at = (dx: number, dy: number) => data[(y + Math.round(dy * scale)) * width + x + Math.round(dx * scale)]!
      if (at(0, -11) > 175 || at(0, 22) > 175 || at(-14, 0) > 175 || at(27, 0) > 175) continue
      if (at(0, -22) > 230 || at(-27, 0) > 230 || at(-20, 11) > 230 || at(12, -11) > 175 || at(12, 22) > 175) continue
      if (at(0, -31) < 235 || at(-35, 0) < 235 || at(35, 0) < 235 || at(0, 30) < 235 || at(-21, 0) < 225 || at(0, -17) < 225 || at(0, 17) < 205) continue
      if (hits.some(([a, b]) => Math.hypot(a - x, b - y) > 10 * scale)) return
      hits.push([x, y])
    }
  }
  if (hits.length) return [Math.round(1000 * hits[0]![0] / width), Math.round(1000 * hits[0]![1] / height)]
}

/** Receivers asked for twice and put together: one answer lost on the way makes a list look changed. */
export async function receiversNow(browse: () => Promise<Receiver[]>): Promise<Receiver[]> {
  const [a, b] = await Promise.all([browse(), browse()])
  const seen = new Map<string, Receiver>()
  for (const r of [...a, ...b]) seen.set(`${r.deviceId ?? ""}|${r.name}`, r)
  return [...seen.values()]
}

/** Wake the phone, open the list, and wait for this receiver to report a new session. */
export async function mirrorBack(way: WayBack | undefined, identity: string, hands: Hands, rowJustRead = false): Promise<Remirrored> {
  const started = hands.now()
  const end = (step: RemirrorStep): Remirrored => ({ ok: false, step, ms: hands.now() - started })
  const back = { ok: true, ms: 0 } as const
  if (!way) return end("not_learned")
  const receivers = await hands.receivers()
  if (hands.mirroring()) return back
  const mine = receivers.find((r) => r.deviceId?.toLowerCase() === identity.toLowerCase())
  if (!mine) return end("receiver_unlisted")
  if (receivers.some((r) => r !== mine && plain(r.name) === plain(mine.name))) return end("unverified")
  // Blind, the row is trusted only where the phone's list showed it alone and the network lists what it listed then.
  const same = way.listed ? listedNow(receivers).join("|") === way.listed.join("|") : receivers.length === 1
  // `rowJustRead`: the row was read in this phone's list moments ago (a recording with the mirroring paused), so it is
  // trusted beside other receivers too, as long as the network still lists the same ones.
  if (!hands.aimRow && (!(way.alone || rowJustRead) || !same)) return end("list_changed")
  const choose = async (): Promise<Remirrored> => {
    await hands.input(MENU)
    await hands.sleep(700)
    if (hands.mirroring()) return back
    await openControlCentre(hands)
    if (hands.mirroring()) return back
    await hands.aim(...((await hands.findTile?.().catch(() => undefined)) ?? way.tile))
    // iOS 16 takes a click right after a move as the pointer arriving only: it clicks once the pointer has settled.
    await hands.sleep(1500)
    if (hands.mirroring()) return back
    await hands.input("click")
    await hands.sleep(1500)
    if (hands.mirroring()) return back
    if (hands.aimRow) {
      if (!(await hands.aimRow(mine.name))) {
        if (hands.mirroring()) return back
        await hands.input(MENU)
        return end("unverified")
      }
    } else {
      await hands.aim(...way.row)
      await hands.sleep(1500)
    }
    if (hands.mirroring()) return back
    const tapped = hands.now()
    await hands.input("click")
    while (!hands.mirroring() && hands.now() - tapped < MIRROR_WAIT_MS) await hands.sleep(250)
    if (hands.mirroring()) return { ok: true, ms: hands.now() - started }
    const reached = hands.contactedSince(tapped)
    await hands.input(MENU)
    return end(reached ? "not_let_in" : "not_chosen")
  }
  // With no picture of the list, the row is tapped by the place learned, and the mirroring read back: not chosen is tried
  // once more (a tap can miss the row), never more. With one, the row is looked at and checked before it is tapped.
  let result: Remirrored = end("not_chosen")
  for (let attempt = 0; attempt < (hands.aimRow ? 1 : 2); attempt++) {
    result = await choose()
    if (result.ok || result.step !== "not_chosen") return result
  }
  return result
}
