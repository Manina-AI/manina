// Which app Spotlight shows, read from the text on the screen with no model looking: for `manina open` when
// whoever asked looks at the screen themselves. A wrong tap on someone's phone is worse than none, so an app is
// found only where Spotlight lists apps, under exactly the name asked for, and otherwise nothing is.
//
// Measured on an iPhone 15 Pro Max with iOS 26.7 in Chinese (test/fixtures/spotlight.json), in fractions of the
// screen: the search field sits just above the keyboard, its magnifying glass read as "Q" or "〇"; above it are
// sections, each under a heading at the left margin. The first, the top hits, is a row of icons with their names
// under them (about 0.11 below the heading): apps, but also documents (a note's picture shows its text, and such a
// name is passed over) and an app's shortcuts ("New Note", or Google Maps' "Search"), which text alone does not
// tell from an app: one named exactly as asked would be taken. A section headed "App" lists more apps, one to a
// row. The other sections, the suggestions above all, are rows whose text is often just what was typed: those are
// never an app.

import type { Token } from "./pinyin.ts"

interface Line {
  text: string
  /** The first word as read. */
  head: string
  left: number
  top: number
  right: number
  bottom: number
}

/** What Spotlight shows as apps, and where to tap the one asked for when it is shown once. */
export interface SpotlightApps {
  /** No search field was seen: the search did not come up, or the screen is laid out in a way not known here. */
  field: boolean
  /** The names of the apps shown, as read. */
  apps: string[]
  /** The icon of the app asked for, in thousandths of the screen: on a real phone a tap on Maps' name did nothing. */
  spot?: [x: number, y: number]
}

interface Shown extends Line {
  spot: [x: number, y: number]
}

/** Names compared as Spotlight shows them: the reading may join or split words. */
const same = (name: string) => name.normalize("NFKC").toLowerCase().replace(/\s+/g, "")

/** Words read on one line next to each other, as one line: the words of one name, apart from the next name. */
function lines(tokens: Token[]): Line[] {
  const found: Line[] = []
  for (const token of [...tokens].sort((a, b) => a.left - b.left)) {
    const middle = (token.top + token.bottom) / 2
    const line = found.find((l) => Math.abs((l.top + l.bottom) / 2 - middle) < 0.008 && token.left - l.right < 0.03 && token.left - l.right > -0.03)
    if (!line) {
      found.push({ ...token, head: token.text })
      continue
    }
    line.text += " " + token.text
    line.right = Math.max(line.right, token.right)
    line.top = Math.min(line.top, token.top)
    line.bottom = Math.max(line.bottom, token.bottom)
  }
  return found.sort((a, b) => a.top - b.top || a.left - b.left)
}

const thousandths = (x: number, y: number): [number, number] => [Math.round(x * 1000), Math.round(y * 1000)]

/** The apps Spotlight shows on this screen, read off its text, and where `app` is if it is one of them, once. */
export function spotlightApps(tokens: Token[], app: string): SpotlightApps {
  const all = lines(tokens.filter((t) => t.top > 0.06)) // below the status bar
  // The magnifying glass, read as one sign ("Q", or "〇"), with what was typed right after it: a letter
  // standing alone at the left is a key, or a picture in a row.
  const glass = all.find((l) => l.top > 0.3 && l.left < 0.13 && [...l.head].length === 1 && l.text !== l.head)
  if (!glass) return { field: false, apps: [] }
  // Only what stands above the search field: the field holds what was typed, and the keyboard is below it.
  const shown = all.filter((l) => l.bottom <= glass.top + 0.005)
  if (!shown.length) return { field: true, apps: [] }
  const margin = Math.min(...shown.map((l) => l.left))
  const headings = shown.filter((l) => l.left < margin + 0.015)
  const section = (heading: Line) => {
    const next = headings.find((h) => h.top > heading.top)
    return shown.filter((l) => !headings.includes(l) && l.top > heading.top && (!next || l.top < next.top))
  }

  const apps: Shown[] = []
  const first = headings[0]
  if (first) {
    // The top hits: the names under the icons are the first text of the section at the left half, the height
    // of an icon below its heading. A row's text right under its heading is no icon's name. Smaller text is a
    // document's picture; text on the right half above the names is the folder of a single app.
    const body = section(first)
    const names = body.filter((l) => l.bottom - l.top >= 0.012 && l.left < 0.5)
    const top = names[0]
    if (top && top.top - first.bottom >= 0.08 && top.top - first.bottom <= 0.16) {
      const row = body.filter((l) => l.bottom - l.top >= 0.012 && Math.abs(l.top - top.top) < 0.008).sort((a, b) => a.left - b.left)
      for (const name of row) {
        const middle = (name.left + name.right) / 2
        // Text drawn over the place of the icon: a document's picture, not an app.
        const drawn = body.some((l) => l.bottom <= name.top && l.right > middle - 0.08 && l.left < middle + 0.08 && l !== name && l.bottom - l.top < 0.012)
        // The icon is over the name, a little below the middle of the space from the heading.
        if (!drawn) apps.push({ ...name, spot: thousandths(middle, name.top - 0.43 * (name.top - first.bottom)) })
      }
    }
  }
  // Under the heading "App", the rows' names, right of their icons.
  for (const heading of headings) {
    if (!/^apps?$/.test(same(heading.text))) continue
    const rows = section(heading).filter((l) => l.left > margin + 0.1 && l.left < 0.5)
    apps.push(...rows.map((l) => ({ ...l, spot: thousandths((margin + l.left) / 2, (l.top + l.bottom) / 2) })))
  }

  const asked = same(app)
  const matching = apps.filter((l) => same(l.text) === asked)
  return { field: true, apps: apps.map((l) => l.text), spot: matching.length === 1 ? matching[0]!.spot : undefined }
}
