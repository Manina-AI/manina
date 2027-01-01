// Long lines of plain text, broken between words where a terminal would break them anywhere.

/** One piece a line can break before, with the spaces ahead of it: a word, or a Chinese, Japanese or Korean character with the punctuation that closes it. */
const PIECE = /(\s*)([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}][，。、！？：；）」』”’]*|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])\S)+)/gu

/**
 * `line` in rows of `columns` cells, what goes on standing `hang` cells in. Spaces inside a row stay as they are. A
 * word longer than a row (an address, a path) is left whole, so that it can be copied.
 */
export function fold(line: string, columns: number, hang = 0): string[] {
  const rows: string[] = []
  let row = ""
  let begun = false
  for (const [, space = "", piece = ""] of line.matchAll(PIECE)) {
    if (begun && Bun.stringWidth(row + space + piece) > columns) {
      rows.push(row)
      row = " ".repeat(hang) + piece
    } else row += space + piece
    begun = true
  }
  return [...rows, row]
}

/** `line` cut to `columns` cells, with … where it was cut. */
export function cut(line: string, columns: number): string {
  if (Bun.stringWidth(line) <= columns) return line
  let kept = ""
  for (const letter of line) {
    if (Bun.stringWidth(kept + letter) >= columns) break
    kept += letter
  }
  return kept.trimEnd() + "…"
}

/** Where what goes on from a line stands: under its text at `at`, unless that leaves less than half the width. */
export const hanging = (at: number, columns: number, otherwise: number): number => (at <= columns / 2 ? at : otherwise)

/**
 * The commands' usage in `columns`: what each does wraps under itself. Once a line had to be broken, the lines
 * that go on from it follow in the same paragraph, so that no row is left with one word; a line that ends in a
 * closing bracket ended what it said, and the next starts a row.
 */
export function foldUsage(text: string, columns: number): string {
  const out: string[] = []
  let entry: { start: number; at: number; hang: number; named: boolean; flows: boolean } | undefined
  for (const line of text.split("\n")) {
    const start = line.search(/\S/)
    if (start < 0) {
      entry = undefined
      out.push("")
      continue
    }
    // An entry is a command, two spaces or more, and what it does; or a numbered step.
    const head = /^\s*(?:\d+\.\s+|\S.*?\s{2,})(?=\S)/.exec(line)?.[0].length
    if (entry && head === undefined && start >= 4 && (start > entry.start || start === entry.at)) {
      // What a command does, under it: the first such line says where.
      if (entry.named) entry = { start: entry.start, at: start, hang: hanging(start, columns, entry.start + 4), named: false, flows: false }
      const rows: string[] = entry.flows ? fold(`${out.pop()} ${line.trim()}`, columns, entry.hang) : fold(" ".repeat(Math.min(start, entry.hang)) + line.trim(), columns, entry.hang)
      entry.flows = (entry.flows || rows.length > 1) && !line.endsWith(")")
      out.push(...rows)
      continue
    }
    const at = head ?? start
    const named = head === undefined && start < 4
    const hang = named ? start + 4 : hanging(at, columns, start + 4)
    const rows = fold(line, columns, hang)
    entry = { start, at, hang, named, flows: rows.length > 1 && !line.endsWith(")") }
    out.push(...rows)
  }
  return out.join("\n")
}
