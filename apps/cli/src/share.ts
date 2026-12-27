import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { account, iphoneHost, KEEP_DAYS, listRuns, nativePath, ocr, Session, stepShot, type RunResult, type Token } from "@manina/core"
import { parse, UsageError } from "./args.ts"
import { interactive } from "./auth.ts"
import { readLine, type Output } from "./output.ts"
import { framePicture, previewPicture, type Box } from "./share-image.ts"

/**
 * `manina share`: a run made into a public replay page at manina.ai/runs/<name>. Runs and their pictures stay on this
 * computer (packages/core history.ts and replay.ts) until this command is given; it shows what would be published
 * and asks first. What a step typed is never sent, only that it typed.
 */
const USAGE = `manina share [RUN_ID] [--runs N] [--title TEXT] [--app NAME] [--skip 2,5] [--lang en|zh] [--index] [--yes]
                                 publish the last run (or RUN_ID, or the last N runs as one) as a page at manina.ai/runs/...
manina share list                the pages you published
manina share delete NAME         take a page down at once
manina share index NAME on|off   let search engines list it, or not`

type Action = "tap" | "drag" | "swipe" | "type" | "open" | "press" | "wait" | "done" | "info"
export interface ShareStepDraft {
  action: Action
  label: string
  x?: number
  y?: number
  image: string
}

const CJK = /[぀-ヿ㐀-䶿一-鿿豈-﫿]/

/** What a step did, in words that can be shown: a TYPE says only that it typed (its text may be a password). */
export function stepAction(op: string, at: boolean): Action {
  if (at) return op.toUpperCase().startsWith("SWIPE") ? "swipe" : "tap"
  const name = op.toUpperCase()
  if (name.startsWith("TAP")) return "tap"
  if (name.startsWith("TYPE") || name.startsWith("PASTE")) return "type"
  if (name.startsWith("OPEN")) return "open"
  if (name.startsWith("SWIPE") || name.startsWith("SCROLL")) return "swipe"
  if (name.startsWith("DRAG")) return "drag"
  if (name === "BACK" || name === "HOME" || name.startsWith("PRESS")) return "press"
  if (name.startsWith("WAIT")) return "wait"
  if (name === "DONE") return "done"
  return "info"
}

const LABELS = {
  en: { tap: "Tap", typed: "Type the text", done: "Done", wait: "Wait", back: "Go back", home: "Go to the Home Screen", up: "Swipe up", down: "Swipe down", left: "Swipe left", right: "Swipe right",
    on: (t: string) => `Tap "${t}"`, beside: (t: string) => `Tap the switch for "${t}"` },
  zh: { tap: "点击", typed: "输入文字", done: "完成", wait: "等待", back: "返回", home: "回到主屏幕", up: "向上滑", down: "向下滑", left: "向左滑", right: "向右滑",
    on: (t: string) => `点击“${t}”`, beside: (t: string) => `点击“${t}”的开关` },
}

/** A plan line that says what this one step did, or undefined when it is the whole task again or only a remark. */
function ownWords(plan: string | undefined, goal: string): string | undefined {
  const line = plan?.trim()
  if (!line || line.length > 90) return undefined
  const same = (a: string) => a.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()
  if (same(goal).includes(same(line)) && same(line).length > same(goal).length * 0.6) return undefined
  if (/goal is (visibly )?(complete|done)|任务已完成|目标已/i.test(line)) return undefined
  // A line about typing may quote the text typed.
  if (/\btyp|\bpaste|输入|粘贴|"[^"]{2,}".*\b(into|in)\b/i.test(line)) return undefined
  return line
}

/**
 * What a tap at x, y (0-1000) hit, from the words read on its picture: the words in whose box it went; a switch at
 * the end of a row (the row's words); the back button in the top-left corner; or nothing known.
 */
