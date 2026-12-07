// What the interface shows before anything has been done: the name in the site's rainbow, the version and the
// phone. It goes once a task starts or a command answers. One narrower than the name gets it on one line.
//
// The character from manina.ai is kept for /hi (Hello), which /help does not list. A terminal without colour gets
// it in lines.

import { Box, Text } from "ink"
import { useEffect, useState } from "react"
import { colorDepth, gray, ink, rainbow, signal } from "../theme.ts"
import { MASCOT } from "./mascot-art.ts"

/** The name drawn in pixels is 27 cells wide: narrower than this, it goes on one line. */
export const SPLASH_COLUMNS = 32
const ART = { full: MASCOT.full, "256": MASCOT.x256, "16": MASCOT.mono, none: MASCOT.mono }[colorDepth()]

/** A blink: shut for a moment every few seconds, with a half-shut frame each way. */
const BLINK: { frame: keyof typeof MASCOT.full; ms: number }[] = [
  { frame: "open", ms: 3200 },
  { frame: "half", ms: 70 },
  { frame: "shut", ms: 110 },
  { frame: "half", ms: 70 },
  { frame: "open", ms: 1800 },
  { frame: "half", ms: 70 },
  { frame: "shut", ms: 110 },
  { frame: "half", ms: 70 },
]

export function Mascot({ still = false }: { still?: boolean }) {
  const [at, setAt] = useState(0)
  useEffect(() => {
    if (still) return
    const timer = setTimeout(() => setAt((n) => (n + 1) % BLINK.length), BLINK[at]!.ms)
    return () => clearTimeout(timer)
  }, [at, still])
  return <Text>{ART[BLINK[at]!.frame].join("\n")}</Text>
}

// "Manina" drawn in pixels, two to a cell (▀ ▄ █): six pixels tall, so three rows.
const GLYPHS: Record<string, string[]> = {
  M: ["#...#", "##.##", "#.#.#", "#...#", "#...#", "#...#"],
  a: ["....", "....", ".###", "#..#", "#..#", ".###"],
  n: ["....", "....", "###.", "#..#", "#..#", "#..#"],
  i: ["#", ".", "#", "#", "#", "#"],
}

/** The pixels of `word`, a column of space between letters. */
function pixels(word: string): boolean[][] {
  const rows = Array.from({ length: 6 }, () => [] as boolean[])
  ;[...word].forEach((letter, n) => GLYPHS[letter]!.forEach((line, y) => rows[y]!.push(...(n ? [false] : []), ...[...line].map((p) => p === "#"))))
  return rows
}

/** The name, in the rainbow from left to right. */
export function Wordmark({ word = "Manina" }: { word?: string }) {
  const px = pixels(word)
  const colors = rainbow(px[0]!.length)
  const cell = (top?: boolean, bottom?: boolean) => (top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " ")
  return (
    <Box flexDirection="column" flexShrink={0}>
      {[0, 2, 4].map((y) => (
        <Text key={y}>
          {px[y]!.map((top, x) => (
            <Text key={x} color={ink(colors[x]!)}>
              {cell(top, px[y + 1]![x])}
            </Text>
          ))}
        </Text>
      ))}
    </Box>
  )
}

/** The name on one line, for a narrow terminal: each letter a step along the rainbow. */
export function WordmarkLine({ word = "Manina" }: { word?: string }) {
  const colors = rainbow(word.length)
  return (
    <Text bold>
      {[...word].map((letter, n) => (
        <Text key={n} color={ink(colors[n]!)}>
          {letter}
        </Text>
      ))}
    </Text>
  )
}

export interface SplashProps {
  version: string
  columns: number
  /** The phone, once the server has said; "no phone" when there is none. */
  phone?: string
  /** No provider is connected: tasks cannot start until /login. */
  unconnected?: boolean
}

export function Splash({ version, columns, phone, unconnected }: SplashProps) {
  const found = phone !== undefined && phone !== "no phone" && !phone.includes(":")
  const where = (
    <Text wrap="truncate-end">
      <Text dimColor>v{version}</Text>
      <Text color={ink(gray.border)}>{"  ·  "}</Text>
      {phone === undefined ? (
        <Text dimColor>looking for a phone…</Text>
      ) : (
        <>
          <Text color={found ? signal("good") : ink(gray.soft)}>{found ? "●" : "○"}</Text> <Text dimColor={!found}>{phone}</Text>
        </>
      )}
    </Text>
  )
  const next = (
    <Text wrap="truncate-end">
      {unconnected ? (
        <>
          <Text color={signal("turn")}>▌</Text> Nothing is connected yet: <Text bold>/login</Text>
        </>
      ) : (
        <>
          <Text dimColor>Type a goal, or</Text> <Text bold>/help</Text>
        </>
      )}
    </Text>
  )
  if (columns < SPLASH_COLUMNS)
    return (
      <Box flexDirection="column" paddingX={2} marginBottom={1}>
        <WordmarkLine />
        {where}
        {next}
      </Box>
    )
  return (
    <Box flexDirection="column" paddingX={2} marginBottom={1}>
      <Wordmark />
      <Text dimColor>The first opencode for phone use</Text>
      <Text> </Text>
      {where}
      {next}
    </Box>
  )
}

/** /hi: the character, blinking, says hello for a moment. */
export function Hello() {
  return (
    <Box paddingX={2} marginBottom={1}>
      <Mascot />
      {/* As tall as the drawing (seven rows) from its third row, so nothing is centred: half a row would be lost. */}
      <Box flexDirection="column" marginLeft={3} marginTop={2} flexShrink={1}>
        <Text bold>
          Hi, I am <WordmarkLine />.
        </Text>
        <Text dimColor>Give me a goal and I will do it on your phone.</Text>
      </Box>
    </Box>
  )
}
