// Reads one Manina /act or /act-predict answer and decides what to do with it. The web Playground has the same logic in
// site/src/lib/locate/act.ts; keep the two in step.

import { appFromGoal } from "./apps.ts"
import { readPrediction, type PredictionEnvelope, type PredictType } from "./predict.ts"

/**
 * Ops of Action Space V2 that the model gives only to a client that says "act-v2" (CAPABILITIES), each with its own
 * fields. LONG_PRESS and HOLD_DRAG are read as gestures (GESTURE_OPS); these keep their own name.
 */
const V2_OPS = ["SCROLL", "DOUBLE_TAP", "HOTKEY", "ASK_CONFIRM", "PINCH_IN", "PINCH_OUT", "RIGHT_CLICK", "HOVER"]
const OPS = new Set(["TAP", "TYPE", "KEY", "SWIPE_UP", "SWIPE_DOWN", "SWIPE_LEFT", "SWIPE_RIGHT", "HOME", "BACK", "WAIT", "DONE", "OPEN", ...V2_OPS])
/**
 * Ops a model may give for a plan step that long presses or drags (on our test 13 Pro, "DRAG" for 'Drag "Discord"
 * onto "Messages"'): read as a tap at its point, marked `gesture`, and the run makes the gesture itself.
 */
const GESTURE_OPS: Record<string, "press" | "drag"> = { DRAG: "drag", HOLD_DRAG: "drag", DRAG_AND_DROP: "drag", LONG_PRESS: "press", LONGPRESS: "press", PRESS: "press", PRESS_AND_HOLD: "press", HOLD: "press" }

export interface Point {
  x: number
  y: number
}

/** One /act answer. Pixels are those of the image that was sent. */
export interface ActResult {
  op: string
  opProb: number
  step: string
  stepProb: number | null
  stepText: string | null
  box: number[] | null
  point: Point | null
  presentProb: number | null
  confidence: number | null
  latencyMs: number
  plan: string | null
  balanceMicroUsd: number | null
  freeCreditMicroUsd: number | null
  /** With a DONE: how sure the model is that the screen shows the goal reached (0-1), when it says. */
  doneVerifiedProb?: number
  /**
   * The op is the plan step's own verb, put in by the actor's adapter because the model was unsure of its own:
   * not the model's choice (see typesafeActor).
   */
  fromPlan?: boolean
  /** The step is the one the adapter took to be due, not one the model named itself (see typesafeActor). */
  stepFromPlan?: boolean
  /** The model's op was a long press or a drag (GESTURE_OPS): `op` is TAP, and a plain tap must not be made for it. */
  gesture?: "press" | "drag"
  /** The model's drag was a HOLD_DRAG: what is under the finger is picked up by a long press before it moves. */
  held?: true
  /**
   * The op is one of Action Space V2 (V2_OPS, HOLD_DRAG, DRAG), given only to a client that says "act-v2": what is new is
   * done only for these, and an answer of the ops before them goes exactly as it went.
   */
  v2?: true
  /** A drag's end (to_point) and how sure the model is it is on the screen (to_present_prob), when it gives one. */
  to?: Point
  toPresentProb?: number
  /** How long a long press or a drag holds, in ms, when the model says. */
  durationMs?: number
  /** SCROLL: which way the content scrolls ("down" brings what is below into view) and by how many notches (1-20). */
  direction?: Direction
  amount?: number
  /** PINCH_IN / PINCH_OUT: how much bigger (above 1) or smaller the content is to be. */
  scale?: number
  /** HOTKEY, or a KEY that names one: the keys pressed together, as "cmd+space" or "enter". */
  combo?: string
  /**
   * The plan the model wrote itself, asked for with want_plan (its `planned`): absent when it took the goal for too
   * hard to plan, and then its `plan` is only the goal as one line, which is no plan.
   */
  planned?: string
  /** TYPE: the text to type; OPEN: the app to open, when the model gives them (else the planner is asked). */
  text?: string
  app?: string
  /** ASK_CONFIRM: what the step would confirm, and the model's words for it. */
  confirmKind?: ConfirmKind
  confirmReason?: string
  /** The beta model's one line of thinking before this answer, on the steps it thinks on (MANINA_ACT_MODEL=beta). */
  think?: string
  /**
   * Why the API changed or capped the model's answer, when it says (a word such as "target_offscreen_handback"), and
   * whether the answer is another model's in place of it (`replaced`). Read to act on, never to go round the model.
   */
  guard?: string
  replaced?: true
  /** Where the next tap is likely, to move the pointer to while the screen settles (capability "preaim"). */
  preaim?: Point
  /** Up to two actions after this one on the same screen, each made only while its guard holds ("action-chunk-v1"). */
  queued?: Queued[]
  /** Optional target / destination labels named by /act-predict. */
  target?: string
  toTarget?: string
  /** Trajectory prediction & single-finger chunk envelope from /api/playground/act-predict, when present. */
  prediction?: PredictionEnvelope
  /** Set when this ActResult was resolved locally from a verified prediction without another model call. */
  fromPrediction?: PredictType
}