export function tappedWords(tokens: Token[], x: number, y: number): { text: string; kind: "inside" | "switch" } | { kind: "back" } | undefined {
  const px = x / 1000, py = y / 1000
  const clean = (t: Token) => t.text.trim().replace(/\s*[>›]$/, "")
  const usable = tokens.filter((t) => clean(t).length >= 2 && clean(t).length <= 40 && /\p{L}/u.test(t.text))
  // The words read apart on one line, joined again: "Location" and "Services" are one row's label.
  const phrase = (word: Token) => {
    const line = usable.filter((t) => Math.min(t.bottom, word.bottom) - Math.max(t.top, word.top) > 0.5 * Math.min(t.bottom - t.top, word.bottom - word.top)).sort((a, b) => a.left - b.left)
    let from = line.indexOf(word), to = from
    while (from > 0 && line[from]!.left - line[from - 1]!.right < 0.03) from--
    while (to < line.length - 1 && line[to + 1]!.left - line[to]!.right < 0.03) to++
    return line.slice(from, to + 1).map(clean).join(" ").slice(0, 60)
  }
  const inside = usable.find((t) => px >= t.left - 0.01 && px <= t.right + 0.01 && py >= t.top - 0.008 && py <= t.bottom + 0.008)
  if (inside) return { text: phrase(inside), kind: "inside" }
  // Between two words of one label ("Display & Text Size" with the tap on the "&"): the phrase around it.
  const left = usable.filter((t) => t.right < px && px - t.right < 0.06 && py >= t.top - 0.008 && py <= t.bottom + 0.008).sort((a, b) => b.right - a.right)[0]
  const right = usable.find((t) => t.left > px && t.left - px < 0.06 && py >= t.top - 0.008 && py <= t.bottom + 0.008)
  if (left && right && right.left - left.right < 0.08) {
    const line = usable.filter((t) => Math.min(t.bottom, left.bottom) - Math.max(t.top, left.top) > 0.5 * Math.min(t.bottom - t.top, left.bottom - left.top)).sort((a, b) => a.left - b.left)
    let from = line.indexOf(left), to = line.indexOf(right)
    while (from > 0 && line[from]!.left - line[from - 1]!.right < 0.03) from--
    while (to < line.length - 1 && line[to + 1]!.left - line[to]!.right < 0.03) to++
    const between = tokens.filter((t) => t.left >= left.right - 0.005 && t.right <= right.left + 0.005 && py >= t.top - 0.008 && py <= t.bottom + 0.008).map(clean)
    return { text: [...line.slice(from, line.indexOf(left) + 1).map(clean), ...between, ...line.slice(line.indexOf(right), to + 1).map(clean)].join(" ").slice(0, 60), kind: "inside" }
  }
  if (px < 0.15 && py < 0.13) return { kind: "back" }
  // A switch sits at the right end of a settings row whose label starts at the row's left edge; a "+" beside a
  // search field or a title is not one.
  if (px < 0.8) return undefined
  const row = usable.filter((t) => py >= t.top - 0.012 && py <= t.bottom + 0.012 && t.right < px && t.left < 0.12)
  const near = row.sort((a, b) => b.right - a.right)[0]
  return near ? { text: phrase(near), kind: "switch" } : undefined
}

/** Rows whose value names this phone, its owner or where it was sold (a Model Number ends in a region code): About on an iPhone, About phone on Android, and the like. */
const IDENTIFIER = /^(?:serial(?: number)?|model number|imei ?\d?|meid|eid|iccid|seid|udid|wi-?fi address|wlan address|bluetooth address|mac address|bluetooth|phone number|my number|name|device name|序列号|型号号码|型号|序號|无线局域网地址|蓝牙地址|蓝牙|本机号码|电话号码|名称|设备名称)$/i

/**
 * The parts of a screen to make unreadable before it is published: the value beside (or, on Android, under) each
 * row that names the phone or its owner (a serial number, an IMEI, a phone number, the phone's name).
 */
