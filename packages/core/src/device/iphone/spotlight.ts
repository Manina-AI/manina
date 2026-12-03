// Opening an app through Spotlight, and which app Spotlight shows, read from the screen with no model looking:
// for `manina open` when whoever asked looks at the screen themselves. A wrong tap on someone's phone is worse
// than none, so an app is tapped only where Spotlight lists apps, under exactly the name asked for, on a picture
// that is an app's icon; and `open` succeeds only when the screen after the tap is neither Spotlight nor the Home
// Screen it started from. Otherwise it says so and taps nothing more. No key that deletes text is ever sent:
// the name is typed only into Spotlight's field come up empty (`openFromSpotlight`).
//
// Measured on an iPhone 15 Pro Max with iOS 26.7 in Chinese (test/fixtures/spotlight.json and the pictures in
// test/fixtures/spotlight/), in fractions of the screen: the search field sits just above the keyboard, its
// magnifying glass read as "Q" or "〇"; above it are sections, each under a heading at the left margin.
//
// - The top hits ("最佳搜索结果", "Top Hit") are a row of pictures with their names under them. Apps are opaque
//   rounded squares 0.158 of the width across, whose centre is 0.047 of the height above the name. In the same
//   row stand an app's shortcuts ("搜索", "新备忘录"), translucent circles 0.147 across, and documents, a note's
//   picture showing its text and its title often on two lines. Text alone does not tell a shortcut from an app,
//   so the picture is looked at: at the four corners of the square an app fills, 0.78 of the half-width out on
//   both axes, an app's icon differs from the panel just outside it, while a circle's corner is the panel.
// - A section headed "App" lists apps one to a row, the icon (0.144 across) left of the name with its right edge
//   0.032 before it, its centre level with the name's middle. Its icons are checked the same way.
// - The other sections, the suggestions above all, are rows whose text is often just what was typed: never an app.
// A heading not known here (another language, or another section first) is no top hits: nothing in it is taken.

import type { Gray } from "../../pixels.ts"
import { InputError } from "./hid.ts"
import { keyboardLanguage, letters, type Token } from "./pinyin.ts"
import { differs } from "./pointing.ts"

/** Finds one thing on a picture of the screen: its place in thousandths, or undefined when it is not there. */
export type Locator = (frame: Uint8Array, text: string) => Promise<[x: number, y: number] | undefined>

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
  /** Spotlight's search field with the keyboard under it was seen: the search came up, laid out as known here. */
  field: boolean
  /** The names of the apps shown, as read. */
  apps: string[]
  /** The icon of the app asked for, in thousandths of the screen: on a real phone a tap on Maps' name did nothing. */
  spot?: [x: number, y: number]
}

interface Shown extends Line {
  spot: [x: number, y: number]
}

/** The headings of the top hits, compared as `same` makes them. */
const TOP_HITS = new Set(["最佳搜索结果", "tophit", "tophits"])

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

/** What OCR reads Spotlight's magnifying glass as, compared as `same` makes them. */
const GLASS = new Set(["q", "〇", "○", "o"])

/** Spotlight's field with nothing typed shows this, as `same` makes it (iOS's own word for search). */
const PLACEHOLDERS = new Set(["搜索", "搜尋", "search", "検索", "검색"])

/**
 * Spotlight's search field, when the keyboard is up under it: the magnifying glass, read as a sign of its own
 * ("Q", or "〇") at the left margin, with what the field shows after it, between the results and the keyboard.
 * `typed` is what the field shows: what was typed, or its placeholder when nothing was. A letter or digit standing
 * alone at the left of an editor's line is no glass; a field with no keyboard (an app's own search bar, or
 * Spotlight with the keyboard down) takes no keys.
 */
function searchField(tokens: Token[], all: Line[]): (Line & { typed: string }) | undefined {
  if (keyboardLanguage(tokens) === undefined) return undefined
  for (const l of all) {
    if (l.top <= 0.3 || l.bottom >= 0.65 || l.left >= 0.13) continue
    const head = same(l.head)
    // The glass and the placeholder read as one word: "Q搜索".
    const glued = [...head].length > 1 && GLASS.has([...head][0]!) && PLACEHOLDERS.has(same(l.text).slice([...head][0]!.length))
    if (glued) return { ...l, typed: same(l.text).slice([...head][0]!.length) }
    if ([...l.head].length === 1 && GLASS.has(head) && l.text !== l.head) return { ...l, typed: same(l.text.slice(l.head.length)) }
  }
  return undefined
}