/** One action queued after an answer's own: made only while a new picture's `roi` is within `max` bits of the one sent. */
export interface Queued {
  op: "TAP" | "TYPE" | "KEY"
  point?: Point
  text?: string
  key?: string
  guard: { roi: "full" | "top45"; max: number }
}

/** The queued actions of an answer that are well formed, at most two; a malformed one ends them. */
function queuedOf(list: unknown): Queued[] {
  const out: Queued[] = []
  for (const q of Array.isArray(list) ? list.slice(0, 2) : []) {
    const point = q?.point && Number.isFinite(q.point.x) && Number.isFinite(q.point.y) ? { x: q.point.x, y: q.point.y } : undefined
    const roi = q?.guard?.roi === "top45" ? "top45" : q?.guard?.roi === "full" ? "full" : undefined
    const max = q?.guard?.max_dhash_hamming
    if (!roi || !(Number.isInteger(max) && max >= 0 && max <= 64)) break
    if (q.op === "TAP" && point) out.push({ op: "TAP", point, guard: { roi, max } })
    else if (q.op === "TYPE" && typeof q.text === "string" && q.text) out.push({ op: "TYPE", text: q.text, guard: { roi, max } })
    else if (q.op === "KEY" && typeof q.key === "string" && q.key) out.push({ op: "KEY", key: q.key, guard: { roi, max } })
    else break
  }
  return out
}

export type ConfirmKind = "payment" | "send" | "delete" | "auth"
const CONFIRM_KINDS = new Set<string>(["payment", "send", "delete", "auth"])
const DIRECTIONS = new Set<string>(["up", "down", "left", "right"])
const isPoint = (p: any): p is Point => p != null && typeof p.x === "number" && typeof p.y === "number"

export class InvalidAnswerError extends Error {
  /** `why`: what was wrong with it, in a few words (no part of the screen or the task). */
  constructor(readonly why = "") {
    super("invalid_answer")
  }
}

const prob = (p: unknown): p is number | null | undefined =>
  p == null || (typeof p === "number" && p >= 0 && p <= 1)

