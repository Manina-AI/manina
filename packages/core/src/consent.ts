import type { Token } from "./device/view.ts"

/**
 * An app's or the system's first-launch consent sheet (App Store's "Personalised Ads", the analytics question): a run
 * goes on from it with the answer that shares least, as a person would, rather than stopping for it. Account,
 * payment, location and terms prompts are not here, and a screen that mentions one is never answered.
 */
const SHEETS: { sheet: RegExp; answers: string[] }[] = [
  { sheet: /personali[sz]ed ads/i, answers: ["not now", "don't turn on", "turn off personalised ads", "turn off personalized ads", "continue"] },
  { sheet: /share (?:iphone )?analytics|help (?:apple )?improve/i, answers: ["don't share", "not now"] },
]
const ACCOUNT = /sign in|password|payment method|billing|credit card|terms (?:and|&) conditions/i

/** Where to tap on `tokens` (fractions of the screen, the middle of the button) to answer a known consent sheet, and what it says; undefined for any other screen. */
export function consentSheet(tokens: Token[]): { label: string; x: number; y: number } | undefined {
  const all = tokens.map((t) => t.text).join(" ")
  if (ACCOUNT.test(all)) return undefined
  const known = SHEETS.find((s) => s.sheet.test(all))
  if (!known) return undefined
  for (const answer of known.answers) {
    const button = tokens.find((t) => t.top > 0.3 && t.text.trim().replace(/[’‘]/g, "'").toLowerCase() === answer)
    if (button) return { label: button.text.trim(), x: (button.left + button.right) / 2, y: (button.top + button.bottom) / 2 }
  }
  return undefined
}