/**
 * The state of Spotlight's field on this screen, with the keyboard up under it: `empty` when it shows only its
 * placeholder, the one state in which `open` types; `holding` when it shows something else (an earlier search, or
 * whatever an editor's line holds); undefined when no such field is seen.
 */
export function spotlightField(tokens: Token[]): "empty" | "holding" | undefined {
  const field = searchField(tokens, lines(tokens.filter((t) => t.top > 0.06)))
  return field && (PLACEHOLDERS.has(field.typed) ? "empty" : "holding")
}

const thousandths = (x: number, y: number): [number, number] => [Math.round(x * 1000), Math.round(y * 1000)]

/**
 * Whether the picture has an app's icon centred at (x, y), in fractions of the screen, `half` of the width from
 * its centre to its sides: an opaque rounded square fills its four corners, at 0.78 of that out on both axes,
 * and there it differs from what is just outside it, level with them. A shortcut's circle leaves those corners
 * to the panel behind it; a dark icon on a dark panel is not told apart, and is not taken for an app.
 */
export function iconAt(picture: Gray, x: number, y: number, half: number): boolean {
  const { width, height, data } = picture
  const level = (px: number, py: number) => {
    let sum = 0
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) sum += data[(Math.round(py) + dy) * width + Math.round(px) + dx]!
    return sum / 9
  }
  const [cx, cy, inner, outer] = [x * width, y * height, 0.78 * half * width, 1.25 * half * width]
  if (cx - outer < 1 || cx + outer > width - 2 || cy - inner < 1 || cy + inner > height - 2) return false
  return [-1, 1].every((sx) => [-1, 1].every((sy) => Math.abs(level(cx + sx * inner, cy + sy * inner) - level(cx + sx * outer, cy + sy * inner)) >= 35))
}

/** The apps Spotlight shows on this screen, read off its text and picture, and where `app` is if it is one of them, once. */
export function spotlightApps(tokens: Token[], picture: Gray, app: string): SpotlightApps {
  const all = lines(tokens.filter((t) => t.top > 0.06)) // below the status bar
  const field = searchField(tokens, all)
  if (!field) return { field: false, apps: [] }
  // Only what stands above the search field: the field holds what was typed, and the keyboard is below it.
  const shown = all.filter((l) => l.bottom <= field.top + 0.005)
  if (!shown.length) return { field: true, apps: [] }
  const margin = Math.min(...shown.map((l) => l.left))
  const headings = shown.filter((l) => l.left < margin + 0.015)
  const section = (heading: Line) => {
    const next = headings.find((h) => h.top > heading.top)
    return shown.filter((l) => !headings.includes(l) && l.top > heading.top && (!next || l.top < next.top))
  }

  const apps: Shown[] = []
  for (const heading of headings) {
    const title = same(heading.text)
    if (TOP_HITS.has(title)) {
      // The names under the pictures are the first text of the section at the left half, the height of a
      // picture below the heading. A row's text right under its heading is no picture's name. Smaller text is a
      // document's picture; text on the right half above the names is the folder of a single app.
      const body = section(heading)
      const names = body.filter((l) => l.bottom - l.top >= 0.012 && l.left < 0.5)
      const top = names[0]
      if (!top || top.top - heading.bottom < 0.08 || top.top - heading.bottom > 0.16) continue
      const row = body.filter((l) => l.bottom - l.top >= 0.012 && Math.abs(l.top - top.top) < 0.008).sort((a, b) => a.left - b.left)
      for (const name of row) {
        const middle = (name.left + name.right) / 2
        const over = (l: Line) => l !== name && l.right > middle - 0.08 && l.left < middle + 0.08
        // Text drawn over the place of the picture, or a second line of the name: a document, not an app.
        if (body.some((l) => over(l) && l.bottom <= name.top && l.bottom - l.top < 0.012)) continue
        if (body.some((l) => over(l) && l.top > name.top && l.top - name.bottom < 0.012)) continue
        const centre = name.top - 0.047
        if (iconAt(picture, middle, centre, 0.079)) apps.push({ ...name, spot: thousandths(middle, centre) })
      }
    } else if (/^apps?$/.test(title)) {
      // The rows' names, right of their icons.
      for (const row of section(heading).filter((l) => l.left > margin + 0.1 && l.left < 0.5)) {
        const [x, y] = [row.left - 0.104, (row.top + row.bottom) / 2]
        if (iconAt(picture, x, y, 0.072)) apps.push({ ...row, spot: thousandths(x, y) })
      }
    }
  }

  const asked = same(app)
  const matching = apps.filter((l) => same(l.text) === asked)
  return { field: true, apps: apps.map((l) => l.text), spot: matching.length === 1 ? matching[0]!.spot : undefined }
}