/** Parse and check one answer; anything malformed is an InvalidAnswerError. */
export function readAct(body: string | object): ActResult {
  let raw: any
  try {
    raw = typeof body === "string" ? JSON.parse(body) : body
  } catch {
    throw new InvalidAnswerError("not JSON")
  }
  const prediction = readPrediction(raw)
  let r: any =
    raw && typeof raw === "object" && raw.now && typeof raw.now === "object" && !Array.isArray(raw.now)
      ? {
          ...raw,
          ...raw.now,
          plan: raw.plan ?? raw.now.plan,
          latency_ms: raw.latency_ms ?? raw.now.latency_ms,
          balanceMicroUsd: raw.balanceMicroUsd ?? raw.now.balanceMicroUsd,
          freeCreditMicroUsd: raw.freeCreditMicroUsd ?? raw.now.freeCreditMicroUsd,
        }
      : raw
  if (typeof r?.op === "string") {
    const upper = r.op.trim().toUpperCase()
    const flick = /^FLICK(?:_(UP|DOWN|LEFT|RIGHT))?$/.exec(upper)
    if (flick?.[1]) r = { ...r, op: "SWIPE_" + flick[1] }
    else if (upper !== r.op && (OPS.has(upper) || GESTURE_OPS[upper])) r = { ...r, op: upper }
  }
  const step = typeof r?.step === "string" ? r.step : ""
  const gesture = typeof r?.op === "string" ? GESTURE_OPS[r.op.toUpperCase()] : undefined
  // A DRAG is read with its V2 fields too: its to_point is the model's own end of it, as a HOLD_DRAG's is.
  const v2 = typeof r?.op === "string" && (V2_OPS.includes(r.op) || r.op === "HOLD_DRAG" || r.op === "DRAG")
  const held = typeof r?.op === "string" && r.op.toUpperCase() === "HOLD_DRAG"
  if (gesture) r = { ...r, op: "TAP" }
  if (!r || !OPS.has(r.op)) throw new InvalidAnswerError(`op ${JSON.stringify(r?.op ?? null).slice(0, 40)}`)
  if (typeof r.op_prob !== "number" || !(r.op_prob >= 0 && r.op_prob <= 1)) throw new InvalidAnswerError("op_prob")
  if (!step && r.op !== "DONE" && r.op !== "ASK_CONFIRM") throw new InvalidAnswerError(`no step for ${r.op}`)
  if (r.box != null && !(Array.isArray(r.box) && r.box.length === 4)) throw new InvalidAnswerError()
  if (!prob(r.present_prob) || !prob(r.confidence) || !prob(r.step_prob)) throw new InvalidAnswerError()
  return {
    op: r.op,
    opProb: r.op_prob,
    step,
    stepProb: r.step_prob ?? null,
    stepText: r.step_text ?? null,
    box: r.box ?? null,
    point: r.point ?? null,
    presentProb: r.present_prob ?? null,
    confidence: r.confidence ?? null,
    latencyMs: r.latency_ms ?? 0,
    plan: r.plan ?? null,
    balanceMicroUsd: r.balanceMicroUsd ?? null,
    freeCreditMicroUsd: r.freeCreditMicroUsd ?? null,
    ...(typeof r.done_verified_prob === "number" && r.done_verified_prob >= 0 && r.done_verified_prob <= 1 ? { doneVerifiedProb: r.done_verified_prob } : {}),
    ...(gesture ? { gesture } : {}),
    ...(held ? { held } : {}),
    ...(v2 ? { v2 } : {}),
    ...(typeof r.think === "string" && r.think.trim() ? { think: r.think.trim() } : {}),
    ...(typeof r.guard === "string" && r.guard ? { guard: r.guard } : {}),
    ...(r.replaced === true ? { replaced: true as const } : {}),
    ...(typeof r.target === "string" && r.target.trim() ? { target: r.target.trim() } : {}),
    ...(typeof r.to_target === "string" && r.to_target.trim() ? { toTarget: r.to_target.trim() } : {}),
    ...(prediction ? { prediction } : {}),
    ...(r.preaim_point && Number.isFinite(r.preaim_point.x) && Number.isFinite(r.preaim_point.y) ? { preaim: { x: r.preaim_point.x, y: r.preaim_point.y } } : {}),
    ...(queuedOf(r.queued_actions).length ? { queued: queuedOf(r.queued_actions) } : {}),
    ...v2Fields(r),
  }
}