export function identifierBoxes(tokens: Token[]): Box[] {
  const boxes: Box[] = []
  const sameLine = (a: Token, b: Token) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5 * Math.min(a.bottom - a.top, b.bottom - b.top)
  for (const first of tokens) {
    // A row's label: its first words, read apart or not ("Model" "Number"), up to a gap.
    const line = tokens.filter((t) => sameLine(t, first)).sort((a, b) => a.left - b.left)
    if (line[0] !== first) continue
    let end = 0
    while (end < line.length - 1 && line[end + 1]!.left - line[end]!.right < 0.03) end++
    const words = line.slice(0, end + 1)
    if (!IDENTIFIER.test(words.map((t) => t.text.trim()).join(" ").replace(/[:：]$/, ""))) continue
    const label = { left: first.left, right: words.at(-1)!.right, top: Math.min(...words.map((t) => t.top)), bottom: Math.max(...words.map((t) => t.bottom)) }
    const height = label.bottom - label.top
    const beside = line.slice(end + 1)
    if (beside.length) {
      boxes.push({ left: Math.min(...beside.map((t) => t.left)) - 0.01, top: label.top - height * 0.5, right: Math.max(...beside.map((t) => t.right)) + 0.01, bottom: label.bottom + height * 0.5 })
      continue
    }
    const under = tokens.filter((t) => !line.includes(t) && t.top >= label.bottom - height * 0.2 && t.top < label.bottom + height * 1.5 && t.left < label.right && t.right > label.left)
    for (const t of under) boxes.push({ left: t.left - 0.01, top: t.top - height * 0.3, right: t.right + 0.01, bottom: t.bottom + height * 0.3 })
  }
  return boxes
}

/** The steps of these runs that have a picture kept, oldest first, as a page shows them. */
export async function stepsOf(runs: RunResult[], lang: "en" | "zh", skip: Set<number> = new Set(), read?: (picture: Uint8Array) => Promise<Token[]>): Promise<ShareStepDraft[]> {
  const words = LABELS[lang]
  const steps: ShareStepDraft[] = []
  for (const run of runs) {
    for (const step of run.steps) {
      const image = stepShot(run.id, step.n)
      if (!image) continue
      // A check the run made of its own work is not a step a person takes.
      if (/^CHECK/i.test(step.op)) continue
      const action = stepAction(step.op, Boolean(step.at))
      const op = step.op.toUpperCase()
      let label: string | undefined
      if (action === "type") label = words.typed
      else if (action === "done") label = words.done
      else if (action === "wait") label = words.wait
      else if (op === "BACK") label = words.back
      else if (op === "HOME") label = words.home
      else if (action === "swipe" && !step.at) label = /DOWN/.test(op) ? words.down : /LEFT/.test(op) ? words.left : /RIGHT/.test(op) ? words.right : words.up
      else label = ownWords(step.text, run.goal)
      // A tap is named by the words where it went, read on this computer; the plan's line only when none are found.
      if (action === "tap" && step.at && read) {
        const found = await read(readFileSync(image)).then((tokens) => tappedWords(tokens, step.at!.x, step.at!.y)).catch(() => undefined)
        if (found?.kind === "back") label = words.back
        else if (found) label = found.kind === "inside" ? words.on(found.text) : words.beside(found.text)
      }
      label ??= action === "tap" ? words.tap : step.op
      steps.push({ action, label: label.slice(0, 160), ...(step.at ? { x: Math.round(step.at.x), y: Math.round(step.at.y) } : {}), image })
    }
  }
  return steps.filter((_, i) => !skip.has(i + 1))
}

/** This computer's text reader, when it has one (a Mac or Windows with the helper). */
export function textReader(): ((picture: Uint8Array) => Promise<Token[]>) | undefined {
  const host = iphoneHost()
  if (!host) return undefined
  try {
    const program = nativePath(host.helper)
    return (picture) => ocr(program, picture, { timeout: 10_000 })
  } catch {
    return undefined
  }
}

/** The app the run opened first, when it opened one. */
export function appOf(runs: RunResult[]): string | undefined {
  for (const run of runs) for (const step of run.steps) if (/^OPEN/i.test(step.op) && step.text?.trim()) return step.text.trim().replace(/^open\s+/i, "").slice(0, 60)
  return undefined
}

function parseSkip(value: string | undefined): Set<number> {
  const skip = new Set<number>()
  for (const part of value?.split(",") ?? []) {
    const range = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(part)
    if (!range) throw new UsageError(`--skip takes step numbers like 2,5 or 3-4\n${USAGE}`)
    for (let n = Number(range[1]); n <= Number(range[2] ?? range[1]); n++) skip.add(n)
  }
  return skip
}

