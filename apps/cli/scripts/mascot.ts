// Draws the Manina character (site/src/components/manina-ai/illustrations/Mascot.astro) for the terminal and
// writes apps/cli/src/tui/mascot-art.ts. Run it again only when the character changes:
//
//   bun apps/cli/scripts/mascot.ts   (needs rsvg-convert, ImageMagick and chafa: brew install librsvg imagemagick chafa)
//
// The site's drawing is redrawn on a 20 x 20 grid, so every eye and the rim fall on whole pixels, then made
// 8 times larger without smoothing, so chafa has nothing to blur: each half cell (▀ ▄) is one pixel.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

/** Eyes open, half shut, shut: the frames of a blink. Rows of the grid where the eyes start, and how tall. */
const FRAMES = { open: [7, 5], half: [8, 3], shut: [9, 1] } as const
const DEPTHS = { full: "full", x256: "256", mono: "none" } as const

const svg = ([y, h]: readonly [number, number]) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="400" height="400">
<rect width="20" height="20" rx="4.6" fill="#c7c7c4"/>
<rect x="1" y="1" width="18" height="18" rx="3.8" fill="#0a0a0a"/>
<rect x="5" y="${y}" width="3" height="${h}" rx="1.2" fill="#fff"/>
<rect x="12" y="${y}" width="3" height="${h}" rx="1.2" fill="#fff"/>
</svg>`

function run(cmd: string[]): string {
  const done = Bun.spawnSync(cmd)
  if (done.exitCode !== 0) throw new Error(`${cmd[0]} failed: ${done.stderr.toString()}`)
  return done.stdout.toString()
}

const dir = mkdtempSync(join(tmpdir(), "manina-mascot-"))
const art: Record<string, Record<string, string[]>> = {}
try {
  for (const [frame, eyes] of Object.entries(FRAMES)) {
    const [file, big, png] = ["svg", "big.png", "png"].map((ext) => join(dir, `${frame}.${ext}`)) as [string, string, string]
    writeFileSync(file, svg(eyes))
    run(["rsvg-convert", file, "-o", big])
    run(["magick", big, "-filter", "point", "-resize", "20x20", "-channel", "A", "-threshold", "50%", "+channel", "-filter", "point", "-resize", "160x160", png])
    for (const [name, colors] of Object.entries(DEPTHS)) {
      const out = run(["chafa", "--polite", "on", "--format", "symbols", "--symbols", name === "mono" ? "vhalf+space+solid" : "vhalf", "--size", "20x10", "--colors", colors, "--dither", "none", "-t", "0.5", png])
      const rows = out.replace(/\x1b\[\?25[lh]/g, "").split("\n").filter((row) => row.trim())
      // Lines only: chafa's threshold picks the corners a little differently on each side; the left half, mirrored,
      // is the character as drawn (▀ ▄ █ and space look the same mirrored).
      ;(art[name] ??= {})[frame] = name === "mono" ? rows.map((row) => [...row.padEnd(20).slice(0, 10)].join("") + [...row.padEnd(20).slice(0, 10)].reverse().join("")) : rows
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}

const target = join(import.meta.dir, "../src/tui/mascot-art.ts")
writeFileSync(
  target,
  `// Made by apps/cli/scripts/mascot.ts from the site's character: do not edit by hand. Ten rows of twenty half-block cells per
// frame, as every colour (full), as 256 colours (x256), and as lines only, for a terminal without colour (mono).
export const MASCOT = ${JSON.stringify(art, null, 2)} as const
`,
)
console.log(`wrote ${target}`)