/** The fields of a V2 answer that are there and well formed; others are left out, and the op does without them. */
function v2Fields(r: any): Partial<ActResult> {
  const out: Partial<ActResult> = {}
  if (isPoint(r.to_point)) out.to = { x: r.to_point.x, y: r.to_point.y }
  if (typeof r.to_present_prob === "number" && prob(r.to_present_prob)) out.toPresentProb = r.to_present_prob
  if (typeof r.duration_ms === "number" && r.duration_ms > 0) out.durationMs = r.duration_ms
  const direction = typeof r.direction === "string" ? r.direction.toLowerCase() : ""
  if (DIRECTIONS.has(direction)) out.direction = direction as Direction
  if (typeof r.amount === "number" && r.amount > 0) out.amount = Math.min(20, Math.max(1, Math.round(r.amount)))
  if (typeof r.scale === "number" && r.scale > 0) out.scale = r.scale
  // Only a HOTKEY's keys are read: a KEY goes as it always went, by the step's words.
  const combo = r.op === "HOTKEY" ? keyCombo(typeof r.combo === "string" && r.combo.trim() ? r.combo : typeof r.key === "string" ? r.key : "") : ""
  if (combo) out.combo = combo
  if (typeof r.planned === "string" && r.planned.trim()) out.planned = r.planned
  if (r.op === "TYPE" && typeof r.text === "string" && r.text) out.text = r.text
  if (r.op === "OPEN" && typeof r.app === "string" && r.app.trim()) out.app = r.app.trim()
  if (typeof r.confirm_kind === "string" && CONFIRM_KINDS.has(r.confirm_kind.toLowerCase())) out.confirmKind = r.confirm_kind.toLowerCase() as ConfirmKind
  if (typeof r.confirm_reason === "string" && r.confirm_reason.trim()) out.confirmReason = r.confirm_reason.trim()
  return out
}

/**
 * A test switch for Manina's beta model, which answers on routes of its own: MANINA_ACT_MODEL=beta asks it with the
 * plan as before, MANINA_ACT_MODEL=beta-goal with no plan at all (the model plans for itself, no first plan is
 * written). Unset, every call goes exactly as it went.
 */
export function actModel(): "beta" | "beta-goal" | undefined {
  const model = process.env.MANINA_ACT_MODEL
  return model === "beta" || model === "beta-goal" ? model : undefined
}

/**
 * The beta's answer made one this client reads: an op it has no way to make (NOTE, or one it does not know) is a
 * WAIT, which hands back as the model being unsure, instead of an answer that cannot be read; a FLICK is a swipe.
 */
export function fromBeta(r: any): any {
  if (!r || typeof r.op !== "string") return r
  const op = r.op.toUpperCase()
  const flick = /^FLICK(?:_(UP|DOWN|LEFT|RIGHT))?$/.exec(op)
  if (flick?.[1]) return { ...r, op: "SWIPE_" + flick[1] }
  if (OPS.has(op) || GESTURE_OPS[op]) return op === r.op ? r : { ...r, op }
  return { ...r, op: "WAIT", op_prob: 0, step: r.step || "step 1" }
}

/**
 * A goal Manina's own model writes the plan for, with its first action (act with want_plan), before any planner is
 * asked: one line of 100 characters at most. Only with MANINA_ACT_PLAN=1: on our test iPhone, the live model's plans took
 * longer and finished fewer goals than the planner's (0.2.22's check), so the planner writes every plan by default.
 */
export function simpleGoal(goal: string): boolean {
  const g = goal.trim()
  return process.env.MANINA_ACT_PLAN === "1" && g.length > 0 && g.length <= 100 && !g.includes("\n") && !onlyOpens(g)
}
/** A goal that only opens an app ("Open Clock"): one step, which the model does not plan (it plans 2-6 steps). */
function onlyOpens(goal: string): boolean {
  // The old flow's note must repeat the same app. Other parentheses can contain another action.
  const match = /^(?:(?:open|launch|start)\s+|(?:打开|启动)\s*)(the\s+)?([\p{L}\p{N}_-]+\+?)(?:\s+app)?(\s*\(any page of \2 counts\)|\s*（任意页面均可）)?[.。!！]?$/iu.exec(goal)
  if (!match) return false
  const [, article, app, note] = match
  // Require a known name for the longer forms and for Chinese, where actions can follow without a space.
  return (!article && !note && !/\p{Script=Han}/u.test(app!)) || appFromGoal(`Open ${app}`) === app
}

/** The bars a DONE must clear to end a run without the planner's check: how sure the model is of the step and that the screen shows the goal. */
export const TRUSTED_DONE = { opProb: 0.88, verified: 0.94 }

