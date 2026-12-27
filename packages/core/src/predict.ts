import { readAct, type ActResult, type Point } from "./act.ts"
import { grayFromPng, type Gray } from "./pixels.ts"
import type { Shot } from "./shot.ts"

export type PredictType =
  | "FOCUS_THEN_TYPE"
  | "SAME_SCREEN_CHUNK"
  | "MODAL_CLOSE_CHAIN"
  | "SEMANTIC_TARGET_PREFETCH"

export type AbstainReason =
  | "DYNAMIC_LOAD_BOUNDARY"
  | "COMMIT_SAFETY_BOUNDARY"
  | "OBSERVATION_DEPENDENT"
  | "UNCERTAIN_OR_RETRY"
  | "CAPABILITY_DISABLED"

export const PREDICT_TYPES = new Set<PredictType>([
  "FOCUS_THEN_TYPE",
  "SAME_SCREEN_CHUNK",
  "MODAL_CLOSE_CHAIN",
  "SEMANTIC_TARGET_PREFETCH",
])

export const ABSTAIN_REASONS = new Set<AbstainReason>([
  "DYNAMIC_LOAD_BOUNDARY",
  "COMMIT_SAFETY_BOUNDARY",
  "OBSERVATION_DEPENDENT",
  "UNCERTAIN_OR_RETRY",
  "CAPABILITY_DISABLED",
])

export interface PredictGuard {
  prevBox?: number[]
  forbidCenterAlert?: boolean
  minPresentProb?: number
  minConfidence?: number
  maxDhashHamming?: number
}

export interface ChunkAction {
  op: string
  box: number[] | null
  point: Point | null
  toBox: number[] | null
  toPoint: Point | null
  target?: string
  toTarget?: string
  text?: string
  key?: string
  combo?: string
  durationMs?: number
  confidence?: number
  guard?: PredictGuard
}

export interface PredictNext {
  op: string
  kind?: PredictType
  nextOp?: string
  text?: string
  key?: string
  combo?: string
  target?: string
  targetQuery?: string
  targetLabel?: string
  submit?: boolean
  box: number[] | null
  point: Point | null
  toBox: number[] | null
  toPoint: Point | null
  durationMs?: number
  confidence?: number
  guard?: PredictGuard
}

export interface CommitGuard {
  blocked: boolean
  matchedCategory: string | null
}

export interface PredictionEnvelope {
  predictEligible: boolean
  predictType: PredictType | null
  predictProb: number | null
  abstainReason: AbstainReason | null
  chunkActions: ChunkAction[]
  predictNext: PredictNext | null
  commitGuard: CommitGuard
}

export interface UiTreeElement {
  label?: string
  text?: string
  box?: number[]
}

export interface UiTreeSnapshot {
  systemAlertPresent?: boolean
  focusedInput?: boolean
  elements?: UiTreeElement[]
}

export interface FastLocateHit {
  on_screen: boolean
  present_prob?: number
  confidence?: number
  box?: number[] | null
  point?: Point | null
}

export type FrameInput = Shot | Gray | Uint8Array
export type FastLocateFn = (frame: FrameInput, query: string) => FastLocateHit | null | undefined

export interface VerifyPredictionResult {
  verified: boolean
  speculativeAbort: boolean
  reason: string
  predictType: PredictType | null
  resolvedAction: ActResult | null
  dhashDistance: number
  elapsedMs: number
}

export interface Grid36x64 {
  grid: Uint8Array
  width: number
  height: number
}

