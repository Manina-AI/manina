// Draws the Manina character (site/src/components/manina-ai/illustrations/Mascot.astro) for the terminal and
// writes apps/cli/src/tui/mascot-art.ts. Run it again only when the character changes:
//
//   bun apps/cli/scripts/mascot.ts   (needs rsvg-convert, ImageMagick and chafa: brew install librsvg imagemagick chafa)
//
// The site's drawing is redrawn on a 14 x 14 grid, so every eye and the rim fall on whole pixels, then made 8 times
// larger without smoothing, so chafa has nothing to blur: each half cell (▀ ▄) is one pixel. What chafa writes is
// then read back cell by cell and written again plainly: the left half mirrored (its threshold picks the corners a
// little differently on each side), and no reversed cells (some terminals leave a seam around those).

import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const SIZE = 14
/** Eyes open, half shut, shut: the frames of a blink. Rows of the grid where the eyes start, and how tall. */
const FRAMES = { open: [4, 4], half: [5, 2], shut: [6, 1] } as const
const DEPTHS = { full: "full", x256: "256" } as const

const svg = ([y, h]: readonly [number, number]) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" width="${SIZE * 20}" height="${SIZE * 20}">
<rect width="${SIZE}" height="${SIZE}" rx="3.2" fill="#c7c7c4"/>
<rect x="1" y="1" width="${SIZE - 2}" height="${SIZE - 2}" rx="2.6" fill="#0a0a0a"/>
<rect x="4" y="${y}" width="2" height="${h}" rx="0.6" fill="#fff"/>
<rect x="8" y="${y}" width="2" height="${h}" rx="0.6" fill="#fff"/>
</svg>`

function run(cmd: string[]): string {
  const done = Bun.spawnSync(cmd)
  if (done.exitCode !== 0) throw new Error(`${cmd[0]} failed: ${done.stderr.toString()}`)
  return done.stdout.toString()
}

/** A colour as chafa wrote it, "2;R;G;B" or "5;N"; undefined is the terminal's own background. */
type Cell = { top?: string; bottom?: string }

/** chafa's rows read back as the colour of each half cell. */
function cells(ansi: string): Cell[][] {
  return ansi
    .replace(/\x1b\[\?25[lh]/g, "")
    .split("\n")
    .filter((row) => row.trim())
    .map((row) => {
      let fg: string | undefined, bg: string | undefined, reversed = false
      const out: Cell[] = []
      for (const [, sgr, char] of row.matchAll(/\x1b\[([\d;]*)m|(.)/gsu)) {
        if (sgr !== undefined) {
          const p = sgr.split(";")
          for (let i = 0; i < p.length; i++) {
            const n = p[i] || "0"
            if (n === "0") [fg, bg, reversed] = [undefined, undefined, false]
            else if (n === "7") reversed = true
            else if (n === "39") fg = undefined
            else if (n === "49") bg = undefined
            else if (n === "38" || n === "48") {
              const color = p[i + 1] === "2" ? p.slice(i + 1, i + 5).join(";") : p.slice(i + 1, i + 3).join(";")
              i += p[i + 1] === "2" ? 4 : 2
              if (n === "38") fg = color
              else bg = color
            }
          }
          continue
        }
        // Reversed, the glyph takes the background's colour and the rest of the cell the foreground's.
        const [ink, paper] = reversed ? [bg, fg] : [fg, bg]
        out.push(char === "▄" ? { top: paper, bottom: ink } : char === "▀" ? { top: ink, bottom: paper } : char === "█" ? { top: ink, bottom: ink } : { top: paper, bottom: paper })
      }
      return out
    })
}

const mirrored = (rows: Cell[][]) => rows.map((row) => [...row.slice(0, SIZE / 2), ...row.slice(0, SIZE / 2).reverse()])

/** Cells as text: one glyph and at most two colours each, nothing reversed. */
function written(rows: Cell[][]): string[] {
  return rows.map(
    (row) =>
      row
        .map(({ top, bottom }) => {
          if (!top && !bottom) return "\x1b[0m "
          if (top === bottom) return `\x1b[0;38;${top}m█`
          if (!bottom) return `\x1b[0;38;${top}m▀`
          if (!top) return `\x1b[0;38;${bottom}m▄`
          return `\x1b[0;38;${top};48;${bottom}m▀`
        })
        .join("") + "\x1b[0m",
  )
}

/** Lines only, for a terminal without colour: the light parts (rim and eyes) drawn, the dark face left empty. */
function lines(rows: Cell[][]): string[] {
  const light = (color?: string) => (color ? color.split(";").slice(1, 4).map(Number).reduce((a, b) => a + b, 0) / 3 > 100 : false)
  return rows.map((row) =>
    row
      .map(({ top, bottom }) => {
        const [t, b] = [light(top), light(bottom)]
        return t && b ? "█" : t ? "▀" : b ? "▄" : " "
      })
      .join(""),
  )
}

const dir = mkdtempSync(join(tmpdir(), "manina-mascot-"))
const art: Record<string, Record<string, string[]>> = { full: {}, x256: {}, mono: {} }
try {
  for (const [frame, eyes] of Object.entries(FRAMES)) {
    const [file, big, png] = ["svg", "big.png", "png"].map((ext) => join(dir, `${frame}.${ext}`)) as [string, string, string]
    writeFileSync(file, svg(eyes))
    run(["rsvg-convert", file, "-o", big])
    run(["magick", big, "-filter", "point", "-resize", `${SIZE}x${SIZE}`, "-channel", "A", "-threshold", "50%", "+channel", "-filter", "point", "-resize", `${SIZE * 8}x${SIZE * 8}`, png])
    for (const [name, colors] of Object.entries(DEPTHS)) {
      const read = mirrored(cells(run(["chafa", "--polite", "on", "--format", "symbols", "--symbols", "vhalf", "--size", `${SIZE}x${SIZE / 2}`, "--colors", colors, "--dither", "none", "-t", "0.5", png])))
      art[name]![frame] = written(read)
      if (name === "full") art.mono![frame] = lines(read)
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}

const target = join(import.meta.dir, "../src/tui/mascot-art.ts")
writeFileSync(
  target,
  `// Made by apps/cli/scripts/mascot.ts from the site's character: do not edit by hand. ${SIZE / 2} rows of ${SIZE}
// half-block cells per frame, as every colour (full), as 256 colours (x256), and as lines only, for a terminal without
// colour (mono).
export const MASCOT = ${JSON.stringify(art, null, 2)} as const
`,
)
console.log(`wrote ${target}`)