/**
 * A goal that changes something on the phone (makes, writes, sends, sets, deletes, buys, calculates...): its DONE is
 * always checked by the planner, who sees whether this run made it.
 */
const CHANGES = /\b(?:add|create|make|new|write|type|enter|edit|rename|send|post|reply|comment|delete|remove|clear|turn|switch|enable|disable|set|change|toggle|calculate|compute|buy|order|pay|book|reserve|save|share|call|install|uninstall|upload|download|record|start|stop|play|pause|like|follow|subscribe|invite|join|accept|decline|submit|sign|log|move|copy|paste|archive|mark|pin|mute|block|update|reset|schedule|remind)\b|新建|新增|添加|创建|写|输入|编辑|改|发送|发布|回复|评论|删除|清空|清除|打开.{0,6}开关|开启|关闭|设置为|设为|切换|计算|算一下|购买|下单|支付|付款|预订|预约|保存|分享|拨打|打电话|安装|卸载|上传|下载|录|开始|停止|播放|暂停|点赞|关注|订阅|邀请|加入|接受|拒绝|提交|登录|退出|移动|复制|粘贴|归档|标记|置顶|静音|屏蔽|更新|重置|提醒/i
/** A goal that asks to find something out: the planner reads what was found off the screen. */
export const ASKS_SOMETHING = /\?|？|\b(?:what|which|who|how (?:many|much)|when|where|tell me|find out|read|check)\b|多少|什么|哪|几|告诉|看看|查一下|是否/i

/**
 * A DONE the model is sure of, for a goal that only goes somewhere: "done", the run's text when it ends on it with no
 * planner check. A goal that asks something is always checked, the planner reading the answer off the screen: the
 * model's own words for it named the day asked about and not what was on it (on our test phone, "Thursday, January 21,
 * 2027" for what was scheduled that day). Anything else (undefined) goes to the check as before.
 */
export function trustedDone(r: ActResult, goal: string): string | undefined {
  if (r.op !== "DONE" || r.step !== "done" || r.opProb < TRUSTED_DONE.opProb || (r.doneVerifiedProb ?? 0) < TRUSTED_DONE.verified) return undefined
  if (CHANGES.test(goal) || ASKS_SOMETHING.test(goal)) return undefined
  return "done"
}

export type Direction = "up" | "down" | "left" | "right"

/** What the loop does with one answer. */
export type Decision =
  | { kind: "tap"; x: number; y: number }
  | { kind: "swipe"; direction: Direction }
  | { kind: "back" | "type" | "key" | "open" | "done" }
  | { kind: "handback"; reason: "home" | "wait" | "unsure" | "offscreen" | "lost" }
  | V2Decision

/**
 * What an Action Space V2 op makes. scroll: the content at (x, y) scrolled `direction` by `amount` notches (a wheel
 * column, a half sheet), not the whole screen swiped. hotkey: keys pressed together. confirm: the model stops before
 * a step that pays, sends, deletes or signs in. pinch, secondary (a right click) and hover: where the phone has them.
 */
export type V2Decision =
  | { kind: "scroll"; x: number; y: number; direction: Direction; amount: number }
  | { kind: "double" | "secondary" | "hover"; x: number; y: number }
  | { kind: "pinch"; x: number; y: number; scale: number }
  | { kind: "hotkey"; combo: string }
  | { kind: "confirm"; confirmKind?: ConfirmKind; reason: string }

/** The kinds of V2Decision. */
export const V2_KINDS = new Set<string>(["scroll", "double", "secondary", "hover", "pinch", "hotkey", "confirm"])
export const isV2 = (d: Decision): d is V2Decision => V2_KINDS.has(d.kind)

/** Keys the phone's own pressKey makes, as a combo names them. */
export const plainKey = (combo: string): "enter" | "backspace" | undefined => (combo === "enter" || combo === "backspace" ? combo : undefined)