/** One look at the screen: its text, its picture in gray 720 wide, and a thumbnail of 90 x 195 to compare. */
export interface Look {
  tokens: Token[]
  picture: Gray
  thumb: Gray
}

/** What opening an app through Spotlight needs of a phone. */
export interface SpotlightPhone {
  /** The Home Screen, or at least out of the app in front. */
  home(): Promise<void>
  /** One keyboard or pointer command: "key cmd+space", "type maps". */
  input(line: string): Promise<void>
  look(): Promise<Look>
  frame(): Promise<Uint8Array>
  /** A tap at a place in thousandths of the screen. */
  tapAt(x: number, y: number): Promise<void>
  sleep(ms: number): Promise<void>
}

/** A short reason from an error, for a sentence of `open`'s own. */
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * Home, Spotlight, the app's name on the keyboard, then its icon in the results: found by `locate` when a model
 * looks, and otherwise only as `tapApp` finds it.
 *
 * No key that deletes is ever sent: whatever has the keys when this is wrong about the screen keeps its text.
 * Cmd+Space goes only to a screen with no keyboard up. The name is typed only when, right after it, a screen that
 * changed shows Spotlight's field with the keyboard under it and nothing in the field but its placeholder. When
 * the field holds an earlier search, Esc (which clears Spotlight's field, and deletes nothing in an editor) is
 * sent once, and the field has to show its placeholder after it. Anything else: Esc closes what came up, nothing
 * is typed, and an error says so.
 */
export async function openFromSpotlight(phone: SpotlightPhone, app: string, locate?: Locator): Promise<void> {
  // Spotlight takes Latin letters from the keyboard: a name in Latin letters as it is, a Chinese one as its
  // pinyin (Spotlight finds 备忘录 from "beiwanglu" on either keyboard).
  const name = /^[\x20-\x7e]+$/.test(app) ? app : letters(app).replace(/[^A-Za-z0-9 ]/g, "")
  if (!name) throw new InputError(`no keys for the app "${app}"`)
  const refuse = (why: string) => new InputError(`"${app}" was not opened: ${why}. Nothing was typed or tapped; look at the screen`)
  // Cmd+Space brings Spotlight up on the Home Screen only, and one flick may just close a sheet.
  let home: Look | undefined
  for (let attempt = 0; attempt < 3 && !home; attempt++) {
    await phone.home()
    await phone.sleep(1200)
    const before = await phone.look()
    if (keyboardLanguage(before.tokens) !== undefined) continue // a field of the app in front still has the keys
    await phone.input("key cmd+space")
    await phone.sleep(1200)
    let after = await phone.look()
    const came = differs(before.thumb, after.thumb)
    if (!came && keyboardLanguage(after.tokens) === undefined) continue // nothing came up: not on the Home Screen yet
    let field = came ? spotlightField(after.tokens) : undefined
    if (field === "holding") {
      // Spotlight came back with an earlier search: Esc empties its field.
      await phone.input("key esc")
      await phone.sleep(800)
      after = await phone.look()
      field = spotlightField(after.tokens)
    }
    if (field !== "empty") {
      await close(phone)
      throw refuse(
        field === "holding"
          ? "after Cmd+Space a field with the keyboard up still held text after Esc, so it may not be Spotlight's; Esc was sent to close it"
          : "after Cmd+Space no empty Spotlight search field with the keyboard under it was seen; Esc was sent to close what came up",
      )
    }
    home = before
  }
  if (!home) throw refuse("Spotlight did not come up from the Home Screen")
  await phone.input("type " + name)
  await phone.sleep(1800)
  if (!locate) return tapApp(phone, app, home.thumb)
  const spot = await locate(await phone.frame(), `the app icon of "${app}" in the search results`)
  if (spot) await phone.tapAt(...spot)
  else await phone.input("key enter")
}

/** Esc, and once more if a keyboard is still up: Spotlight's first Esc may only empty its field. */
async function close(phone: SpotlightPhone): Promise<void> {
  await phone.input("key esc")
  await phone.sleep(800)
  if (keyboardLanguage((await phone.look()).tokens) !== undefined) await phone.input("key esc")
}

/**
 * Whether a screen still shows Spotlight as it was when its app was tapped: a picture no different, its field
 * with the same text, or any line it showed above the field (a heading, a name) with the same text at the same
 * place. The keyboard going down moves none of those lines, so a screen with the keyboard gone, or changed in its
 * lower part, is not taken for an app by that alone; an app showing one of those words at that very place is
 * taken for Spotlight, and `open` then fails instead of claiming what it did not see.
 */
function stillSpotlight(was: { lines: Line[]; typed?: string; thumb: Gray }, seen: Look): boolean {
  if (!differs(was.thumb, seen.thumb)) return true
  const all = lines(seen.tokens.filter((t) => t.top > 0.06))
  const field = searchField(seen.tokens, all)
  if (field && was.typed !== undefined && field.typed === was.typed) return true
  const kept = was.lines.filter((l) => all.some((n) => same(n.text) === same(l.text) && Math.abs(n.left - l.left) < 0.012 && Math.abs(n.top - l.top) < 0.012))
  return kept.length > 0
}

/**
 * With nobody looking: the app of exactly this name where Spotlight lists apps (`spotlightApps`), tapped once
 * when two readings in a row agree on its place. Done when two looks in a row after the tap are neither
 * Spotlight (`stillSpotlight`) nor the Home Screen `open` started from; otherwise an error says that it tapped
 * once, and what was seen or why nothing could be. Enter is no way in: with the pinyin keyboard up it commits
 * the letters typed instead of opening the first result.
 */
async function tapApp(phone: SpotlightPhone, app: string, home: Gray): Promise<void> {
  const near = (a: [number, number], b: [number, number]) => Math.abs(a[0] - b[0]) <= 15 && Math.abs(a[1] - b[1]) <= 15
  let now: SpotlightApps = { field: false, apps: [] }
  let previous: [number, number] | undefined
  let tapped: { spot: [number, number]; lines: Line[]; typed?: string; thumb: Gray } | undefined
  for (let look = 0; look < 5 && !tapped; look++) {
    if (look) await phone.sleep(600) // the results may still be coming in, or moving
    const seen = await phone.look()
    now = spotlightApps(seen.tokens, seen.picture, app)
    if (now.spot && previous && near(now.spot, previous)) {
      const all = lines(seen.tokens.filter((t) => t.top > 0.06))
      const field = searchField(seen.tokens, all)
      tapped = { spot: now.spot, lines: all.filter((l) => field && l.bottom <= field.top + 0.005), typed: field?.typed, thumb: seen.thumb }
    }
    previous = now.spot // a reading that misses it starts the count again
  }
  if (!tapped) {
    const shown = !now.field
      ? "Spotlight's search field was not seen"
      : previous
        ? "it was not seen in the same place twice in a row"
        : now.apps.length
          ? `the apps Spotlight shows are ${now.apps.map((name) => `"${name}"`).join(", ")}`
          : "Spotlight shows no app"
    throw new InputError(
      `"${app}" was not opened: ${shown}. Nothing was tapped, and Spotlight is left open with the name typed. An app is opened by the name the phone shows under its icon (in the phone's language), and only when Spotlight lists it as an app with its icon; otherwise look at the screen and tap it yourself`,
    )
  }

  const unsure = (what: string) =>
    new InputError(`"${app}" was tapped once on its icon in Spotlight, but the app was not seen to open: ${what}. Do not open it again before looking at the screen`)
  try {
    await phone.tapAt(...tapped.spot)
  } catch (error) {
    throw new InputError(`"${app}": a tap on its icon in Spotlight was sent but may not have arrived (${reason(error)}). Do not open it again before looking at the screen`)
  }
  let opened = 0
  let still = "the screen did not settle"
  for (let check = 0; check < 6 && opened < 2; check++) {
    let seen: Look
    try {
      await phone.sleep(check ? 600 : 1500)
      seen = await phone.look()
    } catch (error) {
      throw unsure(`the screen could not be read after the tap (${reason(error)})`)
    }
    if (stillSpotlight(tapped, seen)) [opened, still] = [0, "Spotlight is still open"]
    else if (!differs(home, seen.thumb)) [opened, still] = [0, "the Home Screen came back"]
    else opened++
  }
  if (opened < 2) throw unsure(still)
}
