// Mirroring chosen again on the iPhone by Manina itself, when it stopped (the phone locked, the computer slept, the
// Wi-Fi dropped) while Bluetooth stayed connected: the pointer opens Control Centre, taps Screen Mirroring and then
// this phone's receiver, as a person would. With no picture there is nothing to look at on the way, so where those
// two are was read off the screen once while the phone mirrored (`WayBack`), and the row is tapped only while the
// receivers on the network are the ones that were listed then: another receiver in the list could move the row, and
// a tap on another row would send the phone's screen to another computer or TV.

import type { Token } from "../view.ts"
import type { Receiver } from "./bonjour.ts"

/** Where Control Centre's Screen Mirroring button and this phone's receiver in its list are, in thousandths. */
export interface WayBack {
  tile: [number, number]
  row: [number, number]
  /** The other AirPlay receivers the network listed then, by name, sorted. */
  others: string[]
}

/** Why mirroring was not chosen again, as a word for the usage stats. */
export const REMIRROR_STEPS = ["not_learned", "receiver_unlisted", "list_changed", "busy", "not_chosen", "not_let_in", "error"] as const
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
  sleep(ms: number): Promise<void>
  now(): number
}

/** The consumer key Menu: Home on iOS; it also wakes the screen. */
const MENU = "consumer 64"
/** How long the phone is given to mirror after its receiver was tapped, in ms (2–5 s on our test phones). */
export const MIRROR_WAIT_MS = 12_000

/**
 * Control Centre opened by the pointer: pressed at the top right corner and drawn down, as `mt cc13` on our test bed
 * does. The same from an app, the Home Screen and the Lock Screen.
 */
export async function openControlCentre(hands: Pick<Hands, "input" | "aim" | "sleep">): Promise<void> {
  await hands.aim(940, 4)
  await hands.input("press")
  for (let i = 0; i < 6; i++) await hands.input("move 0 40 4")
  await hands.input("release")
  await hands.sleep(1200)
}

/** The names of the AirPlay receivers other than `identity`'s, sorted, each once. */
export function othersOf(receivers: Receiver[], identity: string): string[] {
  const id = identity.toLowerCase()
  return [...new Set(receivers.filter((r) => r.deviceId?.toLowerCase() !== id).map((r) => r.name))].sort()
}

/** Whether the list the phone shows now is the one `way` was read from: the same other receivers, no more, no fewer. */
export function sameList(way: WayBack, others: string[]): boolean {
  return way.others.length === others.length && way.others.every((name, i) => name === others[i])
}

const plain = (s: string) => s.normalize("NFC").toLowerCase().replace(/\s+/g, "")

/**
 * This receiver's row in the Screen Mirroring list read off the screen, in thousandths: the text that is its name
 * (`Manina thirteen`), below the top fifth (not the status bar). Undefined when it is not there, or there twice.
 */
export function rowOf(tokens: Token[], receiver: string): [number, number] | undefined {
  const want = plain(receiver)
  const rows = tokens.filter((t) => plain(t.text) === want && t.top > 0.1)
  if (rows.length !== 1) return undefined
  const t = rows[0]!
  return [Math.round(((t.left + t.right) / 2) * 1000), Math.round(((t.top + t.bottom) / 2) * 1000)]
}

/** Screen Mirroring's button when its label is read (a large button): its middle, in thousandths. */
export function tileOf(tokens: Token[]): [number, number] | undefined {
  const t = tokens.find((t) => /^(screen mirroring|屏幕镜像|螢幕鏡像輸出)$/i.test(t.text.trim()))
  return t && [Math.round(((t.left + t.right) / 2) * 1000), Math.round(((t.top + t.bottom) / 2) * 1000)]
}

/** Receivers asked for twice and put together: one answer lost on the way makes a list look changed. */
export async function receiversNow(browse: () => Promise<Receiver[]>): Promise<Receiver[]> {
  const [a, b] = await Promise.all([browse(), browse()])
  const seen = new Map<string, Receiver>()
  for (const r of [...a, ...b]) seen.set(`${r.deviceId ?? ""}|${r.name}`, r)
  return [...seen.values()]
}

/**
 * Choose this phone's receiver again, with no picture: wake the phone, open Control Centre, tap Screen Mirroring,
 * tap the receiver, and wait for the mirroring (MIRROR_WAIT_MS). Nothing is tapped unless the list is the one `way`
 * was read from. A try that did not end in mirroring leaves Control Centre closed (Menu) and says how far it got:
 * the receiver was not reached (`not_chosen`), or it was and no mirroring came (`not_let_in`).
 */
export async function mirrorBack(way: WayBack | undefined, identity: string, hands: Hands): Promise<Remirrored> {
  const started = hands.now()
  const end = (step: RemirrorStep): Remirrored => ({ ok: false, step, ms: hands.now() - started })
  if (!way) return end("not_learned")
  const receivers = await hands.receivers()
  if (!receivers.some((r) => r.deviceId?.toLowerCase() === identity.toLowerCase())) return end("receiver_unlisted")
  if (!sameList(way, othersOf(receivers, identity))) return end("list_changed")
  if (hands.mirroring()) return { ok: true, ms: 0 }
  await hands.input(MENU)
  await hands.sleep(700)
  await openControlCentre(hands)
  await hands.aim(...way.tile)
  await hands.input("click")
  await hands.sleep(1500)
  const tapped = hands.now()
  await hands.aim(...way.row)
  await hands.input("click")
  while (!hands.mirroring() && hands.now() - tapped < MIRROR_WAIT_MS) await hands.sleep(250)
  if (hands.mirroring()) return { ok: true, ms: hands.now() - started }
  const reached = hands.contactedSince(tapped)
  await hands.input(MENU)
  return end(reached ? "not_let_in" : "not_chosen")
}
