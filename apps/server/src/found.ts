import type { Seen } from "@manina/core"

/**
 * The label a description of something on the screen names: what it quotes, else its words that begin with a
 * capital ("the Privacy & Security row" → Privacy, Security), the first word of all not counted, but for a bare
 * name ("Continue", "Screen Time"), all of it. None for a description with neither ("the gear icon", "Back button",
 * "通用那一行", a key "1"): nothing to read it by.
 */
export function labelWords(what: string): string[] {
  const quoted = /["“「'‘]([^"“”「」'’]+)["”」'’]/.exec(what)?.[1]
  if (quoted) return words(quoted)
  const all = what.trim().split(/\s+/)
  return (bare(what) ? all : all.slice(1)).filter((word) => /^\p{Lu}/u.test(word)).flatMap(words)
}

/** A name alone: no small word in it, and not "Tap General". */
const bare = (what: string) => {
  const all = what.trim().split(/\s+/)
  return !/^(?:the|a|an|tap|click|press|touch|select|choose|open|hit)$/i.test(all[0]!) && !all.some((word) => /^\p{Ll}/u.test(word))
}

/** Letters and digits only, small, with the capital I that Windows reads for a small l taken for one ("CeIIuIar"). */
const words = (text: string) =>
  text.replaceAll("I", "l").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/**
 * Whether what the model found for `what` at `x, y` (picture pixels of a `height` high picture) is not on the screen
 * by its text: the model says present at 1.00 for a row that is below the fold (on our test phone, "the Screen Time
 * row" on the first page of Settings at the bottom edge, "the Privacy & Security row" on the VPN row, "the General
 * row" on the "30 Seconds" of Auto-Lock, which was then tapped). Only when the description names a label that is
 * read nowhere on the screen, and it is a row, tab, item or link (which always shows its label), or the place is on
 * another piece of text or at the very top or bottom edge. Else a place on no text (an icon, a dock app with no
 * label under it) is left to the model.
 */
export function offScreen(what: string, seen: readonly Seen[], x: number, y: number, height: number, text = false): boolean {
  // Text asked for as text (`tap --text`): all of it is the label, and a place on anything else is not it.
  const label = text ? words(what) : labelWords(what)
  if (!label.length) return false
  const said = new Set(words(what))
  const lines = new Map<number, string[]>()
  for (const piece of seen) {
    const line = lines.get(Math.round(piece.y / 20)) ?? []
    line.push(...words(piece.text))
    lines.set(Math.round(piece.y / 20), line)
  }
  // The label read on the screen: on one line, all its words (pieces of a line within 20 pixels of each other).
  const near = (n: number) => [...(lines.get(n - 1) ?? []), ...(lines.get(n) ?? []), ...(lines.get(n + 1) ?? [])]
  if ([...lines.keys()].some((n) => label.every((word) => near(n).includes(word)))) return false
  if (text) return true
  const margin = height * 0.04
  // The piece of text nearest across on the place's line (a row is tapped in its middle, its label is at the left).
  const gap = (piece: Seen) => Math.max(piece.left - x, x - piece.right, 0)
  const at = seen.filter((piece) => piece.top - 10 <= y && y <= piece.bottom + 10).sort((a, b) => gap(a) - gap(b))[0]
  // Another label there: a word of three letters or more, none of them in the description (a back arrow read as "<" is not one).
  const other = Boolean(at && words(at.text).some((word) => /\p{L}{3}/u.test(word)) && !words(at.text).some((word) => said.has(word)))
  // A row, tab, item, option or link always shows its label: read nowhere, it is not on the screen, wherever the
  // model put it (on our test phone, "the General row" on the empty space below Settings' search results).
  const edge = !at && (y < margin || y > height - margin)
  // A bare name may be in the phone's language ("Continue" on "Continuar"): only the edge counts.
  if (bare(what)) return edge
  const labelled = /\b(?:rows?|tabs?|items?|options?|entr(?:y|ies)|links?|cells?)\b/i.test(what)
  return labelled || other || edge
}
