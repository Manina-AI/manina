// One line of a terminal drawn over itself: how far a download is, or what is being waited for. It is gone once
// there is something to say, so that only results stay on the screen.

import { dim, hue, named, rainbow } from "./theme.ts"

export interface Amount {
  got: number
  /** Not known when the server does not say: the amount is shown without a bar. */
  total?: number
  /** Bytes a second. */
  rate?: number
}

const BAR = 24
const MB = 2 ** 20
const size = (bytes: number) => (bytes < 10 * MB ? (bytes / MB).toFixed(1) : String(Math.round(bytes / MB)))

/** The line for `label` in `columns`: what does not fit goes, the speed first, then the amount, then the bar. */
export function barLine(label: string, { got, total, rate }: Amount, columns = 80): string {
  const speed = rate ? `${size(rate)} MB/s` : ""
  const amount = total ? `${size(got)}/${size(total)} MB` : `${size(got)} MB`
  const part = total ? Math.min(1, got / total) : undefined
  const percent = part === undefined ? "" : `${Math.floor(part * 100)}%`.padStart(4)
  // Of the pieces after the label, each with the two spaces before it; the last column stays free, so nothing wraps.
  const room = columns - 1
  let bar = part === undefined ? 0 : BAR
  let after = [amount, speed].filter(Boolean)
  const width = () => label.length + (bar ? bar + 2 : 0) + (percent ? percent.length + 1 : 0) + after.reduce((sum, text) => sum + text.length + 2, 0)
  while (after.length && width() > room) after = after.slice(0, -1)
  if (width() > room) bar = 0
  if (width() > room) return label.slice(0, Math.max(0, room))
  const full = part === undefined ? 0 : Math.round(part * bar)
  const drawn = bar ? "  " + rainbow(bar).slice(0, full).map((hex) => hue(hex)("━")).join("") + dim("─".repeat(bar - full)) : ""
  return named(label) + drawn + (percent && ` ${percent}`) + after.map((text) => "  " + dim(text)).join("")
}

/** How a download is followed: `at` as bytes come. */
export interface Progress {
  at(got: number, total?: number): void
}

/** The whole of an answer, `progress` told as it comes. */
export async function received(res: Response, progress?: Progress): Promise<Buffer> {
  const total = Number(res.headers.get("content-length")) || undefined
  const chunks: Uint8Array[] = []
  let got = 0
  for await (const chunk of res.body ?? []) {
    chunks.push(chunk)
    got += chunk.length
    progress?.at(got, total)
  }
  return Buffer.concat(chunks)
}

/** Draws `label` with a bar through `draw`, ten times a second at most; the speed is the mean since the start. */
export function downloading(label: string, draw: (line: string) => void, columns: () => number | undefined, now: () => number = () => performance.now()): Progress {
  const began = now()
  let drawn = -Infinity
  return {
    at(got, total) {
      const time = now()
      if (time - drawn < 100 && got !== total) return
      drawn = time
      const seconds = (time - began) / 1000
      draw(barLine(label, { got, total, rate: seconds > 0.5 ? got / seconds : undefined }, columns()))
    },
  }
}
