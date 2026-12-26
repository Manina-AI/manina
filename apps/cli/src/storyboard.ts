import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, extname, join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { KEEP_DAYS, listRuns, stepShot, type RunResult } from "@manina/core"
import { parse, UsageError } from "./args.ts"
import type { Output } from "./output.ts"

export interface StoryboardStep {
  image: string
  title?: string
  note?: string
  action?: "tap" | "drag" | "stop" | "done" | "info"
  x?: number
  y?: number
  toX?: number
  toY?: number
}

interface Manifest {
  title?: string
  lang?: "auto" | "en" | "zh"
  cols?: number
  steps: StoryboardStep[]
}

const USAGE = `manina storyboard --steps FILE.json [--out OUT.png|.svg] [--title TEXT] [--cols N] [--lang auto|en|zh]
manina storyboard --runs N [--out OUT.png|.svg] [--title TEXT] [--cols N] [--lang auto|en|zh]
manina storyboard IMG1 IMG2 ... [--out OUT.png|.svg] [--title TEXT] [--cols N] [--lang auto|en|zh]`

const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/

const COLORS = {
  bg: "#0e0e10",
  card: "#18181c",
  cardBorder: "#2e2e34",
  phoneBorder: "#404048",
  text: "#f4f4f6",
  muted: "#9c9ca6",
  tap: "#ff4d4f",
  drag: "#faad14",
  stop: "#1890ff",
  done: "#52c41a",
  info: "#8c8c96",
} as const

const FONT_STACK = `"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif`

const LABELS = {
  en: {
    defaultTitle: "Phone Step Replay",
    legend: (n: number) => `${n} steps  ·  Red = tap   Amber = drag   Blue = pause   Green = done`,
    step: (n: number) => `Step ${n}`,
  },
  zh: {
    defaultTitle: "手机操作回放",
    legend: (n: number) => `${n} 步关键画面  ·  红圈 = 点击   黄箭头 = 拖动   蓝标 = 停驻   绿标 = 完成`,
    step: (n: number) => `步骤 ${n}`,
  },
} as const

