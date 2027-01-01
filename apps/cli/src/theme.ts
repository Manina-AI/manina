// Every colour the CLI shows, in one place, taken from manina.ai: black and white with grey between, the rainbow as
// the one accent, and four colours that are signals (acting, the person's turn, done, broken). Components ask here
// and never write a colour themselves: what they get are functions that wrap text in the terminal's codes.
//
// Colour is optional everywhere: with NO_COLOR, FORCE_COLOR=0 or TERM=dumb nothing is coloured, and every state
// still has a mark or a word of its own.

/** The site's own colours (site/src/styles/global.css, rainbow.css). */
export const brand = {
  ink: "#0a0a0a",
  paper: "#ffffff",
  board: "#c7c7c4",
  muted: "#6b6b6b",
  line: "#d9d9d6",
  rainbow: ["#ff7a59", "#ffb020", "#22c38e", "#3a8dff", "#7c5cff", "#ff4f9a"],
} as const

/**
 * The signals. `hex` for a terminal that takes it (it is brought down to 256 or 16 colours where needed),
 * `ansi` for plain text output, which only ever uses the 16 basic colours.
 */
export const tone = {
  /** Manina is doing something. */
  act: { hex: "#ff7a59", ansi: 35 },
  /** It is the person's turn: a question, a confirmation. */
  turn: { hex: "#ffb020", ansi: 33 },
  good: { hex: "#22c38e", ansi: 32 },
  bad: { hex: "#ff4f5e", ansi: 31 },
  info: { hex: "#3a8dff", ansi: 34 },
  accent: { hex: "#7c5cff", ansi: 35 },
} as const
export type Tone = keyof typeof tone

/** Greys that read on a dark and on a light terminal alike: borders and rules, then secondary marks. */
export const gray = { border: "#7a7a77", soft: "#9a9a97" } as const

type Env = Record<string, string | undefined>

/** Nobody asked for no colour (https://no-color.org: set and not empty). */
export const colorAllowed = (env: Env = process.env): boolean =>
  !env.NO_COLOR && env.TERM !== "dumb" && env.FORCE_COLOR !== "0" && env.FORCE_COLOR !== "false"

/** How many colours the terminal shows: every colour, 256, the basic 16, or none. */
export function colorDepth(env: Env = process.env): "full" | "256" | "16" | "none" {
  if (!colorAllowed(env)) return "none"
  if (env.FORCE_COLOR === "3" || /^(truecolor|24bit)$/i.test(env.COLORTERM ?? "")) return "full"
  if (/^(iTerm\.app|WezTerm|ghostty|vscode)$/.test(env.TERM_PROGRAM ?? "") || /direct|kitty|ghostty/.test(env.TERM ?? "")) return "full"
  if (/256/.test(env.TERM ?? "") || env.FORCE_COLOR === "2") return "256"
  return "16"
}

const depth = colorDepth()
const rgb = (hex: string) => [1, 3, 5].map((p) => Number.parseInt(hex.slice(p, p + 2), 16)) as [number, number, number]

/** The SGR parameters for `hex` as a foreground colour at a depth (add 10 for the background). */
export function sgr(hex: string, at = depth): string {
  const [r, g, b] = rgb(hex)
  if (at === "full") return `38;2;${r};${g};${b}`
  if (at === "256") {
    const step = (v: number) => Math.round((v / 255) * 5)
    if (r === g && g === b && r > 8 && r < 248) return `38;5;${232 + Math.round(((r - 8) / 247) * 24)}`
    return `38;5;${16 + 36 * step(r) + 6 * step(g) + step(b)}`
  }
  const value = Math.round((Math.max(r, g, b) / 255) * 2)
  const code = 30 + ((Math.round(b / 255) << 2) | (Math.round(g / 255) << 1) | Math.round(r / 255))
  return String(value === 2 ? code + 60 : value === 0 ? 30 : code)
}
const bgSgr = (hex: string) => sgr(hex).replace(/^(\d+)/, (code) => String(Number(code) + 10))

/** Text in a colour: as it is when colour is off. */
export const hue = (hex: string) => (text: string) => (depth === "none" ? text : `\x1b[${sgr(hex)}m${text}\x1b[39m`)
/** Text in a signal's colour. */
export const signal = (name: Tone) => hue(tone[name].hex)
/** A chip: black on a colour, or reversed when colour is off. */
export const chip = (hex: string) => (text: string) => (depth === "none" ? inverse(text) : `\x1b[${bgSgr(hex)};30m${text}\x1b[39;49m`)
export const bold = (text: string) => `\x1b[1m${text}\x1b[22m`
export const dim = (text: string) => `\x1b[2m${text}\x1b[22m`
export const inverse = (text: string) => `\x1b[7m${text}\x1b[27m`
/** Borders and rules. */
export const rule = (text: string) => dim(hue(gray.border)(text))

/** The rainbow at `at` (0 to 1), blended between its stops. */
export function rainbowAt(at: number): string {
  const stops = brand.rainbow
  const x = Math.max(0, Math.min(1, at)) * (stops.length - 1)
  const i = Math.min(stops.length - 2, Math.floor(x))
  const [a, b] = [stops[i]!, stops[i + 1]!].map((hex) => [1, 3, 5].map((p) => Number.parseInt(hex.slice(p, p + 2), 16)))
  return "#" + a!.map((v, k) => Math.round(v + (b![k]! - v) * (x - i)).toString(16).padStart(2, "0")).join("")
}

/** `count` colours along the rainbow, one per column of something `count` wide. */
export const rainbow = (count: number): string[] => Array.from({ length: count }, (_, n) => rainbowAt(count < 2 ? 0 : n / (count - 1)))

/** A word with each letter a step along the rainbow. */
export const inRainbow = (word: string): string => rainbow(word.length).map((hex, n) => hue(hex)(word[n]!)).join("")

/** The first "manina" in `text`, its name and not a part of another word, in the rainbow. */
export const named = (text: string): string => text.replace(/\bmanina\b/, inRainbow)
