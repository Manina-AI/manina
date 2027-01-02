// One task on a phone: the planner writes the steps (or the person does), the actor picks each action from the
// screen, the phone does it. The web Playground's Run a task is the same loop
// (site/src/scripts/playground-task.ts); keep them in step.

import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { RunEvent, RunResult, RunStatus, Step } from "@manina/contracts"
import { ASKS_SOMETHING, FINGER, InvalidAnswerError, actModel, decide, isV2, plainKey, simpleGoal, trustedDone, type V2Decision, formatPlan, historyLine, historyText, doneAnswer, isDonePlan, needsReason, planLines, readAct, shouldReplan, tapAction, type Action, type ActResult, type Decision, type Direction, type Point, type Queued } from "./act.ts"
import { appFromGoal, appFromStep, goalApp as goalOpens, namedApp, pastedStep, sameApp, textFromStep, typedText } from "./apps.ts"
import type { Ask, Brain } from "./brain/types.ts"
import { metering, Tally, type Meter } from "./calls.ts"
import { MODES, type Mode } from "./config.ts"
import { UnsupportedError, type Device } from "./device/types.ts"
import { BUSY_WAIT_MS, busyWait, isBusy, LOOKS_AGAIN, sleep } from "./busy.ts"
import { describeFailure, unreachable, UnreachableError } from "./failure.ts"
import { addingTap, irreversibleTap } from "./irreversible.ts"
import { learnable, type Replay } from "./learned.ts"
import { keepStepShot } from "./replay.ts"
import { ApiError, type Located } from "./manina/client.ts"
import { verifyPrediction, type FastLocateFn, type PredictionEnvelope, type UiTreeSnapshot } from "./predict.ts"
import { consentSheet } from "./consent.ts"
import { changedBesideBar, dhash, frameThumb, hamming, isMacroJiggle, makeShot, playing, screenChanged, screenMoved, toDevice, type Shot } from "./shot.ts"
import { destination, emptyTimeZone, inSettings, fieldContains, hasTitle, otherScript, PageVisits, rowAt, rowUnchanged, searchArrived, type Field } from "./arrival.ts"
import { calculatorAnswer, calculatorDisplay } from "./calculator.ts"
import { newText, ocr, sameText, textReader, type Token } from "./device/view.ts"
import { readTrack, type Track } from "./track.ts"
import { correction, moved, readings, slideTarget, type SlideTarget } from "./slide.ts"
import { codeOf, type ActionKind, type AdbCommand, type ErrorClass, type FailureCode, type Stage } from "./stats.ts"
import { switchAt } from "./switch.ts"
import { logLine } from "./log.ts"

/** Lets the screen settle after an action before the next frame. */
const SETTLE_MS = 700
/**
 * The most a settle waits after tapping a Save/Done/Submit control, in ms: an async save or loading spinner
 * still animating past SETTLE_MS finishes within ~1.5 s more while returning immediately once frames go still.
 */
const SAVE_SETTLE_MS = 2200
/** A tap step that saves, finishes or submits an edit. */
const SAVE_TAP = /\b(?:save|done|submit|finish|confirm|apply)\b|保存|完成|提交|确认|确定/i
/**
 * The most a settle waits after a swipe, in ms: a list still coasting after a flick was read at 0.7 s and the tap
 * after it landed a row off (our test 13 Pro, Settings). The settle ends as soon as the picture stands still.
 */
const SWIPE_SETTLE_MS = 2500

/** How often keep-awake is refreshed while a run waits for a person to answer a question or act on the phone. */
const AWAKE_PING_MS = 30_000