function esc(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

function mimeFor(path: string): string {
  const ext = extname(path).toLowerCase()
  if (ext === ".png") return "image/png"
  if (ext === ".webp") return "image/webp"
  return "image/jpeg"
}

function pickLang(requested: "auto" | "en" | "zh", title: string, steps: StoryboardStep[]): "en" | "zh" {
  if (requested === "en" || requested === "zh") return requested
  const sample = [title, ...steps.flatMap((s) => [s.title ?? "", s.note ?? ""])].join(" ")
  return CJK.test(sample) ? "zh" : "en"
}

function badgeColor(action: StoryboardStep["action"]): string {
  if (action === "tap") return COLORS.tap
  if (action === "drag") return COLORS.drag
  if (action === "stop") return COLORS.stop
  if (action === "done") return COLORS.done
  return COLORS.info
}

export async function renderStoryboardSvg(input: { title?: string; cols?: number; lang?: "auto" | "en" | "zh"; steps: StoryboardStep[] }): Promise<{ svg: string; width: number; height: number; lang: "en" | "zh" }> {
  const { steps } = input
  if (!steps.length) throw new UsageError("storyboard needs at least one step image\n" + USAGE)
  const lang = pickLang(input.lang ?? "auto", input.title ?? "", steps)
  const copy = LABELS[lang]
  const title = input.title?.trim() || copy.defaultTitle

  const cols = Math.max(1, Math.min(steps.length, input.cols ?? (steps.length <= 4 ? steps.length : steps.length <= 6 ? 3 : steps.length <= 8 ? 4 : 5)))
  const rows = Math.ceil(steps.length / cols)

  const cardW = 252
  const cardPad = 14
  const phoneW = cardW - cardPad * 2
  const firstMeta = await new Bun.Image(readFileSync(steps[0]!.image)).metadata()
  const aspect = firstMeta.width > 0 && firstMeta.height > 0 ? firstMeta.height / firstMeta.width : 1560 / 718
  const phoneH = Math.round(phoneW * Math.min(2.3, Math.max(0.5, aspect)))
  const captionH = 60
  const cardH = cardPad + phoneH + captionH + 8
  const gapX = 16
  const gapY = 16
  const marginX = 28
  const headerH = 84
  const marginB = 28

  const width = marginX * 2 + cols * cardW + (cols - 1) * gapX
  const height = headerH + rows * cardH + (rows - 1) * gapY + marginB

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<defs>`,
    `  <marker id="arrow" markerWidth="10" markerHeight="10" refX="7" refY="3.5" orient="auto">`,
    `    <polygon points="0 0, 8 3.5, 0 7" fill="${COLORS.drag}"/>`,
    `  </marker>`,
    `</defs>`,
    `<rect width="${width}" height="${height}" fill="${COLORS.bg}"/>`,
    `<text x="${marginX}" y="42" fill="${COLORS.text}" font-family='${FONT_STACK}' font-size="24" font-weight="600">${esc(title)}</text>`,
    `<text x="${marginX}" y="68" fill="${COLORS.muted}" font-family='${FONT_STACK}' font-size="13">${esc(copy.legend(steps.length))}</text>`,
  ]

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!
    const bytes = readFileSync(step.image)
    const meta = await new Bun.Image(bytes).metadata()
    const sw = meta.width || 1
    const sh = meta.height || 1
    const dataUri = `data:${mimeFor(step.image)};base64,${bytes.toString("base64")}`

    const r = Math.floor(i / cols)
    const c = i % cols
    const cx = marginX + c * (cardW + gapX)
    const cy = headerH + r * (cardH + gapY)
    const px = cx + cardPad
    const py = cy + cardPad
    const clipId = `clip-${i}`
    const bcol = badgeColor(step.action)
    const numText = String(i + 1)
    const badgeW = numText.length === 1 ? 22 : 28
    const darkInk = step.action === "drag" || step.action === "done"
    const ty = py + phoneH + 12

    parts.push(`<rect x="${cx}" y="${cy}" width="${cardW}" height="${cardH}" rx="14" fill="${COLORS.card}" stroke="${COLORS.cardBorder}" stroke-width="1"/>`)
    parts.push(`<clipPath id="${clipId}"><rect x="${px}" y="${py}" width="${phoneW}" height="${phoneH}" rx="16"/></clipPath>`)
    parts.push(`<image href="${dataUri}" x="${px}" y="${py}" width="${phoneW}" height="${phoneH}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${clipId})"/>`)
    parts.push(`<rect x="${px}" y="${py}" width="${phoneW}" height="${phoneH}" rx="16" fill="none" stroke="${COLORS.phoneBorder}" stroke-width="1"/>`)

    if (step.action === "tap" && step.x !== undefined && step.y !== undefined) {
      const tx = px + (step.x * phoneW) / sw
      const tyDot = py + (step.y * phoneH) / sh
      parts.push(`<circle cx="${tx.toFixed(1)}" cy="${tyDot.toFixed(1)}" r="15" fill="rgba(255,77,79,0.22)" stroke="${COLORS.tap}" stroke-width="3"/>`)
      parts.push(`<circle cx="${tx.toFixed(1)}" cy="${tyDot.toFixed(1)}" r="3.5" fill="#ffffff"/>`)
    } else if (step.action === "drag" && step.x !== undefined && step.y !== undefined && step.toX !== undefined && step.toY !== undefined) {
      const x1 = px + (step.x * phoneW) / sw
      const y1 = py + (step.y * phoneH) / sh
      const x2 = px + (step.toX * phoneW) / sw
      const y2 = py + (step.toY * phoneH) / sh
      parts.push(`<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${COLORS.drag}" stroke-width="4" stroke-linecap="round" marker-end="url(#arrow)"/>`)
      parts.push(`<circle cx="${x1.toFixed(1)}" cy="${y1.toFixed(1)}" r="5" fill="${COLORS.drag}"/>`)
    }

    // Pill badge sits beside the caption so the phone status bar stays unobstructed.
    parts.push(`<rect x="${px + 1}" y="${ty + 1}" width="${badgeW}" height="20" rx="10" fill="${bcol}"/>`)
    parts.push(`<text x="${px + 1 + badgeW / 2}" y="${ty + 15}" text-anchor="middle" fill="${darkInk ? "#0a0a0c" : "#ffffff"}" font-family='${FONT_STACK}' font-size="12" font-weight="600">${numText}</text>`)
    parts.push(`<text x="${px + badgeW + 9}" y="${ty + 16}" fill="${COLORS.text}" font-family='${FONT_STACK}' font-size="14" font-weight="600">${esc(step.title?.trim() || copy.step(i + 1))}</text>`)
    if (step.note?.trim()) {
      parts.push(`<text x="${px + 2}" y="${ty + 39}" fill="${step.action === "drag" ? COLORS.drag : COLORS.muted}" font-family='${FONT_STACK}' font-size="12.5">${esc(step.note.trim())}</text>`)
    }
  }

  parts.push(`</svg>`)
  return { svg: parts.join("\n"), width, height, lang }
}

/**
 * The steps of these runs, oldest first, each on the picture kept of its screen (packages/core replay.ts), with its tap
 * where it went: one replay of a sitting made of several runs. A step with no picture kept is left out.
 */