/** The names a model may give keys, as a keyboard's chord takes them. */
const KEY_NAMES: Record<string, string> = { command: "cmd", "⌘": "cmd", control: "ctrl", option: "alt", opt: "alt", escape: "esc", return: "enter", delete: "backspace", arrowup: "up", arrowdown: "down", arrowleft: "left", arrowright: "right" }
const KEYS = /^(?:cmd|ctrl|shift|alt|enter|esc|backspace|tab|space|up|down|left|right|[a-z0-9]|[-=[\];',./`])$/

/**
 * Keys pressed together, as "cmd+space": each named the keyboard's way (Command is cmd, Return is enter). "" when a
 * part is no key a keyboard has: such a KEY goes the old way, by the step's words.
 */
export function keyCombo(said: string): string {
  const parts = said.trim().toLowerCase().split(/\s*\+\s*/).map((part) => KEY_NAMES[part] ?? part)
  return parts.length > 0 && parts.every((part) => KEYS.test(part)) ? parts.join("+") : ""
}

/** The op_prob a tap, swipe or Back needs to run without handing back (set with the model). */
export const AUTO_MIN_OP_PROB = 0.7
const PRESENT_THRESHOLD = 0.5

export function decide(r: ActResult, threshold = AUTO_MIN_OP_PROB): Decision {
  // A stop before paying, sending, deleting or signing in: never taken for an unsure step that is guessed again.
  if (r.op === "ASK_CONFIRM") return { kind: "confirm", ...(r.confirmKind ? { confirmKind: r.confirmKind } : {}), reason: r.confirmReason ?? r.stepText ?? "" }
  if (r.op === "DONE" || r.step === "done") return { kind: "done" }
  if (r.step === "other") return { kind: "handback", reason: "lost" }
  if (r.op === "TYPE") return { kind: "type" }
  if (r.op === "OPEN") return { kind: "open" }
  // A HOTKEY's keys pressed together (Cmd+Space for Spotlight); one that is a plain Return or delete is a key, pressed
  // the way the phone presses it.
  if (r.op === "HOTKEY" && r.combo && !plainKey(r.combo)) return { kind: "hotkey", combo: r.combo }
  if (r.op === "KEY" || r.op === "HOTKEY") return { kind: "key" }
  if (r.opProb < threshold) return { kind: "handback", reason: "unsure" }
  if (r.op === "HOME") return { kind: "handback", reason: "home" }
  if (r.op === "WAIT") return { kind: "handback", reason: "wait" }
  if (r.op === "BACK") return { kind: "back" }
  if (r.op.startsWith("SWIPE_")) return { kind: "swipe", direction: r.op.slice(6).toLowerCase() as Direction }
  // A scroll with no place on the screen is the whole screen swiped: "down" brings what is below, as SWIPE_UP does.
  if (r.op === "SCROLL" && (!r.point || (r.presentProb ?? 0) < PRESENT_THRESHOLD)) return r.direction ? { kind: "swipe", direction: FINGER[r.direction] } : { kind: "handback", reason: "offscreen" }
  if (!r.point || r.presentProb == null || r.presentProb < PRESENT_THRESHOLD) return { kind: "handback", reason: "offscreen" }
  const { x, y } = r.point
  if (r.op === "SCROLL") return r.direction ? { kind: "scroll", x, y, direction: r.direction, amount: r.amount ?? 3 } : { kind: "handback", reason: "unsure" }
  if (r.op === "DOUBLE_TAP") return { kind: "double", x, y }
  if (r.op === "RIGHT_CLICK") return { kind: "secondary", x, y }
  if (r.op === "HOVER") return { kind: "hover", x, y }
  if (r.op === "PINCH_IN" || r.op === "PINCH_OUT") return { kind: "pinch", x, y, scale: r.scale ?? (r.op === "PINCH_IN" ? 0.5 : 2) }
  return { kind: "tap", x, y }
}

/** The way a finger moves for content to scroll `direction` ("down": what is below comes up, the finger goes up). */
export const FINGER: Record<Direction, Direction> = { down: "up", up: "down", left: "right", right: "left" }

/** An action as the model reads it in its history: taps in 0-1000 of the image. */
export type Action =
  | { action: "pinch"; x: number; y: number; scale: number }
  | { action: "tap"; x: number; y: number }
  | { action: "press"; x: number; y: number }
  | { action: "drag"; x: number; y: number; toX: number; toY: number }
  | { action: "swipe"; direction: Direction }
  | { action: "back" | "home" | "wait" }
  | { action: "type"; text: string }
  | { action: "key"; key: string }
  | { action: "open"; app: string }

export function tapAction(x: number, y: number, width: number, height: number): Action {
  const n = (v: number, size: number) => Math.min(1000, Math.max(0, Math.round((v / size) * 1000)))
  return { action: "tap", x: n(x, width), y: n(y, height) }
}

/** One line of the model's history: the JSON action and what happened to the screen. */
export function historyLine(a: Action, changed?: boolean): string {
  const parts = [`"action": ${JSON.stringify(a.action)}`]
  if (a.action === "pinch") parts.push(`"x": ${a.x}`, `"y": ${a.y}`, `"scale": ${a.scale}`)
  if (a.action === "tap" || a.action === "press" || a.action === "drag") parts.push(`"x": ${a.x}`, `"y": ${a.y}`)
  if (a.action === "drag") parts.push(`"to_x": ${a.toX}`, `"to_y": ${a.toY}`)
  if (a.action === "swipe") parts.push(`"direction": ${JSON.stringify(a.direction)}`)
  if (a.action === "type") parts.push(`"text": ${JSON.stringify(a.text)}`)
  if (a.action === "key") parts.push(`"key": ${JSON.stringify(a.key)}`)
  if (a.action === "open") parts.push(`"app": ${JSON.stringify(a.app)}`)
  const outcome = changed === undefined ? "unknown" : changed ? "screen changed" : "screen did NOT change"
  return `{${parts.join(", ")}} -> ${outcome}`
}

/** The last five actions since `from`, oldest first. */
export function historyText(lines: string[], from = 0): string {
  return lines.slice(Math.max(from, lines.length - 5)).join("\n")
}

/** Split a plan into one action per line, without numbers. */
export function planLines(plan: string): string[] {
  return plan
    .split("\n")
    .map((line) => line.trim().replace(/^\d+[.)、]\s*/, "").trim())
    .filter(Boolean)
}

/** Number the lines the way the model was trained on them. */
export function formatPlan(lines: string[]): string {
  return lines.map((line, i) => `${i + 1}. ${line}`).join("\n")
}

/** The model is lost, or the screen did not change twice in a row. */
export function shouldReplan(d: Decision, unchangedInARow: number): boolean {
  return (d.kind === "handback" && d.reason === "lost") || unchangedInARow >= 2
}

const DONE_LINE = /^["“「]?(?:done|完成|已完成|已经完成|(?:目标|任务)已(?:经)?完成)(?:["”」]?[.。!！]?|\s*[:：]\s*(.*?)["”」]?)$/i

/** A planner's answer to a check that says the goal is done: the one line DONE (or 完成), with what the goal asked to find out after a colon, if anything. */
export function isDonePlan(plan: string): boolean {
  const lines = planLines(plan)
  return lines.length === 1 && DONE_LINE.test(lines[0]!)
}

/** What the planner found out for the goal, said with its DONE ("DONE: 4.0, 975 ratings"). */
export function doneAnswer(plan: string): string | undefined {
  return (isDonePlan(plan) && DONE_LINE.exec(planLines(plan)[0]!)?.[1]?.trim()) || undefined
}

const NEEDS_LINE = /^["“「]?NEEDS\s*[:：]\s*(\S.*?)["”」]?$/i

/**
 * A planner's answer that the run cannot go on from this screen, the one line `NEEDS: <why>` (an error page that a
 * reload did not clear): why, or undefined for any other plan.
 */
export function needsReason(plan: string): string | undefined {
  const lines = planLines(plan)
  return (lines.length === 1 && NEEDS_LINE.exec(lines[0]!)?.[1]?.trim()) || undefined
}