const COMMIT_CATEGORIES: readonly [string, RegExp][] = [
  [
    "payment_or_order",
    /\b(?:pay\s+now|apple\s+pay|google\s+pay|place\s+(?:an?\s+|the\s+|your\s+|my\s+)?order|submit\s+order|confirm\s+(?:payment|order|purchase)|complete\s+purchase|buy\s+now|checkout\s+and\s+pay|authorize\s+payment|subscribe\s+now)\b|立即支付|确认支付|提交订单|确认订单|立即付款|确认付款|免密支付|立即购买|马上购买|直接购买|去付款|去结算|立即下单|确认下单|付款并|微信支付|支付宝支付/i,
  ],
  [
    "money_transfer",
    /\b(?:wire\s+transfer|send\s+money|confirm\s+transfer|transfer\s+\$?\d)\b|确认转账|立即转账|塞钱进红包|发送红包/i,
  ],
  [
    "external_send_or_post",
    /\b(?:tap\s+['"“”]?send['"“”]?|click\s+['"“”]?send['"“”]?|send\s+(?:the\s+)?(?:message|email|mail|reply|tweet|post)|publish\s+post|submit\s+comment)\b|点击[“"']?发送[”"']?|点[“"']?发送[”"']?|发送消息|发送邮件|发布笔记|发布动态|发表评论|确认发送/i,
  ],
  [
    "destructive_delete",
    /\b(?:delete\s+(?:account|all|permanently|message|file|photo|note|chat)|erase\s+all|uninstall|remove\s+app|empty\s+trash|clear\s+all\s+data)\b|彻底删除|永久删除|删除账号|注销账号|抹掉所有|卸载应用|清空聊天记录|确认删除/i,
  ],
  [
    "confirm_or_submit",
    /\b(?:confirm\s+(?:and\s+)?submit|submit\s+(?:form|application|request)|final\s+confirm)\b|确认提交|确认并提交|提交申请/i,
  ],
  [
    "system_permission_or_auth",
    /\b(?:allow\s+paste|allow\s+full\s+access|while\s+using\s+the\s+app|don['’]t\s+allow|enter\s+passcode|face\s*id|touch\s*id|biometric)\b|允许粘贴|允许完全访问|使用\s*app\s*时允许|不允许|无线局域网与蜂窝网络|输入锁屏密码|指纹验证|面容\s*id/i,
  ],
]

const COMMIT_BUTTON_LABEL_RE =
  /^(?:send|send\s+message|post|publish|pay|pay\s+now|buy|buy\s+now|checkout|place\s+order|submit\s+order|confirm\s+order|confirm\s+payment|confirm\s+submit|submit|delete|erase|transfer|allow|allow\s+paste|发送|发布|支付|付款|立即支付|确认支付|购买|立即购买|下单|立即下单|提交订单|确认订单|确认提交|转账|确认转账|删除|确认删除|允许|允许粘贴)$/i

/** Check whether the current or predicted step crosses an irreversible commit or permission boundary. */
export function checkCommitSafetyBoundary(input: {
  nowOp?: string
  nowTarget?: string
  activeStepText?: string
  nextStepText?: string
  predOp?: string
  predTarget?: string
}): { blocked: boolean; matchedCategory: string | null } {
  const nowOp = (input.nowOp ?? "").trim().toUpperCase()
  const predOp = (input.predOp ?? "").trim().toUpperCase()
  if (nowOp === "ASK_CONFIRM" || predOp === "ASK_CONFIRM" || predOp === "DONE" || predOp === "HOME") {
    return { blocked: true, matchedCategory: "system_permission_or_auth" }
  }
  for (const label of [input.nowTarget, input.predTarget]) {
    const clean = (label ?? "").trim().replace(/^["'“”‘’「『]+|["'“”‘’」』]+$/g, "").trim()
    if (clean && COMMIT_BUTTON_LABEL_RE.test(clean)) {
      if (/pay|buy|checkout|order|支付|付款|购买|下单|订单/i.test(clean)) return { blocked: true, matchedCategory: "payment_or_order" }
      if (/transfer|转账/i.test(clean)) return { blocked: true, matchedCategory: "money_transfer" }
      if (/delete|erase|删除/i.test(clean)) return { blocked: true, matchedCategory: "destructive_delete" }
      if (/allow|允许/i.test(clean)) return { blocked: true, matchedCategory: "system_permission_or_auth" }
      if (/submit|提交/i.test(clean)) return { blocked: true, matchedCategory: "confirm_or_submit" }
      return { blocked: true, matchedCategory: "external_send_or_post" }
    }
  }
  const probe = [input.activeStepText, input.nextStepText, input.predTarget].filter(Boolean).join("\n")
  for (const [category, pattern] of COMMIT_CATEGORIES) {
    if (pattern.test(probe)) return { blocked: true, matchedCategory: category }
  }
  return { blocked: false, matchedCategory: null }
}

function asGraySource(frame: FrameInput): { gray: Gray; width: number; height: number } {
  if (frame instanceof Uint8Array) {
    const gray = grayFromPng(frame)
    return { gray, width: gray.width, height: gray.height }
  }
  if ("thumb" in frame) {
    return { gray: frame.thumb, width: frame.width, height: frame.height }
  }
  return { gray: frame, width: frame.width, height: frame.height }
}

function resampleTo36x64(gray: Gray, x0 = 0, y0 = 0, x1 = gray.width, y1 = gray.height): Uint8Array {
  if (gray.width === 36 && gray.height === 64 && x0 === 0 && y0 === 0 && x1 === 36 && y1 === 64) {
    return gray.data
  }
  const out = new Uint8Array(36 * 64)
  const sw = Math.max(1, x1 - x0)
  const sh = Math.max(1, y1 - y0)
  const gw = Math.max(1, gray.width)
  const gh = Math.max(1, gray.height)
  const data = gray.data
  for (let r = 0; r < 64; r++) {
    const sy = Math.min(gh - 1, Math.max(0, y0 + Math.trunc(((r * 2 + 1) * sh) / 128)))
    const srcRow = sy * gw
    const dstRow = r * 36
    for (let c = 0; c < 36; c++) {
      const sx = Math.min(gw - 1, Math.max(0, x0 + Math.trunc(((c * 2 + 1) * sw) / 72)))
      out[dstRow + c] = data[srcRow + sx] ?? 0
    }
  }
  return out
}

/** Convert a `Shot`, `Gray`, or PNG `Uint8Array` into a `36x64` grayscale grid in `< 0.5 ms` pure CPU. */
export function toGrayGrid36x64(frame: FrameInput): Grid36x64 {
  const { gray, width, height } = asGraySource(frame)
  return { grid: resampleTo36x64(gray), width, height }
}

/** 64-bit 2D structural hash (32 horizontal + 32 vertical gradient bits, skipping top 4 clock rows). */
export function dhash64FromGrid(grid36x64: Uint8Array): bigint {
  let bits = 0n
  for (let ri = 0; ri < 8; ri++) {
    const rowOff = (4 + ri * 7) * 36
    for (let ci = 0; ci < 4; ci++) {
      const c0 = 3 + ci * 8
      bits = (bits << 1n) | ((grid36x64[rowOff + c0] ?? 0) > (grid36x64[rowOff + c0 + 6] ?? 0) ? 1n : 0n)
    }
  }
  for (let ri = 0; ri < 4; ri++) {
    const r0 = (4 + ri * 14) * 36
    const r1 = (4 + ri * 14 + 10) * 36
    for (let ci = 0; ci < 8; ci++) {
      const col = 2 + ci * 4
      bits = (bits << 1n) | ((grid36x64[r0 + col] ?? 0) > (grid36x64[r1 + col] ?? 0) ? 1n : 0n)
    }
  }
  return bits
}

/** 64-bit 2D structural dHash over the full frame or a specific ROI (`top45`, `bottom40`, or `[x0, y0, x1, y1]`). */
export function dhash64Roi(frame: FrameInput, roi: "full" | "top45" | "bottom40" | readonly number[] = "full"): bigint {
  if (roi === "full") return dhash64FromGrid(toGrayGrid36x64(frame).grid)
  const { gray, width, height } = asGraySource(frame)
  const gw = Math.max(2, gray.width)
  const gh = Math.max(2, gray.height)
  if (Array.isArray(roi) && roi.length === 4) {
    const sx = gw / Math.max(1, width)
    const sy = gh / Math.max(1, height)
    const x0 = Math.max(0, Math.min(gw - 2, Math.round(Number(roi[0]) * sx)))
    const y0 = Math.max(0, Math.min(gh - 2, Math.round(Number(roi[1]) * sy)))
    const x1 = Math.max(x0 + 2, Math.min(gw, Math.round(Number(roi[2]) * sx)))
    const y1 = Math.max(y0 + 2, Math.min(gh, Math.round(Number(roi[3]) * sy)))
    return dhash64FromGrid(resampleTo36x64(gray, x0, y0, x1, y1))
  }
  if (roi === "top45") {
    const top = Math.trunc(gh * 0.04)
    return dhash64FromGrid(resampleTo36x64(gray, 0, top, gw, Math.max(top + 2, Math.trunc(gh * 0.45))))
  }
  if (roi === "bottom40") {
    return dhash64FromGrid(resampleTo36x64(gray, 0, Math.trunc(gh * 0.6), gw, gh))
  }
  return dhash64FromGrid(resampleTo36x64(gray))
}

/** Hamming distance between two 64-bit hashes. */
export function hamming64(a: bigint, b: bigint): number {
  let x = (a ^ b) & 0xffffffffffffffffn
  let count = 0
  while (x) {
    x &= x - 1n
    count++
  }
  return count
}

/** Detect sudden centered OS/App modal alert cards (with or without outer backdrop dimming) on `36x64` grids. */
export function gridCenterAlert(g0: Uint8Array, g1: Uint8Array): boolean {
  let diffSum = 0
  let brightN = 0
  let cnt = 0
  for (let r = 22; r < 38; r++) {
    const off = r * 36
    for (let c = 5; c < 31; c++) {
      const v0 = g0[off + c] ?? 0
      const v1 = g1[off + c] ?? 0
      diffSum += Math.abs(v0 - v1)
      if (v1 >= 215) brightN++
      cnt++
    }
  }
  const centerDiff = diffSum / cnt
  const brightRatio = brightN / cnt
  if (centerDiff >= 32.0 && brightRatio >= 0.44) return true
  let outerDrop = 0
  let outerN = 0
  for (const r of [6, 7, 8, 54, 55, 56]) {
    const off = r * 36
    for (let c = 4; c < 32; c += 2) {
      outerDrop += (g0[off + c] ?? 0) - (g1[off + c] ?? 0)
      outerN++
    }
  }
  return outerDrop / Math.max(1, outerN) >= 18.0 && brightRatio >= 0.35 && centerDiff >= 10.0
}

/** Mean L1 pixel delta inside `box` (or bottom-40% keyboard zone when `box` is omitted/null) on `36x64` grids. */
export function gridRegionDiff(
  g0: Uint8Array,
  g1: Uint8Array,
  origW: number,
  origH: number,
  box?: readonly number[] | null,
): number {
  const w = Math.max(1, origW)
  const h = Math.max(1, origH)
  let c0 = 0
  let c1 = 36
  let r0 = 38
  let r1 = 64
  if (box && box.length === 4 && box.every((v) => typeof v === "number" && Number.isFinite(v))) {
    c0 = Math.max(0, Math.min(34, Math.trunc((box[0]! * 36) / w) - 1))
    r0 = Math.max(0, Math.min(62, Math.trunc((box[1]! * 64) / h) - 1))
    c1 = Math.max(c0 + 2, Math.min(36, Math.trunc((box[2]! * 36) / w) + 2))
    r1 = Math.max(r0 + 2, Math.min(64, Math.trunc((box[3]! * 64) / h) + 2))
  }
  let diffSum = 0
  let cnt = 0
  for (let r = r0; r < r1; r++) {
    const off = r * 36
    for (let c = c0; c < c1; c++) {
      diffSum += Math.abs((g0[off + c] ?? 0) - (g1[off + c] ?? 0))
      cnt++
    }
  }
  return diffSum / Math.max(1, cnt)
}

export function hasUnexpectedCenterAlert(frameT: FrameInput, frameT1: FrameInput): boolean {
  return gridCenterAlert(toGrayGrid36x64(frameT).grid, toGrayGrid36x64(frameT1).grid)
}

export function regionMeanAbsDiff(frameT: FrameInput, frameT1: FrameInput, box?: readonly number[] | null): number {
  const g0 = toGrayGrid36x64(frameT)
  const g1 = toGrayGrid36x64(frameT1)
  return gridRegionDiff(g0.grid, g1.grid, g0.width, g0.height, box)
}

function readBox(raw: unknown): number[] | null {
  return Array.isArray(raw) && raw.length === 4 && raw.every((v) => typeof v === "number" && Number.isFinite(v))
    ? [raw[0]!, raw[1]!, raw[2]!, raw[3]!]
    : null
}

function readPoint(raw: unknown, fallbackBox: number[] | null = null): Point | null {
  if (raw && typeof raw === "object" && typeof (raw as Point).x === "number" && Number.isFinite((raw as Point).x) && typeof (raw as Point).y === "number" && Number.isFinite((raw as Point).y)) {
    return { x: (raw as Point).x, y: (raw as Point).y }
  }
  if (fallbackBox) {
    return { x: Math.round((fallbackBox[0]! + fallbackBox[2]!) / 2), y: Math.round((fallbackBox[1]! + fallbackBox[3]!) / 2) }
  }
  return null
}

function readGuard(raw: unknown): PredictGuard | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const g = raw as Record<string, unknown>
  const out: PredictGuard = {}
  const prevBox = readBox(g.prev_box ?? g.prevBox)
  if (prevBox) out.prevBox = prevBox
  if (typeof (g.forbid_center_alert ?? g.forbidCenterAlert) === "boolean") {
    out.forbidCenterAlert = Boolean(g.forbid_center_alert ?? g.forbidCenterAlert)
  }
  const minPp = g.min_present_prob ?? g.minPresentProb
  if (typeof minPp === "number" && Number.isFinite(minPp)) out.minPresentProb = minPp
  const minCf = g.min_confidence ?? g.minConfidence
  if (typeof minCf === "number" && Number.isFinite(minCf)) out.minConfidence = minCf
  const maxDh = g.max_dhash_hamming ?? g.maxDhashHamming
  if (typeof maxDh === "number" && Number.isInteger(maxDh) && maxDh >= 0 && maxDh <= 64) out.maxDhashHamming = maxDh
  return Object.keys(out).length ? out : undefined
}

function readChunkAction(raw: unknown): ChunkAction | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const c = raw as Record<string, unknown>
  if (typeof c.op !== "string" || !c.op.trim()) return null
  const box = readBox(c.box)
  const point = readPoint(c.point, box)
  const toBox = readBox(c.to_box ?? c.toBox)
  const toPoint = readPoint(c.to_point ?? c.toPoint, toBox)
  const guard = readGuard(c.guard)
  const durationRaw = c.duration_ms ?? c.durationMs
  return {
    op: c.op.trim().toUpperCase(),
    box,
    point,
    toBox,
    toPoint,
    ...(typeof c.target === "string" && c.target ? { target: c.target } : {}),
    ...(typeof (c.to_target ?? c.toTarget) === "string" && (c.to_target ?? c.toTarget) ? { toTarget: String(c.to_target ?? c.toTarget) } : {}),
    ...(typeof c.text === "string" && c.text ? { text: c.text } : {}),
    ...(typeof c.key === "string" && c.key ? { key: c.key } : {}),
    ...(typeof c.combo === "string" && c.combo ? { combo: c.combo } : {}),
    ...(typeof durationRaw === "number" && durationRaw > 0 ? { durationMs: Math.round(durationRaw) } : {}),
    ...(typeof c.confidence === "number" && c.confidence >= 0 && c.confidence <= 1 ? { confidence: c.confidence } : {}),
    ...(guard ? { guard } : {}),
  }
}

function readPredictNext(raw: unknown): PredictNext | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const p = raw as Record<string, unknown>
  if (typeof p.op !== "string" || !p.op.trim()) return null
  const box = readBox(p.box)
  const point = readPoint(p.point, box)
  const toBox = readBox(p.to_box ?? p.toBox)
  const toPoint = readPoint(p.to_point ?? p.toPoint, toBox)
  const guard = readGuard(p.guard ?? p.verify_guard ?? p.verifyGuard)
  const kindRaw = typeof p.kind === "string" ? (p.kind.trim().toUpperCase() as PredictType) : undefined
  const tq = typeof (p.target_query ?? p.targetQuery) === "string" ? String(p.target_query ?? p.targetQuery) : undefined
  const tl = typeof (p.target_label ?? p.targetLabel) === "string" ? String(p.target_label ?? p.targetLabel) : tq
  const durationRaw = p.duration_ms ?? p.durationMs
  return {
    op: p.op.trim().toUpperCase(),
    ...(kindRaw && PREDICT_TYPES.has(kindRaw) ? { kind: kindRaw } : {}),
    ...(typeof (p.next_op ?? p.nextOp) === "string" && (p.next_op ?? p.nextOp) ? { nextOp: String(p.next_op ?? p.nextOp).trim().toUpperCase() } : {}),
    ...(typeof p.text === "string" && p.text !== "" ? { text: p.text } : {}),
    ...(typeof p.key === "string" && p.key !== "" ? { key: p.key } : {}),
    ...(typeof p.combo === "string" && p.combo !== "" ? { combo: p.combo } : {}),
    ...(typeof p.target === "string" && p.target !== "" ? { target: p.target } : {}),
    ...(tq ? { targetQuery: tq } : {}),
    ...(tl ? { targetLabel: tl } : {}),
    ...(typeof p.submit === "boolean" ? { submit: p.submit } : {}),
    box,
    point,
    toBox,
    toPoint,
    ...(typeof durationRaw === "number" && durationRaw > 0 ? { durationMs: Math.round(durationRaw) } : {}),
    ...(typeof p.confidence === "number" && p.confidence >= 0 && p.confidence <= 1 ? { confidence: p.confidence } : {}),
    ...(guard ? { guard } : {}),
  }
}

/** Parse the prediction fields of a `/api/playground/act-predict` response, if present. */
export function readPrediction(raw: unknown): PredictionEnvelope | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  if (
    !("predict_eligible" in r) &&
    !("predictEligible" in r) &&
    !("predict_type" in r) &&
    !("predictType" in r) &&
    !("chunk_actions" in r) &&
    !("chunkActions" in r) &&
    !("predict_next" in r) &&
    !("predictNext" in r) &&
    !("commit_guard" in r) &&
    !("commitGuard" in r)
  ) {
    return undefined
  }
  const chunksRaw = Array.isArray(r.chunk_actions) ? r.chunk_actions : Array.isArray(r.chunkActions) ? r.chunkActions : []
  const chunkActions = chunksRaw.slice(0, 16).map(readChunkAction).filter((c): c is ChunkAction => c !== null)
  const predictNext = readPredictNext(r.predict_next ?? r.predictNext)
  const cgRaw = (r.commit_guard ?? r.commitGuard) as Record<string, unknown> | undefined
  const commitGuard: CommitGuard = {
    blocked: Boolean(cgRaw && cgRaw.blocked === true),
    matchedCategory:
      typeof (cgRaw?.matched_category ?? cgRaw?.matchedCategory) === "string"
        ? String(cgRaw?.matched_category ?? cgRaw?.matchedCategory)
        : null,
  }
  const eligibleRaw = r.predict_eligible ?? r.predictEligible
  let predictEligible = typeof eligibleRaw === "boolean" ? eligibleRaw : Boolean(predictNext || chunkActions.length)
  const typeRaw = typeof (r.predict_type ?? r.predictType) === "string" ? (String(r.predict_type ?? r.predictType).trim().toUpperCase() as PredictType) : undefined
  let predictType: PredictType | null = typeRaw && PREDICT_TYPES.has(typeRaw) ? typeRaw : null
  if (predictEligible && !predictType) {
    if (chunkActions.length) predictType = predictNext?.kind ?? "SAME_SCREEN_CHUNK"
    else if (predictNext?.kind) predictType = predictNext.kind
  }
  if (commitGuard.blocked) {
    predictEligible = false
    predictType = null
  }
  const probRaw = r.predict_prob ?? r.predictProb
  const predictProb = typeof probRaw === "number" && probRaw >= 0 && probRaw <= 1 ? probRaw : null
  const abstainRaw = typeof (r.abstain_reason ?? r.abstainReason) === "string" ? (String(r.abstain_reason ?? r.abstainReason).trim().toUpperCase() as AbstainReason) : undefined
  const abstainReason = abstainRaw && ABSTAIN_REASONS.has(abstainRaw) ? abstainRaw : commitGuard.blocked ? "COMMIT_SAFETY_BOUNDARY" : null
  return {
    predictEligible,
    predictType,
    predictProb,
    abstainReason,
    chunkActions,
    predictNext,
    commitGuard,
  }
}

function toResolvedActResult(
  candidate: {
    op: string
    box?: number[] | null
    point?: Point | null
    toBox?: number[] | null
    toPoint?: Point | null
    text?: string
    key?: string
    combo?: string
    target?: string
    toTarget?: string
    durationMs?: number
    confidence?: number
  },
  ptype: PredictType,
  step = "step 1",
  stepText?: string | null,
): ActResult | null {
  try {
    const confidence = typeof candidate.confidence === "number" ? Math.max(0.85, candidate.confidence) : 0.95
    const parsed = readAct({
      op: candidate.op,
      op_prob: confidence,
      step,
      ...(stepText ? { step_text: stepText } : candidate.target ? { step_text: candidate.target } : {}),
      ...(candidate.box ? { box: candidate.box } : {}),
      ...(candidate.point ? { point: candidate.point, present_prob: 1 } : {}),
      ...(candidate.toBox ? { to_box: candidate.toBox } : {}),
      ...(candidate.toPoint ? { to_point: candidate.toPoint, to_present_prob: 1 } : {}),
      ...(candidate.text !== undefined ? { text: candidate.text } : {}),
      ...(candidate.key ? { key: candidate.key } : {}),
      ...(candidate.combo ? { combo: candidate.combo } : {}),
      ...(candidate.target ? { target: candidate.target } : {}),
      ...(candidate.toTarget ? { to_target: candidate.toTarget } : {}),
      ...(candidate.durationMs ? { duration_ms: candidate.durationMs } : {}),
      confidence,
    })
    return { ...parsed, fromPrediction: ptype }
  } catch {
    return null
  }
}

/**
 * Verify a predicted follow-up or chunk transition on `(frameT, frameT1)` in `< 2 ms` pure CPU.
 * Any unexpected centered alert, missing focus/transition, or commit boundary triggers zero-side-effect `speculativeAbort`.
 */
export function verifyPrediction(
  frameT: FrameInput,
  frameT1: FrameInput,
  response: Record<string, unknown>,
  options: {
    step?: string
    activeStepText?: string
    nextStepText?: string
    uiTreeT1?: UiTreeSnapshot | null
    fastLocateFn?: FastLocateFn
  } = {},
): VerifyPredictionResult {
  const t0 = performance.now()
  const elapsed = () => Math.round((performance.now() - t0) * 1000) / 1000
  const abort = (ptype: PredictType | null, reason: string, dh = 0, specAbort = true): VerifyPredictionResult => ({
    verified: false,
    speculativeAbort: specAbort,
    reason,
    predictType: ptype,
    resolvedAction: null,
    dhashDistance: dh,
    elapsedMs: elapsed(),
  })
  const pass = (ptype: PredictType, reason: string, action: ActResult, dh: number): VerifyPredictionResult => ({
    verified: true,
    speculativeAbort: false,
    reason,
    predictType: ptype,
    resolvedAction: action,
    dhashDistance: dh,
    elapsedMs: elapsed(),
  })

  const env = (response.prediction as PredictionEnvelope | undefined) ?? readPrediction(response)
  const rawType = typeof (response.predict_type ?? response.predictType) === "string"
    ? (String(response.predict_type ?? response.predictType).trim().toUpperCase() as PredictType)
    : null
  const ptype = env?.predictType ?? (rawType && PREDICT_TYPES.has(rawType) ? rawType : null)

  const cgRaw = (response.commit_guard ?? response.commitGuard) as Record<string, unknown> | undefined
  if (env?.commitGuard.blocked || cgRaw?.blocked === true) {
    const cat = env?.commitGuard.matchedCategory ?? (typeof cgRaw?.matched_category === "string" ? cgRaw.matched_category : "commit")
    return abort(ptype, `commit_guard_blocked:${cat}`)
  }
  if (!env || !env.predictEligible) {
    const why = env?.abstainReason ?? (typeof response.abstain_reason === "string" ? response.abstain_reason : "not_eligible")
    return abort(null, `abstained:${why}`, 0, false)
  }

  const nowObj = (response.now && typeof response.now === "object" ? response.now : response) as Record<string, unknown>
  const nowOp = typeof nowObj.op === "string" ? nowObj.op : ""
  const nowTarget = typeof nowObj.target === "string" ? nowObj.target : ""
  const nowBox = readBox(nowObj.box)
  const activeStepText = options.activeStepText ?? (typeof (nowObj.step_text ?? nowObj.stepText) === "string" ? String(nowObj.step_text ?? nowObj.stepText) : "")
  const stepLabel = options.step ?? (typeof nowObj.step === "string" && nowObj.step ? nowObj.step : "step 1")

  const predNext = env.predictNext
  const firstChunk = env.chunkActions[0]
  const candOp = ptype === "SAME_SCREEN_CHUNK" && firstChunk ? firstChunk.op : (predNext?.op ?? "")
  const candTarget =
    ptype === "SAME_SCREEN_CHUNK" && firstChunk
      ? [firstChunk.target, firstChunk.toTarget].filter(Boolean).join(" ")
      : (predNext?.target ?? predNext?.targetQuery ?? "")

  const commit = checkCommitSafetyBoundary({
    nowOp,
    nowTarget,
    activeStepText,
    nextStepText: options.nextStepText,
    predOp: candOp,
    predTarget: candTarget,
  })
  if (commit.blocked) {
    return abort(ptype, `commit_guard_blocked:${commit.matchedCategory}`)
  }
  if (options.uiTreeT1?.systemAlertPresent) {
    return abort(ptype, "speculative_abort_ui_tree_system_alert")
  }

  const g0 = toGrayGrid36x64(frameT)
  const g1 = toGrayGrid36x64(frameT1)
  const dhFull = hamming64(dhash64FromGrid(g0.grid), dhash64FromGrid(g1.grid))
  const alertOn = gridCenterAlert(g0.grid, g1.grid)

  if (ptype === "FOCUS_THEN_TYPE" && predNext) {
    const guard = predNext.guard
    if ((guard?.forbidCenterAlert ?? true) && alertOn) {
      return abort(ptype, "speculative_abort_unexpected_center_alert", dhFull)
    }
    if (options.uiTreeT1 && options.uiTreeT1.focusedInput === false) {
      return abort(ptype, "speculative_abort_ui_tree_unfocused", dhFull)
    }
    const prevBox = guard?.prevBox ?? nowBox
    const kbDiff = gridRegionDiff(g0.grid, g1.grid, g0.width, g0.height, null)
    const inpDiff = prevBox ? gridRegionDiff(g0.grid, g1.grid, g0.width, g0.height, prevBox) : 0
    const treeFocused = options.uiTreeT1?.focusedInput === true
    if (!(kbDiff >= 3.0 || inpDiff >= 1.8 || treeFocused)) {
      return abort(ptype, "speculative_abort_focus_or_keyboard_unchanged", dhFull)
    }
    if (!predNext.text) {
      return abort(ptype, "speculative_abort_missing_type_text", dhFull)
    }
    const resolved = toResolvedActResult(predNext, ptype, stepLabel, options.nextStepText)
    if (!resolved) return abort(ptype, "speculative_abort_invalid_predicted_action", dhFull)
    return pass(ptype, "verified_focus_then_type", resolved, dhFull)
  }

  if (ptype === "SAME_SCREEN_CHUNK") {
    if (alertOn) {
      return abort(ptype, "speculative_abort_unexpected_center_alert", dhFull)
    }
    const candidate = firstChunk ?? predNext
    if (!candidate) {
      return abort(ptype, "speculative_abort_empty_chunk", dhFull)
    }
    const maxDh = candidate.guard?.maxDhashHamming
    if (typeof maxDh === "number" && dhFull > maxDh) {
      return abort(ptype, "speculative_abort_dhash_guard_exceeded", dhFull)
    }
    if ((candidate.op === "DRAG" || candidate.op === "HOLD_DRAG") && (!candidate.point || !candidate.toPoint)) {
      return abort(ptype, "speculative_abort_missing_drag_endpoints", dhFull)
    }
    if ((candidate.op === "TAP" || candidate.op === "LONG_PRESS" || candidate.op === "DOUBLE_TAP") && !candidate.point) {
      return abort(ptype, "speculative_abort_missing_target_point", dhFull)
    }
    const resolved = toResolvedActResult(candidate, ptype, stepLabel, options.nextStepText ?? candidate.target)
    if (!resolved) return abort(ptype, "speculative_abort_invalid_chunk_action", dhFull)
    return pass(ptype, "verified_same_screen_chunk", resolved, dhFull)
  }

  if (ptype === "MODAL_CLOSE_CHAIN" && predNext) {
    if (alertOn) {
      return abort(ptype, "speculative_abort_unexpected_center_alert", dhFull)
    }
    const prevBox = predNext.guard?.prevBox ?? nowBox
    const locDiff = prevBox ? gridRegionDiff(g0.grid, g1.grid, g0.width, g0.height, prevBox) : 0
    if (dhFull < 1 && locDiff < 1.5) {
      return abort(ptype, "speculative_abort_modal_or_clear_did_not_settle", dhFull)
    }
    if ((predNext.op === "TAP" || predNext.op === "LONG_PRESS" || predNext.op === "DOUBLE_TAP") && !predNext.point) {
      return abort(ptype, "speculative_abort_missing_target_point", dhFull)
    }
    if (predNext.op === "TYPE" && !predNext.text) {
      return abort(ptype, "speculative_abort_missing_type_text", dhFull)
    }
    const resolved = toResolvedActResult(predNext, ptype, stepLabel, options.nextStepText ?? predNext.target)
    if (!resolved) return abort(ptype, "speculative_abort_invalid_predicted_action", dhFull)
    return pass(ptype, "verified_modal_close_chain", resolved, dhFull)
  }

  if (ptype === "SEMANTIC_TARGET_PREFETCH" && predNext) {
    const tq = (predNext.targetQuery ?? predNext.targetLabel ?? predNext.target ?? "").trim()
    if (alertOn || dhFull < 2 || !tq) {
      return abort(ptype, "speculative_abort_navigation_did_not_transition", dhFull)
    }
    const nextOp = (predNext.nextOp ?? (predNext.op === "SEMANTIC_LOCATE" ? "TAP" : predNext.op || "TAP")).toUpperCase()
    const nextCommit = checkCommitSafetyBoundary({
      nowOp,
      nowTarget,
      activeStepText,
      nextStepText: options.nextStepText,
      predOp: nextOp,
      predTarget: tq,
    })
    if (nextCommit.blocked) {
      return abort(ptype, `commit_guard_blocked:${nextCommit.matchedCategory}`, dhFull)
    }
    if (options.uiTreeT1 && Array.isArray(options.uiTreeT1.elements)) {
      const tqLow = tq.toLowerCase()
      for (const el of options.uiTreeT1.elements) {
        const lbl = String(el.label ?? el.text ?? "").trim()
        const bx = readBox(el.box)
        if (lbl && lbl.toLowerCase().includes(tqLow) && bx) {
          const pt = readPoint(null, bx)!
          const resolved = toResolvedActResult({ op: nextOp, target: tq, box: bx, point: pt }, ptype, stepLabel, options.nextStepText ?? tq)
          if (resolved) return pass(ptype, "verified_semantic_prefetch_ui_tree", resolved, dhFull)
        }
      }
    }
    if (options.fastLocateFn) {
      const loc = options.fastLocateFn(frameT1, tq)
      const minPp = predNext.guard?.minPresentProb ?? 0.72
      const minCf = predNext.guard?.minConfidence ?? 0.6
      if (
        loc &&
        loc.on_screen === true &&
        (loc.present_prob ?? 0) >= minPp &&
        (loc.confidence ?? loc.present_prob ?? 0) >= minCf &&
        loc.point
      ) {
        const resolved = toResolvedActResult(
          { op: nextOp, target: tq, box: loc.box ?? null, point: loc.point, confidence: loc.confidence ?? loc.present_prob },
          ptype,
          stepLabel,
          options.nextStepText ?? tq,
        )
        if (resolved) return pass(ptype, "verified_semantic_prefetch_fast_box", resolved, dhFull)
      }
    }
    if (predNext.point && !predNext.targetQuery) {
      const resolved = toResolvedActResult({ ...predNext, op: nextOp, target: tq }, ptype, stepLabel, options.nextStepText ?? tq)
      if (resolved) return pass(ptype, "verified_semantic_prefetch_direct", resolved, dhFull)
    }
    return abort(ptype, "speculative_abort_semantic_target_offscreen", dhFull)
  }

  return abort(ptype, "speculative_abort_unhandled_predict_type", dhFull)
}
