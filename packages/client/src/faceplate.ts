// How a task is set out for a person, the same in the terminal interface and in the page in a browser: the plan as
// numbered rows, one action as verb, target and time, the ending as a mark and a word.

import type { RunResult, RunStatus, Step } from "@manina/contracts"
import { printable } from "./answers.ts"
import { feedbackHint } from "./feedback.ts"

/** The mark of each ending: a shape of its own, so that it reads without colour. */
export const OUTCOME_MARK: Record<RunStatus, string> = { done: "■", needs: "◆", error: "✕", stopped: "□", max_steps: "▲" }

/** Seconds as 00:31; an hour or more as 1:02:03. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  const two = (n: number) => String(n).padStart(2, "0")
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`
}

/** A plan's lines as rows: the number each line starts with (else its place), and the words after it. */
export function planRows(plan: string): { n: string; text: string }[] {
  return plan
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, at) => {
      const numbered = /^(\d+)[.)、]\s*(.*)$/.exec(line)
      return { n: String(numbered ? Number(numbered[1]) : at + 1).padStart(2, "0"), text: numbered ? numbered[2]! : line }
    })
}

/** What a step's operation did on the phone, in plain words. */
const DID: Record<string, string> = {
  TAP: "tapped",
  SWIPE_UP: "swiped up",
  SWIPE_DOWN: "swiped down",
  SWIPE_LEFT: "swiped left",
  SWIPE_RIGHT: "swiped right",
  HOME: "went Home",
  BACK: "went back",
  WAIT: "waited",
  DONE: "checked if done",
  TYPE: "typed",
  KEY: "pressed a key",
  OPEN: "opened an app",
}

/**
 * What a step did, in plain words, and the plan line it was for. The plan line is what the step was meant to bring
 * about, not what happened: a swipe made for "tap Like" is a swipe, and says so first.
 */
export function stepWords(step: Step): { did: string; for: string } {
  const value = step.value && printable(step.value)
  const text = step.text ? printable(step.text) : ""
  let did = DID[step.op] ?? printable(step.op.toLowerCase().replaceAll("_", " "))
  // A value is the text typed or the app opened: for a step that was not a TYPE, an app when its line opens one.
  if (value) did = step.op === "TYPE" || (step.op !== "OPEN" && !/打开|启动|\bopen|\blaunch|\bstart/i.test(text)) ? `typed "${value}"` : `opened ${value}`
  if (step.failed) did = did.replace(/^typed/, "could not type").replace(/^opened/, "could not open")
  if (step.by === "you") did = "you did it"
  return { did, for: text }
}

/** What each operation is called in a plan line that asks for it, so that saying it again says nothing. */
const ASKED: Record<string, RegExp> = {
  TAP: /tap|click|press|select|choose|pick|open|go to|turn|点|按|选|轻触|打开|进入|开启|关闭/i,
  SWIPE_UP: /swipe|scroll|滑|翻/i,
  SWIPE_DOWN: /swipe|scroll|pull|滑|翻|下拉/i,
  SWIPE_LEFT: /swipe|scroll|滑|翻/i,
  SWIPE_RIGHT: /swipe|scroll|滑|翻/i,
  HOME: /home|主屏|桌面/i,
  BACK: /back|返回/i,
  WAIT: /wait|等/i,
  DONE: /check|verify|confirm|make sure|检查|确认|看/i,
  KEY: /key|press|enter|return|search|回车|按|搜索/i,
  OPEN: /open|launch|start|打开|启动/i,
}

/**
 * A step as one line: the plan line it was for, and what was done only when the plan line does not already say it (a
 * swipe made for "tap Like", a step that failed, one you did yourself). With no plan line, what was done.
 */
export function stepSaid(step: Step): { text: string; aside: string } {
  const { did, for: line } = stepWords(step)
  if (!line) return { text: did, aside: "" }
  if (step.by === "you" || step.failed) return { text: line, aside: did }
  const value = step.value && printable(step.value)
  const said = value && /^(typed|opened) /.test(did) ? line.includes(value) : (ASKED[step.op]?.test(line) ?? false)
  return { text: line, aside: said ? "" : did }
}

/** A step on one line of text: the plan line, and what was done when it does not say it. */
export function stepText(step: Step): string {
  const s = stepSaid(step)
  return `${String(step.n).padStart(2)} ${s.text}${s.aside ? " · " + s.aside : ""}`
}

/** One action in columns: its number, the plan line it was for, what was done when that does not say it, and how long looking and acting took. */
export function stepParts(step: Step): { n: string; text: string; aside: string; time: string } {
  return { n: String(step.n).padStart(2, "0"), ...stepSaid(step), time: ((step.capture_ms + (step.plan_ms ?? 0) + step.act_ms) / 1000).toFixed(1) + "s" }
}

/** The line a plan comes under: why it was written, as a person reads it. */
export function planHeading(why?: string): string {
  if (!why) return "plan"
  if (why.startsWith("no plan was written")) return "plan (the goal as you wrote it)"
  if (why.startsWith("written again from the app")) return "plan, from what the app shows"
  if (why.startsWith("the screen does not show the goal done")) return "not done yet, next steps"
  if (why.startsWith("replanned for your message")) return "new plan, with your message"
  if (why.startsWith("replanned")) return "new plan"
  return why
}