const PERMISSION_DENY_BTN = /^(?:Don['’]?t Allow|不允许)$/i
const PERMISSION_ALLOW_BTN = /^(?:Allow(?:\s+(?:Full Access|Limited Access|While Using App|Once|Tracking))?|允许(?:完全访问|一次)?|使用\s*App\s*时允许)$/i
const PERMISSION_EN_PROMPT = /would like (?:to (?:access|use) (?:your |the )?|(?:full )?access to your )(?:photos|photo library|camera|microphone|contacts|location|local network|bluetooth)\b/i
const PERMISSION_ZH_PROMPT = /想(?:要)?访问您的?(?:照片|相册|相机|麦克风|通讯录|位置|本地网络|蓝牙)/

/**
 * Unmistakable iOS system permission alert read from screen OCR: requires both a deny button ("Don't Allow" /
 * "不允许"), an allow button ("Allow..." / "允许..."), and the system access prompt for Photos, Camera,
 * Microphone, Contacts, Location, Local Network, or Bluetooth. Kept narrow so normal app dialogs never trigger it.
 */
export function iosSystemPermissionAlert(tokens: readonly Token[]): string | undefined {
  if (!tokens.some((t) => PERMISSION_DENY_BTN.test(t.text.trim()))) return undefined
  if (!tokens.some((t) => PERMISSION_ALLOW_BTN.test(t.text.trim()))) return undefined
  const joined = tokens.map((t) => t.text.trim()).filter(Boolean).join(" ")
  const match = PERMISSION_EN_PROMPT.exec(joined) ?? PERMISSION_ZH_PROMPT.exec(joined)
  if (!match) return undefined
  const at = tokens.findIndex((t) => /would like|想(?:要)?访问/i.test(t.text))
  if (at < 0) return match[0]
  let text = ""
  for (const t of tokens.slice(at, at + 4)) {
    text += (text && /[A-Za-z]$/.test(text) ? " " : "") + t.text.trim()
    if (/[.。?？]$/.test(text)) break
  }
  return text || match[0]
}
/** The most slides more a slide to a value read back short of it makes, each only while the one before brought it closer. */
const SLIDE_CORRECTIONS = 3
/** `stillByHash`: the time between two pictures, the bits they may differ in, and the most it waits, in ms. */
const STILL_GAP_MS = 80
const STILL_BITS = 2
const STILL_MOST_MS = 350
/** How long a WAIT waits. */
const WAIT_MS = 1000

/**
 * Stops a run that goes nowhere before it spends much: tasks take 3-10 steps in our tests, so 100 is 10x the
 * longest. It ends as "max_steps", never silently; 0 removes it.
 */
export const DEFAULT_MAX_STEPS = 100

// Insufficient credit ends the step even where a missing model answer would normally allow a fallback.
const needsCredit = (error: unknown) => error instanceof ApiError && error.kind === "topup"

export type { RunCalls, RunEvent, RunResult, RunStatus, Step } from "@manina/contracts"

export interface RunOptions {
  replay?: Replay
  /** The run may be learned as a flow: its DONE is checked by the planner even when the model is sure (only a checked DONE is learned). */
  learn?: boolean
  /** The run's id; one is made when absent. */
  id?: string
  goal: string
  /** The person's own steps, one per line; empty: the planner writes them. */
  steps?: string
  maxSteps?: number
  /**
   * Asked before an action the actor is unsure of, and when the phone needs the person (false stops the run).
   * Absent: unattended, such a run ends as "needs". `final`: the question is about a step that publishes, sends,
   * pays or deletes, and only a plain yes should answer it. `action`: what would be done on a yes, in words (the
   * step, or "the person does it on the phone"), for a client that shows it apart from the question. `onPhone`: only
   * someone at the phone can do what is asked, and a yes says it was done there; nothing is done on a yes.
   */
  ask?: (question: string, final?: boolean, action?: string, onPhone?: boolean) => Promise<boolean>
  /**
   * How much is done without asking (default "ask"). Other than "ask", it never waits for the person at a step
   * only they can do: that replans once from the screen, then ends as "needs".
   */
  mode?: Mode
  /**
   * What the person sent since it was last called, oldest first: asked before each step, once the screen is
   * read. Each one changes the task from that step on.
   */
  messages?: () => string[]
  /** Each picture of the screen the run reads, as it is sent to the model. */
  onShot?: (shot: Shot) => void
  onEvent?: (event: RunEvent) => void
  /** The error that ended the run, as it was thrown: for the server's log. */
  onError?: (error: unknown) => void
  /** How the steps went, in counts and totals, once the run is over: for the usage stats. */
  onStats?: (stats: RunStats) => void
  signal?: AbortSignal
  /** Pauses in ms, for tests: after an action for the screen to settle (700), and a WAIT (1000). */
  pauses?: { settle: number; wait: number }
  /** For tests: how the run waits when the model was busy, the monotonic clock it measures that by (ms), and the jitter's random, in [0, 1). */
  busy?: {
    wait?: (ms: number, signal?: AbortSignal) => Promise<void>
    now?: () => number
    random?: () => number
    /** The timer that bounds the screenshot taken to compare: what is left of the 20 s. */
    bound?: (ms: number, signal: AbortSignal) => Promise<void>
  }
}

/**
 * A run's steps in counts and totals, and what ended it as codes and numbers: nothing of what the steps said or
 * did. An error on the phone that nothing coded is "phone_error": whoever holds the phone can tell more.
 */
export interface RunStats {
  failure_code: FailureCode
  failure_stage: Stage
  /** Last part of the step reached before the run stopped. */
  last_phase?: Phase
  error_class: ErrorClass
  /** 0 when no model answered with one. */
  http_status: number
  /** Android: the adb command that failed, when one ended the run. */
  adb_command?: AdbCommand
  /** The step that ended the run (the step it was at), its kind of action, and how it went. */
  failed_step: number
  failed_action: ActionKind
  call_retries: number
  step_attempts: number
  /** The model's own confidence in that step's action; absent when it gave none. */
  failed_confidence?: number
  steps_done: number
  last_step_ms: number
  plan_failures: number
  plan_failure_code: FailureCode
  steps: number
  /** Actions done on the phone by Manina, and by kind. */
  actions: number
  taps: number
  swipes: number
  types: number
  opens: number
  backs: number
  homes: number
  waits: number
  by_person: number
  /** The person said the goal is done when no check of the planner could. */
  done_by_person: boolean
  unsure: number
  /** The model's ops made another before they were done (`rewrote`). */
  rewrites: number
  /** Action Space V2 ops (a drag to the model's own end, a local scroll, a key combination...) made as the model gave them; those sent to the planner because the phone has no way to make them; and stops before a payment, send, delete or sign-in left to the person. */
  v2_native: number
  v2_planner: number
  confirms: number
  /** Actions after which the screen was the same; and of them, taps. */
  unchanged: number
  taps_unchanged: number
  taps_corrected: number
  pointer_corrections: number
  /** iPhone: times the pointer was not found on the screen to correct its aim, and times correcting it gave up. */
  pointer_not_found: number
  pointer_gave_up: number
  /** iPhone: of the times it was not found, those with no pointer anywhere on the picture. */
  pointer_nowhere: number
  replans: number
  /** Times the planner checked the screen against the goal (before done, or going back and forth or past the plan), and of them, times it was not done. */
  done_checks: number
  not_done: number
  /** Interventions for repeated actions on an unchanged screen, back-and-forth navigation or a cycle handed back. */
  stalls: number
  messages: number
  screen_ms: number
  plan_ms: number
  model_ms: number
  phone_ms: number
  /** Calls to the Manina account's model that looks at the screen (acts and lookups, retries too); 0 with another actor. */
  act_calls: number
  /** The median time of a step. */
  step_ms_p50: number
  /** iPhone: time spent measuring the pointer's travel, and waiting for Bluetooth to link again after a drop (ms). */
  calibrate_ms: number
  link_wait_ms: number
}

/** The middle one of some numbers (the mean of the middle two when they are even), 0 for none. */
function median(values: number[]): number {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}

/** What the loop does to the phone; the time it takes is the run's time on the phone. */
const ACTIONS = new Set(["tap", "swipe", "back", "home", "type", "open"])
/** What else the phone does for a step: timed for the step's own record (`aim_ms`, `do_ms`), not counted in `phone_ms`. */
const TIMED = new Set([...ACTIONS, "tapConfirmed", "press", "drag", "pressKey", "paste"])

/** A step's times measured while it goes, and its settle after it: written into the step where each was measured. */
type Timing = Pick<Step, "aim_ms" | "do_ms" | "settle_ms" | "check_ms" | "replan_ms" | "planner_server_ms">

/** The part of a step that was going on, and what failed when nothing says more. */
const PHASES = {
  screen: { code: "screenshot_failed", stage: "run.screen" },
  model: { code: "model_error", stage: "run.model" },
  phone: { code: "phone_error", stage: "run.phone" },
} as const satisfies Record<string, { code: FailureCode; stage: Stage }>
type Phase = keyof typeof PHASES

/**
 * A step's or a goal's words, read alike however they were typed: full-width letters as ASCII, a hyphen, a dash or
 * several spaces as one space ("Top-Up", "Top  Up"), and no space between two Chinese characters ("点击 发送").
 */
function plain(text: string): string {
  return text.normalize("NFKC").replace(/[\s\-_‐‑‒–—]+/g, " ").replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, "").trim()
}

/**
 * The things a step does that cannot be taken back, by kind, as words anywhere in the step. Wide on purpose: a step
 * wrongly taken for one is only asked about. Money: paying, buying, ordering ("Tap Order", "Open the order"),
 * subscribing, transferring, topping up, donating, tipping, red packets, or any amount of money: a number next to a
 * currency, either side ("Send 20 USD", "$5", "5 bucks", "100元", "二十块"). A currency is a sign, a currency word,
 * singular or plural ("20 euros", "50 英镑"), or any three capital letters ("20 CAD", "CHF20": CODE, which is read
 * with its case, so "20 apps" is not one).
 */
const AMOUNT = "[\\d零一二两三四五六七八九十百千万]"
/** An amount of money: a number next to a currency word or code, either side ("20 USD", "100元"). */
const AMOUNTS =
  "\\d ?(?:usd|eur|gbp|cny|rmb|jpy|dollars?|bucks?|euros?|pounds?|yen|yuan|rupees?|francs?|pesos?|won)\\b|\\b(?:usd|eur|gbp|cny|rmb|jpy) ?\\d" +
  `|${AMOUNT} ?(?:美元|欧元|英镑|日元|人民币|港币|块钱|元|块|刀)`
const MONEY = new RegExp(
  "\\b(?:pa(?:ys?|id|ying)|purchas(?:es?|ed|ing)|buy(?:s|ing)?|bought|subscrib(?:es?|ed|ing)|transfer(?:s|red|ring)?|donat(?:es?|ed|ing)|tip(?:s|ped|ping)?|tops? ?up|topp(?:ed|ing) ?up|recharg(?:es?|ed|ing)|order(?:s|ed|ing)?|checkout|money|cash|funds?|red (?:packets?|envelopes?))\\b" +
    `|${AMOUNTS}|[$€£¥￥]|付款|支付(?!宝)|付钱|购买|买|下单|下订单|结算|订购|订阅|抢购|转账|汇款|充值|打赏|赞赏|捐|红包|结账|钱|元`,
  "i",
)
const CODE = /\d ?[A-Z]{3}(?![A-Za-z])|(?<![A-Za-z])[A-Z]{3} ?\d/
const KINDS = {
  // 发 followed, within four characters, by what is sent ("给小王发消息", "发一张照片", "发一封电子邮件"): 发送 on the
  // goal's side.
  send: /\bsen[dt]s?\b|\bsending\b|发送|发给|发出|发.{0,4}(?:消息|信息|短信|邮件|e ?mail|微信|图片|照片|文件|语音|视频|红包|朋友圈|帖子)/i,
  post: /\bpost(?:s|ed|ing)?\b|\bpublish(?:es|ed|ing)?\b|发布|发表/i,
  // Any word for doing away with something: "Empty Trash", "Clear history", "清空回收站". "Clear search" is asked about too.
  // "Empty" naming a place to tap is not one ("Tap the empty area above the keypad to dismiss the menu"), nor "clear"
  // saying where something is ("Scroll down so General is clear of the Search bar").
  delete:
    /\b(?:delet(?:es?|ed|ing)|empt(?:y(?! (?:area|space|spot|part|region|place|background)s?\b)|ies|ied|ying)|(?<!\b(?:is|are|be|stays?) )clear(?:s|ed|ing)?(?! of\b)|eras(?:es?|ed|ing)|wip(?:es?|ed|ing)|remov(?:es?|ed|ing)|trash(?:es|ed|ing)?|discard(?:s|ed|ing)?|purg(?:es?|ed|ing))\b|删|清空|清除|移除|抹掉|丢弃/i,
}
/** The button that ends any of them. */
const CONFIRM = /\b(?:submit(?:s|ted|ting)?|confirm(?:s|ed|ing)?)\b|提交|确认/i
/** Any word of a final step. */
const FINAL = [MONEY, CODE, ...Object.values(KINDS), CONFIRM]

/**
 * A step that only goes to a place: it starts by opening or viewing, taps nothing and adds no other action, and what it
 * opens may be named by one of those words ("打开订阅列表", "Open Purchase History", "Open Order history"), but nothing
 * after it is one ("打开微信发送消息"). "Go to the Pay button and tap it" and "Open the order and pay" are not.
 */
const GOES = /^(?:(?:open|view|go to|show)(?: (?:the|my|your|our|a|an))? |(?:打开|查看|进入)(?:我的|你的)?)/i
/** Tapping, a button, or a second action: a step with any of them does more than go to a place. */
const DOES = /\b(?:tap(?:s|ped|ping)?|click(?:s|ed|ing)?|press(?:es|ed|ing)?|hit(?:s|ting)?|select(?:s|ed|ing)?|choos(?:es?|ing)|chose|buttons?|and|then)\b|[&点按选]|然后|并|再|接着/i
function onlyGoes(step: string): boolean {
  const verb = GOES.exec(step)
  if (!verb || DOES.test(step)) return false
  let rest = step.slice(verb[0].length)
  for (const word of FINAL) {
    const named = word.exec(rest)
    if (named?.index === 0) rest = rest.slice(named[0].length)
  }
  return !FINAL.some((word) => word.test(rest))
}

/**
 * The rules before 2026-12-04 (main at d86caa3), word for word: a final step's words by kind, which are also the
 * goal's words that let "auto" do it, and the words that said not to. Search submissions are the one exception
 * to the old confirmation check (see asksFirst).
 */
const BEFORE = {
  post: /\b(?:publish(?:es|ed|ing)?|post(?:s|ed|ing)?)\b|发布|发表/i,
  send: /\b(?:sen[dt]s?|sending)\b|发送/i,
  pay: /\b(?:pa(?:ys?|id|ying)|purchas(?:es?|ed|ing))\b|付款|支付(?!宝)|下单/i,
  delete: /\bdelet(?:es?|ed|ing)\b|删除/i,
}

/**
 * Match only a search submission. Keep any other action in the step visible to FINAL, and require the phrase
 * to end before punctuation, another clause or a planner tag. "Submit the search feedback form" still asks.
 */
const SEARCH_SUBMIT =
  /(?:\bsubmit(?:s|ted|ting)?\s+(?:the\s+)?(?:search|query)(?:\s+(?:button|key))?|\b(?:search|query)(?:\s+(?:button|key))?(?:\s+or\s+press\s+(?:return|enter))?\s+to\s+submit(?:\s+(?:it|the\s+(?:search|query)))?|(?:提交|确认)(?:本次|这次)?(?:搜索|查询))(?=\s*(?:$|[,.!?;，。！？；]|\[risk:)|\s+(?:and|then)\b)/gi

function finalBefore(text: string): boolean {
  return CONFIRM.test(text.replace(SEARCH_SUBMIT, " ")) || Object.values(BEFORE).some((kind) => kind.test(text))
}

/**
 * Clearing what is typed in a text or search field (its × button), which deletes nothing kept: "点搜索框右侧的清除按钮×",
 * "Tap the clear button in the search field", "Clear the text field". Clearing a search history or a list is still asked.
 */
const FIELD_CLEAR =
  /(?:搜索框|输入框|文本框|地址栏|search (?:field|bar|box)|(?:address|url) (?:bar|field)|text (?:field|box)|the field)[^，,。；;]{0,12}?(?:清除|clear)(?:按钮| button)?\s*["“”'‘’]?[×x✕ⓧ]?["“”'‘’]?|(?:清除|clear)(?: the)?(?:按钮| button)?\s*["“”'‘’]?[×✕ⓧ]["“”'‘’]?|(?:清除|clear)(?: the)? (?:text|search (?:field|bar|box)|(?:address|url) (?:bar|field)|text (?:field|box)|field)\b|clear button (?:in|of|on|on the (?:left|right)(?: side)? of) the (?:search|text|address|url) (?:field|bar|box)\b|(?:清除|清空)(?:搜索框|输入框|文本框|地址栏)(?:中的|里的)?(?:文字|内容|文本)?/gi

/**
 * Clearing a calculator's entry, which deletes nothing kept either: "Tap \"AC\" to clear the calculator", "Tap clear if
 * there is any previous entry", "Tap AC or C if needed to clear", "点 C 清除输入". A bare "Tap Clear" is still asked: it can be the button that confirms
 * "Clear History".
 */
const CALC_CLEAR =
  /(?:clear|清除|清零|清空)[^,.;，。；]{0,24}?(?:calculator|计算器|display|(?:previous |any |the )?entry\b|input\b|expression|输入|算式|显示)|(?:calculator|计算器)[^,.;，。；]{0,16}?(?:clear|清除|清零)|["“']?\b(?:AC|C)\b["”']?[^,.;，。；]{0,24}?(?:clear|清除|清零)/gi
/** A field's clear button written with its sign in brackets ("the clear (x) button"), read as without it. */
const SIGN = /\(\s*[x×✕ⓧ]\s*\)/gi

/** A final step by the words above: any of them, unless it only goes to a place, submits a search, or only clears a field's or a calculator's text. */
function finalNow(step: string): boolean {
  // The search field's clear icon can be described as adjacent. Only accept this entire instruction.
  const clear = /^tap the clear button next to (?:"([\p{L}\p{N} ]{1,60})" in )?the search field[.]?$/iu.exec(step.trim())
  if (clear) {
    const query = clear[1] ?? ""
    if (!/\b(?:history|recents?|all)\b/i.test(query) && !FINAL.some(word => word.test(query))) return false
  }
  const rest = step.replace(SIGN, "").replace(/ {2,}/g, " ").replace(FIELD_CLEAR, " ").replace(CALC_CLEAR, " ").replace(SEARCH_SUBMIT, " ")
  return !onlyGoes(rest) && FINAL.some((word) => word.test(rest))
}

/**
 * Whether a plan step publishes, sends, pays or deletes: by the words before, anywhere in it, or by the words above,
 * unless it only goes to a place.
 */
export function isFinalStep(text: string): boolean {
  return (finalBefore(text) || finalNow(plain(text))) && !reversibleOnly(text)
}

/**
 * Adding to a cart, a favourites list or a wish list: taken back with one tap in the cart or the list, so never asked
 * about. Before, a shopping goal's "加入购物车" was left for the person for the ¥ of the price in the step, its spec
 * sheet's 确认, or its "不要立即购买". Its spec sheet's confirm is part of it.
 */
const REVERSIBLE =
  /加入购物车|加到购物车|放入购物车|加购|收藏|加入心愿单|\badd(?:s|ed|ing)?\b[^,.;]{0,24}?\bto (?:the |my |your )?(?:shopping )?(?:cart|bag|basket|trolley|wish ?list|favou?rites)\b|\b(?:favou?rite|wish ?list|bookmark)(?:s|ed|ing)?\b/i
/** What still asks in such a step: an order or a payment, a send, a post or a delete. */
const CHECKOUT =
  /立即购买|马上购买|直接购买|去结算|结算|提交订单|确认订单|确认付款|下单|付款|支付(?!宝)|买单|\bbuy(?:ing)? now\b|\bcheck ?out\b|\bplace (?:the |your |my |an )?order\b|\bpa(?:y|ys|id|ying)\b|\bpurchas(?:e|es|ed|ing)\b/i
/** What the step says not to do: "不要立即购买", "别点结算", "(do not pay)". */
const NOT_THIS = /(?:不要|不用|不必|不能|无需|切勿|勿|别(?=再|点|按|去|买|付|提交))[^，,。；;）)]*|\b(?:do not|don['’]t|never|without|not)\b[^,.;)]*/gi
export function reversibleOnly(text: string): boolean {
  const step = plain(text).replace(NOT_THIS, " ")
  if (!REVERSIBLE.test(step)) return false
  return !CHECKOUT.test(step) && !KINDS.send.test(step) && !KINDS.post.test(step) && !KINDS.delete.test(step)
}

/**
 * Words that say not to, anywhere in the goal: then a delete is stopped for even when the goal names it ("别删").
 * "not allowed" and "no need" are read by "not" and "no", 禁止 and 严禁 by 禁, 不准, 不许 and 不得 by 不.
 */
const NOT = /\b(?:not|cannot|no|nor|none|nothing|never|without|dont|cant|wont|shouldnt|mustnt|stop|cancel|avoid(?:s|ed|ing)?|refrain(?:s|ed|ing)?|skip(?:s|ped|ping)?|instead|forb(?:id|ids|ade|idden|idding)|prohibit(?:s|ed|ing)?|disallow(?:s|ed|ing)?)\b|n['’‘ʼ]t\b|别|不|没|未|勿|莫|无需|无须|禁|免|停|取消|撤回|算了/i

/**
 * In "ask", a goal's words that let the model's own stop before a send, post or delete through (see confirm): the verb,
 * anywhere in the goal, and no other words than before (no 发给, no 删掉). Money has none.
 */
const ASKS = { send: BEFORE.send, post: BEFORE.post, delete: BEFORE.delete }

/**
 * Words that read, view or look for, anywhere in the goal: then "ask" lets no such stop through. Such a goal names
 * sending or deleting only as what it looks at ("查看小王发给我的消息", "查看昨天删掉的便签", "Read my previous post").
 */
const READS =
  /\b(?:view(?:s|ed|ing)?|read(?:s|ing)?|check(?:s|ed|ing)?|review(?:s|ed|ing)?|look(?:s|ed|ing)? at|see(?:s|n|ing)?|saw|show(?:s|n|ed|ing)?|open(?:s|ed|ing)?|find(?:s|ing)?|found|search(?:es|ed|ing)?)\b|查看|看看|看一下|浏览|阅读|读|检查|打开|找|搜索/i

// A model's new plan cannot grant permission to change a setting. A question about a switch
// ("How do I turn this off?") and a label ("Set Automatically") grant no permission either.
const SWITCH_ACTION = /\b(?:toggle|enable|disable|(?:(?:turn|switch(?! to| is)) (?:[^.,;!?]{1,60} )?|set [^.,;!?]{1,60} to )(?:on|off))\b|开启|关闭(?!弹窗|窗口|对话框|提示|广告|页面|菜单|键盘)|启用|停用|禁用|切换.{0,16}开关/i
const SWITCH_CONTROL = /\bswitch\b(?! (?:to|between|apps?\b|tabs?\b))|开关/i
// On Date & Time the actor can name the switch by its label alone, even when it aims at the toggle.
const DATE_SWITCH = /^(?:(?:tap|press|click)(?: on)?(?: the)? |点击?|按)?\s*["'“‘「]?\s*(?:set automatically|自动设置)\s*["'”’」]?[.。]?$/i
const NO_CHANGE = /\b(?:read only|no changes|(?:without|do not|don['’]t|never) (?:chang|modif|toggl|touch|turn|disabl|enabl))|(?:不要|别|勿|不)(?:更改|修改|改|动|切换|开关|关闭|开启)/i

function guardSwitches(goal: string, request: string): boolean {
  const asked = plain(goal)
  if (!READS.test(asked) && !ASKS_SOMETHING.test(asked) && !NO_CHANGE.test(asked) && !/\b(?:is|are|does|how|display|inspect|report|verify|identify)\b|查询|显示|有没|吗|只看/i.test(asked)) return false
  const instruction = plain(request)
  if (NO_CHANGE.test(instruction)) return true
  // Only an imperative or a direct request authorizes the change, including a later clause of a read goal.
  return !instruction.replace(NOT_THIS, " ").split(/[,.;!?，。；！？]|\b(?:and|then)\b|然后|并且?|再/i).some((part) => {
    const command = part.trim().replace(/^(?:(?:can|could|would) you |please |请|帮我)+/i, "")
    return (/^(?:toggle\b|enable\b|disable\b|turn |switch |set |开启|关闭|启用|停用|禁用|切换)/i.test(command) && SWITCH_ACTION.test(command)) ||
      (/^(?:tap|press|click|flip|打开|点击?)/i.test(command) && SWITCH_CONTROL.test(command))
  })
}

/**
 * Whether the goal asks for a send, post or delete (in "ask", see confirm): never a step that spends money or only
 * confirms; one that sends, posts or deletes only when the goal says that verb for each, nothing that says not to,
 * and nothing that only reads.
 */
function goalAsks(goal: string, text: string): boolean {
  const step = plain(text)
  const asked = plain(goal)
  if (MONEY.test(step) || CODE.test(step) || NOT.test(asked) || READS.test(asked)) return false
  const kinds = (Object.keys(KINDS) as (keyof typeof KINDS)[]).filter((kind) => KINDS[kind].test(step))
  return kinds.length > 0 && kinds.every((kind) => ASKS[kind].test(asked))
}

/** Paying or placing an order: what "auto" always stops for. Not money named in passing ("¥12.80" by a spec). */
const PAYS = new RegExp(
  `${CHECKOUT.source}|购买|付钱|结账|转账|汇款|充值|订阅|打赏|赞赏|捐款|红包|\\b(?:buy|subscrib(?:e|es|ed|ing)|donat(?:e|es|ed|ing)|top(?:s|ped|ping)? ?up|recharg(?:e|es|ed|ing))\\b`,
  "i",
)
/** A goal that says not to send or post ("do not send it", "不要发送"): then "auto" stops before a send or a post too. */
const NOT_SEND = /(?:\b(?:do not|don['’]t|never|without|not)\b[^,.;]{0,12}\b(?:send|post|publish)|(?:不要|不用|别|勿|不)[^，,。；;]{0,4}(?:发送|发布|发表|发出|发给))/i
const SENDS_MONEY = new RegExp(`(?:${KINDS.send.source}|\\btransfer)[^,.;，。；]*(?:${AMOUNTS}|${CODE.source})|(?:${AMOUNTS})[^,.;，。；]*(?:${KINDS.send.source})`, "i")

/** What a safety stop says to turn it off. */
export const SAFETY_OFF = "To let runs do such steps: manina safety off, or --no-safety for one run."

/**
 * The safety stop of "auto", the default: before a step that pays, places an order or sends money, and before a delete
 * the goal does not ask for (or that the planner says it does not). Everything else is done: sending, posting,
 * confirming a form (unless the goal says not to send or post), and what one tap undoes (adding to a cart or favourites, a search, a spec, a quantity).
 */
function safetyStop(goal: string, text: string, risk?: Risk): boolean {
  if (reversibleOnly(text)) return false
  const step = plain(text).replace(SIGN, "").replace(/ {2,}/g, " ").replace(FIELD_CLEAR, " ").replace(CALC_CLEAR, " ").replace(SEARCH_SUBMIT, " ")
  if (onlyGoes(step)) return false
  if (PAYS.test(step) || SENDS_MONEY.test(step) || risk?.kind === "pay") return true
  if ((KINDS.send.test(step) || KINDS.post.test(step)) && NOT_SEND.test(plain(goal))) return true
  if (!(KINDS.delete.test(step) || BEFORE.delete.test(step) || risk?.kind === "delete")) return false
  const asked = plain(goal)
  return !(KINDS.delete.test(asked) || BEFORE.delete.test(asked)) || NOT.test(asked) || (risk?.kind === "delete" && !risk.asked)
}

/**
 * What the planner said of a step it wrote: what kind of final step it is, and whether the goal asks for that. Words
 * alone cannot tell "总结小王发送给我的消息" (sending as what happened) from "发送消息给小王" (sending as what to do).
 */
export interface Risk {
  kind: "none" | "send" | "post" | "delete" | "pay"
  asked: boolean
}

/**
 * A plan line's tag, at its very end after one or more spaces (U+0020, no other), exactly as the planner is told to
 * write it: "[risk: none]", "[risk: send, asked]", "[risk: delete, not asked]". Anything else is no tag and stays in
 * the line.
 */
const RISK = /^(.*\S) +\[risk: (?:none|(send|post|delete|pay), (asked|not asked))\]$/

/**
 * A plan as the actor is shown it, with by place each step as the planner wrote it and its tag (undefined for none).
 * It is kept whole and never changed: a plan replaced or kept is replaced or kept with its lines and tags.
 */
export interface Tagged {
  readonly plan: string
  readonly written: readonly string[]
  readonly risks: readonly (Risk | undefined)[]
}

/** A plan with no tags, as it is: the person's own steps, or the goal for a plan. */
function untagged(plan: string): Tagged {
  return Object.freeze({ plan, written: Object.freeze(planLines(plan)), risks: Object.freeze([]) })
}

/**
 * A planner's plan without its tags. A plan with no tag is kept as it came, and a line with something that is not a
 * tag keeps it. The lines as written are kept too: the rules for words read both (see finalQuestion).
 */
export function readRisks(plan: string): Tagged {
  const written = planLines(plan)
  const tags = written.map((line) => RISK.exec(line))
  const risks = tags.map((tag): Risk | undefined => (tag ? Object.freeze({ kind: (tag[2] ?? "none") as Risk["kind"], asked: tag[3] === "asked" }) : undefined))
  if (!tags.some(Boolean)) return Object.freeze({ plan, written: Object.freeze(written), risks: Object.freeze(risks) })
  const stripped = formatPlan(written.map((line, i) => tags[i]?.[1] ?? line))
  // Its steps by place are the lines as written by place; were they not, the plan is kept as it came.
  if (planLines(stripped).length !== written.length) return untagged(plan)
  return Object.freeze({ plan: stripped, written: Object.freeze(written), risks: Object.freeze(risks) })
}

/** Whether a tag asks of itself (see riskOf): any but a send, post or delete the goal asks for. */
function asksByTag(risk: Risk): boolean {
  return !(risk.asked && risk.kind !== "none" && risk.kind !== "pay")
}

/**
 * The tag for `step`, a step of the plan `lines` with the tags `risks`. Steps with the same words may have other
 * tags, and which of them is meant cannot be told: a tag of theirs that asks is taken, as a tag only adds questions.
 */
function riskOf(lines: readonly string[], risks: readonly (Risk | undefined)[], step: string): Risk | undefined {
  const tags = lines.flatMap((line, i) => (step && line === step && risks[i] ? [risks[i]] : []))
  return tags.find(asksByTag) ?? tags[0]
}

/**
 * Whether a plan step is asked about before anything is done for it, in a mode. "always" asks nothing. "auto" stops
 * only for paying, placing an order or a delete the goal does not ask for (see safetyStop). "ask" asks whenever the
 * rules before asked, and whenever the rules now do (a step that publishes, sends, pays, deletes or confirms). Both
 * exempt submitting a search. The words are read on the step, and on `written`, the planner's line for it as it came,
 * tag and all; `risk`, the planner's tag for the step, only adds a stop in "auto".
 */
export function asksFirst(goal: string, step: string, mode: Mode, risk?: Risk, written = step): boolean {
  if (mode === "always") return false
  if (mode === "auto") return safetyStop(goal, step, risk) || safetyStop(goal, written, risk)
  const words = (text: string) => finalBefore(text) || finalNow(plain(text))
  return words(step) || words(written)
}

/**
 * What the person is asked about before a step the actor picked, "" for nothing: `line` is the plan's step as the
 * actor was shown it, `written` that line as the planner wrote it, `text` the actor's words for it, `risk` its tag.
 */
export function finalQuestion(goal: string, mode: Mode, line: string, text: string, written = line, risk?: Risk): string {
  const finals = [[line, written], [text, text]].filter((seen) => seen.some((words) => isFinalStep(acted(words)))) as [string, string][]
  const asked = finals.some(([step, as]) => asksFirst(goal, acted(step), mode, risk, acted(as)))
  return asked ? [...new Set(finals.map(([step]) => step))].join(" / ") : ""
}

/**
 * What a step says not to do, or to stay where it is: no action of the step. A line like "停留在确认页面，任务完成"
 * (stay on the confirmation page: done) was asked about, or left for the person, for its word "确认", and "Do not
 * tap Send, go back" for "Send". Only such clauses are taken out: "在确认页面点击…" is still judged whole, as the
 * button tapped there may be that one.
 */
const NOT_DONE =
  /(?:不要|别|勿|无需|不用|不必|切勿)再?(?:点击?|按|触碰|提交|支付|付款|发送|发布|删除|下单|购买|确认|操作)[^，,。；;]*|(?:停留|停|保持|留)在[^，,。；;]*|\b(?:do not|don['’]t|never)\s+(?:tap|click|press|touch|submit|pay|send|post|publish|delete|buy|order|purchase|confirm)\b[^,.;]*|\b(?:stay|remain)\s+(?:on|at|in)\b[^,.;]*/gi
export function acted(step: string): string {
  return step.normalize("NFKC").replace(NOT_DONE, " ").trim()
}

/**
 * A step of a plan that does nothing on the phone: stay where it is, do not tap something, or the task is done
 * ("停留在确认页面，任务完成", "Stay on this screen", "Do not tap Submit"). Nothing is done for it: it is taken as
 * the actor saying done, and the screen is checked against the goal. A step that goes on to an action after it
 * ("不要点广告，点击跳过", "Stay on the list and then tap the first one") is not one.
 */
const NO_OP =
  /^(?:(?:停留|停|保持|留)在|(?:不要|别|勿|无需|不用|不必|切勿)再?(?:点击?|按|触碰|提交|支付|付款|发送|发布|删除|下单|购买|确认|操作|做)|(?:stay|remain)\b|stop (?:here|there|on|at)\b|do(?: not|n['’]t) (?:tap|click|press|touch|submit|pay|send|post|publish|delete|buy|order|purchase|confirm|do|proceed|continue|change)\b|leave (?:it|the (?:page|screen))\b|(?:完成任务|任务完成)[。.!！]?$)/i
const THEN =
  /然后|接着|之后|并(?!不)|再(?!次确认)|[，,;；]\s*(?:点|按|输入|打开|开启|关闭|滑|选|返回|进入|搜索|tap|click|press|type|open|turn|toggle|swipe|scroll|select|go|enter|search)|\b(?:then|and (?!do not|don['’]t|never|nothing|wait)\w+)/i
/**
 * A goal that says not to go to the Home Screen ("do not go Home", "without going to the Home Screen", 不要回主屏幕):
 * the run neither starts from it (fromHome) nor presses Home for the actor (on our test phone, a goal begun in
 * Spotlight that said so went Home first all the same).
 */
const NO_HOME =
  /\b(?:do(?:es)?\s*n['’]?o?t|never|without|no)\b(?:(?!\b(?:and|then)\b)[^.。;；!！,，]){0,40}?\b(?:home\s*screen|home\s*button|(?:go|going|goes|return|returning|press|pressing|tap|tapping|back)\s+(?:to\s+)?(?:the\s+)?home)\b|(?:不要|别|不用|勿|不准|不能|不)[^。；;，,]{0,8}?(?:主屏幕?|桌面|主页|主界面|home)/i
export function homeForbidden(goal: string): boolean {
  return NO_HOME.test(goal)
}

/**
 * A step that presses a key of a keypad ("Tap \"=\"", "Press 7", "Tap the × key", "点击等号"): a key at the bottom of
 * a calculator changes the screen a little (a digit is 0.3-1.2% of it) and the page never scrolls, so a press that
 * seems to change nothing is no row under a floating bar (on our test iPhone, "Calculate 1250 / 25" scrolled up after
 * the 0 on the bottom row, 7 times in 3 runs). A key is a name of one or two signs or digits, or a key's own word.
 */
export function keypadKey(step: string): boolean {
  const name = keyName(step)
  if (KEY_WORD.test(name) || /^(?:AC|CE|DEL)$/i.test(name)) return true
  return name.length > 0 && [...name].length <= 2 && !/\p{L}{2}/u.test(name)
}

/** The character the keyboard presses for a keypad's key, by the key's name (`keypadKey`). */
const KEYBOARD_KEYS: Record<string, string> = {
  "+": "+", plus: "+", 加: "+",
  "-": "-", "−": "-", "–": "-", minus: "-", 减: "-",
  "×": "*", x: "*", "*": "*", times: "*", multiply: "*", multiplication: "*", 乘: "*",
  "÷": "/", "/": "/", divide: "/", division: "/", 除: "/",
  "=": "=", equal: "=", equals: "=", 等: "=", 等于: "=",
  ".": ".", decimal: ".", "decimal point": ".", 小数点: ".",
}

/**
 * The key a plan line presses on a keypad ("Tap 4", "Tap \"×\"", "Press equals") as the keyboard types it: a digit,
 * + - * / = or a point. None for any other line, and for keys no keyboard key stands for (AC, %, ±, delete).
 */
export function keyboardKey(step: string): string | undefined {
  if (!keypadKey(step)) return undefined
  const name = keyName(step).toLowerCase()
  if (/^\d$/.test(name)) return name
  return KEYBOARD_KEYS[name]
}

/** AssistiveTouch can cover the middle of a right-hand operator. Aim inside its exposed left half
 * only if the picture shows the gap beside the key and a continuous bright stretch up to the sign. */
function operatorX(shot: Shot, x: number, y: number): number {
  if (shot.width >= shot.height || x < .83 * shot.width || x > .91 * shot.width || y < .3 * shot.height) return x
  const { data, width, height } = shot.thumb
  const row = Math.floor(y * height / shot.height) * width
  if (data[row + Math.floor(.74 * width)]! > 60) return x
  for (let i = Math.floor(.79 * width); i < Math.floor(.84 * width); i++) {
    if (!(data[row + i]! > 135)) return x
  }
  return Math.round(.805 * shot.width)
}

/** A key line's name alone: "Tap the \"×\" key." is "×". */
function keyName(step: string): string {
  return step
    .normalize("NFKC")
    .replace(/^\d+\.\s*/, "")
    .trim()
    .replace(/^(?:tap|press|click|hit|(?:点击?|按下?|轻点))\s*(?:on\s+)?(?:the\s+)?/i, "")
    .replace(/\s*(?:key|button|sign|键|按钮|号)?\s*[.。]?$/i, "")
    .replace(/^["'“”‘’「『(]|["'“”‘’」』)]$/g, "")
    .trim()
}

/** A key named by its word: equals, plus, 等于. */
const KEY_WORD = /^(?:equals?|plus|minus|times|multiply|multiplication|divide|division|percent|backspace|delete|decimal(?: point)?|clear|等于?|加|减|乘|除|删除|退格|清除|小数点)$/i

/** A line that taps one thing by its name and does nothing else ("Tap 7", `Tap "Wi-Fi"`, 点"确定"). */
const TAP_LINE = /^(?:\d+[.)、]\s*)?(?:tap|click|press|select|choose|点击?|轻点|按|选择?)/i
/** Words that make a line more than one tap, or one that cannot be taken back (sends, pays, deletes, posts). */
const MORE_THAN_A_TAP = /\b(?:and|then|type|enter|swipe|scroll|hold|drag|send|post|publish|pay|buy|order|delete|remove)\b|并|然后|再|输入|滑|长按|拖|发送|发布|发表|支付|付款|购买|下单|删除/i
/** Whether a plan line is only a tap of what it names, none that cannot be taken back: the kind found ahead (`lookAhead`). */
export function plainTap(line: string): boolean {
  const text = line.normalize("NFKC").trim()
  return TAP_LINE.test(text) && !MORE_THAN_A_TAP.test(text) && !irreversibleTap(text) && !keyLine(text) && !HOME_LINE.test(text) && !typedText(text) && !appFromStep(text) && !gestureOf(text) && !noOpStep(text)
}
/**
 * The plan lines after a tap whose targets are found at once on the screen it was tapped on, at most (the API takes
 * 16 calls at a time on one socket): each is then tapped without the actor's call, while the screen stays as a key's
 * press leaves it (see `lookAhead`).
 */
const AHEAD = 15
/** How many of those finds are on their way at once when the API takes one target per call. */
const AT_ONCE = 3

export function noOpStep(step: string): boolean {
  const text = step.normalize("NFKC").replace(/^\d+\.\s*/, "").trim()
  return NO_OP.test(text) && !THEN.test(text)
}

/**
 * The goal the models are given: the one a run started with, and what the person sent since. It is what MAX_GOAL
 * (packages/contracts) bounds, so a message that would take it past that is refused when it is sent.
 */
export function goalWith(goal: string, said: readonly string[]): string {
  if (said.length === 0) return goal
  return `${goal}\nThe person changed the task while it ran. Each line overrides the goal and the lines before it:\n${said.map((text) => "- " + text).join("\n")}`
}

/**
 * Today's planner quota used in a run with the person's own steps. The planner is only asked for checks there, so
 * it is a check that failed, and the run goes on as after one in a planned run. The note says only that: what comes
 * next depends on the mode, who follows, and messages that came during the call.
 */
const OUT_WITH_OWN_STEPS =
  "the planner is out for today (2,000 plans a day), so it can't check the screen against the goal"

/** Steps in a row with nothing done on the phone before a run is taken to be stuck. */
/** First-launch sheets a run answers by itself before it stops doing so (each one is one tap). */
const CONSENTS_PER_RUN = 5
const IDLE_LIMIT = 5

/**
 * The actor's confidence below which it is guessing: on the real phone, the steps it was lost on were 0.0002-0.0006,
 * and the ones it got right 0.17 and up.
 */
const GUESSING = 0.05
/**
 * So many swipes in a row that were guesses before the planner looks at the screen: none. A swipe at a confidence
 * under GUESSING went past what it looked for more often than it found it (on the real phone, "swipe up" on the
 * first page of Settings with Battery already on it, then a tap on whatever stood where Battery was expected).
 */
const BLIND = 0
/** A step that scrolls to the end of a list or page (to its bottom, top or last item). */
const TO_END = /\b(scroll|swipe)\b.*\b(end|bottom|top|last)\b|[滑翻].{0,4}(底|最后|顶)/i
/**
 * After a swipe that changed the screen, how long before it is looked at again to see whether something plays on
 * it; and a second look that takes longer than this (a screenshot) is not waited for.
 */
const MOMENT_MS = 300
/** Swipes in a row that moved nothing on a screen where something plays, after which a check's DONE is not taken. */
const UNMOVED = 2
/** Taps this close (in thousandths of the screen) are at the same place. */
const SAME_PLACE = 30
/** Where the bottom edge starts (thousandths of the height): a tab bar or a floating search bar can lie over the page there. */
const BOTTOM_BAND = 850
/**
 * The scroll for a row under such a bar: the page moved up by a quarter of the screen, from below its middle, and held
 * still before it is let go so that it does not coast on. A whole swipe, or this one made fast, moved the row past the
 * top (on our test 13 Pro, General in iOS Settings went off the screen, and the actor tapped other rows).
 */
const COVERED_SCROLL: readonly [number, number] = [0.62, 0.37]
/**
 * Checks of the screen against the goal, at most, in one run: each is one planner call. Not counted: the check at
 * the end of a plan done in order (see `due`), which is how a task longer than one plan goes on. The account's
 * planner writes 12 steps at most, and each such check comes after a plan's steps were done, so the run's step
 * limit bounds them.
 */
const MAX_CHECKS = 3
/**
 * The same for the checks asked because the executor says the plan is done ("done"), counted by themselves: the
 * account's planner writes a task of several pages page by page (a plan ends where a page it cannot see yet comes
 * up), and the next page's plan is asked for by such a check. A task of five pages (a search, its results, a shop's
 * menu, an option sheet, a cart) asks for more of them than the 3 above allow. 30 is several times the pages of
 * the longest task tried; a done said again with nothing done since is not asked at all
 * (`disputed`), and the run's step limit bounds them all the same.
 */
const MAX_DONE_CHECKS = 30
/**
 * A step that names a key: a quoted label of three characters at most, or a tap of a calculator's key written bare
 * ("Tap 7", "Press ×", "点 AC"). On our test phone the planner wrote "Tap 1" ... "Tap =" bare, the plan was not done
 * in order, and the actor tapped "2" before "1": 21 for 123 × 45.
 */
const KEY = /["“「'][^"“”「」']{1,3}["”」']|^(?:tap|press|click|hit|点击?|按)\s*(?:on\s+)?(?:the\s+)?(?:\d{1,3}|[^\p{L}\p{N}\s"“”「」']{1,3}|AC|C)(?:\s+(?:key|button))?[.。]?$/iu
/** The keys of a line that taps several ("Tap 1, 2, 3", "Tap 1, 2, 3, ×, 4, 5, then =", 依次点"1"、"2"): each bare or quoted. */
const KEYS = /^(?:then\s+)?(?:tap|press|click|hit|enter|依次点击?|点击?|按)\s*(?:on\s+)?(?:the\s+)?(?:keys?\s+)?(.+?)(?:\s+(?:keys|buttons|in (?:that|this) order|in order))?[.。]?$/i
const ONE_KEY = /^(?:["“「']([^"“”「」']{1,3})["”」']|(\d|[^\p{L}\p{N}\s"“”「」']{1,3}|AC|C))$/u

/**
 * A plan with each line that taps several keys written as one line a key, in order ("Tap 1, 2, 3" is "Tap 1",
 * "Tap 2", "Tap 3"), each with the line's tag. On our test phone, shown "Tap 1, 2, 3, ×, 4, 5, then =", the actor
 * tapped "2" and "1" for it and went on to the next line; one key a line, the plan is done in order (`KEY`, `dueIn`).
 */
export function keysApart(plan: Tagged): Tagged {
  const lines = planLines(plan.plan)
  const split = lines.map((line) => {
    const items = KEYS.exec(line.trim())?.[1]?.split(/\s*(?:[,，、;；]\s*(?:and\s+|then\s+|再|然后)?|\s+(?:and|then)\s+|然后|再)\s*/)
    if (!items || items.length < 2) return [line]
    const keys = items.map((item) => ONE_KEY.exec(item.trim()))
    if (!keys.every(Boolean)) return [line]
    const verb = /[\u4e00-\u9fff]/.test(line) ? "点" : "Tap "
    return keys.map((key) => verb + key![0])
  })
  if (split.every((parts) => parts.length === 1)) return plan
  const at = split.flatMap((parts, i) => parts.map(() => i))
  return Object.freeze({
    plan: formatPlan(split.flat()),
    written: Object.freeze(at.map((i) => plan.written[i] ?? lines[i]!)),
    risks: Object.freeze(at.map((i) => plan.risks[i])),
  })
}

/** Keep each remaining line together with its original wording and risk tag. */
function afterLine(shown: Tagged, start: number): Tagged {
  return Object.freeze({
    plan: formatPlan(planLines(shown.plan).slice(start)),
    written: Object.freeze(shown.written.slice(start)),
    risks: Object.freeze(shown.risks.slice(start)),
  })
}

/** A step that taps the keyboard's key that searches, goes or makes a new line (not one that sends, which is asked about first, nor one that hides the keyboard). */
const KEYBOARD_KEY = /键盘[^，,。]{0,8}(?:search|搜索|go\b|前往|return|换行|回车|enter)|(?:search|go|return|enter)["”」']?\s+(?:key\s+|button\s+)?(?:on|of) the keyboard|keyboard(?:'s)?\s+["“「']?(?:search|go|return|enter)/i
/** A plan line that taps only a key a field's keyboard has ("Tap \"go\"", "Press Search"). */
const FIELD_KEY = /^(?:\d+\.\s*)?(?:tap|press|click|hit)\s+(?:the\s+)?["“']?(?:go|search|return|enter)["”']?(?:\s+(?:key|button))?\.?$/i
/** A plan line that opens or launches an app ("Open Settings", "打开设置"). */
const OPENS = /^(?:\d+\.\s*)?(?:打开|启动|open|launch)/i
/** The line that opens `app`, in the goal's language. */
const openLine = (goal: string, app: string) => (/[\u4e00-\u9fff]/.test(goal) ? `打开${app}` : `Open ${app}`)
// A single swipe can be the goal even when the planner leaves "once" out of its line.
const ONE_SWIPE = /\b(?:swipe|scroll)(?:\s+(?:up|down|left|right))?\s+(?:once|one time|1 time)\b|\b(?:one|single) swipe\b|滑(?:动)?(?:一|1)(?:次|下)/i
const VIDEO = /视频|\b(?:video|reel|short)s?\b/i
const SAVE_ITEM = /^(?:请|帮我)?收藏|^(?:bookmark|favou?rite)\b|\b(?:add|save)\b.*\bto (?:my |the )?(?:favou?rites|bookmarks)\b/i
const BOOKMARK = /收藏|\b(?:bookmark|favou?rite)s?\b/i
/** A step that is a swipe. */
const SWIPE = /滑|刷到?下|swipe|scroll/i
/** A step of the person's own that presses a key of the keyboard: "Press Enter", "按回车". */
const PRESS_KEY = /^(?:press|hit)\s+(?:the\s+)?(?:enter|return|search|go|delete|backspace)\b|^按\s*(?:下\s*)?(?:回车|换行|搜索|删除|退格)/i
const keyLine = (line: string) => KEYBOARD_KEY.test(line) || PRESS_KEY.test(line)
/** A step that goes to the Home Screen: "Press Home", "Go back to the Home Screen", "回到主屏幕". */
const HOME_LINE = /^(?:press(?:\s+the)?\s+home\b|(?:go|return)\s+(?:back\s+)?(?:to\s+)?(?:the\s+)?home(?:\s+screen)?\b)|^(?:按\s*主屏幕|(?:回|返回)到?\s*(?:主屏幕|主屏|桌面))/i
/**
 * A step that is a long press or a drag: neither is a tap, and a tap made for one does something else (on our test
 * iPhone 15, "Long press the \"Telegram\" icon" was tapped and opened Telegram, and no folder could be made).
 * The target is found with the model's locate, and the phone's own press or drag is made there.
 */
const LONG_PRESS = /^(?:long[-\s]?press(?:es)?|press\s+and\s+hold|touch\s+and\s+hold|tap\s+and\s+hold|hold\s+down|长按)\s*(?:on\s+)?(.+?)[.。]?$/i
const DRAG = /^(?:drag|move)\s+(.+?)\s+(?:onto|on\s+to|into|in\s+to|on\s+top\s+of|over|to)\s+(.+?)[.。]?$/i
const DRAG_ZH = /^(?:把|将)?(.+?)拖(?:动)?(?:到|进|至|入)(.+?)[。]?$/
/**
 * A step that pinches: two fingers, on the phones that take them. The model answers one with a double tap (on our test
 * 15 Pro Max, Maps: five wordings of "Pinch to zoom in", five DOUBLE_TAPs), so the line's own word is taken.
 */
const PINCH = /^(?:pinch|spread\s+two\s+fingers|双指|捏合)/i
const ZOOM_OUT = /\bzoom(?:ing)?\s+(?:back\s+)?out\b|缩小/i
const ZOOM_IN = /\bzoom(?:ing)?\s+in\b|放大/i
const PINCHED_IN = /^pinch\s+(?:in|inwards?|closed?|together)\b|捏合/i
const PINCHED_OUT = /^pinch\s+(?:out|outwards?|open|apart)\b|^spread\b|张开/i
const PINCH_AT = /\b(?:on|at|around|over)\s+(.+?)(?:\s+(?:to\s+zoom|with\s+two|until|so\s+that)\b.*)?[.。]?$/i
const PINCH_SCALE = 2
/** How long a long press holds, a drag holds before it moves, and waits over its end before it lets go (iOS makes a folder only after a moment over an icon: on our test 13 Pro, over a Dock icon, 3 s made one in 7 drags of 8, 1.5 s in none of 11). */
export const PRESS_MS = 1000
export const DRAG_HOLD_MS = 1000
export const DRAG_DWELL_MS = 3000
/**
 * How a drag is made. "slide": a thing that moves as soon as it is touched (a slider's knob, a video's progress bar,
 * a map, a canvas), pressed a moment, moved and let go soon after: held half a second or more, iOS takes the press for
 * a long press, and a knob whose track changes colour under it is not followed (a slider's knob is never seen where it
 * went), so it is not pressed again either. "carry": a thing picked up by a long press (an app icon, a row of a list)
 * and moved to a place among the others. "drop": one carried onto another thing, held over it DRAG_DWELL_MS (an icon
 * onto an icon makes a folder only then). A HOLD_DRAG is never a slide: the model said it is picked up.
 */
export type DragKind = "slide" | "carry" | "drop"
/**
 * Slides made for one line of the plan before the model's next drag on it goes to the planner: on our test 13 Pro, a
 * knob let go at 36% for 37% was dragged again and again, a percent at a time, until the run's last step.
 */
const SLIDES_A_LINE = 3
export const SLIDE_HOLD_MS = 120
export const SLIDE_DWELL_MS = 200
export const CARRY_DWELL_MS = 600
/** After a slide to a value, how long the screen is given before the value is read back (a player redraws its time). */
const SLIDE_READ_MS = 300
const SLIDES = /slider|progress|scrub|seek|timeline|playhead|knob|volume|brightness|\d\s*%|\b\d{1,2}:\d{2}\b|\bmap\b|\bpan\b|canvas|\bdraw|滑块|滑杆|进度|音量|亮度|地图|画布/i
const REORDER = /\b(?:after|before|above|below|between|to the (?:top|bottom|end|start)|reorder|position)\b|之后|后面|之前|前面|上面|下面|顶部|底部|排序/i
export function dragKind(text: string, held = false): DragKind {
  if (!held && SLIDES.test(text)) return "slide"
  return REORDER.test(text) ? "carry" : "drop"
}
/** The longest a press or a drag the model asks for is held: past it, a press is no longer a press. */
const MAX_HOLD_MS = 3000
/** How sure the model must be that a place is on the screen to act there (act.ts decide's bar). */
const PRESENT = 0.5
/** A local scroll (SCROLL): the press before it moves, and one notch, as a part of the screen (a row of a time wheel). */
const SCROLL_HOLD_MS = 40
const NOTCH = 0.04
/** A scroll moves slowly, so that it stops where it is let go instead of flinging on. */
const scrollMs = (amount: number) => 200 + 70 * amount

/**
 * Where a finger goes to scroll the content at (x, y) by `amount` notches, moving `finger`, on a w x h screen: from
 * there, as far as the notches go and the screen lets it (kept 5% inside its edges).
 */
export function scrollPath(x: number, y: number, finger: Direction, amount: number, w: number, h: number): [number, number][] {
  const vertical = finger === "up" || finger === "down"
  const size = vertical ? h : w
  const sign = finger === "up" || finger === "left" ? -1 : 1
  const from = vertical ? y : x
  const to = Math.min(size * 0.95, Math.max(size * 0.05, from + sign * amount * NOTCH * size))
  return vertical ? [[x, y], [x, Math.round(to)]] : [[x, y], [Math.round(to), y]]
}

/** The kind of action a decision is, as the usage stats count them (stats.ts ACTION_KINDS). */
const STAT_KIND: Partial<Record<Decision["kind"], ActionKind>> = { key: "type", hotkey: "type", scroll: "swipe", pinch: "swipe", double: "tap", secondary: "tap", hover: "tap", confirm: "handback" }

export type Gesture = { kind: "press"; target: string } | { kind: "drag"; from: string; to: string } | { kind: "pinch"; target?: string; scale: number }

/** A point found on the screen, in thousandths of it, as the run's history says places. */
function pointOf(point: { x: number; y: number }, shot: Shot): { x: number; y: number } {
  const n = (v: number, size: number) => Math.min(1000, Math.max(0, Math.round((v / size) * 1000)))
  return { x: n(point.x, shot.width), y: n(point.y, shot.height) }
}

/** The long press, drag or pinch a plan line asks for, with what it is made on; none for any other line. */
export function gestureOf(line: string): Gesture | undefined {
  const text = line.trim().replace(/^\d+[.)、]\s*/, "")
  const press = LONG_PRESS.exec(text)
  if (press?.[1]) return { kind: "press", target: press[1].trim() }
  if (PINCH.test(text)) {
    // What the pinch is for says which way it goes before the fingers do: people write "pinch in to zoom in" too.
    const out = ZOOM_OUT.test(text) || (!ZOOM_IN.test(text) && PINCHED_IN.test(text))
    if (!out && !ZOOM_IN.test(text) && !PINCHED_OUT.test(text)) return undefined
    const target = PINCH_AT.exec(text)?.[1]?.trim()
    return { kind: "pinch", ...(target ? { target } : {}), scale: out ? 1 / PINCH_SCALE : PINCH_SCALE }
  }
  const drag = DRAG.exec(text) ?? DRAG_ZH.exec(text)
  if (drag?.[1] && drag[2] && !/^(?:on|back|forward|up|down|ahead)$/i.test(drag[1].trim())) return { kind: "drag", from: drag[1].trim(), to: drag[2].trim() }
  return undefined
}

/** A step that taps a row by its name, in quotes, four characters or more (a key's are three at most, `KEY`). */
const FIND_ROW = /(?:tap|click|open|select|choose|点击?|打开|选择?|进入)\s*(?:on\s+)?(?:the\s+)?["“「'][^"“”「」']{4,}["”」']/i
/** The op of the way a line of the plan names for a swipe. */
const WAY: Record<string, string> = { 上: "SWIPE_UP", up: "SWIPE_UP", 下: "SWIPE_DOWN", down: "SWIPE_DOWN", 左: "SWIPE_LEFT", left: "SWIPE_LEFT", 右: "SWIPE_RIGHT", right: "SWIPE_RIGHT" }
/** Times the actor went back to an earlier step of a plan than the one before, before it is taken for going round the plan. */
const BACKWARD = 2
/** Taps in a row at one place for one step of the plan before the planner checks the screen. */
const PRESSED = 4
/** A goal that adds to a shop's cart. */
const CART_GOAL = /购物车|加购|\b(?:cart|basket|shopping bag)\b/i
/** A step that adds to the cart: the product page's button, or its spec sheet's that confirms it. */
const CART_ADD = /加入购物车|加到购物车|放入购物车|加购|\badd(?:s|ed|ing)?\b[^,.;]{0,24}?\bto (?:the |my |your )?(?:shopping )?(?:cart|bag|basket|trolley)\b/i
/** A shop saying the item went into the cart: Taobao's 加购成功, 已加入购物车, "Added to cart". */
const CART_TOAST = /加购成功|已加入购物车|成功加入购物车|加入购物车成功|已加购|添加成功|已添加到购物车|\badded to (?:your |the )?(?:cart|bag|basket)\b/i
/** A step that sorts, filters or switches something: a second tap at its place undoes or changes the first. */
const TOGGLE_LINE = /排序|销量|综合|价格[从由↑↓]?|筛选|升序|降序|切换|开关|\bsort(?:s|ed|ing)?\b|\bfilter(?:s|ed|ing)?\b|\btoggle(?:s|d)?\b|\bswitch(?:es)?\b/i
/** Actions in a row for one step of the plan before the planner checks the screen. */
const SAME_STEP = 8
/**
 * Flips in a row (a tap at the place of the last one that showed new text where it was, on the same page: the next
 * card, photo or question) that the checks for taps going nowhere leave alone; past it they count again. Far above
 * a flip through a few dozen cards; a carousel that comes round again is checked then.
 */
const FLIPS = 40
/**
 * A tap at a confidence under this is unsure (GUESSING is lower: a guess). An actor that taps two places in turn,
 * each unsure, changes the screen at every tap, and nothing else here notices it for many steps.
 */
const LOW_CONFIDENCE = 0.5
/** Unsure taps in a row before the planner looks at the screen and writes the rest of the plan from it. */
const LOW_TAPS = 3
/** Steps in a row that came back to the screen of two steps before (A B A B A) before it is going back and forth. */
const BOUNCES = 3
/** Shares of the screen that differ: from this much it is another page; up to this much, the same page. */
const OTHER_PAGE = 0.1
const SAME_PAGE = 0.02
/** Swipes in a row, one way, that moved nothing before the next is taken for the page's end (`stillSwipes`). */
const STILL_SWIPES = 2
/** How far (thousandths of the screen) the tap made may be from the answer's `now` point for its prediction to be armed. */
const NOW_SLACK = 40
/** Key lines of a plan done in order sent at once to act-predict, the due one first (it may chunk the rest). */
const PREDICT_KEYS = 8
/**
 * After an app is opened, and before the planner checks the screen against the goal: how often the picture is looked
 * at again, and how many looks in a row must show the same page. At most OPENED_MS = 3 s; a page that already holds
 * still costs OPENED_STILL looks, 1 s. From a live stream (`Device.live`) the looks come every OPENED_LIVE_MS: a
 * still page costs 0.5 s, and one still moving (a splash screen, an app redrawing) is still waited for up to 3 s.
 */
const OPENED_LOOK_MS = 500
const OPENED_LIVE_MS = 250
const OPENED_MS = 3000
const OPENED_STILL = 2
/**
 * Where an app's back button is, in thousandths of the screen: the top left. A tap there that left the page as it
 * was is not made again; the phone's own way back is tried instead (on our test phone, Settings' search results
 * have no back button there, and runs tapped it five to eight times, some of them labelled "Tap General").
 */
const BACK_SPOT = { x: 200, y: 120 }
/** A plan step that goes back: the phone has its own way to (the edge swipe on an iPhone, the Back key on Android). */
const BACK = /返回|后退|\bback\b|[<‹←]/i
const BACK_BUTTON = /^(?:(?:tap|press|click) (?:the )?["']?back["']?(?: button)?|(?:点击|点按)?返回(?:按钮)?)[.!。]?$/i

const WHY: Record<string, string> = {
  home: "go to the Home Screen",
  wait: "wait for the phone",
  unsure: "Manina isn't sure about this step",
  offscreen: "what Manina wants to tap isn't on the screen",
  lost: "Manina is lost on this screen",
  repeating: "Manina keeps trying the same thing here and the screen does not change",
  bouncing: "Manina keeps going back and forth between two screens",
  notdone: "the planner says the screen does not show the goal done, and Manina finds nothing more to do",
  round: "Manina keeps going round the plan, and the planner has no check left to say the goal is done",
  unchecked: "the planner could not check the screen against the goal, so Manina can't say it is done",
  again: "Manina did the plan's last step, the page it opened asks for the same step again, and the screen does not show the goal done",
  reopening: "Manina keeps opening the same thing, and the page it opens is not the goal",
  unmoved: "the last swipes moved nothing on the screen (only what plays on it changed), so Manina can't say it is done",
  locked: "the phone is locked: unlock it, then give the task again",
  pageend: "Manina scrolled to the end of the page again and did not find what it looks for: it may not be on this phone, or have another name here",
}

/** An adding button tapped (see adds): its word, its place in thousandths of the screen, the screen it was tapped on. */
type AddTap = { key: string; at: { x: number; y: number }; on: Shot }
/** Why the planner checks the screen against the goal where the run repeats itself (`checkRepeat`). */
type Repeat = "again" | "bouncing" | "round" | "reopen" | "blind"

/** What ended a run, as codes and numbers. */
type Failure = { code: FailureCode; stage: Stage; errorClass?: ErrorClass; status?: number; retries?: number; adb?: AdbCommand }

/**
 * What the phone says of something no other plan gets past: an app it does not have, characters its keyboard cannot
 * type. The run ends there (on the real phone, with 抖音 not installed, the next plan opened TikTok, liked a video
 * there and the run ended done; with an emoji in the text, the same step was written again).
 */
const NO_WAY = /shows no app named|is not on the phone|keyboard cannot type/
/**
 * What the phone could not do, from its error: the code and the place it gave, with its retries, else that the
 * phone could not (`phone_couldnt`, where the run decides).
 */
const couldNot = (error: unknown): Failure => describeFailure(error, { code: "phone_couldnt", stage: "run.decide" })

/** What ended a run that ends with nothing more to say. */
const ENDS: Record<RunStatus, Failure> = {
  done: { code: "none", stage: "none" },
  stopped: { code: "stopped", stage: "run.decide" },
  max_steps: { code: "max_steps", stage: "run.decide" },
  needs: { code: "needs_person", stage: "run.decide" },
  error: { code: "other", stage: "other" },
}

/** The kind of each reason for handing a step back. */
const WHY_KIND: Record<string, FailureCode> = { unsure: "unsure", offscreen: "offscreen", lost: "lost" }

/** Run the task to its end. */
export async function run(brain: Brain, device: Device, options: RunOptions): Promise<RunResult> {
  const loop = new Loop(brain, device, options)
  return loop.run()
}

class Loop {
  private replay?: Replay
  /** The screen a saved OPEN was made from, until the next picture. */
  private openedSaved?: Shot
  private result: RunResult
  /** The plan the actor is shown, with its steps as written and their tags by place (see finalQuestion): only ever replaced whole. */
  private plan: Tagged = untagged("")
  /** The person wrote the steps: the planner checks the screen, and writes no plan and no text or app for a step. */
  private own: boolean
  /** The lines of the person's own steps file, as read from it; empty without one. */
  private ownSteps: string[] = []
  /** Of those, the lines written as a paste (`paste "TEXT"`, see pastedStep): put in through the phone's paste. */
  private ownPastes = new Set<number>()
  /**
   * `typed` gives no more text this run: main's quoted-text fallback tried to type, or the person was asked something
   * and may have typed (after a write of its own that reported failure, the run asks or ends). (Main's TYPE path types no text with the person's
   * own steps: the planner is not asked for it.) An OPEN does not count: on an iPhone it types the app's name into
   * Spotlight, and where the focus goes after it is a limit shared with main's fallback, which types into the focused
   * field too. Never set back.
   */
  private ownTextOff = false
  /** Lines whose text `typed` gave once, and every line with the same text: it gives none of them again. */
  private ownTyped = new Set<number>()
  /**
   * The line of the person's own steps the run is at (0 first): the one after the furthest line something was done
   * on the phone for, with the screen changed after it. `ownActed`: the line the last step did something for, or -1.
   */
  private ownAt = 0
  private visits: PageVisits
  private focus?: Field
  private landed?: { text?: string; at: number; plan: Tagged }
  private ownActed = -1
  /** The line of the person's own steps this step does, as ownLine chose it; -1: none of theirs in particular. */
  private ownDoing = -1
  /** This step is for a line of the person's own past the one the run is at: no text is typed for it. */
  private ownAhead = false
  /** The texts typed in this run. */
  private typedTexts = new Set<string>()
  /** The planner is out for this run (today's quota used): it is asked nothing more. */
  private out = false
  /** What was done, as the models are told it. The planner gets all of it; the actor from `actorFrom` on. */
  private history: string[] = []
  private actorFrom = 0
  private last?: Shot
  private action?: Action
  private same = 0
  /** The screen this step looks at. */
  private current?: Shot
  /** A hand-back already led to a new plan, with no action since. */
  private retried = false
  /** The last step the person said they did when asked, and the screen it was asked on. */
  private handed?: { message: string; shot?: Shot }
  /** Steps in a row with nothing done on the phone and the same screen. */
  private idle = 0
  /** How many actions were done on the phone, by Manina or the person. */
  private acted = 0
  /**
   * In this step something was sent to the phone (an action, one that failed, an app looked for ahead), a person was
   * asked (they may have touched the phone), or the screen was seen moving after it was read: the wait after the
   * step lets it settle. A step that only asked the planner (a CHECK, a new plan) waits for nothing: its screen stood
   * still before it was read, and nothing has moved it since.
   */
  private stirred = false
  /** This step's screen differs from the last one's. */
  private changed = false
  /** Swipes in a row that moved nothing on a screen where something plays (`swipedNothing`). */
  private unmoved = 0
  /**
   * Swipes in a row, one way, that left the page where it was: the end of the page that way, and what the plan swipes
   * for is not on it (on our test simulator, "Date & Time" looked for on a General page that has none: swiped up 70
   * times to the step limit).
   */
  private stillSwipes: { direction: string; count: number } | undefined
  /** The times this run came to a page's end (`stillSwipes`): the second ends it. */
  private pageEnds = 0
  /**
   * The irreversible buttons tapped in this run (see irreversibleTap), each with the screen it was tapped on. Whatever
   * the plan or the mode says, a money button is tapped once a run, and any other not again on a screen that did not
   * change (on the test phone, with --mode always, an order button was tapped a second time right after the first).
   */
  private finals = new Map<string, Shot>()
  /**
   * The adding buttons ("+", Save, 添加, see addingTap) tapped in this run with the screen changed after them, since the
   * plan was last written: each tap with its place and the screen it was made on; `adding`: the one the last action
   * tapped. Such a button is tapped again at its place on that page only where the plan names it more often (on our
   * test iPhone, Clock: "Tap +" and "Tap Save" went round 7 times, 7 alarms saved for one). The word alone says
   * little: the actor names a step by the goal ("add a contact ...") or by the line before ("Tap +" for the new form's
   * First name), and on our test simulator a run ended as soon as such a step was tapped elsewhere on a new page.
   */
  private adds = new Map<string, AddTap[]>()
  /**
   * A shopping goal (CART_GOAL): after each tap the screen is read for the shop's word that the item went into the cart
   * (CART_TOAST); `cartAdded`, the screen it was read on. A tap for adding to the cart again on that page is not made:
   * the planner checks the screen against the goal (a shop's page still shows the button after the item went in, and
   * it was tapped again and again). `cartChecked`: that check was made for this page, and the next such tap ends the run.
   */
  private cartAdded?: Shot
  private cartChecked = false
  /** The plan those counts are for. */
  private addsFor = ""
  private adding?: AddTap
  /** This step's plan is one done in order (see dueIn): each of its lines is tapped once, in turn. */
  private inOrder = false
  /** The app the last Open opened. */
  private lastOpen = ""
  /** The confidence of the last step's unsure WAIT, when it was one. */
  private unsureWait?: number | null
  /** Every app this run opened, by the name it was opened by, in lower case. */
  private openedApps = new Set<string>()
  /** `acted` when it was opened, and whether the planner was told that it is open. */
  private openedAt = 0
  private toldOpen = false
  private consecutiveHomes = 0
  /** The last action's kind, after this step's history took it. */
  private previous = ""
  /** The last action made other than a wait was typing. */
  private typedLast = false
  /** The plan done in order is a keypad's keys (`dueIn`): every line after the one that opens the app presses a key. */
  private keypadPlan = false
  /** Lines of the plan the last action pressed on the keyboard (`keyedOnKeyboard`), 0 for none. */
  private keyedLines = 0
  /** Keys pressed on the keyboard changed nothing in this run: the app takes no keyboard, so its keys are tapped. */
  private keysRefused = false
  /** What the person sent while it ran, in the order it was taken up. */
  private said: string[] = []
  private phase: Phase = "screen"
  /** Taps in a row at about the same place after which the screen stayed the same, and that place. */
  private repeats = 0
  private spot?: { x: number; y: number }
  /** The last tap was at the bottom edge and left the page as it was: the next action scrolls the page up. */
  private covered = false
  /** The screen on which that tap was seen to change nothing. */
  private coveredOn?: Shot
  /** That scroll is the one about to be made: a short one (COVERED_SCROLL) where the phone can make it. */
  private nudging = false
  /** The steps of the plan the page was scrolled up for, after a tap at the bottom edge that changed nothing. */
  private coveredFor = new Set<string>()
  /**
   * The scroll up `covered` made moved nothing: the page does not scroll (a calculator's keypad), and a tap at its
   * bottom edge is not followed by one again in this run.
   */
  private coveredStill: "no" | "swiped" | "still" = "no"
  /**
   * Taps in a row at one place, each leaving the page as it was (the pointer's own circle and a blinking cursor still
   * change a few pixels, so `repeats` does not see them), and that place.
   */
  private stillTaps = 0
  private stillSpot?: { x: number; y: number }
  /** The phone's own way back was taken for those taps; and the last tap made. */
  private stillBack = false
  private lastTap?: { x: number; y: number }
  /** Flips in a row (FLIPS), and the screen of the flip before the last, whose text a flip is not to come back to. */
  private flips = 0
  private flippedFrom?: Shot
  /** The text read on each shot, read once. */
  private texts = new WeakMap<Shot, Promise<Token[] | undefined>>()
  /** The last taps in a row (none between them), each with the plan step it was for and whether it was unsure. */
  private taps: { x: number; y: number; step: string; low: boolean }[] = []
  /**
   * Times measured in this step, by kind. Once the step is recorded it is the step itself, so the settle after it is
   * written into it (a slow step on our test phone was told apart into the model, the pointer and the waits).
   */
  private timing: Timing = {}
  /** Taps in a row each at a confidence under LOW_CONFIDENCE. */
  private lowTaps = 0
  /** The step said already, before the run's turn ended. */
  private shown?: Step
  /** Steps in a row the actor was guessing on a screen that stayed the same. */
  private guessing = 0
  /** Times the planner looked at an app before it was left for another (twice a run at most). */
  private carried = 0
  private blind = 0
  /** What was tried on this screen since it last changed: going back the phone's way, a new plan, a swipe the planner asked for. */
  private tried = { back: false, replan: false, swipe: false }
  /** `acted` when a planner that sees the screen last wrote a plan: until something is done, the plan in hand was written for this very screen. */
  private plannedAt = -1
  /** The screens of the last two steps, and steps in a row that came back to the screen of two steps before. */
  private seen: Shot[] = []
  private bounces = 0
  /** The plan whose last step the actor chose, and the actions done by then: done after it, the plan is through. */
  private finished?: { plan: string; acted: number }
  /** The plan's last step, tapped: the plan it was in, and the actions made before the tap. */
  private lastStep?: { plan: string; acted: number }
  /** The plan line a long press or drag was last made for: made once, the next action for that line is the actor's. */
  private gesturedLine?: { plan: string; no: number; times: number }
  /**
   * A drag whose end was not read back as what was asked: a DONE after it is checked by the planner, never taken on
   * the model's word. And the line whose slide was read back at the value asked for: another drag the model asks
   * for on it is a check of the screen instead.
   */
  private dragUnread = false
  private unverifiedSlider = false
  private slidTo?: { plan: string; no: number }
  /** Checks for the whole run, and the action count when a check disputed the current goal. */
  private checks = 0
  private checkedAt = -1
  private counts: RunStats = {
    failure_code: "none", failure_stage: "none", error_class: "none", http_status: 0, failed_step: 0, failed_action: "none", call_retries: 0,
    step_attempts: 0, steps_done: 0, last_step_ms: 0, plan_failures: 0, plan_failure_code: "none",
    steps: 0, actions: 0, taps: 0, swipes: 0, types: 0, opens: 0, backs: 0, homes: 0, waits: 0, by_person: 0, done_by_person: false, unsure: 0, rewrites: 0, v2_native: 0, v2_planner: 0, confirms: 0, unchanged: 0, taps_unchanged: 0,
    taps_corrected: 0, pointer_corrections: 0, pointer_not_found: 0, pointer_gave_up: 0, pointer_nowhere: 0, replans: 0, done_checks: 0, not_done: 0, stalls: 0, messages: 0, screen_ms: 0, plan_ms: 0, model_ms: 0, phone_ms: 0, act_calls: 0, step_ms_p50: 0, calibrate_ms: 0, link_wait_ms: 0,
  }
  /** The phone's calibrating and link waits when the run started: the run's own are what came after. */
  private spentAtStart = { calibrate: 0, link: 0 }
  /** How long each step took. */
  private stepMs: number[] = []
  private planned = false
  /**
   * The model calls made and what the Manina account's act answers said of themselves, for the run's record (never
   * the usage stats). Counted at each call the run makes, once however many times the call is sent.
   */
  private tally = new Tally()
  /** For the phone's own lookups: each one that asks a model is counted, while this run holds the phone. */
  readonly meter: Meter = { call: () => this.tally.lookup() }
  private release: () => void
  /** The step it is at, the kind of action it is on, and the plan step the model chose before this one, and how often in a row. */
  private at = 0
  private kind: ActionKind = "none"
  private planStep = ""
  /** How many steps in a row chose the same plan step, and that count for the step now (0 until the model answers). */
  private streak = 0
  private attempts = 0
  /**
   * A plan with the same key twice (the keys of a sum on a calculator, four of them "+"; see KEY): its steps
   * are done in order, one at a time. The actor is shown only the step that is due, `at` (0 the first), and its
   * history from when that step became due; the step after it is due once something was done for this one
   * (`acted`) and the screen changed, except for a clear key. The actor cannot tell such steps apart: on the real
   * phone, shown twelve keys, it tapped "2", "+", "3", then "5" with no "+", went back to the "3" and the "2", and
   * tapped those two in turn until max_steps; shown the plan from the step it had reached, it left every "+" out.
   */
  private due: { plan?: Tagged; at: number; acted: boolean } = { at: 0, acted: false }
  /** This step found every step of such a plan done, with no word of the actor's. */
  private dueDone = false
  /** The check made when the first plan only opened the app just opened found the goal done: the run ends done. */
  private openDone = false
  /** The app opened while the first step's actor was asked (`openAhead`), held until the step opens it. */
  private opening: { app: string; go: (to: { next?: string } | false) => void; done: Promise<void> } | undefined
  /** Checks asked because the executor said done (MAX_DONE_CHECKS). */
  private doneChecks = 0
  /** The planner was asked once what the app holds from before (see step). */
  private lookedIn = false
  /**
   * The app the run opens first, from the Home Screen (fromHome), before any plan is written: the planner writes the
   * first plan once that app is in front, from its own screen. Written on the Home Screen, the plan could only say to
   * open the app, and the planner was asked a second time as soon as it opened (on our test phone, the plan for
   * Calendar was "Open Calendar" alone, then a check of the open app wrote the rest).
   */
  private opensFirst = ""
  /** In the plan `due` is of: the step the actor chose last (0 for none), and how often it chose an earlier one than the one before. */
  private chosen = 0
  private backward = 0
  /** Turns of the loop that were no step: the ends of plans done in order that the run went on from. */
  private free = 0
  /** An open that failed for want of Spotlight was made again from the Home Screen (once a run). */
  private homeRetry = false
  /** The step's picture was taken as soon as the screen stood still after a change (`settle`, early). */
  private earlyShot = false
  /** Such a picture was found moved before its answer was acted on (a sliding banner): from then on every settle waits the whole time. */
  private lateMove = false
  /** The last settle ended because the screen stood still (`settle`, "still"): nothing plays on it. */
  private stood = false
  /** What was done, as `history`, each with the step of the plan it was for: what the planner is told. */
  private story: string[] = []
  private forLine = ""
  /** The last tap: where (thousandths), on which screen, for which step, and the count of actions it made. */
  private tapped?: { at: { x: number; y: number }; before: Shot; line: string; acted: number }
  /** A tap that opened a page the planner found not the goal (the tap the check right after it followed). */
  private deadEnd?: { at: { x: number; y: number }; before: Shot; line: string; acted: number }
  /** Whether the planner was asked for another way than a dead end's tap, once a run. */
  private elsewhere = false
  /** Plans the planner was asked to write again, or that a check found not done: it is told them, not to write them again. */
  private gone: string[] = []
  /** Taps in a row at about the same place for the same step of the plan, whether or not the screen changed, and that place. */
  private pressed = 0
  private pressedAt?: { x: number; y: number }
  private confidence?: number
  /** The line the step taps, in the plan it was shown, and whether the tap before it left the page as it was. */
  private tapLine?: { shown: Tagged; at: number; stayed: boolean }
  /** The places of the plan's next lines, found on the screen `shot` while the tap before them was made (`lookAhead`). */
  private ahead?: { plan: Tagged; shot: Shot; next: number; found: Promise<{ x: number; y: number } | undefined>[] }

  constructor(private brain: Brain, private device: Device, private o: RunOptions) {
    // Every action on the phone is timed.
    this.device = new Proxy(device, {
      get: (target, key) => {
        const value = Reflect.get(target, key, target)
        if (typeof value !== "function") return value
        if (!TIMED.has(String(key))) return value.bind(target)
        const counted = key === "tapConfirmed" || ACTIONS.has(String(key))
        return async (...args: unknown[]) => {
          const started = Date.now()
          if (counted) this.kind = key === "tapConfirmed" ? "tap" : String(key) as ActionKind
          const aim = target.aim && { ...target.aim }
          const aimMs = target.aimMs
          try {
            return await value.apply(target, args)
          } finally {
            const took = Date.now() - started
            if (counted) this.counts.phone_ms += took
            if (counted && aim && target.aim) {
              this.counts.pointer_not_found += target.aim.notFound - aim.notFound
              this.counts.pointer_gave_up += target.aim.gaveUp - aim.gaveUp
              this.counts.pointer_nowhere += target.aim.nowhere - aim.nowhere
            }
            // A phone that steers a pointer says how long that took; the rest is the action itself.
            const aimed = aimMs !== undefined && target.aimMs !== undefined ? target.aimMs - aimMs : 0
            this.time("aim_ms", aimed)
            this.time("do_ms", took - aimed)
          }
        }
      },
    })
    this.visits = new PageVisits(o.goal)
    const own = Boolean(o.steps?.trim())
    this.own = own
    if (brain.planner?.sees) this.replay = o.replay
    if (own) {
      // A paste line is shown to the model as the line that types its text: it did not know "paste", and said the step
      // was done with nothing put in (a CHECK and then DONE).
      const lines = planLines(o.steps!)
      this.ownSteps = lines.map((line, i) => {
        const typed = pastedStep(line)
        if (typed) this.ownPastes.add(i)
        return typed ?? line
      })
      this.plan = untagged(formatPlan(this.ownSteps))
    }
    this.result = {
      id: o.id ?? crypto.randomUUID(),
      at: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
      goal: o.goal,
      phone: device.name,
      planner: own ? "own" : "auto",
      plan: "",
      status: "stopped",
      text: "",
      seconds: 0,
      steps: [],
    }
    // The phone's own lookups count for this run from here until it ends (see Loop.run).
    this.release = metering(device, this.meter)
  }

  private emit(event: RunEvent) {
    if (event.type === "plan") {
      if (this.planned) this.counts.replans++
      this.planned = true
    }
    this.o.onEvent?.(event)
  }
  private note(text: string) {
    this.emit({ type: "note", text })
  }
  /** Adds to a time of this step (`timing`); nothing measured is left out rather than written as 0. */
  private time(kind: keyof Timing, ms: number) {
    if (ms > 0) this.timing[kind] = (this.timing[kind] ?? 0) + ms
  }
  /** What the planner found out for a goal that asks something, said with its DONE. */
  private answer?: string
  /** How the run ends: its status, the text said with it, and what ended it, as codes. False: it goes on no more. */
  private end(status: RunStatus, text: string, failure: Failure = ENDS[status]): false {
    if (this.unverifiedSlider && status === "done") {
      status = "needs"
      text = "Could not verify the slider position. Check its value on the phone before continuing."
      failure = { ...failure, code: "not_done", stage: "run.decide" }
    }
    if (status === "needs") this.device.used?.()
    this.result.status = status
    this.result.text = text
    const c = this.counts
    c.failure_code = failure.code
    c.failure_stage = failure.stage
    if (status === "stopped") c.last_phase = this.phase
    c.error_class = failure.errorClass ?? "none"
    c.http_status = failure.status ?? 0
    c.call_retries = failure.retries ?? 0
    c.adb_command = failure.adb
    return false
  }
  /** Check the requested page or arithmetic result independently of the model verdict. */
  private async done(step: Step, answer = this.answer): Promise<false> {
    const title = this.visits.pages.at(-1) ?? destination(this.said.at(-1) ?? this.o.goal)
    if (title) {
      const words = this.current && await this.screenTokens(this.current)
      if (words) this.visits.observe(words)
      if (!words || (!otherScript(words, title) && (!hasTitle(words, title) || this.visits.remaining.length))) {
        step.op = "CHECK"
        delete step.checked
        this.counts.not_done++
        return this.end("needs", "Could not verify the requested page titles.", { code: "not_done", stage: "run.decide" })
      }
    }
    const goal = this.said.at(-1) ?? this.o.goal
    if (this.device.source === "iphone" && /\btime ?zone\b|\u65f6\u533a/i.test(goal) && guardSwitches(goal, goal) &&
        this.current && emptyTimeZone(await this.screenTokens(this.current) ?? [])) {
      step.op = "CHECK"
      delete step.checked
      this.counts.not_done++
      return this.end("needs", "The time zone value is not visible yet.", { code: "not_done", stage: "run.decide" })
    }
    const expected = this.device.source === "iphone" ? calculatorAnswer(goal) : undefined
    if (expected === undefined) return this.end("done", answer ?? "done")
    const words = this.current && await this.screenTokens(this.current)
    const shown = words && this.current && calculatorDisplay(words, this.current.width > this.current.height)
    if (shown !== expected) {
      step.op = "CHECK"
      delete step.checked
      this.counts.not_done++
      const reason = shown === undefined ? "Could not read the calculator display" : `Calculator shows ${shown}`
      return this.end("needs", `${reason}. Expected ${expected}.`, { code: "not_done", stage: "run.decide" })
    }
    step.checked = true
    return this.end("done", String(shown))
  }
  /** The run ends with what the planner said when it found that the run cannot go on (`plannerNeeds`). */
  private plannerEnds(): false {
    return this.end("needs", this.plannerNeeds!, { code: "not_done", stage: "run.decide" })
  }
  /**
   * The phone could not do this step: it is said now, as not done, before why and before any new plan (said at the
   * end of the turn, "9 typed ..." came under the failure and the new plan, as if it had been typed after them).
   */
  private fail(step: Step) {
    step.failed = true
    this.stirred = true
    this.shown = step
    this.emit({ type: "step", step: { ...step } })
  }
  /** Whether the planner writes the plan, and writes it again: there is one, it is not out, and the steps are not the person's. */
  private get auto(): boolean {
    return !this.own && !this.out && Boolean(this.brain.planner)
  }
  private get mode(): Mode {
    // None said or one the config file misspells is the careful one: the server passes DEFAULT_MODE when none is set.
    return MODES.find((mode) => mode === this.o.mode) ?? "ask"
  }
  /** The goal as it stands: the one the run started with, and what the person sent since. */
  private get goal(): string {
    return goalWith(this.o.goal, this.said)
  }
  private get stopped() {
    return Boolean(this.o.signal?.aborted)
  }

  /** When the run started: no picture from before it is looked at (`Device.frame`). */
  private startedAt = 0

  async run(): Promise<RunResult> {
    // The phone's lookups are this run's until it ends, however it ends: let go as the run's own end, with no step
    // of its own between the run's last line and the caller.
    try {
      const started = (this.startedAt = Date.now())
      this.spentAtStart = { calibrate: this.device.calibrateMs ?? 0, link: this.device.linkWaitMs ?? 0 }
      const max = this.o.maxSteps ?? DEFAULT_MAX_STEPS
      // The sign-in and the connection to the model made ready while the phone goes Home.
      if (!this.stopped) this.brain.actor.warm?.()
      const prepared = await this.fromHome()
      if (prepared && this.stopped) this.end("stopped", "stopped")
      const ready = prepared && !this.stopped && (await this.calibrated())
      for (let n = 1; ready; n++) {
        if (max > 0 && n - this.free > max) {
          this.end("max_steps", `stopped after ${max} steps without finishing (--max-steps)`)
          break
        }
        let more = false
        const stepStarted = Date.now()
        const before = this.acted
        this.stirred = false
        try {
          more = await this.step(n).finally(() => this.dropOpening())
          if (more && this.plannerNeeds) more = this.plannerEnds()
          // Done: a step the run went on from, or the one that ended it done. One that ended it otherwise is not.
          if (more || this.result.status === "done") this.counts.steps_done++
          // Waiting and planning again on a screen that stays the same are not progress: a run that only does those is stuck.
          this.idle = this.acted === before && !this.changed ? this.idle + 1 : 0
          if (more && this.idle >= IDLE_LIMIT) {
            this.end("needs", `nothing was done on the phone for ${IDLE_LIMIT} steps in a row: stuck on this screen`, { code: "stuck", stage: "run.decide" })
            more = false
          }
        } catch (error) {
          if (!this.stopped) {
            // A network error says the host it could not reach, and that the run can be started again.
            const net = unreachable(error)
            const failure = describeFailure(error, PHASES[this.phase])
            // The phone's screen stopped coming here (an iPhone's mirroring ended): a person has to bring it back, and
            // the run is left to them, said so, rather than an error (on the real phone, Airplane Mode turned on by
            // the task cut the Wi-Fi that carries an iPhone's screen).
            if (failure.code === "mirroring_lost") this.end("needs", `${(error as Error).message}. The phone's screen stopped coming to this computer: an iPhone's mirroring ends when its Wi-Fi goes off (Airplane Mode, Wi-Fi off)`, failure)
            else this.end("error", net ? new UnreachableError(net.host, net.code).message : (error as Error).message, failure)
            // A network error, or Manina's service slow or unavailable for a moment: the same run may be started again.
            if (net || (error instanceof ApiError && error.kind === "unavailable")) this.result.retryable = true
            this.o.onError?.(error)
          }
          more = false
          if (!this.stopped) break
        } finally {
          this.counts.last_step_ms = Date.now() - stepStarted
          this.stepMs.push(this.counts.last_step_ms)
        }
        if (more && !this.stopped && !this.keyedLines && (this.stirred || this.acted !== before)) await this.settle()
        if (this.stopped) {
          this.end("stopped", "stopped")
          break
        }
        if (!more) break
      }
      this.result.plan = this.plan.plan
      this.result.seconds = (Date.now() - started) / 1000
      if (this.o.onStats) {
        const c = this.counts
        const ms = (value: number) => Math.round(value / 100) * 100
        this.o.onStats({
          ...c,
          failed_step: this.at,
          failed_action: this.kind,
          step_attempts: this.attempts,
          ...(this.confidence != null ? { failed_confidence: Math.round(this.confidence * 100) / 100 } : {}),
          steps: this.result.steps.length,
          messages: this.said.length,
          screen_ms: ms(c.screen_ms),
          plan_ms: ms(c.plan_ms),
          model_ms: ms(c.model_ms),
          phone_ms: ms(c.phone_ms),
          last_step_ms: ms(c.last_step_ms),
          act_calls: this.brain.actor.id === "manina" ? this.tally.actorCalls() : 0,
          step_ms_p50: ms(median(this.stepMs)),
          calibrate_ms: ms((this.device.calibrateMs ?? 0) - this.spentAtStart.calibrate),
          link_wait_ms: ms((this.device.linkWaitMs ?? 0) - this.spentAtStart.link),
        })
      }
      this.result.calls = this.tally.written()
      if (this.o.replay) {
        const { calls, approvals, lookups } = this.o.replay
        this.result.calls.locate += lookups
        this.result.calls.flow = { calls, approvals }
      }
      this.emit({ type: "end", result: this.result })
      return this.result
    } finally {
      this.release()
    }
  }

  /**
   * Whether the swipe just made moved nothing on a screen where something plays: the screen changed, as it does while
   * a video plays, but its text (the video's title and channel, the buttons over it) reads as it did before the
   * swipe. On our test phone, swipes in a full-screen video feed that sprang back each counted as a changed screen,
   * so the run never planned again, and the check took the video on the screen for videos gone through. Not told
   * (false) where this computer cannot read text, a second look is slow (screenshots), or nothing plays: a photo
   * that a swipe brought in changes the screen with its text the same.
   */
  private async swipedNothing(before: Shot, now: Shot): Promise<boolean> {
    if (!textReader()) return false
    const started = Date.now()
    try {
      await sleep(MOMENT_MS, this.o.signal)
      const asked = Date.now()
      const frame = await this.device.frame(this.o.signal)
      if (Date.now() - asked > MOMENT_MS || !playing(now.thumb, await frameThumb(frame))) return false
    } catch {
      return false
    } finally {
      this.counts.screen_ms += Date.now() - started
    }
    return this.sameWords(before, now)
  }

  /**
   * Whether the action just made was a flip: a tap at the place of the tap before, on the same page (OTHER_PAGE),
   * that left new text on the screen (`newText`), new also against the screen before the flip before (so not a menu
   * opened and closed in turn). Read only for such a tap; false where this computer cannot read text. A message from
   * the person or another page ends the flips (they are counted again from the next).
   */
  private async flipped(shot: Shot): Promise<boolean> {
    const tap = this.action?.action === "tap" ? this.action : undefined
    if (!tap || !this.lastTap || !near(this.lastTap, tap) || this.said.length !== this.saidAtFlip || screenMoved(this.last!, shot) >= OTHER_PAGE) {
      this.saidAtFlip = this.said.length
      return false
    }
    if (!textReader()) return false
    const [now, was, before] = await Promise.all([
      this.screenTokens(shot),
      this.screenTokens(this.last!),
      this.flippedFrom ? this.screenTokens(this.flippedFrom) : undefined,
    ])
    if (!now || !was) return false
    return newText(was, now) && (!before || newText(before, now))
  }
  private saidAtFlip = 0

  /** The text on a shot, read on this computer; undefined where it cannot read text, or the reading failed. */
  private async readText(shot: Shot): Promise<Token[] | undefined> {
    const reader = textReader()
    if (!reader) return undefined
    const started = Date.now()
    try {
      return await ocr(reader, Buffer.from(shot.base64, "base64"), { signal: this.o.signal, timeout: 5000 })
    } catch {
      return undefined
    } finally {
      this.counts.screen_ms += Date.now() - started
    }
  }

  /** Cached screen tokens for `shot`: prefers local OCR on the in-memory shot in production, with a live device.texts fallback for the current shot in tests. */
  private screenTokens(shot: Shot): Promise<Token[] | undefined> {
    let got = this.texts.get(shot)
    if (!got) {
      const reader = textReader()
      if (reader && process.env.NODE_ENV !== "test") got = this.readText(shot)
      else if (shot === this.current && this.device.texts) got = this.device.texts(this.o.signal).catch(() => undefined)
      else if (reader) got = this.readText(shot)
      else got = Promise.resolve(undefined)
      void got.then((tokens) => {
        if (tokens) this.resolvedTokens.set(shot, tokens)
        else this.texts.delete(shot) // A later check can retry a failed read.
      })
      this.texts.set(shot, got)
    }
    return got
  }

  /** Whether two shots read as the same text (`sameText`); false where this computer cannot read text. */
  private async sameWords(before: Shot, now: Shot): Promise<boolean> {
    if (!textReader()) return false
    const [a, b] = await Promise.all([this.screenTokens(before), this.screenTokens(now)])
    return !!a && !!b && sameText(a, b)
  }

  /**
   * After an app was opened, and before a check: pictures until OPENED_STILL looks in a row show the same page,
   * for OPENED_MS at most, and the last one.
   */
  private async stillShot(shot: Shot, before?: Shot): Promise<Shot> {
    const started = Date.now()
    try {
      const every = this.o.pauses ? this.o.pauses.settle : (await this.device.live?.(this.o.signal)) ? OPENED_LIVE_MS : OPENED_LOOK_MS
      // `before`: the screen the app was opened from. Still looks at it are not the app (a saved OPEN returns at once,
      // and the first pictures after it could still be the Home Screen).
      let away = !before || screenMoved(before, shot) > SAME_PAGE
      for (let looks = 0, still = 0; looks < OPENED_MS / (this.o.pauses ? OPENED_LOOK_MS : every) && (still < OPENED_STILL || !away); looks++) {
        await Bun.sleep(every)
        const next = await makeShot(await this.device.frame(this.o.signal))
        away ||= screenMoved(before!, next) > SAME_PAGE
        still = away && screenMoved(shot, next) <= SAME_PAGE ? still + 1 : 0
        shot = next
      }
      return shot
    } finally {
      this.counts.screen_ms += Date.now() - started
    }
  }

  /** Lets the screen settle after an action: until it stops changing where the phone can tell (Android's stream, an iPhone's picture), else SETTLE_MS. */
  private async settle(): Promise<void> {
    const started = Date.now()
    this.stood = false
    try {
      if (this.o.pauses) await Bun.sleep(this.o.pauses.settle)
      else if (process.env.MANINA_SETTLE_DHASH === "1") await this.stillByHash()
      else if (this.device.settle) {
        const tap = this.tapLine
        const ahead = this.ahead
        let keypad = false
        if (this.action?.action === "tap" && tap?.stayed && ahead?.plan === tap.shown && ahead.next === tap.at + 1) {
          const lines = planLines(tap.shown.plan)
          keypad = keypadKey(lines[tap.at] ?? "") && keypadKey(lines[ahead.next] ?? "")
        }
        if (!keypad && this.action?.action === "tap" && this.predicted?.envelope.predictType === "SAME_SCREEN_CHUNK") {
          keypad = keypadKey(this.forLine) || keypadKey(this.predicted.now.target ?? "")
        }
        // Taken as settled as soon as the screen changed and stood still: not again in this run once such a picture
        // moved (a page that keeps moving would have each answer thrown away).
        // On by default on Android (measured on our test Mi Note); on an iPhone only with MANINA_EARLY_SETTLE=1 until
        // it is measured there.
        const asked = process.env.MANINA_EARLY_SETTLE
        const saving = this.action?.action === "tap" && SAVE_TAP.test(this.forLine)
        const early = !this.lateMove && !saving && (asked === "1" || (asked !== "0" && this.device.source !== "iphone"))
        const most = this.action?.action === "swipe" ? SWIPE_SETTLE_MS : saving ? SAVE_SETTLE_MS : SETTLE_MS
        const settled = await this.device.settle(most, this.o.signal, keypad, early)
        this.earlyShot = settled === "early"
        this.stood = settled === "still"
      } else await Bun.sleep(SETTLE_MS)
    } finally {
      this.time("settle_ms", Date.now() - started)
    }
  }

  /**
   * Experiment (MANINA_SETTLE_DHASH=1), in place of the phone's own settle: two pictures STILL_GAP_MS apart whose
   * hashes differ in STILL_BITS bits at most, STILL_MOST_MS at most.
   */
  private async stillByHash(): Promise<void> {
    const started = Date.now()
    try {
      let last = dhash(await frameThumb(await this.device.frame(this.o.signal)))
      while (Date.now() - started < STILL_MOST_MS && !this.stopped) {
        await Bun.sleep(Math.min(STILL_GAP_MS, STILL_MOST_MS - (Date.now() - started)))
        const now = dhash(await frameThumb(await this.device.frame(this.o.signal)))
        if (hamming(last, now) <= STILL_BITS) return void (this.stood = true)
        last = now
      }
    } catch {}
  }

  /**
   * An iPhone's pointer travel measured before the first step when it is still the default (`Device.calibrate`).
   * Not measured, the run ends in needs before its first step, so no model is called: aimed with another phone's
   * travel, taps land off, and every step a model call. The text says what to do.
   * False when the run ended (or was stopped) meanwhile.
   */
  private async calibrated(): Promise<boolean> {
    if (!this.device.calibrate || this.stopped) return true
    const due = this.device.calibration?.()
    if (due === "default" || due === "failed") this.note("measuring the pointer on this iPhone first: 10 to 60 s, longer when its picture comes late")
    try {
      await this.device.calibrate(this.o.signal)
    } catch (error) {
      if (this.stopped) this.end("stopped", "stopped")
      else this.end("needs", `nothing was done and no model was asked: ${(error as Error).message}`, describeFailure(error, { code: "calibration_failed", stage: "iphone.input" }))
      return false
    }
    return true
  }

  /**
   * A goal that begins by opening an app starts from the Home Screen: what the last run left on the screen (the app
   * on a page of its own, an old search) is not taken for this run's work, by the planner or the actor. Not with
   * the person's own steps, which may start where the phone is.
   */
  private async fromHome(): Promise<boolean> {
    const app = this.result.planner === "own" ? "" : appFromGoal(this.o.goal)
    if (!app || this.stopped || homeForbidden(this.o.goal)) return true
    this.note(`the goal opens ${app}: starting from the Home Screen, not from what was left on the screen`)
    try {
      await this.device.home(this.o.signal)
      this.counts.homes++
      this.counts.actions++
      await this.settle()
      this.opensFirst = app
    } catch (error) {
      // Do not plan another attempt to open the app after Home recognition failed.
      const failure = codeOf(error)
      if (!this.stopped && failure?.code === "ocr_failed" && failure.stage === "iphone.ocr") {
        this.end("error", (error as Error).message, describeFailure(error, failure))
        this.o.onError?.(error)
        return false
      }
      if (!this.stopped) this.note("couldn't go to the Home Screen first: " + (error as Error).message)
    }
    return true
  }

  /** What the planner said when it found that the run cannot go on (its `NEEDS:` answer). */
  private plannerNeeds?: string
  /** The plan Manina's own model wrote (planByModel), and its answer for the plan's first action, not yet used. */
  private modelAnswer?: { plan: string; answer: ActResult }
  /** Manina's own model wrote the run's first plan: it writes the plan again when the app opens, too. */
  private modelPlanned = false

  /**
   * A plan written by Manina's own model from this screen, with the first action of it (act with want_plan): one
   * call where the planner and then the model were two. Only where both are the Manina account's and the goal is
   * short (simpleGoal); undefined when it gives none, and the planner is asked as before.
   */
  private async planByModel(shot: Shot): Promise<Tagged | undefined> {
    if (!this.auto || !this.brain.actor.plans || this.brain.planner?.id !== "manina" || !simpleGoal(this.o.goal)) return undefined
    this.tally.count("act")
    try {
      const answer = await this.brain.actor.act({ goal: this.goal, shot, plan: "", history: historyText(this.history, this.actorFrom), runId: this.result.id, signal: this.o.signal, wantPlan: true })
      this.tally.answered(answer)
      // Only a plan the model wrote (`planned`): for a goal it takes for too hard it writes none, and its `plan` is the
      // goal as one line. The planner writes that one, and the next run asks the model again.
      const lines = planLines(answer.planned ?? "")
      if (lines.length === 0 || isDonePlan(answer.planned!) || needsReason(answer.planned!)) return undefined
      const plan = keysApart(untagged(formatPlan(lines)))
      this.modelAnswer = { plan: plan.plan, answer }
      this.plannedAt = this.acted
      this.modelPlanned = true
      return plan
    } catch (error) {
      this.tally.answered(error)
      if (this.stopped || needsCredit(error)) throw error
      return undefined
    }
  }

  /** The run's first plan, by Manina's own model (`byModel`) or else the planner; none from either. */
  private async firstPlan(shot: Shot): Promise<{ first?: Tagged; byModel?: Tagged }> {
    const byModel = await this.planByModel(shot)
    // The beta model with no plan (MANINA_ACT_MODEL=beta-goal): no first plan is written, the goal is the plan.
    return { byModel, first: byModel ?? (actModel() === "beta-goal" ? undefined : await this.planner(shot, { kind: "plan" })) }
  }

  /**
   * The planner writes the plan again from this screen. A plan it gives (that `takes`, when said) is the run's plan from
   * here, said with `why`, and the count of the same step starts over. Whether it was taken.
   */
  private async replanned(shot: Shot, why: string, takes: (plan: string) => boolean = () => true): Promise<boolean> {
    const next = await this.planner(shot, { kind: "replan", plan: this.plan.plan, history: historyText(this.history) })
    if (!next || !takes(next.plan)) return false
    this.newPlan(next, why)
    return true
  }

  /** `next` is the run's plan from here, said with `why`, and the count of the same step starts over; `afresh`: the actor's history too. */
  private newPlan(next: Tagged, why: string, afresh = false): void {
    this.plan = next
    this.same = 0
    this.predicted = undefined
    if (afresh) this.actorFrom = this.history.length
    this.emit({ type: "plan", plan: next.plan, why })
  }

  /** A plan from the planner, with its lines as written and its tags; undefined when none came. It replaces nothing. */
  private async planner(shot: Shot, ask: Ask & { kind: "plan" | "replan" | "check" }): Promise<Tagged | undefined> {
    // Any plan asked for meanwhile (an unsure open replanned) is the plan: none is written again for the app.
    this.opensFirst = ""
    const answer = await this.askPlanner(shot, ask)
    // The planner says the run cannot go on (an error page that a reload did not clear): no plan; the run ends as needs
    // with what it said, never done (on our test phone, Safari reloaded an address that does not exist 43 steps long).
    const why = answer ? needsReason(answer) : undefined
    if (why) {
      this.plannerNeeds = why
      return undefined
    }
    // A chat planner is shown the screen only when it checks: the plan it writes otherwise is from the goal alone.
    if (answer && (ask.kind === "check" ? this.brain.planner?.sees : this.brain.planner?.plansSeeing)) this.plannedAt = this.acted
    return answer ? keysApart(readRisks(answer)) : undefined
  }

  private async askPlanner(shot: Shot, ask: Ask): Promise<string> {
    // A check is asked of a planner that may not write the plan (the person's own steps); all else only of one that may.
    if (!this.brain.planner || this.out || (ask.kind !== "check" && this.own)) return ""
    // Said when a plan is being written: the text to type or the app to open for one step is not planning.
    if (ask.kind === "plan" || ask.kind === "replan") this.emit({ type: "planning" })
    const started = Date.now()
    try {
      this.tally.count(ask.kind)
      // Writing a plan again, the planner is told more than the actor's five last actions: the last fifteen, each with
      // the step it was for, and the plans that did not get the goal done. With the five alone it wrote the same plan
      // again each time (on the real phone, "tap ... on the post" three times for a setting that is inside the post).
      const again = ask.kind === "replan" || (ask.kind === "check" && ask.why !== "next" && ask.why !== "opened" && ask.why !== "leaving")
      if (again && ask.history !== undefined) ask = { ...ask, history: this.told() }
      // What this phone does its own way goes with a check: the loop does not read it.
      if (ask.kind === "check" && this.device.ways) ask = { ...ask, ways: this.device.ways }
      if (this.lastOpen) ask = { ...ask, app: this.lastOpen }
      if (this.visits.pages.length && ask.history !== undefined) ask = { ...ask, history: this.visits.history(ask.history) }
      const answer = await this.brain.planner.plan({ goal: this.goal, shot, runId: this.result.id, ask, signal: this.o.signal, served: (ms) => this.time("planner_server_ms", ms) })
      if (again && answer && !isDonePlan(answer) && ask.plan && !this.gone.includes(ask.plan)) this.gone.push(ask.plan)
      // Said, so that whoever follows the run sees that planning is over though no plan came of it.
      if (!answer && ask.kind === "replan") this.note("the planner wrote no new plan: carrying on with this one")
      return answer
    } catch (error) {
      // Stopped meanwhile: the stop cut the planner's request off, the planner did not fail. Nothing is said and no
      // plan failure counted (on our test phone, Stop while the planner wrote was counted as one, model_error).
      if (this.stopped) return ""
      if (needsCredit(error)) throw error
      if (error instanceof ApiError && error.kind === "limit") {
        // Out for today: carry on with what we have, ask no more this run.
        this.out = true
        // "Write the steps with --steps" does not help a run that has them: say what the run does without the planner.
        this.note(this.own ? OUT_WITH_OWN_STEPS : error.message)
      } else this.note("planner unavailable, carrying on: " + (error as Error).message)
      this.counts.plan_failures++
      this.counts.plan_failure_code = describeFailure(error, { code: "model_error", stage: "run.plan" }).code
      return ""
    } finally {
      this.counts.plan_ms += Date.now() - started
      if (ask.kind === "check" || ask.kind === "replan") this.time(`${ask.kind}_ms`, Date.now() - started)
    }
  }

  /** What the planner is told when it writes a plan again: what was done and for which step, and the plans before. */
  private told(): string {
    const done = this.story.slice(-15).join("\n")
    const plans = this.gone.slice(-3).map((plan, i) => `(${i + 1}) ${planLines(plan).join(" / ")}`)
    if (plans.length === 0) return done
    return (
      done +
      "\nPlans written before for this goal, which did not get it done:\n" +
      plans.join("\n") +
      "\nDo not write one of them again. Where a step of theirs did not lead on, take another way to the same thing: open the item itself and look inside it, another menu or button, a search."
    )
  }

  /** The actor's call failed because Manina's own model was busy (see `afterBusy`), and the run is not stopped. */
  private askAgain(error: unknown): error is ApiError & { answer: { retryAfter: string | null } } {
    return this.brain.actor.id === "manina" && isBusy(error) && !this.stopped
  }

  /**
   * After the actor's first ask got `first`, a 502, 503 or 504 that was the direct answer to Manina's own actor's
   * request (`askAgain`): wait, then take a screenshot only to see whether the screen still looks the same as `shot`
   * (the same size, and not `screenChanged`); if it does, `ask` again, about `shot` again. Up to 3 more asks, none
   * started later than 20 s after the first busy answer (a monotonic clock). The answer finally given back, or the
   * busy error that ended it: the last one, as when nothing is asked again, when the limit is reached or the screen
   * does not look the same. Only what `ask` itself throws is looked at. The screenshot to compare is used for nothing
   * else, is waited for only within those 20 s and until Stop, and has its own signal, aborted once it is not waited
   * for. Stop is looked at before and after each wait, after that screenshot and after an answer asked again, which
   * is then dropped; from that last look to the return there is no await. Entered only from a busy first ask: a first
   * ask that answers goes on exactly as on main.
   */
  private async afterBusy(first: ApiError & { answer: { retryAfter: string | null } }, shot: Shot, ask: () => Promise<ActResult>): Promise<ActResult> {
    const { wait = sleep, now = () => performance.now(), random = Math.random, bound = sleep } = this.o.busy ?? {}
    const stopped = () => this.o.signal?.reason ?? new Error("stopped")
    const since = now()
    let busy = first
    for (let repeats = 0; ; repeats++) {
      const ms = busyWait(busy, repeats, random)
      if (repeats >= LOOKS_AGAIN || now() - since + ms > BUSY_WAIT_MS) throw busy
      await wait(ms, this.o.signal)
      if (this.stopped) throw stopped()
      if (now() - since > BUSY_WAIT_MS) throw busy
      // The screenshot to compare, within what is left of the 20 s and until Stop. Its own signal ends it (an Android
      // screencap) once it is not waited for; a picture that comes back after that is not even read. Thrown or
      // rejected, a failure to look ends the step on the busy answer.
      const left = Math.max(0, BUSY_WAIT_MS - (now() - since))
      const settled = new AbortController()
      const signal = this.o.signal ? AbortSignal.any([this.o.signal, settled.signal]) : settled.signal
      const capture = (async () => {
        const frame = await this.device.frame(signal)
        return signal.aborted ? undefined : makeShot(frame)
      })()
      capture.catch(() => {})
      let look: Shot | undefined
      try {
        look = await Promise.race([capture, bound(left, signal).then(() => undefined)])
      } catch {
        throw this.stopped ? stopped() : busy
      } finally {
        settled.abort()
      }
      if (this.stopped) throw stopped()
      if (!look) throw busy
      const same = look.frameWidth === shot.frameWidth && look.frameHeight === shot.frameHeight && look.width === shot.width && look.height === shot.height
      if (!same || screenChanged(shot, look)) throw busy
      // No ask is started later than 20 s after the first busy answer: the last thing before the ask.
      if (now() - since > BUSY_WAIT_MS) throw busy
      const tried = await ask().then(
        (answer) => ({ answer }),
        (error: unknown) => ({ error }),
      )
      if ("answer" in tried) {
        if (this.stopped) throw stopped()
        return tried.answer
      }
      if (!this.askAgain(tried.error)) throw tried.error
      busy = tried.error
    }
  }

  /**
   * The lines of a plan done in order the actor is shown: the one due. With act-predict on, a key due is sent with the
   * keys right after it (up to PREDICT_KEYS lines), so the model can answer the due key and chunk the ones after it on
   * the same screen; its "step N" is still read as the line due (below), and each chunked key is the model's own.
   */
  private dueLines(shown: Tagged): string {
    const all = planLines(shown.plan)
    let end = Math.min(this.due.at + 1, all.length)
    if (this.brain.actor.predicts && !(this.brain.actor.adaptive && this.keysTyped()) && KEY.test(all[this.due.at] ?? "")) {
      while (end < all.length && end - this.due.at < PREDICT_KEYS && KEY.test(all[end]!)) end++
    }
    return formatPlan(all.slice(this.due.at, end))
  }

  /**
   * Whether `shown` is a plan done in order (see `due`), and the step of it that is due now: the first of a plan not
   * seen before; the one after, when the action changed the screen or cleared an empty display.
   */
  private dueIn(shown: Tagged): boolean {
    const all = planLines(shown.plan)
    // Only where a step is one tap for sure: the step there twice names a key, a label of three characters at most
    // ("+", "11", "AC"). A step like "Add a photo", there twice, takes more than one action each time, and is left
    // to the actor.
    // Or a swipe: the same swipe line there twice is one swipe each time ("swipe up" five times for five videos; left
    // to the actor, which sees no difference between one video and the next, it liked the third, the fifth and the
    // sixth on the real phone and the run ended done).
    // The count aside: "to the 2nd video", "to the 3rd video" are the same swipe.
    // Not swipes that scroll a list to a row the next step taps by name (Tap "System Services"): how many it takes is
    // a guess, and done one each, the actor shown only the swipe swiped on past the row once it showed, and shown only
    // the tap when the swipes ran out short of it, tapped the back button (on our test 13 Pro, Settings > Location
    // Services: 30 steps round and round to max_steps).
    const finding = (i: number) => {
      const next = all.slice(i + 1).find((line) => !SWIPE.test(line))
      return Boolean(next && FIND_ROW.test(next))
    }
    const swipes = all.filter((line, i) => SWIPE.test(line) && !finding(i)).map((line) => line.replace(/\d+|[一二三四五六七八九十两]+/g, "#"))
    // Or every line after the one that opens the app is a key, none twice ("12 × 34": left to the actor, it tapped
    // "×" before the "2" on the real phone, each time, and the sum was done twice over).
    const keys = all.filter((line) => !OPENS.test(line))
    const keypad = keys.length >= 3 && keys.every((line) => KEY.test(line))
    const ordered = all.some((line, i) => all.indexOf(line) !== i && KEY.test(line)) || swipes.some((line, i) => swipes.indexOf(line) !== i) || keypad
    // An empty calculator stays empty when cleared. Waiting for a change here taps AC until the run gives up.
    const cleared = keypad && this.previous === "tap" && /^(?:tap|press|click|hit|点击?|按)\s*["“「']?(?:AC|C)["”」']?$/i.test(all[this.due.at] ?? "")
    const chunkedKey = keypad && this.previous === "tap" && this.predicted?.envelope.predictType === "SAME_SCREEN_CHUNK"
    const keyed = this.keyedLines
    this.keyedLines = 0
    // A string of digits alone might be a passcode. Only batch arithmetic keypads.
    this.keypadPlan = keypad && keys.some((line) => /[+*/=\-]/.test(keyboardKey(line) ?? ""))
    if (this.due.plan !== shown) {
      this.due = { plan: shown, at: 0, acted: false }
      this.chosen = 0
      this.backward = 0
    } else if (ordered && this.due.acted && (keyed > 0 || this.changed || cleared || chunkedKey)) {
      this.due.at += Math.max(1, keyed)
      this.actorFrom = this.history.length
    }
    this.due.acted = false
    return ordered
  }

  /**
   * About to tap for a line that only taps (`plainTap`), on a screen a tap leaves as it was (a keypad's key, or one
   * whose last tap left the page as it was): the plan's next such lines, each another target, are found on this same
   * screen at once, while this tap is made. Each is tapped where it was found instead of asking the actor for it
   * (`fromAhead`), so long as the screen stays as a tap there leaves it. A line that is not only a tap, or one that
   * sends, pays, deletes or posts, ends them.
   */
  private lookAhead(shot: Shot): void {
    const from = this.tapLine
    // A tap of the lines found ahead: the ones after it are found already.
    if (from && this.ahead?.plan === from.shown && this.ahead.next === from.at + 1) return
    this.ahead = undefined
    if (!from || from.at < 0) return
    const lines = planLines(from.shown.plan)
    const line = lines[from.at] ?? ""
    if (!plainTap(line) || (!keypadKey(line) && !from.stayed)) return
    // The keys after it go in on the keyboard (`keyedOnKeyboard`): none of them is looked for.
    if (this.keysTyped() && keyboardKey(lines[from.at + 1] ?? "") && keyboardKey(lines[from.at + 2] ?? "")) return
    const name = (text: string) => text.replace(/^\d+[.)、]\s*/, "").trim().toLowerCase()
    const names = new Set([name(line)])
    const texts: string[] = []
    for (let i = from.at + 1; i < lines.length && texts.length < AHEAD; i++) {
      const next = lines[i]!
      if (!plainTap(next) || from.shown.risks[i] || names.has(name(next))) break
      names.add(name(next))
      texts.push(next)
    }
    if (texts.length === 0) return
    const point = (got: Located) => {
      this.tally.answered(got)
      return got.on_screen && got.present_prob >= 0.5 ? got.point : undefined
    }
    const one = (text: string) => {
      this.tally.lookup()
      return this.brain.actor.locate({ shot, text, runId: this.result.id, signal: this.o.signal }).then(point, () => undefined)
    }
    // All in one call where the API takes several targets; else AT_ONCE at a time, in the plan's order, so the key
    // due next is not queued behind all the others.
    const many = this.brain.actor.locateMany?.({ shot, texts, runId: this.result.id, signal: this.o.signal }).catch(() => undefined) ?? Promise.resolve(undefined)
    const found: Promise<{ x: number; y: number } | undefined>[] = []
    const chain: Promise<unknown>[] = []
    for (const [i, text] of texts.entries()) {
      const before = chain[i - AT_ONCE]
      found.push(
        many.then((all) => {
          if (all) {
            this.tally.lookup()
            return point(all[i]!)
          }
          return (before ?? Promise.resolve()).then(() => one(text))
        }),
      )
      chain.push(found[i]!.catch(() => {}))
    }
    this.ahead = { plan: from.shown, shot, next: from.at + 1, found }
  }

  /**
   * The answer for this step found ahead (`lookAhead`): the line due is the next one found, the tap before changed
   * the screen as a key's press does (not another page, nor a sheet over it), and its target was found. Else none,
   * and none for the lines after it: the actor is asked.
   */
  private async fromAhead(shown: Tagged, ordered: boolean, shot: Shot): Promise<ActResult | undefined> {
    const ahead = this.ahead
    this.ahead = undefined
    if (!ahead || ahead.plan !== shown || !this.last || this.previous !== "tap") return undefined
    if ((ordered ? this.due.at : this.chosen) !== ahead.next) return undefined
    if (!this.changed || screenMoved(this.last, shot) > SAME_PAGE || screenMoved(ahead.shot, shot) > OTHER_PAGE) return undefined
    const point = await ahead.found[0]
    if (!point) return undefined
    if (ahead.found.length > 1) this.ahead = { ...ahead, next: ahead.next + 1, found: ahead.found.slice(1) }
    const line = planLines(shown.plan)[ahead.next] ?? ""
    this.note(`found ahead, on the screen of the tap before: ${line}`)
    const x = (point.x * shot.width) / ahead.shot.width
    const y = (point.y * shot.height) / ahead.shot.height
    return readAct({ op: "TAP", op_prob: 1, step: `step ${ahead.next + 1}`, step_text: line, point: { x, y }, present_prob: 1 })
  }

  /** Only the planner's ordered keypad lines can be sent together. */
  private keysTyped(): boolean {
    // A run being learned taps its keys one by one: keys pressed together are no steps of their own, and such a run is never learned.
    return Boolean(this.device.keypad) && !this.keysRefused && this.keypadPlan && this.inOrder && !this.own && !(this.o.learn && learnable(this.result.steps))
  }

  /** Try the model's consecutive keys. Only advance the plan after a visible response. */
  private async keyedOnKeyboard(shot: Shot, line: string, signal?: AbortSignal): Promise<boolean> {
    const plan = this.due.plan
    if (!this.keysTyped() || !plan || !this.device.keypad) return false
    const lines = planLines(plan.plan)
    if (lines[this.due.at] !== line || plan.risks[this.due.at]) return false
    let keys = ""
    for (let i = this.due.at; i < lines.length && !plan.risks[i]; i++) {
      const key = keyboardKey(lines[i]!)
      if (!key) break
      keys += key
    }
    if (keys.length < 2) return false
    this.ahead = undefined
    this.nextPrediction = undefined
    await this.device.keypad(keys, signal)
    // A mirrored picture can be one frame behind. Check again before repeating any input.
    // A missing picture or cancellation must never turn into a tap.
    const changed = async () => {
      await this.settle()
      signal?.throwIfAborted()
      const thumb = await frameThumb(await this.device.frame(signal))
      signal?.throwIfAborted()
      return screenChanged(shot, { ...shot, thumb })
    }
    if (!(await changed()) && !(await changed())) {
      this.keysRefused = true
      this.note("no change after the keyboard input: tapping the same key and the remaining keys in order")
      return false
    }
    this.keyedLines = keys.length
    this.note(`pressed on the keyboard, the plan's next ${keys.length} keys`)
    this.record({ action: "type", text: keys })
    return true
  }

  /** The model's op made another before it is done: said in the log, and counted. */
  private rewrote(from: string, to: string, why: string): void {
    this.counts.rewrites++
    logLine(`rewrote ${from}→${to} (${why})`)
  }

  /** Actions an answer queued after its own (MANINA_ACTION_CHUNK=1): the screen they are for, and the step they follow. */
  private queue?: { shot: Shot; items: Queued[]; step: number; acted: number }
  /** Where the last answer said the next tap is likely, on its screen (MANINA_PREAIM=1). */
  private preaim?: { point: Point; shot: Shot }
  /**
   * Single-finger trajectory prediction (`predict_next` or `chunk_actions` from `/api/playground/act-predict`) armed
   * after the preceding step executed on the device, verified in `< 2 ms` pure CPU against the settled screen.
   */
  private predicted?: {
    prevShot: Shot
    step: number
    acted: number
    now: ActResult
    envelope: PredictionEnvelope
    stepIndex: number
    planLines: readonly string[]
  }
  /** Next prediction envelope to re-arm once the current step executes on the device. */
  private nextPrediction?: { envelope: PredictionEnvelope; now: ActResult }
  /**Cached resolved screen tokens so `< 2 ms` prediction verification never blocks on subprocess OCR. */
  private resolvedTokens = new WeakMap<Shot, Token[]>()

  private queueFrom(answer: ActResult, shot: Shot, n: number): void {
    this.queue = process.env.MANINA_ACTION_CHUNK === "1" && answer.queued?.length ? { shot, items: answer.queued, step: n, acted: this.acted } : undefined
    this.preaim = process.env.MANINA_PREAIM === "1" && answer.preaim ? { point: answer.preaim, shot } : undefined
  }

  private armPrediction(candidate: { envelope: PredictionEnvelope; now: ActResult } | undefined, shot: Shot, n: number, shown: Tagged, at: number, actedBefore: number): void {
    if (!candidate || this.acted <= actedBefore) {
      this.predicted = undefined
      return
    }
    const { envelope, now } = candidate
    // A chunk or follow-up is planned from the screen `now` leaves: armed only when what was made on the phone is `now`
    // itself. An answer the run made otherwise (Home for "Press Home", a swipe up for a covered row, the person's own
    // line, another way round a tap that did nothing) would have its prediction made on a screen `now` never left.
    if (!this.madeAsAnswered(now, shot)) {
      this.predicted = undefined
      return
    }
    const hasWork =
      envelope.predictEligible &&
      !envelope.commitGuard.blocked &&
      ((envelope.predictType === "SAME_SCREEN_CHUNK" && envelope.chunkActions.length > 0) ||
        (envelope.predictType !== null && envelope.predictType !== "SAME_SCREEN_CHUNK" && envelope.predictNext !== null))
    if (!hasWork) {
      this.predicted = undefined
      return
    }
    this.predicted = {
      prevShot: shot,
      step: n,
      acted: actedBefore,
      now,
      envelope,
      stepIndex: Math.max(0, at),
      planLines: planLines(shown.plan),
    }
  }

  /** Whether this step's action on the phone (`this.action`) is the answer `now` as the model gave it: its op, and for a tap its place. */
  private madeAsAnswered(now: ActResult, shot: Shot): boolean {
    const made = this.action
    if (!made) return false
    const op = now.op.toUpperCase()
    const want =
      now.gesture === "drag" ? "drag" : now.gesture === "press" ? "press" : op === "TAP" ? "tap" : op.startsWith("SWIPE_") ? "swipe" : op === "HOTKEY" || op === "KEY" ? "key" : op.toLowerCase()
    if (made.action !== want) return false
    if (made.action !== "tap" || !now.point) return true
    const asked = tapAction(now.point.x, now.point.y, shot.width, shot.height) as { x: number; y: number }
    return Math.abs(made.x - asked.x) <= NOW_SLACK && Math.abs(made.y - asked.y) <= NOW_SLACK
  }

  private async fromPrediction(shot: Shot, n: number, shown: Tagged, ordered: boolean): Promise<ActResult | undefined> {
    const pending = this.predicted
    this.predicted = undefined
    if (!pending || pending.step !== n - 1 || this.acted <= pending.acted) return undefined
    // A same-screen chunk's tap is for the page `now` was tapped on: on another page it would land on whatever is there.
    const chunkTap = pending.envelope.predictType === "SAME_SCREEN_CHUNK" && !pending.envelope.chunkActions[0]?.op.includes("DRAG")
    if (chunkTap && screenMoved(pending.prevShot, shot) > OTHER_PAGE) {
      logLine("predict abort (SAME_SCREEN_CHUNK): speculative_abort_other_page")
      return undefined
    }
    const lines = planLines(shown.plan)
    let nextAt = 0
    if (ordered) nextAt = Math.min(this.due.at, Math.max(0, lines.length - 1))
    else if (lines.length <= 1 || lines.length < pending.planLines.length) nextAt = 0
    else if (pending.envelope.predictType === "SAME_SCREEN_CHUNK" && pending.envelope.chunkActions[0]?.op.includes("DRAG") && lines.length === pending.planLines.length) {
      nextAt = Math.min(pending.stepIndex, Math.max(0, lines.length - 1))
    } else {
      nextAt = Math.min(pending.stepIndex + 1, Math.max(0, lines.length - 1))
    }
    const stepLabel = lines.length > 0 ? `step ${nextAt + 1}` : "step 1"
    const nextStepText = lines[nextAt] ?? ""
    const cachedTokens = this.resolvedTokens.get(shot)
    const uiTreeT1: UiTreeSnapshot | undefined = cachedTokens
      ? {
          systemAlertPresent: Boolean(iosSystemPermissionAlert(cachedTokens)),
          elements: cachedTokens.map((t) => ({
            text: t.text,
            box: [Math.round(t.left * shot.width), Math.round(t.top * shot.height), Math.round(t.right * shot.width), Math.round(t.bottom * shot.height)],
          })),
        }
      : undefined
    const verify = (fastLocateFn?: FastLocateFn) =>
      verifyPrediction(
        pending.prevShot,
        shot,
        { now: pending.now as unknown as Record<string, unknown>, prediction: pending.envelope },
        {
          step: stepLabel,
          activeStepText: pending.now.stepText ?? pending.planLines[pending.stepIndex] ?? "",
          nextStepText,
          uiTreeT1,
          ...(fastLocateFn ? { fastLocateFn } : {}),
        },
      )
    let ver = verify()
    // In adaptive mode a local miss goes straight to the actor. A locate miss would cost a second round trip.
    const next = pending.envelope.predictNext
    const query = (next?.targetQuery ?? next?.targetLabel ?? next?.target ?? "").trim()
    if (!this.brain.actor.adaptive && ver.reason === "speculative_abort_semantic_target_offscreen" && query) {
      this.tally.lookup()
      const got = await this.brain.actor.locate({ shot, text: query, runId: this.result.id, signal: this.o.signal }).catch(() => undefined)
      if (got) {
        this.tally.answered(got)
        ver = verify(() => ({ on_screen: got.on_screen, present_prob: got.present_prob, point: got.point }))
      }
    }
    if (!ver.verified || !ver.resolvedAction) {
      if (ver.speculativeAbort) {
        logLine(`predict abort (${ver.predictType ?? "predict"}): ${ver.reason} (${ver.elapsedMs} ms, dh=${ver.dhashDistance})`)
      }
      return undefined
    }
    let resolved = ver.resolvedAction
    if (shot.width !== pending.prevShot.width || shot.height !== pending.prevShot.height) {
      const sx = shot.width / Math.max(1, pending.prevShot.width)
      const sy = shot.height / Math.max(1, pending.prevShot.height)
      resolved = {
        ...resolved,
        ...(resolved.point ? { point: { x: Math.round(resolved.point.x * sx), y: Math.round(resolved.point.y * sy) } } : {}),
        ...(resolved.to ? { to: { x: Math.round(resolved.to.x * sx), y: Math.round(resolved.to.y * sy) } } : {}),
        ...(resolved.box
          ? {
              box: [
                Math.round(resolved.box[0]! * sx),
                Math.round(resolved.box[1]! * sy),
                Math.round(resolved.box[2]! * sx),
                Math.round(resolved.box[3]! * sy),
              ],
            }
          : {}),
      }
    }
    if (resolved.op === "TYPE" && pending.now.op === "TAP") {
      // Complete the local read before the fresh-frame check immediately preceding a prediction.
      await this.screenTokens(shot)
      const box = next?.guard?.prevBox ?? pending.now.box
      const y = pending.now.point?.y
      const { width, height } = pending.prevShot
      this.focus = box && box.length === 4
        ? { left: box[0]! / width, top: box[1]! / height, right: box[2]! / width, bottom: box[3]! / height }
        : y === undefined ? undefined : { left: 0, top: y / height - 0.022, right: 1, bottom: y / height + 0.022 }
    }
    if (pending.envelope.predictType === "SAME_SCREEN_CHUNK" && pending.envelope.chunkActions.length > 1) {
      this.nextPrediction = {
        now: resolved,
        envelope: { ...pending.envelope, chunkActions: pending.envelope.chunkActions.slice(1) },
      }
    }
    this.note(`verified prediction (${ver.reason}, ${ver.elapsedMs} ms): ${resolved.gesture ? resolved.gesture.toUpperCase() : resolved.op}`)
    return resolved
  }

  private preaimNow(shot: Shot): void {
    const aim = this.preaim
    this.preaim = undefined
    if (!aim || !this.device.hover || this.queue) return
    const [x, y] = toDevice(shot, (aim.point.x * shot.width) / aim.shot.width, (aim.point.y * shot.height) / aim.shot.height)
    void this.device.hover(x, y, this.o.signal).catch(() => {})
  }

  /**
   * The next action an answer queued, for the step right after the one it came with, when the action before it was
   * made and a picture now is still the screen it was queued on (its guard: the hashes of `roi` differ in `max` bits
   * at most). Else none, nor any after it: the actor is asked about the screen as it is.
   */
  private fromQueue(shot: Shot, n: number): ActResult | undefined {
    const q = this.queue
    this.queue = undefined
    if (!q || q.step !== n - 1 || this.acted <= q.acted) return undefined
    const [item, ...rest] = q.items
    if (!item || hamming(dhash(q.shot.thumb, item.guard.roi), dhash(shot.thumb, item.guard.roi)) > item.guard.max) return undefined
    if (rest.length) this.queue = { ...q, items: rest, step: n, acted: this.acted }
    this.note(`queued with the answer before: ${item.op}${item.text ? ` "${item.text}"` : item.key ? ` ${item.key}` : ""}`)
    const point = item.point && { x: (item.point.x * shot.width) / q.shot.width, y: (item.point.y * shot.height) / q.shot.height }
    if (item.op === "TAP") return readAct({ op: "TAP", op_prob: 1, step: "queued", point, present_prob: 1 })
    if (item.op === "TYPE") return readAct({ op: "TYPE", op_prob: 1, step: "queued", text: item.text })
    return readAct({ op: "HOTKEY", op_prob: 1, step: "queued", combo: item.key })
  }

  /** `app` looked for on the phone now, opened when `openHeld` says so. */
  private openAhead(app: string): void {
    let go: (to: { next?: string } | false) => void = () => {}
    const held = new Promise<{ next?: string } | false>((resolve) => (go = resolve))
    const done = this.device.open(app, this.o.signal, undefined, held)
    done.catch(() => {})
    this.stirred = true
    this.opening = { app, go, done }
  }

  /** The app looked for ahead, opened now. */
  private openHeld(next: string | undefined): Promise<void> {
    const opening = this.opening!
    this.opening = undefined
    opening.go({ next })
    return opening.done
  }

  /** The app looked for ahead and not opened: what was brought up for it closed, before anything else is done. */
  private async dropOpening(): Promise<void> {
    const opening = this.opening
    this.opening = undefined
    if (!opening) return
    opening.go(false)
    await opening.done.catch(() => {})
  }

  /** First-launch sheets answered so far in this run (`consentSheet`). */
  private consents = 0

  private async step(n: number): Promise<boolean> {
    const captureStart = Date.now()
    this.timing = {}
    this.phase = "screen"
    this.at = n
    this.kind = "none"
    this.attempts = 0
    this.confidence = undefined
    let shot: Shot
    try {
      shot = await makeShot(await this.device.frame(this.o.signal, this.startedAt))
    } catch (error) {
      throw new Error("couldn't read the screen: " + (error as Error).message, { cause: error })
    } finally {
      this.counts.screen_ms += Date.now() - captureStart
    }
    // Just opened, an app can show first the picture iOS kept of it from before and redraw a moment later: on our test
    // phone, Calendar showed the week it was left on, a plan was written for it ("Tap 20 in the week row"), and then
    // it went to today's week, where nothing in that plan was.
    if (this.action?.action === "open") shot = await this.stillShot(shot, this.openedSaved)
    this.openedSaved = undefined
    // A tap that left the screen as it was: one more beat, then a look again before it counts as one that did
    // nothing. On our test Mi Note, Settings > Wallpaper opened only after the picture was read, the tap was taken
    // for one at the bottom edge that changed nothing, and a scroll up was made on the page it had opened.
    // Where the phone can tell, the beat ends as soon as the screen starts to change, and it settles from there. A
    // change that leaves the page as it was (a highlight fading) is watched past: the beat goes on to its end, and
    // the last settle is always after a beat with no change, as the fixed one was.
    if (this.last && this.action?.action === "tap" && !screenChanged(this.last, shot)) {
      const until = Date.now() + SETTLE_MS
      for (let moved = true; moved && !this.stopped; ) {
        moved = false
        if (this.o.pauses) await Bun.sleep(this.o.pauses.settle)
        else if (this.device.settle) {
          const left = until - Date.now()
          if (left > 0) moved = this.device.change ? await this.device.change(left, this.o.signal) : (await Bun.sleep(left), false)
          if (moved || !this.device.change) await this.device.settle(SETTLE_MS, this.o.signal)
        } else await Bun.sleep(SETTLE_MS)
        const again = await this.device.frame(this.o.signal).then(makeShot).catch(() => undefined)
        if (again && screenChanged(this.last, again)) {
          shot = again
          this.earlyShot = false
          break
        }
      }
    }
    // The screen read alone: the first plan, and a message taken up, are planning (plan_ms).
    const captureMs = Date.now() - captureStart
    this.current = shot
    this.o.onShot?.(shot)
    // A first-launch consent sheet (App Store's Personalised Ads) is answered with its least-sharing button, and the run goes on.
    if (this.consents < CONSENTS_PER_RUN) {
      const sheet = consentSheet((await this.screenTokens(shot)) ?? [])
      if (sheet) {
        this.consents++
        this.note(`a first-launch question on the screen: "${sheet.label}" tapped, the run goes on`)
        await this.device.tap(...toDevice(shot, sheet.x * shot.width, sheet.y * shot.height), this.o.signal)
        this.record(tapAction(sheet.x * shot.width, sheet.y * shot.height, shot.width, shot.height))
        await this.settle()
        return true
      }
    }
    // Read alongside the model when possible. A route needs the title before it can choose the due line.
    if (this.visits.pages.length) this.visits.observe(await this.screenTokens(shot) ?? [])
    else if (this.last && destination(this.goal)) void this.screenTokens(shot)
    this.changed = Boolean(this.last) && screenChanged(this.last!, shot)
    // A settle that ended on a screen standing still says nothing plays there: no second look.
    const nothing = this.changed && this.action?.action === "swipe" && !this.stood && (await this.swipedNothing(this.last!, shot))
    if (nothing) this.changed = false
    if (this.adding && this.changed) this.adds.set(this.adding.key, [...(this.adds.get(this.adding.key) ?? []), this.adding])
    if (this.action?.action === "tap" && CART_GOAL.test(this.goal)) {
      const words = (await this.screenTokens(shot))?.map((t) => t.text).join(" ") ?? ""
      if (CART_TOAST.test(words)) {
        this.note("the phone says the item went into the cart")
        this.cartAdded = shot
        this.cartChecked = false
      }
    }
    this.adding = undefined
    // An app opened counts though the screen stayed: it was in front already (on our test iPhone, Safari reopened on
    // the same page, and "Open Safari" was done again and again).
    if (this.ownActed >= 0 && (this.changed || this.action?.action === "open")) this.ownAt = Math.max(this.ownAt, this.ownActed + 1)
    this.ownActed = -1
    if (this.action) this.unmoved = nothing ? this.unmoved + 1 : 0
    // A swipe's scroll bar shows for a moment: a swipe that only moved that moved nothing, and changed nothing.
    const swiped = this.action?.action === "swipe" ? this.action.direction : undefined
    const still = swiped != null && (!this.changed || !changedBesideBar(this.last!, shot))
    if (this.action) this.stillSwipes = still ? { direction: swiped!, count: this.stillSwipes?.direction === swiped ? this.stillSwipes!.count + 1 : 1 } : undefined
    if (still) this.changed = false
    if (this.changed) this.tried = { back: false, replan: false, swipe: false }
    // Each screen another page than the last but about the same as the one before it: going back and forth. About:
    // on the real phone, a page come back to was up to 0.7% off the first time (a row's highlight fading, an
    // animation ending) where the two pages were 27% apart, and a digit typed on a calculator moves 0.3-1.2%.
    const before = this.seen.length === 2 ? this.seen[0] : undefined
    const back = before && this.last && screenMoved(this.last, shot) >= OTHER_PAGE && screenMoved(before, shot) <= SAME_PAGE
    this.bounces = back ? this.bounces + 1 : 0
    this.seen = [...this.seen.slice(-1), shot]
    // A one-line plan has no earlier line to go back to. Waiting for a loop lets the actor swipe
    // past the next card or tap another control after a bookmark lights up.
    const singleSwipe = swiped != null && SWIPE.test(this.forLine) && ONE_SWIPE.test(this.goal)
    const bookmark = this.action?.action === "tap" && BOOKMARK.test(this.forLine) && SAVE_ITEM.test(this.goal)
    const singleAction = (singleSwipe || bookmark) && !this.own && planLines(this.plan.plan).length === 1
    if (this.last && this.action) {
      const flip = await this.flipped(shot)
      this.flippedFrom = flip ? this.last : undefined
      this.flips = flip ? this.flips + 1 : 0
      // What a flip changed is often a few pixels of a card: it changed the screen all the same.
      if (flip) this.changed = true
      this.same = this.changed ? 0 : this.same + 1
      const done = historyLine(this.action, this.changed)
      this.history.push(done)
      this.story.push(done + (this.forLine ? ` (for the step: ${this.forLine})` : ""))
      if (!this.changed && this.action.action !== "wait") {
        this.counts.unchanged++
        if (this.action.action === "tap") this.counts.taps_unchanged++
      }
      const tap = this.action.action === "tap" && !this.changed ? this.action : undefined
      this.repeats = tap ? (this.spot && near(this.spot, tap) ? this.repeats + 1 : 1) : 0
      this.spot = tap
      // At the back button, a page whose text reads as before is the same page too: on Settings' search results, a tap
      // there brought the keyboard up (a third of the screen changed), and the next ones changed nothing.
      // A tap there again (or at the back button at all) is also left as it was when the page reads as before; read
      // only then (a look at the text takes a moment). The way back the run took for such taps (`anotherWay`) keeps
      // their count: the next tap there goes to the planner.
      const tapped = this.action.action === "tap" ? this.action : undefined
      const again = tapped && ((tapped.x <= BACK_SPOT.x && tapped.y <= BACK_SPOT.y) || (this.lastTap && near(this.lastTap, tapped)))
      const pressed = tapped && !flip && (screenMoved(this.last, shot) <= SAME_PAGE || (again && (await this.sameWords(this.last, shot)))) ? tapped : undefined
      if (!this.stillBack || this.action.action !== "back") {
        this.stillTaps = pressed ? (this.stillSpot && near(this.stillSpot, pressed) ? this.stillTaps + 1 : 1) : 0
        this.stillSpot = pressed
        if (!pressed) this.stillBack = false
      }
      this.lastTap = tapped
      // A tap at the bottom edge that left the page as it was: the row is under a bar that floats over the page (on
      // our test phone, General in iOS Settings under its Search bar; the actor then said done, or tapped it five
      // times). The next action scrolls the page up, once a screen, and the actor taps the row where it is then.
      // Not a key of a keypad, nor once the scroll it made moved nothing.
      if (this.coveredStill === "swiped") this.coveredStill = this.action.action === "swipe" && !this.changed ? "still" : "no"
      // Once for a step of the plan: a scroll that moves the page also lets the next tap count as new, so a button at the
      // bottom that does nothing visible (Safari's reload on an error page) was scrolled for at every other step, and the
      // run went round reload and scroll until it was handed back (on our test phone, 43 steps).
      // Search can be a tab or the keyboard button. Neither moves when the page scrolls.
      const fixed =
        keypadKey(this.forLine) ||
        keyLine(this.forLine) ||
        /^(?:tap |click |点击?\s*)["“「']?(?:search|搜索)["”」']?[.。]?$/i.test(this.forLine) ||
        this.previous === "drag" ||
        this.previous === "press" ||
        isMacroJiggle(this.last.thumb, shot.thumb)
      this.covered = Boolean(pressed && pressed.y >= BOTTOM_BAND && !this.tried.swipe && this.coveredStill !== "still" && !fixed && !this.coveredFor.has(this.forLine))
      this.coveredOn = this.covered ? shot : undefined
      this.previous = this.action.action
      if (this.action.action !== "wait") this.typedLast = this.action.action === "type"
      this.action = undefined
    }
    // Try tapping an iOS system permission alert once automatically; pause as needs_person only if that tap left
    // the screen on the same page with the system permission alert already up before the tap (e.g. external Bluetooth HID filtered by iOS).
    if (this.previous === "tap" && (!this.changed || (this.last && screenMoved(this.last, shot) <= SAME_PAGE)) && this.device.blocked) {
      const alert = iosSystemPermissionAlert((await this.screenTokens(shot)) ?? [])
      const alreadyUp = Boolean(alert) && (!this.changed || (this.last != null && Boolean(iosSystemPermissionAlert((await this.screenTokens(this.last)) ?? []))))
      if (alert && alreadyUp) {
        const step: Step = { n: n - this.free, op: "ASK_CONFIRM", capture_ms: captureMs, act_ms: 0 }
        this.retried = true
        this.previous = ""
        const more = await this.handBack(
          `the phone asks for a system permission (${alert}) that requires a touch on the screen. Tap your answer on the phone, then continue`,
          step,
          { code: "needs_person", stage: "run.decide" },
        )
        this.timing = Object.assign(step, this.timing)
        this.result.steps.push(step)
        if (this.shown !== step || step.by === "you") this.emit({ type: "step", step })
        this.predicted = undefined
        if (more) this.last = shot
        return more
      }
    }
    // Before anything is decided from this screen: the step that was in flight when a message came is done,
    // and what it did is in the history.
    const tookMessages = await this.takeSent(shot)
    if (tookMessages) this.predicted = undefined
    let replayed: ActResult | undefined
    let flowMs = 0
    if (this.replay) {
      const cursor = this.replay
      const flowStart = Date.now()
      const choice = tookMessages ? undefined : await cursor.next(shot, historyText(this.history), this.changed, this.o.signal, () => this.screenTokens(shot)).catch(() => undefined)
      flowMs = Date.now() - flowStart
      if (this.stopped) return false
      if (choice && "ask" in choice) {
        const question = "Approval required. Review this step on the phone: " + choice.ask
        if (this.o.ask) await this.ask(question + ". Finish it yourself?", true, choice.ask, true)
        return this.end("needs", question, { code: "person_only", stage: "run.decide" })
      }
      if (!choice || await this.takeSent(shot)) {
        this.replay = undefined
        this.note("Leaving the saved steps. Planning from this screen.")
        if (!this.own && !this.said.length) this.plan = untagged("")
      } else {
        replayed = choice.answer
        if (replayed.op === "OPEN") this.openedSaved = shot
        this.opensFirst = ""
        if (!this.own) this.plan = untagged(formatPlan([replayed.stepText || this.goal]))
        if (replayed.op === "DONE") this.replay = undefined
      }
    }
    const planning = tookMessages || !this.plan.plan
    let openFirst = ""
    if (!this.plan.plan && this.opensFirst && this.auto && this.brain.planner?.plansSeeing) {
      openFirst = this.opensFirst
      this.plan = untagged(formatPlan([openLine(this.o.goal, this.opensFirst)]))
      this.emit({ type: "plan", plan: this.plan.plan, why: "the app is opened first, then the plan is written from its screen" })
    } else if (!this.plan.plan) {
      this.opensFirst = ""
      let { first, byModel } = await this.firstPlan(shot)
      // The run starts from the Home Screen to open the goal's app (fromHome), and the plan has no line that opens it
      // (on the real phone, "swipe to the 2nd video" was made on the Home Screen, the app opened for the next line,
      // and the like meant for the 2nd video never made): the line is put first.
      // Any app the goal begins by opening, known here or not ("Open TikTok, ..."): a short name, two words at most.
      const app = !first ? "" : appFromGoal(this.o.goal) || namedApp(this.o.goal)
      if (first && app && !OPENS.test(planLines(first.plan)[0] ?? "")) {
        const open = openLine(this.o.goal, app)
        first = Object.freeze({ plan: formatPlan([open, ...planLines(first.plan)]), written: Object.freeze([open, ...first.written]), risks: Object.freeze([undefined, ...first.risks]) })
      }
      // No planner: the goal as it was given is the plan. What was sent since goes to the actor with the goal,
      // and stays out of the plan, which the account's History shows.
      this.plan = first ?? untagged(formatPlan([this.o.goal]))
      // Said either way: it is what the actor is given, and whoever follows the run sees that planning is over.
      this.emit({ type: "plan", plan: this.plan.plan, ...(first ? (byModel ? { why: "written by Manina's model" } : {}) : { why: "no plan was written: the goal is the plan" }) })
      // A message sent while the first plan was written: the plan is written again with it before anything is done.
      await this.takeSent(shot)
    }
    const planMs = planning ? Date.now() - captureStart - captureMs : 0
    const actStart = Date.now()
    // Under the number Step.n will have (without the looks that were no step): a picture read again takes the place of
    // the one that was still moving, and stepShot(run, step.n) is the picture the step was chosen on.
    keepStepShot(this.result.id, n - this.free, shot.base64)
    const debug = process.env.MANINA_DEBUG
    if (debug) {
      this.note("history:\n" + historyText(this.history))
      mkdirSync(debug, { recursive: true })
      writeFileSync(join(debug, `${this.result.id.slice(0, 8)}-${String(n).padStart(2, "0")}.jpg`), Buffer.from(shot.base64, "base64"), { mode: 0o600 })
    }
    this.phase = "model"
    let answer: ActResult
    if (this.opensFirst && this.acted > 0) {
      this.opensFirst = ""
      this.lookedIn = true
      const { first, byModel } = await this.firstPlan(shot)
      // No plan (the planner is out or failed): the goal as it was given is the plan, as with no planner.
      this.plan = first ?? untagged(formatPlan([this.o.goal]))
      this.emit({ type: "plan", plan: this.plan.plan, why: first ? (byModel ? "written by Manina's model from the app's screen" : "written from the app's screen") : "no plan was written: the goal is the plan" })
      // A plan that only opens the app just opened (the planner answered "Open Settings" with Settings in front, or
      // "打开 Photos" for the 相册 just opened): opening it again changes nothing, and on Android
      // the other name was not found and the run ended as needs. The screen is checked against the goal instead.
      const lines = first ? planLines(first.plan) : []
      if (this.lastOpen && lines.length > 0 && lines.every((each) => sameApp(appFromStep(each) || namedApp(each), this.lastOpen))) {
        const checked = await this.check(shot, "reopen", `the plan only opens ${this.lastOpen}, which is open: checking the screen against the goal`)
        this.openDone = checked === "done"
      }
    }
    // Once a tap opens search, show the actor the query to type next. With the field still in the plan it
    // can keep tapping the field even after the keyboard appears. Leave the choice of action to the actor.
    if (!this.own && this.previous === "tap" && this.changed && this.due.plan === this.plan &&
        /^(?:tap|click|点击?|轻点).*(?:search.*(?:field|bar|box)|搜索框|搜索栏)/i.test(this.forLine)) {
      const lines = planLines(this.plan.plan)
      const next = lines.indexOf(this.forLine) + 1
      // After clearing a query the next tap can be a separate focus step. Repeating clear can close search.
      const refocus = /\bclear button\b/i.test(this.forLine) && /^tap (?:the )?search (?:field|bar|box)[.]?$/i.test(lines[next] ?? "") &&
        typedText(lines[next + 1] ?? "")
      if (next > 0 && next === lines.lastIndexOf(this.forLine) + 1 && (refocus || typedText(lines[next] ?? ""))) this.plan = afterLine(this.plan, next)
    }
    // The plan the actor is shown, its lines as written and its tags with it: whatever plan is written from here on,
    // the step it picks is judged on this one.
    let shown = this.plan
    let ordered = this.dueIn(shown)
    const route = this.visits.pages.length && this.visits.route(planLines(shown.plan))
    if (route && this.brain.planner?.sees) {
      // A changed image alone can be a scroll or a highlight. Only a title advances a page visit.
      const target = route[this.due.at]
      if (target && hasTitle(await this.screenTokens(shot) ?? [], target)) {
        this.due.at++
        this.bounces = 0 // An explicit return to the parent made progress.
        this.actorFrom = this.history.length
      }
      ordered = true
    }
    // One ask of the actor about this screenshot for the step `left`, counted as one.
    const askFor = (left: string, signal = this.o.signal, done: number[] = []) => {
      this.tally.count("act")
      // The keyboard handles consecutive arithmetic keys until a batch fails. After typing,
      // the next screen needs a fresh decision even if the plan still names the input field.
      const single = this.brain.actor.adaptive && (this.previous === "type" || (ordered && this.keysTyped()))
      return this.brain.actor.act({ goal: this.goal, shot, plan: left, history: this.visits.history(historyText(this.history, this.actorFrom)), runId: this.result.id, signal, ...(done.length ? { done } : {}), ...(single ? { single } : {}) })
    }
    // The actor asked while the planner checks the app just opened, with the plan as it stands: the check most often
    // gives it back as it was, and the answer is then the one this step would ask for after it (0.9-1.1 s sooner).
    let early: Promise<ActResult> | undefined
    // Such a plan, its app just opened: the plan was written on the Home Screen, and what the app holds from before
    // (on the real phone, the calculator's unfinished sum of a run stopped earlier: the new keys went on from it, and
    // the run ended done on 24,265 for 639) is seen only now. The planner looks once, and clears it first.
    // Any other plan too: the app may show a page it was left on, not the one the plan starts from (on the real phone,
    // Settings inside General > About: the plan's "swipe up, tap Battery" was followed there, 15 steps to no end).
    const after = ordered ? this.due.at : planLines(shown.plan).findIndex((line) => !OPENS.test(line))
    if (!replayed && this.auto && !this.lookedIn && this.previous === "open" && after > 0) {
      this.lookedIn = true
      this.note("the app is open: checking what it holds from before")
      const rest = formatPlan(planLines(shown.plan).slice(after))
      // A first plan of Manina's model is written again by it from the app's screen; the planner only when it gives none.
      // Not when it only opens the app just opened again (on our test iPhone, "Open Calculator" with Calculator in
      // front: it was opened a second time, 7 to 9 s): the planner writes it then.
      let next = this.modelPlanned ? await this.planByModel(shot) : undefined
      if (next && this.lastOpen && planLines(next.plan).every((each) => sameApp(appFromStep(each) || namedApp(each), this.lastOpen))) next = this.modelAnswer = undefined
      const asIs = ordered ? this.dueLines(shown) : shown.plan
      const dropped = new AbortController()
      // Not with Manina's model's own plan: it gives the first action with the plan it writes.
      if (!this.modelPlanned && !this.openDone && asIs) {
        early = askFor(asIs, this.o.signal ? AbortSignal.any([this.o.signal, dropped.signal]) : dropped.signal)
        early.catch(() => {})
      }
      // A new plan: the actor's answer for the old one is dropped (what Manina's client kept for it still counted).
      const drop = () => {
        dropped.abort()
        early?.then((answer) => this.tally.answered(answer), (error) => this.tally.answered(error))
        early = undefined
      }
      try {
        next ??= await this.planner(shot, { kind: "check", why: "opened", plan: rest, history: historyText(this.history) })
      } catch (error) {
        drop()
        throw error
      }
      if (next && !isDonePlan(next.plan) && next.plan !== rest) {
        drop()
        this.plan = next
        this.emit({ type: "plan", plan: next.plan, why: "written again from the app's screen" })
        shown = next
        ordered = this.dueIn(shown)
      }
    }
    // The person's own steps, from the first not done yet (see ownAt): the lines done are not sent, so the actor does
    // not choose one again (on our test 13 Pro it chose "tap the address bar" again after the text was in). Its
    // "step N" is then counted from there, and read back below. The last line is always sent.
    // An actor that takes the lines done (Manina's) is sent the whole plan and told them instead.
    // act-predict is told all the lines done, the last too: cut back to the line before it, it was
    // asked for a line a verified FOCUS_THEN_TYPE had typed already, and typed it again ("BatteryBattery").
    const ownLines = !ordered && this.ownPlan(shown) ? planLines(shown.plan).length : 0
    const actor = this.brain.actor
    const predicts = actor.predicts && actor.takesDone && (!actor.adaptive || this.previous === "type")
    const done = ownLines ? Math.min(this.ownAt, ownLines - (predicts ? 0 : 1)) : 0
    // Every one of the person's own lines done (a chunk or a typed field did the last): the screen is checked against
    // the goal, as at the end of a plan done in order, with no ask of the actor; once checked and found not done with
    // nothing done since, the actor is asked again.
    const ownDone = predicts && this.brain.planner?.sees && ownLines > 0 && this.ownAt >= ownLines && this.checkedAt !== this.acted
    const toldDone = this.brain.actor.takesDone ? done : 0
    const skip = done - toldDone
    const left = ordered ? this.dueLines(shown) : skip > 0 ? formatPlan(planLines(shown.plan).slice(skip)) : shown.plan
    this.inOrder = ordered
    // The model's time counts whether it answers or fails.
    const modelStarted = Date.now()
    // Every step of a plan done in order is done: the actor has nothing to choose, and it is as if it said done.
    this.dueDone = ordered && !left
    // The model's answer given with the plan it wrote, for the very plan shown: no second ask of it.
    const given = this.modelAnswer?.plan === shown.plan && left === shown.plan ? this.modelAnswer.answer : undefined
    this.modelAnswer = undefined
    this.nextPrediction = undefined
    const actedBefore = this.acted
    // The pointer moved to where the last answer said the next tap is likely, while this one is asked (MANINA_PREAIM=1).
    this.preaimNow(shot)
    const once = singleAction && !tookMessages
    const landed = this.landed
    this.landed = undefined
    let checkNow = once || this.dueDone || ownDone || this.openDone
    // OCR can request a visual verdict, never provide it. A queued action or a line still due takes priority.
    if (!checkNow && landed?.plan === shown && landed.at >= 0 && !this.predicted && !this.queue && this.brain.planner?.sees &&
        !this.out && !this.visits.remaining.length && !isFinalStep(this.goal) && planLines(shown.plan).slice(landed.at + 1).every(noOpStep)) {
      const title = destination(this.goal)
      if (title || landed.text) {
        const words = await this.screenTokens(shot) ?? []
        checkNow = Boolean((title && hasTitle(words, title)) || (landed.text && searchArrived(this.goal, landed.text, words)))
      }
    }
    const predicted = replayed || checkNow || given ? undefined : await this.fromPrediction(shot, n, shown, ordered)
    const queued = replayed || checkNow || given || predicted ? undefined : this.fromQueue(shot, n)
    const found = replayed || checkNow || given || predicted || queued ? undefined : await this.fromAhead(shown, ordered, shot)
    let tail = false
    const ask = () => ((tail = skip > 0), askFor(left, this.o.signal, Array.from({ length: toldDone }, (_, i) => i + 1)))
    if (replayed) answer = replayed
    else if (checkNow) answer = readAct({ op: "DONE", op_prob: 1, step: "done" })
    else if (given) answer = given
    else if (predicted) answer = predicted
    else if (queued) answer = queued
    else if (found) answer = found
    else try {
      // The plan only opens the goal's app: it is looked for while the actor is asked, and opened when the step
      // opens it (0.75 s of the ask on our test 13 Pro). Answered anything else, the search is closed first.
      if (openFirst && this.device.opensHeld) this.openAhead(openFirst)
      // Each ask of the actor is counted, and what Manina's client kept for the answer it gives back (or the error) is
      // recorded: that very object, whoever made it and whenever.
      answer = await (early ?? ask())
      this.tally.answered(answer)
      this.queueFrom(answer, shot, n)
      if (answer.prediction?.predictEligible && !answer.prediction.commitGuard.blocked) {
        this.nextPrediction = { envelope: answer.prediction, now: answer }
      }
    } catch (error) {
      // An answer that cannot be read (on the real phone, three runs in Notes ended on one): asked once more, about
      // the same screenshot, before the run ends as an error.
      if (error instanceof InvalidAnswerError && !this.stopped) {
        this.note(`the model's answer could not be read${error.why ? ` (${error.why})` : ""}: asking once more`)
        this.tally.answered(error)
        try {
          answer = await ask()
        } catch (last) {
          this.tally.answered(last)
          throw last
        }
      } else if (!this.askAgain(error)) {
        this.tally.answered(error)
        throw error
      } else
      // Manina's model was busy: ask again about the same screenshot (afterBusy), each ask counted; only the answer
      // finally given back, or the error finally thrown, is recorded.
      try {
        answer = await this.afterBusy(error, shot, ask)
      } catch (last) {
        this.tally.answered(last)
        throw last
      }
      this.tally.answered(answer)
    } finally {
      this.counts.model_ms += Date.now() - modelStarted
      if (this.opening && (!answer! || answer.op !== "OPEN")) await this.dropOpening()
    }
    // A verified prediction is made with no model call in between, so the picture it was verified on is the newest:
    // a page that turns over right after (on our test Redmi, About phone over Settings' search just after its search
    // box was tapped) would be typed or tapped into. A new picture must show the same screen first; else the
    // prediction is dropped and the screen read again, as the actor would have seen it.
    if (predicted) {
      // The same check as the one after an early settle below: one new picture serves both.
      this.earlyShot = false
      const now = await this.device.frame(this.o.signal).then(frameThumb, () => undefined)
      if (now && screenChanged(shot, { ...shot, thumb: now }) && !isMacroJiggle(shot.thumb, now)) {
        logLine(`predict abort (${predicted.fromPrediction ?? "predict"}): speculative_abort_screen_moved_before_action`)
        this.focus = undefined
        this.note(`the screen moved after the prediction was verified, before ${predicted.op} was done: reading it again`)
        this.stirred = true
        this.free++
        return true
      }
    }
    // A picture taken as soon as the screen stood still after a change (`settle`, early): before anything is done
    // from the answer, a new picture must show the same screen (the status bar aside). One that moved since (a page
    // still on its way in) is not acted on: the screen is read again after the whole wait, and that is no step.
    if (this.earlyShot) {
      this.earlyShot = false
      const now = await this.device.frame(this.o.signal).then(frameThumb, () => undefined)
      if (now && screenChanged(shot, { ...shot, thumb: now }) && !isMacroJiggle(shot.thumb, now)) {
        this.note(`the screen moved after it was read, before ${answer.op} was done: reading it again`)
        // A saved step that was not made is asked again; it never counts as done.
        if (replayed && !this.replay?.undo()) this.replay = undefined
        this.lateMove = true
        this.stirred = true
        this.free++
        return true
      }
    }
    // The one step it was shown, by its number in the whole plan.
    if (ordered && /^step \d+$/i.test(answer.step)) answer = { ...answer, step: `step ${this.due.at + 1}` }
    const counted = tail ? /^step (\d+)$/i.exec(answer.step) : null
    if (counted) answer = { ...answer, step: `step ${Math.min(Number(counted[1]) + skip, planLines(shown.plan).length)}` }
    // Its op is what the actor chose; where the planner is asked in place of doing it, the step says CHECK: nothing
    // was done on the phone (a second like that was never tapped read as tapped in the run's history).
    const step: Step = { n: n - this.free, op: answer.op, capture_ms: captureMs, act_ms: Date.now() - actStart, ...(flowMs > 0 ? { flow_ms: flowMs } : {}), ...(answer.latencyMs > 0 ? { act_server_ms: Math.round(answer.latencyMs) } : {}), ...(planMs > 0 ? { plan_ms: planMs } : {}) }
    this.phase = "phone"
    // The text of "other" is the model's own description of that choice ("Something the plan does not cover."), no line of the plan.
    if (answer.stepText && answer.step !== "other") step.text = answer.stepText
    if (answer.confidence != null) step.confidence = answer.confidence
    if (answer.think) step.think = answer.think
    // The step as the plan the actor was shown words it: the actor may leave its text out, or word it otherwise.
    // A number past the plan's end is its last step.
    const lines = planLines(shown.plan)
    let no = Number(/^step (\d+)$/i.exec(answer.step)?.[1])
    let at = Math.min(no, lines.length) - 1
    let line = lines[at] ?? ""
    // A swipe for a step that is a swipe, in a plan the planner wrote from this very screen with nothing done since:
    // the planner, which sees the screen, asks for it, and it is made whatever the actor's confidence, once a screen.
    // (On a real Android phone, 我的设备 with the version below the fold: the planner wrote "swipe up" at each look,
    // the actor chose that swipe at 0.0001 each time, which went to a check, a new plan and then the person, and the
    // run was handed back without one swipe made.)
    // Only the way the line says, when it says one: the planner words a swipe the way the finger goes ("向上滑").
    const way = WAY[(/向?([上下左右])滑|swipe\s+(up|down|left|right)\b/i.exec(line)?.slice(1).find(Boolean) ?? "").toLowerCase()]
    // A swipe the other way than the line says is made the line's way. (On our test 13 Pro, "Swipe right on the Home
    // Screen" was answered SWIPE_LEFT at every other step, and the run went back and forth between the last two pages
    // until it was handed back.)
    if (way && answer.op.startsWith("SWIPE_") && answer.op !== way && SWIPE.test(line)) {
      answer = { ...answer, op: way }
      step.op = way
    }
    // A step that says to go Home ("Press Home") answered with a tap, a press, a swipe or Back is made Home. (On our
    // test phone, "Press Home" was answered with taps at three places in a row, and the run went round for 40
    // seconds before Home was pressed; on our test 13 Pro it was answered BACK.)
    if (HOME_LINE.test(line) && /^(?:TAP|PRESS|SWIPE_|BACK$)/.test(answer.op)) {
      answer = { ...answer, op: "HOME", point: null }
      step.op = "HOME"
    }
    const told = answer.op.startsWith("SWIPE_") && SWIPE.test(line) && (!way || answer.op === way) && this.plannedAt === this.acted && !this.tried.swipe
    if (told) this.tried.swipe = true
    // A step that scrolls to the end of a list ("Scroll down to the end of the list"): each of its swipes is made,
    // however sure the actor is, and is no guess, until one leaves the page as it was: there the step is done, and
    // the screen is checked against the goal. (On our test phone, 83 alarms: taken for swiping blind, checked after
    // each swipe and handed back after eight, halfway down.)
    const toEnd = answer.op.startsWith("SWIPE_") && TO_END.test(line)
    const atEnd = toEnd && this.action?.action === "swipe" && !this.changed && this.acted > 0
    // Home for a step that says to go Home ("Press Home"), with nobody to ask: pressed however sure the actor is, as an
    // app is opened for "Open Settings". (On our test phone, "Press Home" over Calendar was answered HOME at 0.012
    // twice, replanned to the same plan and ended as stuck, Home never pressed.)
    const home = !this.o.ask && answer.op === "HOME" && HOME_LINE.test(line)
    let decision: Decision = atEnd ? { kind: "done" } : told || toEnd || home ? decide(answer, 0) : decide(answer)
    // The person's own steps: a line other than the one chosen, or the chosen line done its own way (see ownLine).
    const lowTap = decision.kind === "tap" && answer.confidence != null && answer.confidence < LOW_CONFIDENCE
    const mine = this.ownLine(no - 1, decision, shown, lowTap)
    this.ownDoing = mine
    if (mine >= 0) {
      const target = this.ownSteps[mine]!
      if (mine !== no - 1) this.note(`your step "${target}" comes first: doing it`)
      const done = await this.doLine(target, shot, lowTap ? "unsure" : "offscreen")
      ;[no, at, line, decision] = [mine + 1, mine, target, done.decision]
      answer = { ...answer, op: done.op, step: `step ${no}`, stepText: target, point: done.point ?? null }
      step.op = done.op
      step.text = target
    }
    this.ownAhead = this.ownPlan(shown) && no - 1 > this.ownAt
    this.nudging = false
    // Not where the actor says done on a screen that has changed since that tap was seen to do nothing: the tap did
    // something after all (on our test Mi Note, the picture it was judged on was read again as the page still moved,
    // and Wallpaper, open by then, was scrolled up). On the screen the tap left as it was, a done is still scrolled
    // for (iOS Settings' General under the floating Search bar).
    const opened = decision.kind === "done" && Boolean(this.coveredOn) && screenChanged(this.coveredOn!, shot)
    if (this.covered && opened) {
      this.covered = false
      this.note("the tap at the bottom edge did change the screen after all: no scroll up")
    }
    if (this.covered) {
      this.covered = false
      this.nudging = true
      this.coveredStill = "swiped"
      this.coveredFor.add(this.forLine)
      this.tried.swipe = true
      this.note("the tap at the bottom edge changed nothing: scrolling the page up")
      decision = { kind: "swipe", direction: "up" }
      answer = { ...answer, op: "SWIPE_UP" }
      step.op = "SWIPE_UP"
    }
    // A step that does nothing (stay here, do not tap X): nothing is done on the phone for it; it is as if the
    // actor said done, and the screen is checked against the goal.
    if (decision.kind !== "done" && noOpStep(line || (answer.stepText ?? ""))) decision = { kind: "done" }
    // With the person's own steps, the actor finds nothing to tap (lost, or a tap with no place): a planner that sees
    // checks the screen against the goal before the run ends as lost, whichever line the run is at (on our test
    // iPhone 15, Instagram: `Tap "Next"` reached the caption page, which has its own Next, and the run ended "lost";
    // and "Open Instagram, Tap the Home tab" ended "lost" after the Open, on the Home feed).
    const nothingLeft = decision.kind === "handback" && (decision.reason === "lost" || decision.reason === "offscreen" || (decision.reason === "unsure" && !answer.point))
    if (nothingLeft && this.brain.planner?.sees && this.ownPlan(shown)) decision = { kind: "done" }
    // Said done with another op beside it (a tap with the step "done"): it is the check that is made, and shown.
    if (decision.kind === "done") step.op = "DONE"
    if (decision.kind === "handback" && decision.reason === "unsure") this.counts.unsure++
    const unsureWait = answer.op === "WAIT" && decision.kind === "handback" && decision.reason === "unsure"
    // The same unsure WAIT again on a screen that stayed as it was: waiting more changes nothing (on our test phone,
    // four in a row at one confidence before the run ended stuck). The second is handed back as any unsure step is.
    const waitedSame = unsureWait && this.unsureWait === answer.confidence && !this.changed
    this.unsureWait = unsureWait ? answer.confidence : undefined
    // Guessing again on a screen that stayed the same, or about to tap a third time where two taps changed nothing.
    // Not an app to open: that goes through the phone's search whatever the confidence (on the real phone, "open
    // Notes" on the calculator's screen at 0.002, twice: taken for guessing on a screen that stays the same, and
    // the run handed back with the sum done and the note not begun).
    const guess = !unsureWait && !told && answer.confidence != null && answer.confidence < GUESSING && answer.op !== "OPEN"
    this.guessing = guess ? (this.changed ? 1 : this.guessing + 1) : 0
    // Swipes that are guesses, one after another: each changes the screen, so nothing above sees them (on the real
    // phone, past "Battery" in Settings and on, twelve swipes at a confidence under 0.01 until max_steps).
    this.blind = guess && answer.op.startsWith("SWIPE_") && !toEnd ? this.blind + 1 : 0 // unsure of them, they are still made
    // Swipes of a plan done in order are counted, not guesses; with no check left, the swipe is made.
    const lost = !ordered && this.blind > BLIND && this.checks < MAX_CHECKS
    const there = decision.kind === "tap" ? tapAction(decision.x, decision.y, shot.width, shot.height) : undefined
    if (there?.action === "tap") step.at = { x: there.x, y: there.y }
    const again = there?.action === "tap" && this.repeats >= 2 && Boolean(this.spot) && near(this.spot!, there)
    const bouncing = this.bounces >= BOUNCES
    // About to tap again where taps left the page as it was: once at a back button, twice anywhere else. A plan done
    // in order may tap one key twice ("1 1"), but no key is at the back button: there it counts all the same (on our
    // test phone the plan "Tap the back button \"<\"" twice was taken for keys done in order).
    // An unsure tap is made all the same where the run goes on without asking (`act`): it counts here too (on our test
    // phone, the taps at the back button that changed nothing were at 0.2-0.7).
    const guessed = decision.kind === "handback" && decision.reason === "unsure" ? decide(answer, 0) : undefined
    const aim = there ?? (guessed?.kind === "tap" ? tapAction(guessed.x, guessed.y, shot.width, shot.height) : undefined)
    const backSpot = aim?.action === "tap" && aim.x <= BACK_SPOT.x && aim.y <= BACK_SPOT.y
    const stillTap = aim?.action === "tap" && Boolean(this.stillSpot) && near(this.stillSpot!, aim) && (backSpot ? this.stillTaps >= 1 : !ordered && this.stillTaps >= 2)
    // Two places tapped in turn, twice (A B A B), for one step of the plan or each tap unsure: the screen may change
    // at each tap, so nothing above sees it. A plan done in order may tap two keys in turn ("1 + 1 +"), and is left so.
    const low = there?.action === "tap" && answer.confidence != null && answer.confidence < LOW_CONFIDENCE
    this.taps = there?.action === "tap" ? [...this.taps.slice(-5), { x: there.x, y: there.y, step: answer.step, low }] : []
    this.lowTaps = low ? this.lowTaps + 1 : 0
    const four = this.taps.slice(-4)
    const [a, b, c, d] = four
    const alternating = !ordered && Boolean(d) && near(a!, c!) && near(b!, d!) && !near(a!, b!) && (four.every((tap) => tap.step === a!.step) || four.every((tap) => tap.low))
    // One place tapped at every other tap, three times, for one step, with other places between (x B y B z B): the
    // screen goes back and forth between two states, as with A B A B. On our test phone, grouping apps into a
    // folder: B opened the same sheet each time, the taps between it went elsewhere, 7 steps before anything saw it.
    const six = this.taps.length === 6 ? this.taps : []
    const returning = !ordered && six.length === 6 && [3, 5].every((i) => near(six[1]!, six[i]!)) && [0, 2, 4].every((i) => !near(six[1]!, six[i]!)) && six.every((tap) => tap.step === six[0]!.step)
    const unsure = !ordered && this.lowTaps >= LOW_TAPS
    if (alternating || returning || unsure) {
      this.taps = []
      this.lowTaps = 0
    }
    // About to swipe again the way STILL_SWIPES swipes in a row moved nothing (a list scrolled to its end is the step's own).
    const finger = decision.kind === "swipe" ? decision.direction : undefined
    const pageEnd = !toEnd && finger != null && this.stillSwipes?.direction === finger && this.stillSwipes.count >= STILL_SWIPES
    if (pageEnd) {
      this.stillSwipes = undefined
      this.story.push(`Swiping ${finger} on this page moved nothing ${STILL_SWIPES} times: the page ends there. What the plan swipes for is not on it: look for it elsewhere (another page, the app's search), or say it is not there.`)
    }
    const repeating = pageEnd ? `swiping ${finger} moved nothing ${STILL_SWIPES} times: the page ends there, and what the plan looks for is not on it` : bouncing ? "it is going back and forth between two screens" : again ? "two taps there changed nothing" : this.guessing >= 2 ? "Manina is guessing on this screen" : alternating ? "it is tapping two places in turn" : returning ? "it keeps going back to tap one place" : ""
    // The same place tapped for the same step, PRESSED times in a row, and about to be tapped once more: a button
    // that opens and closes what it opens changes the screen each time, so nothing above sees it (on the real phone,
    // a web page's menu button, 55 times until max_steps).
    const samePlace = there?.action === "tap" && this.pressedAt && near(this.pressedAt, there) && answer.step === this.planStep
    this.pressed = there?.action === "tap" ? (samePlace ? this.pressed + 1 : 1) : 0
    this.pressedAt = there?.action === "tap" ? there : undefined
    // Taps that each flip to something new are not a button that opens and closes one thing.
    const flipping = this.flips > 0 && this.flips <= FLIPS
    const pressing = this.pressed > PRESSED && !flipping
    // A sort, a filter or a switch tapped for its step, and the screen changed: tapped there again for the same step it
    // only goes back or round ("点销量排序": each tap sorts again, and reads as new each time).
    const toggling = this.pressed >= 2 && this.changed && TOGGLE_LINE.test(line)
    this.kind = STAT_KIND[decision.kind] ?? (decision.kind as ActionKind) // keys counted with typing
    this.confidence = answer.confidence ?? undefined
    // A new plan can replace a swipe with a tap at the same step number.
    this.streak = answer.step && answer.step === this.planStep && line === this.forLine ? this.streak + 1 : 1
    this.attempts = this.streak
    this.planStep = answer.step
    // One step of the plan chosen SAME_STEP times in a row, and about to be acted on once more: it gets no further
    // (on the real phone, a plan of the one line "swipe up", swiped 45 times on an empty page until max_steps).
    const dwelling = this.streak > SAME_STEP && !(flipping && decision.kind === "tap") && (decision.kind === "tap" || (decision.kind === "swipe" && !toEnd) || decision.kind === "back")
    // Its line as written and its tag, in that plan; with none found, the line itself and no tag.
    const tag = { written: shown.written[at] ?? line, risk: riskOf(lines, shown.risks, line) }
    // Back to an earlier step than the one before, a second time in this plan: it is going round the plan, wherever
    // in it (on the real phone, the "3" and the "2" of a sum in turn, 95 times). The planner looks at the screen, and
    // writes what is left from it.
    if (no >= 1) {
      if (no < this.chosen) this.backward++
      this.chosen = no
    }
    const round = this.backward >= BACKWARD && decision.kind !== "done" && decision.kind !== "handback"
    // The plan's last step done, the actor goes back to an earlier one: the plan is through, and the goal may be
    // done (on the real phone, a stopwatch started and stopped, then started and stopped again until max_steps).
    const through = Boolean(this.finished && this.finished.plan === shown.plan && this.acted > this.finished.acted && no >= 1 && no < lines.length && decision.kind !== "done")
    if (lines.length > 1 && no >= lines.length) this.finished = { plan: shown.plan, acted: this.acted }
    else if (through) this.finished = undefined
    // The last of the person's own steps, a tap that changed the screen, chosen again for the page it opened: the step
    // is done, and a button of the same name on the next page is another step (on our test iPhone, a plan of the one line "Tap
    // Next" tapped Next in a video editor, then Next on the caption page, which opened the sheet to publish).
    // Starting a timer leaves another play button below the countdown. Check before starting a second timer.
    const startsTimer = /\btimers?\b|倒计时|计时器/i.test(this.goal) && /\b(?:start|play)\b|开始|启动|播放/i.test(line)
    const lastAgain = (this.own || startsTimer) && !ordered && decision.kind === "tap" && no >= lines.length && this.lastStep?.plan === shown.plan && this.lastStep.acted + 1 === this.acted && this.changed
    this.lastStep = decision.kind === "tap" && no >= lines.length ? { plan: shown.plan, acted: this.acted } : undefined
    // About to tap again, on the same screen, what opened a page the planner found not the goal: on our test phone,
    // Settings' search result Privacy & Security > Bluetooth for "the Bluetooth page", opened, found not it, gone back
    // from and opened again until max_steps (each plan after a check was "back, then Bluetooth" once more).
    const dead = this.deadEnd
    const reopening = Boolean(dead) && there?.action === "tap" && near(dead!.at, there) && this.acted > dead!.acted && (await this.sameWords(dead!.before, shot))
    // A line that long presses or drags: made as such, its targets found by the model's locate, whatever the actor
    // chose for it (a tap opens the app a long press is for). Not found, the run goes on as the actor chose.
    // Made once per line: the press opens a menu or the drag drops, and the line is chosen again for what follows it (on
    // our test 13 Pro, "Long-press the Messages icon in the dock" was pressed 23 times over its own menu).
    const fromChunk = answer.fromPrediction === "SAME_SCREEN_CHUNK"
    const hasMoreChunks = Boolean(
      this.nextPrediction?.envelope.predictType === "SAME_SCREEN_CHUNK" &&
        this.nextPrediction.envelope.chunkActions.length > 0,
    )
    // Done before anything was done, with a pinch first in the plan: the pinch is still to make (on our test 15 Pro Max,
    // Maps: "Pinch in on the map to zoom out" was answered DONE at once, and the run said done with the map as it was).
    if (decision.kind === "done" && this.acted === 0 && gestureOf(lines[0] ?? "")?.kind === "pinch") {
      ;[no, at, line, decision] = [1, 0, lines[0]!, { kind: "handback", reason: "unsure" }]
      step.text = line
    }
    // The person's own next line is a pinch too, and the model names the one just made: the next one is made.
    const nextOwn = this.previous === "pinch" && this.ownPlan(shown) && this.ownAt > no - 1 ? this.ownSteps[this.ownAt] : undefined
    if (nextOwn && gestureOf(nextOwn)?.kind === "pinch") {
      ;[no, at, line] = [this.ownAt + 1, this.ownAt, nextOwn]
      if (decision.kind === "done") decision = { kind: "handback", reason: "unsure" }
      step.text = nextOwn
    }
    const gestureDone = !fromChunk && this.gesturedLine?.plan === shown.plan && this.gesturedLine.no === no
    // A pinch made, and its line answered with the model's own zoom again: the line is done, and the screen is checked. (On
    // our test 15 Pro Max, Photos: after three pinches in on a duck, a double tap put the whole picture back.)
    const pinchAhead = !gestureDone && gestureOf(line)?.kind === "pinch"
    if (this.previous === "pinch" && this.gesturedLine && !pinchAhead && ["DOUBLE_TAP", "PINCH_IN", "PINCH_OUT"].includes(answer.op)) {
      decision = { kind: "done" }
      step.op = "DONE"
    }
    // The model's own long press or drag (read as a tap, `answer.gesture`): its step text names what, when the line does not.
    const gesture = decision.kind !== "done" && !gestureDone ? (gestureOf(line) ?? (answer.gesture ? gestureOf(answer.stepText ?? "") : undefined)) : undefined
    // What is dragged is read from the line, the model's step and the goal ("move Song B after Song D" is a row).
    const kind = dragKind(`${line} ${answer.stepText ?? ""} ${this.goal}`, answer.held)
    // A swipe to find a switch can carry the very same step text as the eventual tap.
    const action = decision.kind === "handback" && decision.reason === "unsure" ? decide(answer, 0) : decision
    const stopSwitch = (action.kind === "tap" || action.kind === "double" || action.kind === "confirm" || gesture) &&
      guardSwitches(this.goal, this.said.at(-1) ?? this.o.goal) &&
      ((this.device.source === "iphone" && (action.kind === "tap" || action.kind === "double") && await switchAt(shot, action.x, action.y).catch(() => false)) ||
        [line, tag.written, answer.stepText ?? "", answer.target ?? "", answer.confirmReason ?? ""].map(plain)
          .some((text) => SWITCH_ACTION.test(text) || SWITCH_CONTROL.test(text) || DATE_SWITCH.test(text)))
    // The model's own drag with both of its ends on the screen (to_point): made from one to the other, with no locate
    // of either end (each locate is another call and another second before the drag). A slide the model asks for
    // again on its line is made again (SLIDES_A_LINE): the knob was let go short of the value, and the model says where it is now.
    const reached = this.slidTo?.plan === shown.plan && this.slidTo.no === no && answer.gesture === "drag"
    const direct = !stopSwitch && !reached && (!gestureDone || (kind === "slide" && this.gesturedLine!.times < SLIDES_A_LINE)) && decision.kind === "tap" && answer.v2 && answer.gesture === "drag" && answer.to && (answer.toPresentProb ?? 0) >= PRESENT && this.device.drag ? decision : undefined
    // A tap on a percentage slider can leave the thumb where it is. Only refine a model-selected
    // point on a visible track, for a percentage the person actually requested.
    const target = slideTarget(this.goal)
    const sliderTap = !stopSwitch && !gesture && !answer.gesture && decision.kind === "tap" && this.device.source === "iphone" &&
      this.device.drag && target?.kind === "percent" && /slider|滑块|滑杆/i.test(line + " " + answer.stepText)
      ? decision : undefined
    const slider = sliderTap && await readTrack(shot, sliderTap).catch(() => undefined)
    if (sliderTap && !slider) this.unverifiedSlider = true
    let gestured = stopSwitch ? false : slider ? await this.slideTrack(shot, slider, target!.value, step) : direct ? await this.dragTo(direct, answer.to!, answer.durationMs, shot, step, kind, [line, answer.stepText ?? "", this.goal]) : gesture ? await this.gesture(gesture, shot, step, kind) : undefined
    if (direct) this.counts.v2_native++
    // A long press the model asked for and gave a place for, with nothing to find by name: pressed there, not tapped.
    if (gestured === undefined && !gestureDone && answer.gesture === "press" && decision.kind === "tap") gestured = await this.pressAt(decision, shot, step)
    if (gestured) {
      const sameGestureLine = this.gesturedLine?.plan === shown.plan && this.gesturedLine.no === no
      this.gesturedLine = { plan: shown.plan, no, times: sameGestureLine ? this.gesturedLine!.times + 1 : 1 }
      this.slidTo = direct && !this.dragUnread && kind === "slide" ? { plan: shown.plan, no } : undefined
      // A pinch made is its line done, also when the screen reads as unchanged (on our test 15 Pro Max, Maps: open sea
      // before and after, and the run stopped after the first of five).
      if (gesture?.kind === "pinch" && this.ownPlan(shown)) this.ownAt = Math.max(this.ownAt, at + 1)
      // The line is done: the actor is shown the lines after it, so it does not take the line for one still to do and
      // tap what it named (on our test 13 Pro, the tap after "Long press \"Messages\" on the dock" opened an app).
      if (!hasMoreChunks && !this.own && shown === this.plan && at >= 0 && at + 1 < lines.length) this.plan = afterLine(shown, at + 1)
    }
    this.tapLine = { shown, at, stayed: Boolean(this.last) && this.previous === "tap" && this.changed && screenMoved(this.last!, shot) <= SAME_PAGE }
    let more = false
    try {
      if (stopSwitch) {
        step.op = "CHECK"
        more = this.end("needs", "The goal asks to read the screen. Changing a switch needs an explicit request.", { code: "final_step", stage: "run.decide" })
      } else if (decision.kind === "tap" && route && ordered && this.visits.repeatsRow(
          await this.screenTokens(shot) ?? [], route[this.due.at] ?? "", decision.y / shot.height)) {
        step.op = "CHECK"
        this.note("The proposed row belongs to a page already visited. Asking the model again.")
        this.queue = undefined
        more = true
      } else if (decision.kind === "type" && this.focus && answer.text && (answer.fromPrediction || this.typedTexts.has(answer.text) || /\bsearch for\b/i.test(this.goal)) &&
          (!this.own || typedText(line) === answer.text) &&
          await fieldContains(shot, await this.screenTokens(shot) ?? [], this.focus, answer.text).catch(() => false)) {
        // No phone action or synthetic TYPE receipt. Advance the matching line or ask the visual planner.
        step.op = "CHECK"
        this.note("The field already contains the requested text")
        this.nextPrediction = undefined
        this.typedTexts.add(answer.text)
        if (this.ownPlan(shown) && this.ownAt === at) this.ownAt++
        if (at >= 0 && at + 1 < lines.length && typedText(line) === answer.text) {
          if (!this.own) this.plan = afterLine(shown, at + 1)
          more = true
        } else if (this.brain.planner?.sees) {
          more = await this.checkInstead(shot, step, "again", "The requested text is already in the field")
        } else {
          more = true
        }
      } else if (once) {
        step.op = "CHECK"
        const messages = this.said.length
        const checked = await this.check(shot, "done", "Checking the result of the single action")
        // On a stalled video even the pointer moving can make the picture look new.
        const sameVideo = singleSwipe && VIDEO.test(this.goal) && this.last && await this.sameWords(this.last, this.current ?? shot)
        if (this.said.length !== messages) more = true
        else if (checked === "done" && this.changed && !sameVideo) more = await this.done(step)
        else more = this.end("needs", "The action was made once. Check the result on the phone.", { code: "not_done", stage: "run.decide" })
      } else if (decision.kind === "done") more = await this.act(decision, answer, shot, step, line, tag)
      else if (gestured !== undefined) more = gestured
      // The slide was read back at the value asked for: the planner sees whether the goal is done, not a drag more.
      else if (reached) more = await this.checkInstead(shot, step, "again", "The slide was read back at the value asked for and Manina asks for another drag")
      // A drag with no place to drag to is no tap (a tap opens the app it was to move): the plan is looked at again.
      else if (answer.gesture === "drag" && decision.kind === "tap") more = await this.unstick("the model asked for a drag Manina could not place", false, answer, shot, step, line)
      // One Home may only dismiss a sheet. After two, let the planner see where they led before another.
      else if (this.auto && this.consecutiveHomes >= 2 && decision.kind === "handback" && decision.reason === "home") more = await this.checkInstead(shot, step, "round", "Manina pressed Home twice and asks for Home again")
      else if (reopening) more = await this.anotherThan(dead!, shot, step)
      else if (lastAgain) more = await this.lastStepAgain(shot, step)
      // The end of a page a second time, after the planner was told of the first: what it looks for is not there.
      else if (pageEnd && ++this.pageEnds >= 2) {
        this.retried = true
        more = await this.handBack("pageend", step, { code: "stuck", stage: "run.decide" })
      }
      else if (repeating) more = await this.unstick(repeating, bouncing, answer, shot, step, line)
      else if (stillTap) more = await this.anotherWay(backSpot, decision, answer, shot, step, line, tag)
      else if (lost) {
        this.blind = 0
        more = await this.checkInstead(shot, step, "blind", "Manina keeps swiping without seeing what it looks for")
      }
      else if (through) more = await this.checkInstead(shot, step, "again", "Manina did the plan's last step and goes back to an earlier one")
      else if (round) {
        this.backward = 0
        more = await this.checkInstead(shot, step, "round", "Manina keeps going back to steps of the plan it did")
      }
      else if (toggling) more = await this.checkInstead(shot, step, "again", "Manina tapped this sort or switch already, and the screen changed: it is not tapped again")
      else if (pressing) {
        this.pressed = 0
        more = await this.checkInstead(shot, step, "round", "Manina tapped the same place four times for one step")
      }
      else if (dwelling) {
        this.streak = 0
        more = await this.checkInstead(shot, step, "round", "Manina has been on one step of the plan for eight actions")
      }
      else if (waitedSame) more = await this.handBack("unsure", step)
      else if (unsureWait) more = await this.wait()
      else if (unsure && this.auto) {
        // Unsure taps in a row: the planner looks at the screen and writes the rest of the plan from it, at once.
        // With no new plan, the tap is made as it was chosen.
        if (await this.replanned(shot, `replanned (Manina was unsure of ${LOW_TAPS} taps in a row)`)) {
          this.tried.replan = true
          step.op = "CHECK"
          more = true
        } else more = await this.act(decision, answer, shot, step, line, tag)
      }
      else {
        if (this.auto && shouldReplan(decision, this.same)) {
          if (await this.replanned(shot, "replanned")) {
            this.tried.replan = true
            more = decision.kind === "handback"
          }
        }
        more ||= await this.act(decision, answer, shot, step, line, tag)
      }
    } finally {
      // A CHECK tapped nothing: no place on the screen is said for it. Taps "in a row" at one place are those with no
      // check or plan between them.
      if (step.op === "CHECK") {
        delete step.at
        this.stillTaps = 0
      }
      // The end of a plan done in order, from which the run goes on with the steps that come after: no step of the
      // run, and not one of --max-steps (a sum of twenty numbers lost five of its sixty to them, and ran out).
      if (this.dueDone && more) this.free++
      else {
        this.timing = Object.assign(step, this.timing)
        this.result.steps.push(step)
        if (this.shown !== step || step.by === "you") this.emit({ type: "step", step })
      }
    }
    if (more) {
      this.last = shot
      if (predicted && step.op !== "CHECK" && this.acted > actedBefore && this.madeAsAnswered(predicted, shot)) {
        this.landed = { plan: shown, at, text: predicted.op === "TYPE" ? predicted.text : undefined }
      }
      this.armPrediction(step.op === "CHECK" ? undefined : this.nextPrediction, shot, n, shown, at, actedBefore)
    } else {
      this.predicted = undefined
    }
    this.nextPrediction = undefined
    // Done for the step that is due: a tap (not on a step that goes on to type), a text typed, an app opened, or
    // the person's own hand.
    this.forLine = line
    const did = this.action?.action
    if (replayed && (!did || step.failed || step.by || did.toUpperCase() !== replayed.op.split("_")[0])) {
      this.replay = undefined
    }
    this.due.acted = step.by === "you" || did === "type" || did === "open" || (did === "tap" && !textFromStep(line)) || (did === "swipe" && SWIPE.test(line))
    if (this.ownPlan(shown) && no >= 1 && no <= this.ownSteps.length && (step.by === "you" || (did && did !== "wait"))) this.ownActed = no - 1
    return more
  }

  /**
   * The line before line `i` that focuses the field: the nearest one, past a tap on a field's clear button (which
   * clears it and may take its focus away: on our test 13 Pro, Safari's address bar).
   */
  private focusLine(i: number): string {
    const before = this.ownSteps.slice(0, i)
    const clears = new RegExp(FIELD_CLEAR.source, "i")
    return [...before].reverse().find((line) => !clears.test(line.replace(SIGN, ""))) ?? before.at(-1)!
  }

  /** `shown` is the person's own steps, as they wrote them (a message sent while it runs may have changed the plan). */
  private ownPlan(shown: Tagged): boolean {
    return this.own && planLines(shown.plan).join("\n") === this.ownSteps.join("\n")
  }

  /**
   * With the person's own steps, the line (0 first) this step does in place of what the actor chose for line `i`, or
   * -1 to go on as chosen. Text is typed only for a line that is only text to type (typedText), and only when the run
   * is at that line (`ownAt`: something done for the line before it changed the screen); a field with no focus is the
   * phone's to say (no_focus).
   * - Chosen past a line to type that the run is at and that is not typed yet: that line is typed first (on the real
   *   phone, Maps: "Press Enter" with the line typing "Starbucks" passed over).
   * - A TYPE, or an unsure action for a line to type, past the line the run is at: that line is done (on the real
   *   phone, Safari: the line typing "hummingbird" chosen before Safari was open).
   * - A TYPE, or an unsure action, for the line to type the run is at: it is typed, however unsure the actor is.
   * - A TYPE for a line that taps, presses a key or opens an app: that line's tap, key or app (on the real phone,
   *   Settings: TYPE at 0.04 for "Tap General", with no text to type, ended the run). So too an OPEN for a line that
   *   names no app, and a KEY for one that names no key ("open the app (Tap General)" ended a run).
   * - A tap the actor is unsure of (`low`: under LOW_CONFIDENCE) for a line that taps: that line, its target found
   *   by the model's locate (on our test iPhone 15, TikTok's editor: `Tap "Next" at the bottom right` at 0.25-0.29 was
   *   tapped 80-140 px above Next, on the row of Text, Voice and Captions).
   */
  private ownLine(i: number, decision: Decision, shown: Tagged, low = false): number {
    const lines = this.ownSteps
    if (!this.ownPlan(shown) || !(i >= 0 && i < lines.length) || decision.kind === "done") return -1
    if (decision.kind === "handback" && decision.reason !== "unsure") return -1
    const at = Math.min(this.ownAt, lines.length - 1)
    if (i > at && typedText(lines[at]!) && !this.ownTyped.has(at) && !this.ownTextOff) return at
    // Chosen back to a tap before it, done already (its tap changed the screen): the line to type is done instead, the
    // field it focused taking it (with no focus the phone says so, and the line before is tapped again). Before, the run
    // went round "tap the address bar" and "tap the clear button" and never typed (on our test 13 Pro, 14 steps).
    if (i < at && decision.kind === "tap" && typedText(lines[at]!) && !this.ownTyped.has(at) && !this.ownTextOff) return at
    // A tap chosen for a line to type, not typed yet: it is typed (the tap went to the field, or a button beside it).
    if (i === at && decision.kind === "tap" && typedText(lines[i]!) && !this.ownTyped.has(i) && !this.ownTextOff) return i
    const line = lines[i]!
    const toType = Boolean(typedText(line))
    const typing = decision.kind === "type" || (decision.kind === "handback" && toType)
    // An op that takes what the line does not give: an app to open, a key to press.
    const misfit = (decision.kind === "open" && !appFromStep(line) && !namedApp(line)) || (decision.kind === "key" && !keyLine(line))
    if (low && !toType && !appFromStep(line) && !namedApp(line) && !keyLine(line)) return i
    if (!typing && !misfit) return -1
    if (i > at) return at
    return toType && (this.ownTyped.has(i) || this.ownTextOff) ? -1 : i
  }

  /** The person's line `line`, a tap on a field, done once more on a new look at the screen: whether it was tapped. */
  private async focusAgain(line: string): Promise<boolean> {
    try {
      const shot = await makeShot(await this.device.frame(this.o.signal))
      const done = await this.doLine(line, shot)
      if (done.decision.kind !== "tap") return false
      this.note(`no field had the focus: "${line}" once more`)
      await this.device.tap(...toDevice(shot, done.decision.x, done.decision.y), this.o.signal)
      this.record(tapAction(done.decision.x, done.decision.y, shot.width, shot.height))
      await this.settle()
      return true
    } catch (error) {
      if (this.stopped || needsCredit(error)) throw error
      return false
    }
  }

  /**
   * What doing the person's own line `line` is: its text typed, its app opened, its key pressed, or its target tapped
   * where the model finds it; not found, handed back for `missing`.
   */
  private async doLine(line: string, shot: Shot, missing: "offscreen" | "unsure" = "offscreen"): Promise<{ decision: Decision; op: string; point?: { x: number; y: number } }> {
    if (typedText(line)) return { decision: { kind: "type" }, op: "TYPE" }
    if (appFromStep(line) || namedApp(line)) return { decision: { kind: "open" }, op: "OPEN" }
    if (keyLine(line)) return { decision: { kind: "key" }, op: "KEY" }
    const point = await this.findOn(shot, line)
    if (point) return { decision: { kind: "tap", x: point.x, y: point.y }, op: "TAP", point }
    return { decision: { kind: "handback", reason: missing }, op: "TAP" }
  }

  /** Where the model's locate finds `text` on the shot (pixels); undefined when it is not there or the call failed. */
  private async findOn(shot: Shot, text: string): Promise<{ x: number; y: number } | undefined> {
    try {
      const got = await this.brain.actor.locate({ shot, text, runId: this.result.id, signal: this.o.signal })
      return got.on_screen && got.present_prob >= 0.5 ? got.point : undefined
    } catch (error) {
      if (this.stopped || needsCredit(error)) throw error
      return undefined
    }
  }

  /**
   * A drag from `from` to `to`, both in the shot's pixels, made as `kind` says (DragKind): a slide pressed briefly, a
   * thing carried held `ms` before it moves (at least DRAG_HOLD_MS).
   */
  private async dragTo(from: { x: number; y: number }, to: { x: number; y: number }, ms: number | undefined, shot: Shot, step: Step, kind: DragKind = "drop", about: string[] = []): Promise<true> {
    const slide = kind === "slide"
    const hold = slide ? SLIDE_HOLD_MS : Math.min(MAX_HOLD_MS, Math.max(DRAG_HOLD_MS, ms ?? 0))
    const dwell = slide ? SLIDE_DWELL_MS : kind === "carry" ? CARRY_DWELL_MS : DRAG_DWELL_MS
    // A slide to a value the line, the model or the goal names: the screen before it is read meanwhile, to see after
    // it which number it moved.
    const target = slide ? slideTarget(...about) : undefined
    if (target?.kind === "percent" && this.device.source === "iphone" && Math.abs(from.y - to.y) < shot.width / 24 && slideTarget(this.goal)?.value === target.value) {
      const track = await readTrack(shot, from).catch(() => undefined)
      if (track) return this.slideTrack(shot, track, target.value, step)
      this.unverifiedSlider = true
    }
    const before = target && this.readText(shot)
    // Experiment (MANINA_SLIDER_ENDS=1): a slide to a percent goes straight to its place on the track, found with the
    // knob in one call, and is corrected once at most.
    const ends = target?.kind === "percent" ? await this.sliderEnds(shot, about[0] || about[1] || "the slider") : undefined
    if (ends) {
      from = ends.thumb
      to = { x: ends.start.x + ((ends.end.x - ends.start.x) * target!.value) / 100, y: ends.start.y + ((ends.end.y - ends.start.y) * target!.value) / 100 }
      this.note(`the slider's track found from end to end: straight to ${target!.value}%`)
    }
    this.slideCorrections = ends ? 1 : SLIDE_CORRECTIONS
    await this.device.drag!(...toDevice(shot, from.x, from.y), ...toDevice(shot, to.x, to.y), hold, this.o.signal, dwell, slide)
    step.op = "DRAG"
    const [a, b] = [pointOf(from, shot), pointOf(to, shot)]
    step.at = a
    this.record({ action: "drag", x: a.x, y: a.y, toX: b.x, toY: b.y })
    this.dragUnread = !(target && before && (await this.slideBack(from, to, target, before, shot, about[0] || about[1] || "")))
    if (!this.dragUnread && target?.kind === "percent") this.unverifiedSlider = false
    return true
  }

  /** A percentage slider with no printed number. Keep the model's row and check the thumb after release. */
  private async slideTrack(shot: Shot, track: Track, value: number, step: Step): Promise<true> {
    const percent = (t: Track) => 100 * (t.x - t.left) / (t.right - t.left)
    this.dragUnread = this.unverifiedSlider = true
    step.op = "DRAG"
    // A pointer can move the thumb much farther than requested. Start with part of the
    // distance and measure the gain again after each release.
    let gain = 2
    for (let i = 0; i <= SLIDE_CORRECTIONS; i++) {
      const distance = value - percent(track)
      const move = Math.max(-15, Math.min(15, distance / gain))
      const end = { x: track.x + (track.right - track.left) * move / 100, y: track.y }
      await this.device.drag!(...toDevice(shot, track.x, track.y), ...toDevice(shot, end.x, end.y), 350, this.o.signal, SLIDE_DWELL_MS, true)
      const a = pointOf(track, shot)
      const b = pointOf(end, shot)
      if (!i) step.at = a
      this.record({ action: "drag", x: a.x, y: a.y, toX: b.x, toY: b.y })
      await sleep(SLIDE_READ_MS + 250, this.o.signal)
      const now = await makeShot(await this.device.frame(this.o.signal))
      const next = await readTrack(now, track).catch(() => undefined)
      if (!next || Math.abs(next.left - track.left) + Math.abs(next.right - track.right) > shot.width / 25) break
      this.note(`Slider position after release about ${Math.round(percent(next))}% (target ${value}%)`)
      const error = Math.abs(percent(next) - value)
      if (error <= 2) {
        this.dragUnread = this.unverifiedSlider = false
        return true
      }
      if (error >= Math.abs(distance)) break
      gain = Math.max(.75, Math.min(3, (percent(next) - percent(track)) / move))
      track = next
      shot = now
    }
    this.note("Could not verify the slider position. Check the current screen before continuing.")
    return true
  }

  /** How many slides more `slideBack` may make for this slide. */
  private slideCorrections = SLIDE_CORRECTIONS

  /**
   * The knob and both ends of a slider's track (where it is 0 and where it is 100%), found in one call where the API
   * takes several targets (MANINA_SLIDER_ENDS=1 only); undefined when one of them is not found.
   */
  private async sliderEnds(shot: Shot, what: string): Promise<{ thumb: { x: number; y: number }; start: { x: number; y: number }; end: { x: number; y: number } } | undefined> {
    if (process.env.MANINA_SLIDER_ENDS !== "1" || !this.brain.actor.locateMany) return undefined
    const texts = [`the knob of ${what}`, `the end of the track of ${what} where its value is lowest`, `the end of the track of ${what} where its value is highest`]
    const found = await this.brain.actor.locateMany({ shot, texts, runId: this.result.id, signal: this.o.signal }).catch(() => undefined)
    if (!found || found.some((f) => !f.on_screen || f.present_prob < 0.5)) return undefined
    for (const f of found) this.tally.lookup(), this.tally.answered(f)
    const [thumb, start, end] = found.map((f) => f.point) as [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }]
    return Math.hypot(end.x - start.x, end.y - start.y) > 20 ? { thumb, start, end } : undefined
  }

  /**
   * A slide to `target` read back once the knob is let go: the number it moved, and when that stopped short of the
   * target (on our test 13 Pro, a long move of the pointer goes 10 to 15% short), a slide more from where the knob
   * is now, by what the move before did for what is left (`correction`): up to SLIDE_CORRECTIONS of them, each while
   * the one before brought the number closer (one alone left a slide to 37% at 36 on our test phone). What is still
   * off after them is the model's to see on its next look, as is everything when no number moved or none could be read.
   */
  private async slideBack(from: { x: number; y: number }, to: { x: number; y: number }, target: SlideTarget, before: Promise<Token[] | undefined>, shot: Shot, what: string): Promise<boolean> {
    const show = (v: number) => (target.kind === "time" ? `${Math.floor(v / 60)}:${String(v % 60).padStart(2, "0")}` : `${v}%`)
    const look = async () => {
      await sleep(SLIDE_READ_MS, this.o.signal)
      const now = await makeShot(await this.device.frame(this.o.signal))
      return { now, text: await this.readText(now) }
    }
    const [was, { now, text: is }] = await Promise.all([before, look()])
    if (!was || !is) return false
    const went = moved(readings(was, target.kind), readings(is, target.kind), target)
    if (!went) return (this.note(`after the slide to ${show(target.value)}: no number on the screen moved`), false)
    if (went.to === target.value) return (this.note(`after the slide: ${show(went.to)} read back, as asked`), true)
    const [sx, sy] = [now.width / shot.width, now.height / shot.height]
    let travel = { x: (to.x - from.x) * sx, y: (to.y - from.y) * sy }
    let at = { reading: went, screen: now, text: is, knob: { x: to.x * sx, y: to.y * sy } }
    const values: string[] = []
    for (let i = 0; i < this.slideCorrections && at.reading.to !== target.value; i++) {
      const more = correction(travel, at.reading.from, at.reading.to, target.value)
      if (!more) break
      // The knob is found by the model where it was let go; not found, it is taken to be where the pointer let go.
      const screen = at.screen
      const knob = (what && (await this.findOn(screen, what))) || at.knob
      const end = { x: Math.min(screen.width - 1, Math.max(0, knob.x + more.x)), y: Math.min(screen.height - 1, Math.max(0, knob.y + more.y)) }
      await this.device.drag!(...toDevice(screen, knob.x, knob.y), ...toDevice(screen, end.x, end.y), SLIDE_HOLD_MS, this.o.signal, SLIDE_DWELL_MS, true)
      const [a, b] = [pointOf(knob, screen), pointOf(end, screen)]
      this.record({ action: "drag", x: a.x, y: a.y, toX: b.x, toY: b.y })
      const after = await look()
      const last = after.text && moved(readings(at.text, target.kind), readings(after.text, target.kind), target)
      if (!last) {
        values.push("no number moved")
        break
      }
      values.push(show(last.to))
      const closer = Math.abs(last.to - target.value) < Math.abs(at.reading.to - target.value)
      const [kx, ky] = [after.now.width / screen.width, after.now.height / screen.height]
      travel = { x: (end.x - knob.x) * kx, y: (end.y - knob.y) * ky }
      at = { reading: last, screen: after.now, text: after.text!, knob: { x: end.x * kx, y: end.y * ky } }
      if (!closer) break
    }
    if (values.length === 0) return (this.note(`after the slide: ${show(went.to)} read back for ${show(target.value)}, not slid again`), false)
    this.note(`after the slide: ${show(went.to)} read back for ${show(target.value)}, slid again: ${values.join(", ")}`)
    return at.reading.to === target.value
  }

  /**
   * An Action Space V2 op (act.ts V2Decision) made on the phone. One the phone has no way to make (a pinch, a hover, a
   * double tap on a phone with no doubleTap) goes to the planner, which writes the step another way.
   */
  private async v2(d: Exclude<V2Decision, { kind: "confirm" }>, answer: ActResult, shot: Shot, step: Step, line: string): Promise<boolean> {
    const signal = this.o.signal
    const device = this.device
    const cannot = () => {
      this.counts.v2_planner++
      return this.unstick(`Manina's model asked for ${answer.op}, which this phone cannot make`, false, answer, shot, step, line)
    }
    if ("x" in d) step.at = pointOf({ x: d.x, y: d.y }, shot)
    try {
      if (d.kind === "hotkey") {
        if (!device.chord) return cannot()
        await device.chord(d.combo, signal)
        this.record({ action: "key", key: d.combo })
      } else if (d.kind === "double") {
        if (!device.doubleTap) return cannot()
        await device.doubleTap(...toDevice(shot, d.x, d.y), signal)
        this.record(tapAction(d.x, d.y, shot.width, shot.height))
      } else if (d.kind === "pinch") {
        if (!device.pinch) return cannot()
        await device.pinch(...toDevice(shot, d.x, d.y), d.scale, signal)
        this.record({ action: "pinch", ...step.at!, scale: d.scale })
      } else if (d.kind === "secondary") {
        // A right click on a phone is what its long press is: the menu of the thing under it.
        await device.press(...toDevice(shot, d.x, d.y), PRESS_MS, signal)
        this.record({ action: "press", ...step.at! })
      } else if (d.kind === "scroll") {
        const finger = FINGER[d.direction]
        if (device.stroke) {
          const [x, y] = toDevice(shot, d.x, d.y)
          await device.stroke(scrollPath(x, y, finger, d.amount, shot.frameWidth, shot.frameHeight), SCROLL_HOLD_MS, scrollMs(d.amount), signal, true)
        } else await device.swipe(finger, shot.frameWidth, shot.frameHeight, signal)
        this.record({ action: "swipe", direction: finger })
      } else return cannot()
    } catch (error) {
      if (error instanceof UnsupportedError) return cannot()
      throw error
    }
    this.counts.v2_native++
    return true
  }

  /**
   * The model stopped before a step that pays, sends, deletes or signs in (ASK_CONFIRM). What the mode lets through is
   * the step's target, found by the model, tapped as any such tap is (irreversibleTap taps it once): in "always"
   * anything but a sign-in; in "auto" what its safety stop does not stop for (see safetyStop); in "ask" a send or a
   * delete the goal itself asks for (finalQuestion asks first). Anything else, and every sign-in, is left to the person
   * with the model's reason: never confirmed for them, and no other plan is tried for it.
   */
  private async confirm(d: Extract<V2Decision, { kind: "confirm" }>, shot: Shot, step: Step, line: string, text: string): Promise<Decision | false | true> {
    const what = d.reason || text || line
    const target = line || text
    const said = `${target} ${d.confirmKind ?? ""}`
    const lets = this.mode === "always" || (d.confirmKind !== "payment" && (this.mode === "auto" ? !safetyStop(this.goal, said) : goalAsks(this.o.goal, said)))
    const asked = d.confirmKind !== "auth" && Boolean(target) && lets
    if (asked) {
      const found = await this.doLine(target, shot)
      if (found.decision.kind === "tap") {
        this.note(`the goal asks for this ${d.confirmKind ?? "step"}: ${what}`)
        step.op = "TAP"
        return found.decision
      }
    }
    this.counts.confirms++
    this.retried = true // no other plan: it is the person's to confirm
    const kind = { payment: "pays", send: "sends", delete: "deletes", auth: "signs in" }[d.confirmKind ?? "send"]
    const off = d.confirmKind === "auth" ? "" : `Safety stop. ${SAFETY_OFF}`
    return this.handBack(`Manina stopped before a step that ${kind}: ${what}. ${off}`.trim(), step, { code: "final_step", stage: "run.decide" })
  }

  /**
   * A long press, a drag or a pinch (`gestureOf`), its targets found with the model's locate: true once made, undefined when
   * a target is not on the screen (or the phone cannot make it), and the actor's own choice is made instead.
   */
  private async gesture(g: Gesture, shot: Shot, step: Step, kind: DragKind): Promise<boolean | undefined> {
    if (g.kind === "pinch") return this.pinchAt(g, shot, step)
    const from = await this.findOn(shot, `Tap ${g.kind === "press" ? g.target : g.from}`)
    if (!from) return undefined
    if (g.kind === "press") return this.pressAt(from, shot, step)
    if (!this.device.drag) return undefined
    const to = await this.findOn(shot, `Tap ${g.to}`)
    if (!to) return undefined
    return this.dragTo(from, to, undefined, shot, step, kind)
  }

  /** A pinch around what the line names, or the middle of the screen when it names nothing the model finds there. */
  private async pinchAt(g: Extract<Gesture, { kind: "pinch" }>, shot: Shot, step: Step): Promise<true | undefined> {
    if (!this.device.pinch) return undefined
    const at = (g.target && (await this.findOn(shot, `Tap ${g.target}`))) || { x: shot.width / 2, y: shot.height / 2 }
    try {
      await this.device.pinch(...toDevice(shot, at.x, at.y), g.scale, this.o.signal)
    } catch (error) {
      // A phone driven by its pointer has one finger only.
      if (error instanceof UnsupportedError) return undefined
      throw error
    }
    step.op = g.scale > 1 ? "PINCH_OUT" : "PINCH_IN"
    step.at = pointOf(at, shot)
    this.record({ action: "pinch", ...step.at, scale: g.scale })
    return true
  }

  /** A long press at `at`, in the shot's pixels. */
  private async pressAt(at: { x: number; y: number }, shot: Shot, step: Step): Promise<true> {
    await this.device.press(...toDevice(shot, at.x, at.y), PRESS_MS, this.o.signal)
    step.op = "PRESS"
    step.at = pointOf(at, shot)
    this.record({ action: "press", ...step.at })
    return true
  }

  /**
   * The Lock Screen or its passcode, looked for where the run is stuck or checks the screen: only the person gets past
   * it, and Manina neither plans nor taps its way through (on our test phone, 13 steps of swipes, Cancel and Open
   * Settings on the passcode). The run ends as "needs", whoever could be asked: there is nothing to do it for them.
   */
  private async locked(shot: Shot): Promise<Shot | undefined> {
    const said = await this.device.locked?.(this.o.signal).catch(() => false)
    // An Android phone woken here: the screen looked at before was dark.
    if (said === "woke") return makeShot(await this.device.frame(this.o.signal))
    if (!said) return shot
    this.end("needs", WHY.locked!, { code: "person_only", stage: "run.decide" })
    return undefined
  }

  /**
   * A tap about to be made again where taps left the page as it was: nothing there answers a tap. At a back button,
   * the phone's own way back first; else, and when that left the page as it was too, the planner writes another way
   * from this screen, told so. The run goes on either way: with no planner to ask, the tap is made as chosen.
   */
  private async anotherWay(backSpot: boolean, decision: Decision, answer: ActResult, shot: Shot, step: Step, line: string, tag: { written: string; risk?: Risk }): Promise<boolean> {
    const n = this.stillTaps
    const why = `${n === 1 ? "a tap" : `${n} taps`} at the same place left the page as it was`
    if (backSpot && !this.stillBack) {
      this.stillBack = true
      this.note(`${why}: going back the phone's own way`)
      try {
        step.op = "BACK"
        delete step.at
        await this.device.back(this.o.signal)
        this.record({ action: "back" })
        return true
      } catch (error) {
        if (!(error instanceof UnsupportedError)) throw error // NoEffectError too: nothing went back
        step.op = answer.op
      }
    }
    if (this.auto) {
      const said = `Tapping at x ${this.stillSpot!.x}, y ${this.stillSpot!.y} left this page as it was ${n === 1 ? "once" : `${n} times`}: nothing there answers a tap. Do not tap there again. Write the plan from this screen another way: the page's own Cancel, close or X button, the phone's back gesture, or the app opened again.`
      // In the run's story, which the planner is told when it writes a plan again (`told`).
      this.story.push(said)
      this.stillTaps = 0
      this.stillBack = false
      if (await this.replanned(shot, `replanned (${why})`)) {
        step.op = "CHECK"
        return true
      }
    }
    return this.act(decision, answer, shot, step, line, tag)
  }

  /**
   * Stop repeating on a screen that stays the same: go back the phone's own way when the step goes back, else plan
   * again from this screen, else ask the person (unattended, the run ends as "needs", stuck). Each once per screen.
   * Going back and forth between two screens: the planner checks the screen against the goal, which may be done
   * (on the real phone, back at the top of Settings, the actor went into General again, six times).
   */
  private async unstick(why: string, bouncing: boolean, answer: ActResult, shot: Shot, step: Step, line: string): Promise<boolean> {
    this.counts.stalls++
    const now = await this.locked(shot)
    if (!now) return false
    shot = now
    // A permission alert of iOS: the pointer cannot answer it, and neither another plan nor going back gets past it.
    const alert = await this.device.blocked?.(this.o.signal).catch(() => undefined)
    if (alert) {
      this.retried = true
      return this.handBack(`the phone asks ${alert} Only a finger can answer this: tap your answer on the phone, then give the task again`, step, { code: "person_only", stage: "run.decide" })
    }
    if (bouncing) {
      // Another two rounds before it is taken for going back and forth again.
      this.bounces = 0
      this.seen = [shot]
      return this.checkRepeat(shot, step, "bouncing", why)
    }
    // The step it is lost on, when it does not say: the first of a plan written from this screen.
    const intent = `${line || planLines(this.plan.plan)[0] || ""} ${answer.stepText ?? ""}`
    if (!this.tried.back && BACK.test(intent)) {
      this.tried.back = true
      this.note(`${why}: going back the phone's own way`)
      try {
        await this.device.back(this.o.signal)
        this.record({ action: "back" })
        return true
      } catch (error) {
        if (!(error instanceof UnsupportedError)) throw error
      }
    }
    if (this.auto && !this.tried.replan) {
      this.tried.replan = true
      if (await this.replanned(shot, `replanned (${why})`)) return true
    }
    this.retried = true
    return this.handBack("repeating", step, { code: "stuck", stage: "run.decide" })
  }

  /**
   * Not the tap that opened a page that is not the goal, again: the planner writes another way from this screen,
   * told that tap is a dead end, once a run. The second time, or with no planner, the run is handed back.
   */
  private async anotherThan(dead: { line: string }, shot: Shot, step: Step): Promise<boolean> {
    step.op = "CHECK"
    const what = dead.line ? `"${dead.line}"` : "that place"
    if (this.auto && !this.elsewhere) {
      this.elsewhere = true
      this.note(`${what} opened a page that is not the goal last time: asking the planner for another way`)
      this.story.push(`Tapping ${what} on this screen opened a page that is not the goal. Do not tap it again: take another result or entry, or another way to it.`)
      if (!this.gone.includes(this.plan.plan)) this.gone.push(this.plan.plan)
      if (await this.replanned(shot, `replanned (${what} opened a page that is not the goal)`, (plan) => !isDonePlan(plan))) return true
    }
    this.counts.stalls++
    this.retried = true
    return this.handBack("reopening", step, { code: "stuck", stage: "run.decide" })
  }

  /**
   * The last step, tapped and chosen again on the page it opened: the screen is checked against the
   * goal. Found not done, it is looked at once more, after a moment, and checked again: the page the tap opened may
   * still have been coming up (on our test iPhone 15, Instagram's Home tab: the check said no to the Home feed in 2 of
   * 5 runs). Done ends the run; anything else is handed back, the step not done again.
   */
  private async lastStepAgain(shot: Shot, step: Step): Promise<boolean> {
    step.op = "CHECK"
    this.lastStep = undefined
    let checked = await this.check(shot, "again", "Manina did the plan's last step, and the page it opened asks for it again: checking the screen against the goal")
    if (checked === "go") {
      await this.settle()
      checked = await this.check(await makeShot(await this.device.frame(this.o.signal)), "done", "the screen does not show the goal done: looking at it once more")
    }
    if (checked === "done") return this.done(step)
    return this.handBack(checked === "failed" ? "unchecked" : "again", step, { code: "not_done", stage: "run.decide" })
  }

  /** The step is a check of the screen against the goal (`checkRepeat`), with nothing done on the phone for it. */
  private checkInstead(shot: Shot, step: Step, why: Repeat, note: string): Promise<boolean> {
    step.op = "CHECK"
    return this.checkRepeat(shot, step, why, note)
  }

  private async checkRepeat(shot: Shot, step: Step, why: Repeat, note: string): Promise<boolean> {
    const now = await this.locked(shot)
    if (!now) return false
    shot = now
    const checked = await this.check(shot, why, `${note}: checking the screen against the goal`)
    if (checked === "done") return this.done(step)
    if (checked === "go") return true
    if (why !== "bouncing") this.counts.stalls++
    this.retried = true
    if (checked === "failed" || checked === "unmoved") return this.handBack(checked === "failed" ? "unchecked" : "unmoved", step, { code: "not_done", stage: "run.decide" })
    return this.handBack(why === "bouncing" ? "bouncing" : "round", step, { code: "stuck", stage: "run.decide" })
  }

  /**
   * Before a run ends as done: what the person sent meanwhile is taken up, and the planner checks
   * the screen against the goal. "done" only when it says so, or when the run has no planner that sees the screen
   * and never had (the actor's word stands); "go": the run goes on; "disputed": the planner found
   * it not done and the actor says done again with nothing done since; "spent": no check is left (each found it
   * not done); "failed": the check had no answer (an error, a timeout).
   */
  private async verdict(shot: Shot): Promise<"done" | "go" | "disputed" | "spent" | "failed" | "unmoved"> {
    if (await this.takeSent(shot)) return "go"
    // A plan done in order to its end, found not done, and nothing done since: asked again it would be asked at
    // every step (the person's own steps stay the plan), whatever checks are left.
    if (this.checkedAt === this.acted && (this.dueDone || this.checks < MAX_CHECKS)) return "disputed"
    const checked = this.dueDone
      ? await this.check(shot, "next", "every step of the plan is done: checking the screen against the goal")
      : await this.check(shot, "done", "checking the screen against the goal")
    return checked === "off" ? "done" : checked
  }

  /**
   * The planner checks the screen against the goal, at most MAX_CHECKS times a run: "done", or "go" when its plan
   * for what is left is followed, or the person's own steps go on (or a message sent meanwhile was taken up);
   * "failed" when it gave no answer or became unavailable; "spent" when no check is left; "off" for runs configured
   * without a visual check (no planner, or one that does not see the screen).
   */
  private async check(shot: Shot, why: NonNullable<Ask["why"]>, note: string): Promise<"done" | "go" | "failed" | "spent" | "off" | "unmoved"> {
    if (!this.brain.planner?.sees) return "off"
    if (this.out) return "failed"
    if (why === "done") {
      if (this.doneChecks >= MAX_DONE_CHECKS) return "spent"
      this.doneChecks++
    } else if (why !== "next") {
      if (this.checks >= MAX_CHECKS) return "spent"
      this.checks++
    }
    this.counts.done_checks++
    this.note(note)
    // The planner judges the goal on a page that holds still: on our test phone, the Day view opened from the month
    // grid was still fading in (no day header yet, its all-day row empty), and a day with an event was found to have none.
    shot = await this.stillShot(shot)
    this.current = shot
    let next = await this.planner(shot, { kind: "check", why, plan: this.plan.plan, history: historyText(this.history) })
    // Sent while it was checked: the goal it was checked against is not the goal any more.
    if (await this.takeSent(shot)) return "go"
    if (!next) return "failed"
    if (isDonePlan(next.plan) && this.unmoved < UNMOVED) {
      this.answer = doneAnswer(next.plan)
      return "done"
    }
    this.checkedAt = this.acted
    this.counts.not_done++
    // The tap just before this check opened this page, and it is not the goal: that tap, on that screen, is a dead end.
    if (this.tapped && this.tapped.acted === this.acted) this.deadEnd = this.tapped
    // Found done on a screen the last swipes did not move: a full-screen video feed that sprang back from each, its
    // video playing on, is taken for videos gone through (on our test phone, after five such swipes). Not done: the
    // planner writes the plan once more from this screen, which the run's history says the swipes did not change.
    if (isDonePlan(next.plan)) {
      this.note(`the planner found the goal done, but ${WHY.unmoved}`)
      if (!this.auto || this.tried.replan) return "unmoved"
      this.tried.replan = true
      const again = await this.planner(shot, { kind: "replan", plan: this.plan.plan, history: historyText(this.history) })
      if (!again || isDonePlan(again.plan)) return "unmoved"
      next = again
    }
    // The person's own steps stay the plan, and the actor's history with them (started over, it would read the plan
    // from its first step again): it goes on with them, and saying done again with nothing done since is disputed.
    if (this.own) {
      this.note("the screen does not show the goal done yet: your own steps are kept, and the run goes on with them")
      return "go"
    }
    // The actions that led the actor to think it done lead it there again (on the real phone, with the same screen
    // and plan, it said done after two Opens and tapped AC with none): its history starts over from this screen.
    // The planner keeps all of it, to know where the run has been.
    this.newPlan(next, "the screen does not show the goal done yet", true)
    return "go"
  }

  /** What the person sent since it was last asked, taken up (`take`): whether there was any. */
  private async takeSent(shot: Shot): Promise<boolean> {
    const sent = this.o.messages?.() ?? []
    if (sent.length > 0) await this.take(sent, shot)
    return sent.length > 0
  }

  /**
   * Take up what the person sent. The actor and the planner get it with the goal from here on, and a plan
   * that a planner wrote is written again; when it is not, that is said before the next action.
   */
  private async take(messages: string[], shot: Shot): Promise<void> {
    for (const text of messages) {
      this.said.push(text)
      this.emit({ type: "message", text })
    }
    this.result.messages = [...this.said]
    this.visits = new PageVisits(this.said.at(-1)!)
    this.landed = this.focus = undefined
    // What follows is a changed task: it is not stuck because the one before it was.
    this.idle = 0
    this.same = 0
    this.retried = false
    this.repeats = 0
    this.guessing = 0
    this.tried = { back: false, replan: false, swipe: false }
    this.checkedAt = -1
    this.consecutiveHomes = 0
    this.finished = undefined
    this.seen = [shot]
    this.bounces = 0
    // Nothing is planned yet: the first plan is written from the goal as it now stands.
    if (!this.plan.plan) return
    const stays = ": it stays, and the message goes to each step with the goal"
    if (this.result.planner === "own") return this.note("your own steps are kept as you wrote them" + stays.replace("it stays", "they stay"))
    if (!this.brain.planner) return this.note("there is no planner to write the plan again" + stays)
    if (!(await this.replanned(shot, "replanned for your message"))) this.note("the plan could not be written again for the message" + stays)
  }

  /**
   * Ask the person, and wait for the answer. A message sent while the question waited changed the task the question
   * was about: it is taken up before the run goes on, and the answer counts for nothing ("changed"), whether it was
   * yes or no. The run then decides again from the next screen, for the goal as it now stands.
   */
  private async ask(question: string, final?: boolean, action?: string, onPhone?: boolean): Promise<boolean | "changed"> {
    this.ownTextOff = true
    this.stirred = true
    // Keep the iPhone from auto-locking and dropping mirroring while waiting for the person to respond or tap.
    this.device.used?.()
    const keepAlive = setInterval(() => this.device.used?.(), AWAKE_PING_MS)
    keepAlive.unref?.()
    let yes: boolean
    try {
      yes = await this.o.ask!(question, final, action, onPhone)
    } finally {
      clearInterval(keepAlive)
      this.device.used?.()
    }
    const sent = this.o.messages?.() ?? []
    if (sent.length === 0) return yes
    this.note("a message came while the question waited: the answer is set aside, and the run goes on with the message")
    await this.take(sent, this.current!)
    return "changed"
  }

  /** Whether the model, asked to find a step's target on this shot, finds it at the place `at` (pixels). */
  private async foundAt(at: { x: number; y: number }, what: string, shot: Shot): Promise<boolean> {
    if (!what.trim()) return false
    const point = await this.findOn(shot, what)
    if (!point) return false
    const [a, b] = [tapAction(at.x, at.y, shot.width, shot.height), tapAction(point.x, point.y, shot.width, shot.height)]
    return a.action === "tap" && b.action === "tap" && near(a, b)
  }

  /** Ask the person to do the step on the phone; unattended, the run ends as "needs". */
  private async handBack(reason: string, step: Step, failure: Failure = { code: WHY_KIND[reason] ?? "needs_person", stage: "run.decide" }): Promise<boolean> {
    if (this.plannerNeeds) return this.plannerEnds()
    const message = WHY[reason] ?? reason
    const ask = this.mode === "ask" && this.o.ask
    // Unattended: before giving up, plan again once from this screen (e.g. the app opened on a sub-page).
    if (!ask && this.auto && !this.retried && this.current) {
      this.retried = true
      // A plan written is taken: the planner said nothing of why the run cannot go on (it gives no plan when it does).
      if (await this.replanned(this.current, `replanned (${message})`)) {
        this.tried.replan = true
        return true
      }
      // The planner said why the run cannot go on: that is what the run ends with, not the step it was unsure of (on
      // our test phone, Safari's page for an address that does not exist ended as "Manina isn't sure about this step").
      if (this.plannerNeeds) return this.plannerEnds()
    }
    // Asked again for what the person said they did, on a screen that has not changed since: it was not done, and
    // asking once more gets the same answer (on the real phone, through the remote API, 21 times in one run).
    const was = this.handed
    if (ask && was?.message === message && was.shot && this.current && !screenChanged(was.shot, this.current)) return this.end("needs", `${message} (said done, but the screen did not change)`, failure)
    const did = ask && (await this.ask(`Needs you: ${message}. Do it on the phone, then continue?`, false, `the person does it on the phone: ${message}`, true))
    if (did === "changed") return true
    if (!did) return this.end("needs", message, failure)
    step.by = "you"
    this.handed = { message, shot: this.current }
    this.counts.by_person++
    this.acted++
    return true
  }

  /** What was done on the phone, for the history; `byPerson`: the person did it when asked, and it was counted as theirs. */
  private record(action: Action, byPerson = false) {
    this.action = action
    if (action.action !== "type" && action.action !== "wait" && action.action !== "swipe") this.focus = undefined
    this.stirred = true
    this.consecutiveHomes = action.action === "home" ? this.consecutiveHomes + 1 : 0
    this.retried = false
    if (byPerson) return
    if (action.action !== "wait") {
      this.acted++
      this.counts.actions++
    }
    if (action.action === "tap" && this.current) this.tapped = { at: { x: action.x, y: action.y }, before: this.current, line: this.forLine, acted: this.acted }
    const kind = ({ tap: "taps", press: "taps", drag: "swipes", pinch: "swipes", swipe: "swipes", type: "types", key: "types", open: "opens", back: "backs", home: "homes", wait: "waits" } as const)[action.action]
    this.counts[kind]++
  }

  /**
   * Do what the actor chose. `line` is the step in the plan's own words, and `tag` that line as the planner wrote it
   * and its tag in that plan. False when the run ends here.
   */
  private async act(d: Decision, answer: ActResult, shot: Shot, step: Step, line: string, tag: { written: string; risk?: Risk }): Promise<boolean> {
    if (d.kind === "done" && this.openDone) {
      // The planner checked this very screen and found the goal done.
      step.checked = true
      return this.done(step)
    }
    if (d.kind === "done") {
      // Sure the goal is reached, for a goal that only goes somewhere or reads something: done on the model's word,
      // the planner not asked (on our test phone, two of every three planner calls were this check).
      // Not after a drag whose end was not read back: a drag let go short looks much like one let go where asked.
      const sure = !this.dueDone && !this.own && !this.dragUnread && !(this.o.learn && learnable(this.result.steps)) ? trustedDone(answer, this.goal) : undefined
      if (sure) {
        this.note("Manina's model is sure the screen shows the goal reached")
        return this.done(step, sure)
      }
      const verdict = await this.verdict(shot)
      // Said done, and the screen did not show it: the step is the check that was made, not a DONE the run went on
      // past (read as an early, wrong done in a run's steps).
      if (verdict === "go") {
        step.op = "CHECK"
        return true
      }
      if (verdict === "done") {
        // Done as the planner found it on the screen, when it looks at the screen at all: a check that agrees adds
        // no step of its own, so the DONE says it.
        if (this.brain.planner?.sees) step.checked = true
        return this.done(step)
      }
      // Not confirmed: a failed check is no check, and checks used up that each found it not done are not done.
      // Neither leads to another plan: the planner had its say, or could not.
      const why = verdict === "failed" ? "unchecked" : verdict === "unmoved" ? "unmoved" : "notdone"
      if (verdict !== "disputed") {
        this.retried = true
        // No check is left to say it is done: the person, who sees the phone, can. Unattended, it is not done.
        const done = this.mode === "ask" && this.o.ask && (await this.ask(`Is the goal done? Manina can't confirm it: ${WHY[why]}.`, false, "end the run as done"))
        if (done === "changed") return true
        if (done) {
          this.counts.done_by_person = true
          return this.end("done", "done (you said so)")
        }
      }
      return this.handBack(why, step, { code: "not_done", stage: "run.decide" })
    }
    const text = answer.stepText ?? ""
    const signal = this.o.signal
    if (d.kind === "confirm") {
      const next = await this.confirm(d, shot, step, line, text)
      if (typeof next === "boolean") return next
      d = next
    }
    // The actor's action decides: an OPEN is opened by the app its step names, and a TAP stays a TAP, whatever its
    // step's words are. The actor echoes the whole goal as the text of a tap now and then ("Open Settings, go to
    // General" on General's page), and read as an Open that went to Spotlight and ended the run (on our test iPhone
    // 8 Plus, 7 of 8 runs of such a goal).
    let app = d.kind === "open" ? appFromStep(text) : ""
    // Opened just now (at most two actions ago) and asked for again: the app is in front, on a page it was left on
    // that the actor does not take for it (on the real phone, TikTok on its photo picker: opened six times, to
    // the step limit). Once a run the planner is told so, and writes the way on from this screen.
    // The name it was opened by may be the planner's (an app Manina has no list of): the step's text names it.
    // By any name it goes by: 相册 opened and "打开 Photos" asked for is the same app.
    const reopened = Boolean(this.lastOpen) && this.acted - this.openedAt <= 2 && (app ? sameApp(this.lastOpen, app) : d.kind === "open" && (text.toLowerCase().includes(this.lastOpen.toLowerCase()) || sameApp(namedApp(text), this.lastOpen)))
    // The person's own steps are never written again, so the same app was opened again and again over the page it
    // was on (on our test 13 Pro, "Open Photos" 40 times over the photo it had opened, until the step limit). The
    // screen is checked against the goal once; asked for again after that, the run is handed back.
    if (reopened && d.kind === "open" && (!this.auto || !this.toldOpen)) {
      step.op = "CHECK"
      if (this.toldOpen) return this.handBack("reopening", step, { code: "stuck", stage: "run.decide" })
      this.toldOpen = true
      return this.checkRepeat(shot, step, "reopen", `${this.lastOpen} was opened just now and is asked for again`)
    }
    // Leaving one app for another: what the goal needs from this one is on the screen now and nowhere later. The
    // plan was written before any of it was seen (on the real phone, tomorrow's weather to be written in a note: the
    // note got the words "Tokyo weather tomorrow"). Once a run, the planner writes what is left with it.
    if (d.kind === "open" && this.auto && this.lastOpen && !reopened && this.carried < 2 && this.acted - this.openedAt > 0 && !text.toLowerCase().includes(this.lastOpen.toLowerCase())) {
      this.carried++
      this.note(`leaving ${this.lastOpen}: taking what it shows into the steps that follow`)
      const next = await this.planner(shot, { kind: "check", why: "leaving", plan: this.plan.plan, history: historyText(this.history) })
      if (next && !isDonePlan(next.plan) && next.plan !== this.plan.plan) {
        this.newPlan(next, "written again with what the app shows", true)
        // Written from the step that opens the other app on, the value is in it: this was the last look. Else the
        // plan first brings the value onto the screen, and the look is taken once more when the app is left.
        if (OPENS.test(planLines(next.plan)[0] ?? "")) this.carried = 2
        step.op = "CHECK"
        return true
      }
    }
    // Before a step the mode stops for (see asksFirst), the person is asked. With nobody to ask, the run ends with the
    // step left for them: a safety stop, said as one, with how to turn it off. A message sent since the goal is read
    // with it (a "别删" there stops a delete).
    if (this.mode !== "always" && (d.kind !== "handback" || d.reason === "unsure")) {
      const final = finalQuestion(this.goal, this.mode, line, text, tag.written, tag.risk)
      if (final) {
        const does = this.mode === "auto" ? "pays, places an order or deletes" : "publishes, sends, pays or deletes"
        const yes = this.o.ask && (await this.ask(`This step ${does}: ${final}. Do it?`, true, `${answer.op} ${text || line}`.trim()))
        if (yes === "changed") return true
        if (!yes) return this.end("needs", `safety stop: this step ${does}, so it is left for you: ${final}. ${SAFETY_OFF}`, { code: "final_step", stage: "run.decide" })
      }
    }
    // Handed back for a target not on this screen, the API says (`guard`): on the Home Screen that is the goal's app
    // not opened yet, as an unsure step there is.
    const offHome = d.kind === "handback" && d.reason === "offscreen" && answer.guard === "target_offscreen_handback"
    if ((d.kind === "handback" && d.reason === "unsure") || offHome) {
      // "打开X": open it, as the planner meant. 输入"X": type it (with no field focused it changes nothing,
      // and the next frame shows that). Not for a line of the person's own the run has not reached (ownAhead).
      // (A step naming an app is an Open already, above, unless the run opened that app before and is not on the
      // Home Screen: then the actor's own answer is taken as for any step.)
      const quoted = textFromStep(text)
      const goalApp = !app && !this.own ? goalOpens(this.o.goal) : ""
      if (!app && quoted && !this.ownAhead && !offHome) {
        this.ownTextOff = true
        if (!(await this.typeQuoted(quoted, step, signal)).failed) return true
      } else if (goalApp && (await this.device.onHomeScreen?.().catch(() => false))) {
        // Unsure on the Home Screen of a goal that names its app ("Settings > General > Keyboard"): the app is opened,
        // where the run ended unsure on its first step before (on our test phone, two unsure taps from the Home Screen).
        this.rewrote(answer.op, "OPEN", `unsure on the Home Screen; the goal names ${goalApp}`)
        app = goalApp
        d = { kind: "open" }
      }
    }
    if (d.kind === "type") {
      // A step of the person's own that is only text to type: its line's text, typed by main's quoted-text fallback's
      // own code (see typed). When the phone says it could not, the text may still be there, all or part of it: the
      // step is left to the person as main leaves a TYPE whose write failed, saying what was tried and what the
      // phone said, so that they type only what is missing and leave the rest of the field as it is. (No latch is
      // needed after it: the run either asks, which latches, or ends.)
      const own = this.typed(answer)
      if (own) {
        const paste = this.ownPastes.has(this.ownDoing)
        let typing = await this.typeQuoted(own, step, signal, paste)
        if (!typing.failed) return true
        // No field had the focus: the line before (the tap on the field) missed it. It is done once more, and the
        // text typed again (on our test iPhone, Maps: "Tap the search field" grew the sheet, and no keyboard came up).
        if (codeOf(typing.error)?.code === "no_focus" && this.ownDoing > 0 && !this.stopped && (await this.focusAgain(this.focusLine(this.ownDoing)))) {
          typing = await this.typeQuoted(own, step, signal, paste)
          if (!typing.failed) return true
        }
        step.value = own // what was tried, kept as main's TYPE path keeps it when its write fails or the run stops
        if (this.stopped) throw typing.error
        // The phone's own words: an Error's message, or a string it rejected with; nothing for false or 0.
        const said = typing.error instanceof Error ? typing.error.message : typeof typing.error === "string" ? typing.error : ""
        this.fail(step)
        this.note("the phone couldn't" + (said ? ": " + said : ""))
        const reason = `Manina tried to type "${own}" at the cursor, and the phone reported a failure${said ? ": " + said : ""}. Some or all of "${own}" may already be there: type only what is missing of it, and leave the rest of the field as it is`
        if (NO_WAY.test(said)) this.retried = true
        const more = await this.handBack(reason, step, couldNot(typing.error))
        // As main records a TYPE whose write failed and the person did: the text, as theirs.
        if (step.by === "you") this.record({ action: "type", text: own }, true)
        return more
      }
    }
    // An unsure Home is asked about as a tap is, and done by Manina when the answer is yes: left to the person, a
    // yes did nothing on the phone and the actor chose Home again (on the real phone, 21 times in one run).
    if (d.kind === "handback" && d.reason === "unsure") {
      const guess = decide(answer, 0)
      if (guess.kind === "tap" || guess.kind === "swipe" || guess.kind === "back" || (guess.kind === "handback" && guess.reason === "home") || (isV2(guess) && guess.kind !== "confirm")) {
        // A tap for a step the person wrote, with nobody to ask: the model is asked once more, to find the step's
        // target on this screen; where it finds it where the tap was going, the tap is made. (On our test phone,
        // "Tap Alarms" in Clock, already on Alarms, at 0.69: the run ended there, and the agent paged 84 alarms itself.)
        const found = this.mode === "ask" && !this.o.ask && this.own && guess.kind === "tap" && (await this.foundAt(guess, line || text, shot))
        if (this.mode === "ask" && !found) {
          // Unattended: replans once, else ends as "needs".
          if (!this.o.ask) return this.handBack("unsure", step)
          const yes = await this.ask(`Manina isn't sure: ${answer.op} ${text}. Do it?`, false, `${answer.op} ${text}`.trim())
          if (yes === "changed") return true
          if (!yes) return this.end("needs", `${WHY.unsure}: ${answer.op} ${text}`, { code: "unsure", stage: "run.decide" })
        }
        d = guess
        // The tap made from the guess says where it went, as a tap decided at once does (it had no `at`).
        const there = guess.kind === "tap" ? tapAction(guess.x, guess.y, shot.width, shot.height) : undefined
        if (there?.action === "tap") step.at = { x: there.x, y: there.y }
      }
    }
    if (d.kind === "handback" && d.reason === "wait") return this.wait()
    // Home where the goal says not to go there: not pressed; the planner writes another way from this screen.
    if (d.kind === "handback" && d.reason === "home" && homeForbidden(this.o.goal)) return this.unstick("the goal says not to go to the Home Screen", false, answer, shot, step, line)
    if (d.kind === "handback" && d.reason === "home") {
      try {
        await this.device.home(signal)
        this.record({ action: "home" })
        return true
      } catch {}
    }
    if (d.kind === "handback") return this.handBack(d.reason, step)
    if (isV2(d) && d.kind !== "confirm") return this.v2(d, answer, shot, step, line)

    // A tap on the keyboard's own search, go or return key is that key pressed, on a phone tapped with a pointer: the
    // pointer on it missed, or was not taken (on the real iPhone, the App Store's search: "tap Search on the keyboard"
    // twelve times, to the step limit). A phone tapped at the coordinates themselves taps that key where it is.
    if (d.kind === "tap" && this.device.tapConfirmed && this.device.pressKey && KEYBOARD_KEY.test(text || line)) {
      d = { kind: "key" }
      step.op = "KEY"
    }
    // Right after typing, on a phone that shows no keyboard: a tap on "go", "search" or "return" is that key (on our
    // test simulator, "Tap \"go\"" after an address was typed in Safari tapped the page under it, 40-50 steps round
    // the address bar).
    if (d.kind === "tap" && this.device.noKeyboard && this.device.pressKey && this.typedLast && (KEYBOARD_KEY.test(text || line) || FIELD_KEY.test(line))) {
      d = { kind: "key" }
      step.op = "KEY"
    }
    if (d.kind === "key") {
      // A key of the keyboard the step names: delete, or else Return (a new line; in a search or comment field, its
      // own key: search, send, go).
      const key = plainKey(answer.combo ?? "") ?? (/删除|退格|backspace|delete|⌫/i.test(`${line} ${text}`) ? "backspace" : "enter")
      if (!this.device.pressKey) return this.handBack(`press the ${key} key (${text || line})`, step)
      await this.device.pressKey(key, signal)
      this.record({ action: "key", key })
      return true
    }
    if (d.kind === "type" || d.kind === "open") {
      const kind = d.kind
      // An app Manina has no list of is opened by the name the step gives it ("Open TikTok"): asking the planner for
      // it again failed whenever the planner gave no answer (on our test iPhone, "Open TikTok" as a step of one's own,
      // 3 of 3 runs handed back).
      let value = kind === "open" ? app || namedApp(text) : ""
      // The text or the app the model gave with its TYPE or OPEN, for a step it chose itself: no planner call for it.
      if (!value && !answer.fromPlan && process.env.MANINA_ACT_PLAN !== "0") value = (kind === "type" ? answer.text : answer.app) ?? ""
      if (!value) value = await this.askPlanner(shot, { kind, plan: this.plan.plan, history: historyText(this.history), step: text })
      if (!value) return this.handBack(`${kind === "type" ? "type the text" : "open the app"} (${text})`, step)
      // The first reopen check can itself return "Open" again. Compare the resolved names here too:
      // an actor with no step text gets the name from the planner only above. No phone action has intervened.
      if (kind === "open" && this.auto && this.lastOpen && this.acted === this.openedAt && sameApp(value, this.lastOpen)) return this.checkInstead(shot, step, "reopen", `${value} is already open and the plan asks for it again`)
      step.value = value
      // An app asked for that is in front already: not opened again. Spotlight cannot be brought up from inside an app
      // at times (on our test iPhone 8 Plus, "Open Settings" as a plan's first line, on Settings' own page, ended
      // the run), and nothing is gained by it: the next step goes on from this screen. Only for Settings, read from its
      // text; when unsure, it is opened as before.
      if (kind === "open" && this.device.source === "iphone" && /^(?:settings|\u8bbe\u7f6e)$/i.test(value.trim()) && inSettings((await this.screenTokens(shot)) ?? [])) {
        this.note(`${value} is in front already: not opened again`)
        this.record({ action: "open", app: value })
        this.lastOpen = value
        this.openedAt = this.acted
        this.openedApps.add(value.toLowerCase())
        return true
      }
      // A text typed once already in this run, and the screen shows it: it is in the field, and is not typed again
      // (on our test PC, a read-back that missed 玥 said "not confirmed", and the text went in twice).
      if (kind === "type" && !this.focus && this.typedTexts.has(value) && (await this.device.shows?.(value, signal).catch(() => false))) {
        this.note(`"${value}" is on the screen already: not typed again`)
        this.record({ action: "type", text: value })
        return true
      }
      try {
        let next = this.own && !this.ownTextOff && line === this.ownSteps[0] && appFromStep(line) === value ? this.ownSteps[1] : undefined
        // The planner may put a swipe before Battery. Use the destination the person named, only on the first open.
        if (kind === "open" && !this.own && !this.lastOpen && !this.said.length && /^(settings|设置)$/i.test(value)) {
          next = /^(?:打开设置|open settings)(?:[，,]\s*|\s+(?:and|then)\s+)(.+)$/i.exec(this.o.goal.trim())?.[1]
        }
        if (this.opening && (kind !== "open" || !sameApp(this.opening.app, value))) await this.dropOpening()
        const opened = () => (kind === "type" ? this.device.type(value, signal) : this.opening ? this.openHeld(next) : this.device.open(value, signal, next))
        let said: string | void
        try {
          said = await opened()
        } catch (error) {
          // Spotlight would not come up (inside an app, on an iPhone): the Home Screen, and the open once more from
          // there, before the run is handed back. Once a run, and not for an open held for the next step.
          if (this.stopped || kind !== "open" || this.opening || this.homeRetry || codeOf(error)?.code !== "spotlight_failed") throw error
          this.homeRetry = true
          this.note(`Spotlight did not come up for ${value}: the Home Screen, and once more from there`)
          await this.device.home(signal).catch(() => {})
          await this.settle()
          said = await opened()
        }
        if (typeof said === "string") this.note(said)
        if (kind === "type" && typeof said === "string" && said) step.unconfirmed = said
      } catch (error) {
        if (this.stopped) throw error
        this.fail(step)
        this.note("the phone couldn't: " + (error as Error).message)
        // Left to the person: what the phone said of why it could not, where it said it.
        if (NO_WAY.test((error as Error).message)) this.retried = true
        const more = await this.handBack(`${kind} "${value}": ${(error as Error).message}`, step, couldNot(error))
        // Done by the person, it is as much a part of the run's history as when the phone did it, and is theirs.
        if (step.by !== "you") return more
      }
      this.record(kind === "type" ? { action: "type", text: value } : { action: "open", app: value }, step.by === "you")
      if (kind === "type") this.typedTexts.add(value)
      if (kind === "open") {
        this.lastOpen = value
        this.openedAt = this.acted
        this.openedApps.add(value.toLowerCase())
        // When the whole first plan was to open this app, ask for the rest from its screen. Asking the actor
        // about the completed line first used a whole extra turn on our test phone.
        if (this.acted === 1 && this.auto && this.brain.planner?.plansSeeing) {
          const lines = planLines(this.plan.plan)
          if (lines.length === 1 && sameApp(appFromStep(lines[0]!) || namedApp(lines[0]!), value)) this.opensFirst = value
        }
      }
      return true
    }

    try {
      if (d.kind === "tap") {
        const final = irreversibleTap(acted(text || line))
        const tapped = final && this.finals.get(final.key)
        if (final && tapped && (final.money || !screenChanged(tapped, shot))) {
          const why = final.money ? "it places an order or pays, and is tapped once a run" : "the screen has not changed since that tap"
          return this.end("needs", `"${final.key}" was tapped once already in this run, and is not tapped again: ${why}. Check on the phone whether it went through.`, { code: "final_step", stage: "run.decide" })
        }
        // A plan written again starts the count again: what its "+" opened may have been closed with nothing added.
        if (this.addsFor !== this.plan.plan) {
          this.adds.clear()
          this.addsFor = this.plan.plan
        }
        // The goal as the step's name says what the run adds, not what this tap is on: the line it is for names the
        // button ("+" for "Tap +"), and a step past the plan's lines names none. (On our test iPhone Simulator, Files'
        // More button, named "... create a folder called Receipts", was not tapped a second time to open its menu.)
        const label = acted(text).toLowerCase() === acted(this.goal).toLowerCase() ? line : text || line
        const adding = this.inOrder ? undefined : addingTap(acted(label))
        const plan = planLines(this.plan.plan).map((each) => addingTap(acted(each)))
        const named = (key?: string) => plan.filter((each) => each === key).length
        const at = { x: Math.round((d.x / shot.width) * 1000), y: Math.round((d.y / shot.height) * 1000) }
        const took = (key: string) => this.adds.get(key) ?? []
        // Tapped again, as often as the plan names it, where it took and on that page (the list it added to).
        const again = adding !== undefined && took(adding).length >= Math.max(1, named(adding)) && took(adding).some((tap) => near(tap.at, at) && screenMoved(tap.on, shot) < OTHER_PAGE)
        if (adding && again) {
          // Every adding step of the plan took: the goal may be done (on our test iPhone, the alarm saved and listed,
          // and the actor went back to "+"). The planner checks; with none that sees, the plan ending on such a step is done.
          const through = plan.every((key) => !key || took(key).length >= named(key))
          const checked = through ? await this.check(shot, "done", "everything the plan adds was added: checking the screen against the goal") : "go"
          if (checked === "done" || (checked === "off" && plan.at(-1))) return this.done(step)
          return this.end("needs", `"${adding}" was tapped already in this run and the screen changed after it: it is not tapped again, so nothing is added twice. Check on the phone what was added.`, { code: "final_step", stage: "run.decide" })
        }
        // Added to the cart already on this page (cartAdded): not added again. Another item's page is another page.
        if (this.cartAdded && CART_ADD.test(acted(`${text} ${line}`)) && screenMoved(this.cartAdded, shot) < OTHER_PAGE) {
          const why = "the phone said the item went into the cart on this page, and adding it again would add it twice"
          if (this.cartChecked) return this.end("needs", `${why}: not tapped again. Change the quantity in the cart if more are wanted.`, { code: "final_step", stage: "run.decide" })
          this.cartChecked = true
          step.op = "CHECK"
          const checked = await this.check(shot, "done", `${why}: checking the screen against the goal`)
          if (checked === "done" || checked === "off") return this.done(step)
          if (checked === "go") return true
          return this.end("needs", `${why}: not tapped again. Check the cart on the phone.`, { code: "final_step", stage: "run.decide" })
        }
        if (await this.keyedOnKeyboard(shot, line, signal)) {
          step.keyed = this.keyedLines
          return true
        }
        if (this.keysRefused && this.keypadPlan && /^[+*/=-]$/.test(keyboardKey(line) ?? "")) {
          d = { ...d, x: operatorX(shot, d.x, d.y) }
          step.at = pointOf(d, shot)
        }
        const before = this.device.aim?.corrections ?? 0
        if (!this.nextPrediction && !answer.fromPrediction) this.lookAhead(shot)
        const allowRetry = !final && !adding && !isFinalStep(text) && !isFinalStep(line)
        const point = toDevice(shot, d.x, d.y)
        const target = answer.target || (line || text).replace(/^(?:tap|click|press|\u70b9\u51fb?)\s*(?:the )?/i, "")
        // A named child may be below a chart that loads after the parent opens, even on an ordinary action.
        const child = this.acted > 0 && /\bthen\b|>|\u7136\u540e/i.test(this.goal) ? destination(this.goal) : undefined
        const words = child || answer.fromPrediction ? await this.screenTokens(shot) ?? [] : []
        const y = d.y / shot.height
        const row = (child && rowAt(words, child, y)) || (answer.fromPrediction && target.length > 1 && rowAt(words, target, y))
        if (!row) {
          try {
            await this.device.tap(...point, signal, allowRetry)
          } catch (error) {
            // The pointer was not seen, so no click was sent. A page that arrived while aiming must stay open.
            const failure = codeOf(error)
            if (!allowRetry || this.device.source !== "iphone" || failure?.code !== "pointer_unseen" || failure.stage !== "iphone.input" ||
                at.x > BACK_SPOT.x || at.y > BACK_SPOT.y || !BACK_BUTTON.test((line || text).trim())) throw error
            signal?.throwIfAborted()
            const now = await makeShot(await this.device.frame(signal))
            if (now.width !== shot.width || now.height !== shot.height || screenMoved(shot, now) > SAME_PAGE) throw error
            this.nextPrediction = this.queue = undefined
            step.op = "BACK"
            delete step.at
            await this.device.back(signal)
            this.record({ action: "back" })
            return true
          }
        } else {
          const shifted = new Error("The target row moved while aiming")
          const verify = async (frame: Uint8Array) => {
            const read = this.device.texts && (process.env.NODE_ENV === "test" || !textReader())
              ? () => this.device.texts!(signal) : undefined
            const same = await rowUnchanged(frame, row, signal, read).catch(() => false)
            signal?.throwIfAborted()
            if (!same) throw shifted
          }
          try {
            if (this.device.tapConfirmed && !this.device.touching) await this.device.tapConfirmed(...point, [shot.frameWidth, shot.frameHeight], signal, verify)
            else {
              await verify(await this.device.frame(signal))
              await this.device.tap(...point, signal, allowRetry)
            }
          } catch (error) {
            if (error !== shifted) throw error
            this.note("The target row could not be confirmed before the tap. Reading the screen again.")
            this.nextPrediction = this.queue = undefined
            step.op = "CHECK"
            this.stirred = true
            return true
          }
        }
        const moved = (this.device.aim?.corrections ?? 0) - before
        if (moved > 0) {
          this.counts.taps_corrected++
          this.counts.pointer_corrections += moved
        }
        if (final) this.finals.set(final.key, shot)
        this.adding = adding ? { key: adding, at, on: shot } : undefined
        this.record(tapAction(d.x, d.y, shot.width, shot.height))
        // A focus prediction can fall back to a fresh actor request. Keep the tapped search row
        // for that TYPE too, even if the actor returned only the tap and no prediction.
        if (/\bsearch for\b/i.test(this.goal) && /\bsearch\b/i.test(line || text)) {
          this.focus = { left: 0, top: y - 0.022, right: 1, bottom: y + 0.022 }
        }
      } else if (d.kind === "swipe") {
        const nudge = this.nudging && d.direction === "up" && this.device.stroke
        this.nudging = false
        if (nudge) {
          const [x, from, to] = [Math.round(shot.frameWidth / 2), ...COVERED_SCROLL.map((f) => Math.round(f * shot.frameHeight))]
          await this.device.stroke!([[x, from!], [x, to!]], SCROLL_HOLD_MS, scrollMs(6), signal, false, true)
        } else await this.device.swipe(d.direction, shot.frameWidth, shot.frameHeight, signal)
        this.record({ action: "swipe", direction: d.direction })
      } else {
        await this.device.back(signal)
        this.record({ action: "back" })
      }
    } catch (error) {
      if (error instanceof UnsupportedError) return this.handBack(`${answer.op} ${text}`, step, couldNot(error))
      throw error
    }
    return true
  }

  /**
   * Main's quoted-text fallback: type the text where the focus is, with the signal the step took when it began.
   * Failed on any rejection, whatever it rejects with (`false` and `""` too), as main's `catch {}` took it.
   */
  private async typeQuoted(text: string, step: Step, signal: AbortSignal | undefined, paste = false): Promise<{ failed: false } | { failed: true; error: unknown }> {
    this.stirred = true
    try {
      const said = await (paste && this.device.paste ? this.device.paste(text, signal) : this.device.type(text, signal))
      if (said) this.note(said)
      if (said) step.unconfirmed = said
      step.value = text
      this.record({ action: "type", text })
      return { failed: false }
    } catch (error) {
      return { failed: true, error }
    }
  }

  /**
   * On a TYPE, the text the person's own step types, only for the line this step does (`ownDoing`, see ownLine: a
   * line that is only text to type, which the run is at), however unsure the actor is of the TYPE, and only when:
   * - the TYPE and the step are the actor's own, not its adapter's (ActResult.fromPlan, stepFromPlan);
   * - nothing in this run could have put that text on the phone yet: main's quoted-text fallback never tried to
   *   type, the person was never asked anything (ownTextOff; after a write of its own failed, the run asks or ends),
   *   and no line with that text was given before (ownTyped).
   * Else "", and the TYPE goes as on main: with their steps, no text, so it is handed back. The text is from their
   * file's line, never from the plan (a file with no line of its own has the goal for its plan).
   * The text given counts as tried, whether the phone then types it or fails: a failed write may still have landed.
   * Lines count as having the same text only when their texts are equal, case and all: "Tea" is not "tea".
   */
  private typed(answer: ActResult): string {
    if (this.ownTextOff || answer.fromPlan || answer.stepFromPlan || this.ownDoing < 0) return ""
    const lines = this.ownSteps
    const text = this.ownTyped.has(this.ownDoing) ? "" : typedText(lines[this.ownDoing] ?? "")
    if (text) lines.forEach((line, i) => typedText(line) === text && this.ownTyped.add(i))
    return text
  }

  private async wait(): Promise<boolean> {
    await Bun.sleep(this.o.pauses?.wait ?? WAIT_MS)
    this.record({ action: "wait" })
    return true
  }
}

/** Two taps at about the same place, in thousandths of the screen. */
function near(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  return Math.abs(a.x - b.x) <= SAME_PLACE && Math.abs(a.y - b.y) <= SAME_PLACE
}