/** Calls to manina.ai's /api/shares as the signed-in account. */
class Shares {
  constructor(private session: Session) {}
  async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = await this.session.token(AbortSignal.timeout(30_000))
    const res = await fetch(this.session.env.site + "/api/shares" + path, {
      method,
      headers: { Authorization: "Bearer " + token, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    })
    const text = await res.text()
    let json: { error?: { message?: string } } & T
    try {
      json = JSON.parse(text)
    } catch {
      throw new Error(`manina.ai answered ${res.status} without a result: try again in a minute`)
    }
    if (!res.ok) throw new Error(json.error?.message ?? `manina.ai answered ${res.status}`)
    return json
  }
}

interface Published { slug: string; title: string; url: string; steps: number; indexed: boolean; published: boolean; createdAt: string }

/** The page as it would look, on this computer: opened before anything is sent, so the person sees every picture. */
function writePreview(dir: string, title: string, steps: ShareStepDraft[], frames: Uint8Array[]): string {
  mkdirSync(dir, { recursive: true })
  const cards = steps.map((s, i) => {
    writeFileSync(join(dir, `${i + 1}.jpg`), frames[i]!)
    const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;")
    return `<li><img src="${i + 1}.jpg" width="240"><p><b>${i + 1}</b> ${esc(s.label)}</p></li>`
  })
  const file = join(dir, "index.html")
  writeFileSync(file, `<!doctype html><meta charset="utf-8"><title>${title.replace(/</g, "&lt;")}</title><style>body{font:15px system-ui;margin:24px}ul{display:flex;flex-wrap:wrap;gap:16px;list-style:none;padding:0}li{width:240px}img{border-radius:12px;border:1px solid #ddd}</style><h1>${title.replace(/</g, "&lt;")}</h1><p>This is what manina share would publish. Nothing has been sent.</p><ul>${cards.join("")}</ul>`)
  return file
}