/**
 * The phone's words without the commands they name for a coding agent that drives it (look with `manina screen`):
 * the person reading them is looking at the phone, and the task goes on or asks them what to do.
 */
export function forPerson(text: string): string {
  return text.replace(/[:;,.]\s+[^:;.`]*`manina [^`]*`[^.;]*/g, "")
}

/** A note from the run, in words for a person: what it is doing, not the name of the check it runs. */
export function plainNote(text: string): string {
  // Why it checks, when it is more than that the plan is through.
  const checking = /^(.*): checking the screen against the goal$/s.exec(text)
  if (checking) return checking[1]!.startsWith("every step of the plan is done") ? "checking whether the goal is done" : `${checking[1]}: checking whether the goal is done`
  if (text.startsWith("planner unavailable, carrying on")) return "couldn't plan again just now: going on with the plan"
  if (text.startsWith("the planner wrote no new plan")) return "going on with the plan"
  if (text.startsWith("the screen does not show the goal done yet: your own steps")) return "not done yet: going on with your steps"
  if (text.startsWith("the app is open: checking")) return "the app is open: looking at what it shows"
  const opens = /^the goal opens (.+): starting from the Home Screen/.exec(text)
  if (opens) return `starting from the Home Screen to open ${opens[1]}`
  return forPerson(text)
}

const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** How each ending is said at the start of its line: the same words in `manina run`, the interface and the page. */
export const OUTCOME_WORD: Record<RunStatus, string> = { done: "done", needs: "needs you", error: "error", stopped: "stopped", max_steps: "step limit" }

/** Why a run that ended as "needs" stopped for the person, said plainly. */
function leftToYou(text: string): string {
  const typing = /^type the text \((.*)\)$/s.exec(text)
  if (typing) return `Manina couldn't tell what to type for ${typing[1]}`
  const opening = /^open the app \((.*)\)$/s.exec(text)
  if (opening) return `Manina couldn't tell which app to open for ${opening[1]}`
  const failed = /^(type|open) "(.*?)"(?:: (.*))?$/s.exec(text)
  if (failed) return `the phone couldn't ${failed[1]} "${failed[2]}"` + (failed[3] ? ` (${forPerson(failed[3])})` : "")
  return forPerson(text)
}

/**
 * How a run ended, for a person: the ending, its steps, time and id; then, when it was not plainly done, what
 * happened and what to do next, and how to tell the developers. `flags`: said where `manina run` and its flags are, not in the
 * interface or the page (there the command is /feedback).
 */
export function endingText(result: RunResult, flags = true): string {
  const steps = result.steps.length
  const counted = `${steps} ${steps === 1 ? "step" : "steps"}`
  const head = `${OUTCOME_WORD[result.status]} · ${counted} · ${result.seconds.toFixed(0)}s · run ${result.id.slice(0, 8)}`
  const text = result.text && result.text !== result.status ? printable(result.text) : ""
  const next = {
    done: text,
    // One full stop after what was left, also when it ends with its own ("…the server can't be found.").
    // A person in the interface does it on the phone; at the command line, what to do next is said by the command
    // (an agent goes on through the model: its own taps at places it reads off a picture miss more).
    needs: text && `${upper(leftToYou(text)).replace(/[.。]+$/, "")}.${flags ? "" : " Do that part on the phone yourself, or run the task again."}`,
    error:
      text === "invalid_answer"
        ? `The model gave no usable answer for step ${steps + 1}, so nothing was done for it. Look at the phone; \`manina history show ${result.id.slice(0, 8)}\` shows what the run did.`
        : text && (text.includes("`manina ") ? text : `${text} (\`manina doctor\` says what is in the way)`),
    stopped: "",
    max_steps: `It took ${counted} without finishing. Look at the phone; if it was getting there, run it again${flags ? " with a higher --max-steps" : ""}.`,
  }[result.status]
  return [head, next, feedbackHint(result, flags ? "manina feedback" : "/feedback")].filter(Boolean).join("\n")
}

/** A second Esc within this stops the task: one alone, pressed to close something, does not. */
export const STOP_TWICE_MS = 2000

/**
 * What Esc does, the same in the terminal interface and the page: with something typed it clears it; with nothing
 * typed while a task runs, the first press only asks (`arm`), and a second within STOP_TWICE_MS stops the task.
 */
export function escapeKey(state: { typed: boolean; running: boolean; armedAt?: number; now: number }): "clear" | "arm" | "stop" | "none" {
  if (state.typed) return "clear"
  if (!state.running) return "none"
  return state.armedAt !== undefined && state.now - state.armedAt < STOP_TWICE_MS ? "stop" : "arm"
}

/** An amount in millionths of a US dollar, as $0.00. */
export const usd = (value: unknown) => (typeof value === "number" ? `$${(value / 1e6).toFixed(2)}` : "—")

/** A phone as it is called where room is short: an iPhone by that word (the server knows it as iPhone (iPhone16,2)). */
export const shortPhone = (text: string) => text.replace(/^iPhone \([^)]*\)/, "iPhone")
