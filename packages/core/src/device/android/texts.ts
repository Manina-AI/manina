import type { Token } from "../view.ts"

/**
 * The text on an Android screen as the phone's own accessibility tree has it (`uiautomator dump`): exact boxes, and
 * no text recognition needed on the computer. Used where the computer cannot read a picture itself (no Mac helper).
 * Text drawn into a picture (a game, some web pages) is not in it.
 */

const unescape = (text: string) =>
  text.replace(/&(amp|lt|gt|quot|apos|#(\d+));/g, (_, name: string, code?: string) => (code ? String.fromCodePoint(Number(code)) : ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[name]!))

/** Each node's text (or, without text, its content description) with its box in 0..1 of the screen. */
export function parseDump(xml: string): Token[] {
  const nodes = [...xml.matchAll(/<node\b([^>]*?)\/?>/g)].map((m) => m[1]!)
  const attr = (node: string, name: string) => unescape(new RegExp(`\\b${name}="([^"]*)"`).exec(node)?.[1] ?? "")
  const box = (node: string) => /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(attr(node, "bounds"))?.slice(1).map(Number) as [number, number, number, number] | undefined
  let [width, height] = [0, 0]
  for (const node of nodes) {
    const b = box(node)
    if (b) [width, height] = [Math.max(width, b[2]), Math.max(height, b[3])]
  }
  if (!width || !height) return []
  const tokens: Token[] = []
  const seen = new Set<string>()
  for (const node of nodes) {
    const text = (attr(node, "text") || attr(node, "content-desc")).trim()
    const b = box(node)
    if (!text || !b || b[2] <= b[0] || b[3] <= b[1]) continue
    const key = `${text}@${b.join(",")}`
    if (seen.has(key)) continue
    seen.add(key)
    const clamp = (v: number) => Math.max(0, Math.min(1, v))
    tokens.push({ text, left: clamp(b[0] / width), top: clamp(b[1] / height), right: clamp(b[2] / width), bottom: clamp(b[3] / height) })
  }
  return tokens
}
