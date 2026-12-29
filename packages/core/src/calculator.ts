import type { Token } from "./device/view.ts"

/** A single arithmetic question with an exact integer answer. Never evaluate a fragment of a longer expression. */
export function calculatorAnswer(goal: string): number | undefined {
  const text = goal.normalize("NFKC").trim()
  const match = /^([^\d]*?)(\d+)\s*([+−×*/÷x-])\s*(\d+)([^\d]*)$/i.exec(text)
  if (!match) return
  const [, before, left, op, right, after] = match
  if (/[+−×*/÷.%-]\s*$/.test(before!) || /^\s*[+−×*/÷%-]/.test(after!)) return
  if ((before!.trim() || after!.replace(/[=?.!。？\s]/g, "")) && !/\b(?:calculator|calculate|compute)\b|计算器|计算/i.test(text)) return
  const a = Number(left), b = Number(right)
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return
  const answer = op === "+" ? a + b : op === "-" || op === "−" ? a - b : op === "/" || op === "÷" ? a / b : a * b
  return Number.isSafeInteger(answer) ? answer : undefined
}

/** The large, right-aligned value above the keys. In landscape the scientific keypad starts much higher. */
export function calculatorDisplay(words: Token[], landscape = false): number | undefined {
  const values = words.filter(t => t.right > 0.75 && (landscape
    ? t.top >= 0 && t.bottom < 0.2 && t.bottom - t.top > 0.07
    : t.top > 0.07 && t.bottom < 0.4 && t.bottom - t.top > 0.04))
  if (values.length !== 1) return
  const text = values[0]!.text.normalize("NFKC").trim().replace(/^−/, "-")
  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text)) return
  return Number(text.replaceAll(",", ""))
}
