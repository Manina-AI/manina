// Reads one Manina /act answer and decides what to do with it. The web Playground has the same logic in
// site/src/lib/locate/act.ts; keep the two in step.

const OPS = new Set(["TAP", "TYPE", "KEY", "SWIPE_UP", "SWIPE_DOWN", "SWIPE_LEFT", "SWIPE_RIGHT", "HOME", "BACK", "WAIT", "DONE", "OPEN"])
/**
 * Ops a model may give for a plan step that long presses or drags (on our test 13 Pro, "DRAG" for 'Drag "Discord"
 * onto "Messages"'): read as a tap at its point, marked `gesture`, and the run makes the gesture itself.
 */
const GESTURE_OPS: Record<string, "press" | "drag"> = { DRAG: "drag", DRAG_AND_DROP: "drag", LONG_PRESS: "press", LONGPRESS: "press", PRESS: "press", PRESS_AND_HOLD: "press", HOLD: "press" }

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
}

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
  let r: any
  try {
    r = typeof body === "string" ? JSON.parse(body) : body
  } catch {
    throw new InvalidAnswerError("not JSON")
  }
  const step = typeof r?.step === "string" ? r.step : ""
  const gesture = typeof r?.op === "string" ? GESTURE_OPS[r.op.toUpperCase()] : undefined
  if (gesture) r = { ...r, op: "TAP" }
  if (!r || !OPS.has(r.op)) throw new InvalidAnswerError(`op ${JSON.stringify(r?.op ?? null).slice(0, 40)}`)
  if (typeof r.op_prob !== "number" || !(r.op_prob >= 0 && r.op_prob <= 1)) throw new InvalidAnswerError("op_prob")
  if (!step && r.op !== "DONE") throw new InvalidAnswerError(`no step for ${r.op}`)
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
  }
}

/** The bars a DONE must clear to end a run without the planner's check: how sure the model is of the step and that the screen shows the goal. */
export const TRUSTED_DONE = { opProb: 0.88, verified: 0.94 }

/**
 * A goal that changes something on the phone (makes, writes, sends, sets, deletes, buys, calculates...): its DONE is
 * always checked by the planner, who sees whether this run made it.
 */
const CHANGES = /\b(?:add|create|make|new|write|type|enter|edit|rename|send|post|reply|comment|delete|remove|clear|turn|switch|enable|disable|set|change|toggle|calculate|compute|buy|order|pay|book|reserve|save|share|call|install|uninstall|upload|download|record|start|stop|play|pause|like|follow|subscribe|invite|join|accept|decline|submit|sign|log|move|copy|paste|archive|mark|pin|mute|block|update|reset|schedule|remind)\b|新建|新增|添加|创建|写|输入|编辑|改|发送|发布|回复|评论|删除|清空|清除|打开.{0,6}开关|开启|关闭|设置为|设为|切换|计算|算一下|购买|下单|支付|付款|预订|预约|保存|分享|拨打|打电话|安装|卸载|上传|下载|录|开始|停止|播放|暂停|点赞|关注|订阅|邀请|加入|接受|拒绝|提交|登录|退出|移动|复制|粘贴|归档|标记|置顶|静音|屏蔽|更新|重置|提醒/i
/** A goal that asks to find something out: the planner reads what was found off the screen. */
const ASKS_SOMETHING = /\?|？|\b(?:what|which|who|how (?:many|much)|when|where|tell me|find out|read|check)\b|多少|什么|哪|几|告诉|看看|查一下|是否/i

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

/** The op_prob a tap, swipe or Back needs to run without handing back (set with the model). */
export const AUTO_MIN_OP_PROB = 0.7
const PRESENT_THRESHOLD = 0.5

export function decide(r: ActResult, threshold = AUTO_MIN_OP_PROB): Decision {
  if (r.op === "DONE" || r.step === "done") return { kind: "done" }
  if (r.step === "other") return { kind: "handback", reason: "lost" }
  if (r.op === "TYPE") return { kind: "type" }
  if (r.op === "OPEN") return { kind: "open" }
  if (r.op === "KEY") return { kind: "key" }
  if (r.opProb < threshold) return { kind: "handback", reason: "unsure" }
  if (r.op === "HOME") return { kind: "handback", reason: "home" }
  if (r.op === "WAIT") return { kind: "handback", reason: "wait" }
  if (r.op === "BACK") return { kind: "back" }
  if (r.op.startsWith("SWIPE_")) return { kind: "swipe", direction: r.op.slice(6).toLowerCase() as Direction }
  if (!r.point || r.presentProb == null || r.presentProb < PRESENT_THRESHOLD) return { kind: "handback", reason: "offscreen" }
  return { kind: "tap", x: r.point.x, y: r.point.y }
}

/** An action as the model reads it in its history: taps in 0-1000 of the image. */
export type Action =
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
