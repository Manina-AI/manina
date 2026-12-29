import type { Point } from "./act.ts"
import type { Token } from "./device/view.ts"
import type { Instruction } from "./learned.ts"
import type { Located } from "./manina/client.ts"
import type { Shot } from "./shot.ts"

type Locate = (text: string) => Promise<Located>
const strong = (a: Located) => a.on_screen === true && Number.isFinite(a.present_prob) && a.present_prob >= 0.95 && a.present_prob <= 1

function confirms(words: Token[], label: string, p: Point, shot: Shot) {
  const x = p.x / shot.width, y = p.y / shot.height
  const hits = words.filter(w => w.text.trim() === label && w.left <= x && x < w.right && w.top <= y && y < w.bottom)
  return hits.length === 1
}

function digit(step?: Instruction) {
  return step?.kind === "reflex_locate" && step.op === "TAP" && !step.final && !step.requires_approval &&
    step.self_check?.passed === true && /^[1-9]$/.test(step.what ?? "") ? step.what : undefined
}

/** A digit sequence on the calculator only. Every new picture must still agree with the grid. */
export class Controls {
  private grid?: { seven: Point; equals: Point; w: number; h: number }
  private heading?: { text: string; point: Point }

  async next(app: string, steps: Instruction[], at: number, shot: Shot, read: () => Promise<Token[] | undefined>, locate: Locate) {
    const step = steps[at]!
    const key = digit(step)
    if (process.env.MANINA_FLOW_KEYPAD === "1" && /^(calculator|计算器)$/i.test(app) && key && shot.width < shot.height) {
      const words = await read()
      if (!words?.length) return
      if (!this.grid && digit(steps[at + 1]) && digit(steps[at + 2])) {
        const seven = await locate("the 7 key")
        if (!strong(seven)) return
        const equals = await locate("the = key")
        if (!strong(equals)) return
        this.grid = { seven: seven.point, equals: equals.point, w: shot.width, h: shot.height }
      }
      const grid = this.grid
      if (!grid) return
      const { seven, equals, w, h } = grid
      const dx = (equals.x - seven.x) / 3, dy = (equals.y - seven.y) / 3
      if (w !== shot.width || h !== shot.height || dx < w * .17 || dx > w * .3 || dy < h * .07 || dy > h * .18 ||
          !confirms(words, "7", seven, shot) || !confirms(words, "=", equals, shot)) {
        this.grid = undefined
        return
      }
      const i = "789 456 123".indexOf(key)
      const point = { x: Math.round(seven.x + dx * (i % 4)), y: Math.round(seven.y + dy * Math.floor(i / 4)) }
      if (confirms(words, key, point, shot)) return { op: "TAP", point }
    } else this.grid = undefined

    if (process.env.MANINA_FLOW_SCROLL !== "1" || step.op !== "SWIPE_UP" || !/^(settings|设置)$/i.test(app)) return
    let end = at
    while (steps[end]?.op === "SWIPE_UP" && !steps[end]?.final && !steps[end]?.requires_approval) end++
    const target = steps[end]?.what
    if (!target || end === at || end - at > 5 || steps[end]?.kind !== "reflex_locate") return
    const words = await read()
    if (!words?.length) return
    const titles = words.filter(t => t.top < .2 && t.text.trim() === app)
    if (titles.length !== 1) return
    if (!this.heading && end - at >= 2) {
      const title = await locate(app)
      if (!strong(title)) return
      this.heading = { text: app, point: title.point }
    }
    if (!this.heading || !confirms(words, this.heading.text, this.heading.point, shot)) return
    // Stop scrolling as soon as the target appears. The service must still locate it before a tap.
    if (words.some(t => t.text.trim() === target)) return { skip: end }
    return { op: "SWIPE_UP" }
  }
}