export async function fromRuns(runs: RunResult[]): Promise<Manifest> {
  const steps: StoryboardStep[] = []
  for (const run of runs) {
    for (const [i, step] of run.steps.entries()) {
      const image = stepShot(run.id, step.n)
      if (!image) continue
      const meta = await new Bun.Image(readFileSync(image)).metadata()
      const action: StoryboardStep["action"] = step.at ? "tap" : step.op === "DONE" ? "done" : "info"
      // Not what a step typed: a password is typed too, and a storyboard is made to be shown.
      const words = /^type/i.test(step.op) ? step.op : (step.did ?? [step.op, step.text].filter(Boolean).join(" "))
      steps.push({
        image,
        title: words.slice(0, 40),
        ...(i === 0 ? { note: run.goal.slice(0, 48) } : {}),
        action,
        ...(step.at ? { x: Math.round((step.at.x * meta.width) / 1000), y: Math.round((step.at.y * meta.height) / 1000) } : {}),
      })
    }
  }
  if (!steps.length) throw new UsageError(`no pictures are kept for those runs: they are kept for ${KEEP_DAYS} days from the version that keeps them on (MANINA_NO_REPLAY=1 keeps none)`)
  return { title: runs.length === 1 ? runs[0]!.goal : undefined, steps }
}

function resolveStepPaths(steps: StoryboardStep[], baseDir: string): StoryboardStep[] {
  return steps.map((step) => {
    const image = resolve(baseDir, step.image)
    if (!existsSync(image)) throw new UsageError(`storyboard image not found: ${image}`)
    return { ...step, image }
  })
}

export async function storyboard(out: Output, args: string[]): Promise<void> {
  const a = parse(args, { steps: "value", runs: "value", out: "value", title: "value", cols: "value", lang: "value" }, USAGE)
  const runsArg = a.value("runs")
  if (runsArg !== undefined && (!/^\d+$/.test(runsArg) || Number(runsArg) < 1)) throw new UsageError(USAGE)
  const manifestPath = a.value("steps")
  const langArg = (a.value("lang") ?? "auto") as "auto" | "en" | "zh"
  if (!["auto", "en", "zh"].includes(langArg)) throw new UsageError(USAGE)

  const colsArg = a.value("cols")
  if (colsArg !== undefined && (!/^\d+$/.test(colsArg) || Number(colsArg) < 1)) throw new UsageError(USAGE)

  let manifest: Manifest
  if (runsArg !== undefined) {
    if (manifestPath || a.rest.length) throw new UsageError(USAGE)
    manifest = await fromRuns(listRuns().slice(0, Number(runsArg)).reverse())
  } else if (manifestPath) {
    if (a.rest.length) throw new UsageError(USAGE)
    const full = resolve(manifestPath)
    if (!existsSync(full)) throw new UsageError(`storyboard manifest not found: ${full}`)
    // Windows PowerShell 5.1 writes UTF-8 with a byte order mark, which JSON.parse refuses.
    const parsed = JSON.parse(readFileSync(full, "utf8").replace(/^\uFEFF/, "")) as Manifest
    if (!parsed || !Array.isArray(parsed.steps)) throw new UsageError("storyboard manifest must contain a steps array")
    manifest = { ...parsed, steps: resolveStepPaths(parsed.steps, dirname(full)) }
  } else {
    if (!a.rest.length) throw new UsageError(USAGE)
    manifest = {
      steps: resolveStepPaths(
        a.rest.map((image) => ({ image })),
        process.cwd(),
      ),
    }
  }

  const { svg, width, height, lang } = await renderStoryboardSvg({
    title: a.value("title") ?? manifest.title,
    cols: colsArg ? Number(colsArg) : manifest.cols,
    lang: a.value("lang") ? langArg : (manifest.lang ?? "auto"),
    steps: manifest.steps,
  })

  const requestedOut = resolve(a.value("out") ?? "storyboard.png")
  mkdirSync(dirname(requestedOut), { recursive: true })
  const wantPng = extname(requestedOut).toLowerCase() === ".png"

  if (!wantPng) {
    writeFileSync(requestedOut, svg, "utf8")
    out.print({ file: requestedOut, format: "svg", width, height, steps: manifest.steps.length, lang }, `${requestedOut}  ${width}x${height}  ${manifest.steps.length} steps (${lang})`)
    return
  }

  const rsvg = Bun.which("rsvg-convert")
  if (!rsvg) {
    const fallback = requestedOut.replace(/\.png$/i, ".svg")
    writeFileSync(fallback, svg, "utf8")
    out.print(
      { file: fallback, format: "svg", width, height, steps: manifest.steps.length, lang, note: "rsvg-convert not found; wrote SVG instead" },
      `${fallback}  ${width}x${height}  ${manifest.steps.length} steps (${lang})  (rsvg-convert not found; wrote SVG instead)`,
    )
    return
  }

  const tempSvg = join(tmpdir(), `manina-storyboard-${process.pid}-${Date.now()}.svg`)
  try {
    writeFileSync(tempSvg, svg, "utf8")
    const done = Bun.spawnSync([rsvg, tempSvg, "-o", requestedOut], { stderr: "pipe" })
    if (done.exitCode !== 0) throw new Error(`rsvg-convert failed: ${done.stderr.toString().trim() || done.exitCode}`)
  } finally {
    try {
      unlinkSync(tempSvg)
    } catch {}
  }

  out.print({ file: requestedOut, format: "png", width, height, steps: manifest.steps.length, lang }, `${requestedOut}  ${width}x${height}  ${manifest.steps.length} steps (${lang})`)
}