export async function share(out: Output, args: string[]): Promise<number> {
  const [first, second, third] = args
  if (first === "list" || first === "delete" || first === "index") {
    if (!account()) throw new UsageError("sign in first: manina login (a page is yours to delete later)")
    const api = new Shares(Session.load())
    if (first === "list") {
      const { shares } = await api.call<{ shares: Published[] }>("GET", "")
      out.print(shares, shares.length ? shares.map((s) => `${s.url}  ${s.steps} steps${s.indexed ? "  listed" : "  link-only"}${s.published ? "" : "  (not finished)"}\n  ${s.title}`).join("\n") : "No pages published from this account.")
      return 0
    }
    if (!second) throw new UsageError(USAGE)
    const slug = second.replace(/^https?:\/\/[^/]+\/runs\//, "").replace(/\/+$/, "")
    if (first === "delete") {
      await api.call("DELETE", `/${encodeURIComponent(slug)}`)
      out.print({ slug, deleted: true }, `Deleted: manina.ai/runs/${slug} is gone.`)
      return 0
    }
    if (third !== "on" && third !== "off") throw new UsageError(USAGE)
    const { share: s } = await api.call<{ share: Published }>("PATCH", `/${encodeURIComponent(slug)}`, { index: third === "on" })
    out.print(s, s.indexed ? `${s.url} can be listed by search engines and on manina.ai/runs.` : `${s.url} is link-only: not listed anywhere.`)
    return 0
  }

  const a = parse(args, { runs: "value", title: "value", app: "value", skip: "value", lang: "value", index: true, yes: true }, USAGE)
  const all = listRuns()
  let runs: RunResult[]
  if (a.rest.length > 1) throw new UsageError(USAGE)
  if (a.rest[0]) {
    const found = all.filter((r) => r.id === a.rest[0] || r.id.startsWith(a.rest[0]!))
    if (found.length !== 1) throw new UsageError(found.length ? `several runs start with ${a.rest[0]}: give more of the id (manina history)` : `no run ${a.rest[0]} on this computer (manina history)`)
    runs = found
  } else {
    const n = Number(a.value("runs") ?? 1)
    if (!Number.isInteger(n) || n < 1) throw new UsageError(USAGE)
    runs = all.slice(0, n).reverse()
  }
  if (!runs.length) throw new UsageError("no run on this computer yet: manina run \"...\" first")
  const goal = runs[0]!.goal
  const title = (a.value("title") ?? goal).trim().slice(0, 160)
  const langArg = a.value("lang")
  if (langArg && langArg !== "en" && langArg !== "zh") throw new UsageError(USAGE)
  const lang = (langArg ?? (CJK.test(title) ? "zh" : "en")) as "en" | "zh"
  const read = textReader()
  const steps = await stepsOf(runs, lang, parseSkip(a.value("skip")), read)
  if (!steps.length) throw new UsageError(`no pictures are kept for that run: they are kept ${KEEP_DAYS} days, from Manina 0.2.40 on (MANINA_NO_REPLAY=1 keeps none)`)
  const app = (a.value("app") ?? appOf(runs))?.trim()
  const last = runs.at(-1)!
  const status = last.status === "done" ? "done" : last.status === "needs" ? "needs" : last.status === "stopped" ? "stopped" : "error"
  const platform = /android/i.test(last.phone) ? "android" : "iphone"
  // A page says plainly when the run was on a simulator or an emulator, not a phone.
  const simulator = /simulator|emulator|sdk_gphone/i.test(last.phone)
  if (!account()) throw new UsageError("sign in first: manina login (a page is yours to delete later, with manina share delete)")

  out.say(`Making ${steps.length} pictures (720 px, with the manina.ai mark)...`)
  const frames: { bytes: Uint8Array; width: number; height: number }[] = []
  let hidden = 0
  for (const step of steps) {
    const picture = readFileSync(step.image)
    // A serial number, IMEI, phone number or the phone's name on a screen is made unreadable, read on this computer.
    const hide: Box[] = read ? identifierBoxes(await read(picture).catch(() => [])) : []
    hidden += hide.length
    frames.push(await framePicture(picture, hide))
  }
  if (hidden) out.say(`Blurred ${hidden} place${hidden === 1 ? "" : "s"} showing a serial number, a phone number or the phone's name.`)
  else if (!read) out.say("This computer cannot read the text on the pictures: look for serial numbers, phone numbers or names in them (--skip leaves a step out).")
  const preview = writePreview(join(tmpdir(), `manina-share-${runs[0]!.id}`), title, steps, frames.map((f) => f.bytes))
  const listing = steps.map((s, i) => `  ${String(i + 1).padStart(2)}. ${s.label}`).join("\n")
  out.say(`Title: ${title}${app ? `\nApp: ${app}` : ""}\nSteps (each with its screen):\n${listing}\nSee every picture first: ${preview}`)
  out.say(a.flag("index") ? "Anyone can find this page: search engines and manina.ai/runs list it." : "Link-only: anyone with the link can see it; it is not listed anywhere (add --index to list it).")
  if (!a.flag("yes")) {
    if (!interactive()) throw new UsageError(`nothing was sent. To publish from a script, look at ${preview} and add --yes`)
    out.need("Publish these pictures and steps at manina.ai? Type yes to publish: ")
    if ((await readLine())?.trim().toLowerCase() !== "yes") {
      out.print({ published: false, preview }, "Nothing was sent.")
      return 0
    }
  }

  const api = new Shares(Session.load())
  const { share: draft } = await api.call<{ share: Published }>("POST", "", {
    title, goal, ...(app ? { app } : {}), platform, ...(simulator ? { simulator } : {}), lang, status, seconds: runs.reduce((sum, r) => sum + (r.seconds || 0), 0), index: a.flag("index"),
    steps: steps.map(({ image: _image, ...s }) => s),
  })
  try {
    for (const [i, frame] of frames.entries()) {
      out.say(`Sending picture ${i + 1} of ${frames.length}...`)
      await api.call("PUT", `/${draft.slug}/steps/${i + 1}`, { image: Buffer.from(frame.bytes).toString("base64") })
    }
    await api.call("PUT", `/${draft.slug}/preview`, { image: Buffer.from(await previewPicture(frames.map((f) => f.bytes))).toString("base64") })
    const { share: done } = await api.call<{ share: Published }>("POST", `/${draft.slug}/publish`, {})
    out.print(done, `Published: ${done.url}\nTake it down any time: manina share delete ${done.slug}`)
    return 0
  } catch (error) {
    // Half a page is not left behind: the draft and its pictures go.
    await api.call("DELETE", `/${draft.slug}`).catch(() => {})
    throw error
  }
}
