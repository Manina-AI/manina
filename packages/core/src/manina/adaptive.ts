import { planLines } from "../act.ts"

export function predictionMode(env: Record<string, string | undefined> = process.env) {
  return env.MANINA_ACT_PREDICT ?? "adaptive"
}

const field = /\b(?:search (?:field|bar|box)|(?:text|input|address) (?:field|box|bar))\b|\u641c\u7d22\u6846|\u641c\u7d22\u680f|\u8f93\u5165\u6846/i
const type = /^(?:(?:type|enter|input)\s|\u8f93\u5165|\u952e\u5165)/i
const compound = /\b(?:search for|fill (?:in|out)|calculate|compute|dial (?:the )?number)\b|\bsearch\s*["'\u201c][^"'\u201d]+|\d\s*[+*/\xd7\xf7\u2212-]\s*\d|\u641c\u7d22[\u201c\u300c"]|\u4f9d\u6b21\u6309|\u586b\u5199\u8868\u5355/i
const key = /^(?:tap|press|hit|click|\u6309|\u70b9\u51fb)\s*(?:the )?["'\u201c\u300c]?(?:[0-9a-z+*/=\xd7\xf7\u2212-]|AC|CE|equals|plus|minus)["'\u201d\u300d]?(?: (?:button|key))?[.\u3002]?$/i
const control = /\b(?:checkbox|radio button|switch|toggle|slider)\b|\u590d\u9009\u6846|\u5f00\u5173|\u6ed1\u5757/i
const dismiss = /\b(?:dismiss|close|cancel|skip)\b|\u5173\u95ed|\u53d6\u6d88|\u8df3\u8fc7/i
const modal = /\b(?:dialogs?|modals?|pop-?ups?|prompts?|sheets?|alerts?)\b|\u5f39\u7a97|\u5f39\u6846|\u5bf9\u8bdd\u6846/i

/** Prefer the first unfinished instruction to a later input mentioned in the goal. */
export function adaptivePrediction(goal: string, plan: string, done: number[]): boolean {
  const [step, next = ""] = planLines(plan).filter((_, i) => !done.includes(i + 1))
  if (plan && (!step || !next)) return false
  const now = step ?? goal
  if (/^(?:open\b|launch\b|\u6253\u5f00|\u542f\u52a8)/i.test(now)) return false
  if (compound.test(now) || (!step && (type.test(goal) || field.test(goal)))) return true
  if (key.test(now) && key.test(next)) return true
  if (control.test(now) && control.test(next)) return true
  if (dismiss.test(now) && (dismiss.test(next) || (modal.test(now) && /\b(?:all|both|each|then)\b|\u6240\u6709|\u4f9d\u6b21/i.test(now)))) return true
  return type.test(next) && (field.test(now) || /^(?:tap\b|click\b|focus\b|\u70b9\u51fb|\u8f7b\u70b9)/i.test(now))
}
