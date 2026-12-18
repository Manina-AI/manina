import { isReady, ServerError } from "@manina/client"
import { MAX_SKYDIVE_TEXT, type DeviceInfo, type DeviceList, type Screen, type SkydiveEvent, type SkydiveProgress, type SkydiveStarted } from "@manina/contracts"
import { useEffect, useRef, useState } from "react"
import type { browserApi } from "./api.ts"
import { Voice } from "./voice.ts"

type Server = ReturnType<typeof browserApi>
type Words = (en: string, zh: string) => string
type Entry = SkydiveEvent | { type: "text"; text: string } | { type: "voice" }
type Call = { path?: string; voice?: Voice; stopping?: boolean }
const icons = {
  moon: "M21 13a9 9 0 0 1-10-10 9 9 0 1 0 10 10Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1",
  arrow: "M12 20V4m-7 7 7-7 7 7",
  wave: "M3 10v4m4.5-8v12M12 3v18m4.5-14v10M21 10v4",
  muted: "M3 3l18 18M9 5a3 3 0 0 1 6 0v4M5 11a7 7 0 0 0 12 5M12 18v3M9 21h6",
  stop: "M6 6h12v12H6z",
  mirror: "M8 13H3V3h15v4M8 9h13v12H8z",
}
function Icon({ name }: { name: keyof typeof icons }) {
  return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" fill={name === "stop" ? "currentColor" : "none"}><path d={icons[name]} /></svg>
}

// The same 14 × 14 drawing as the terminal mascot in apps/cli/scripts/mascot.ts.
function Mascot() {
  return <svg aria-hidden="true" width="32" height="32" viewBox="0 0 14 14">
    <rect width="14" height="14" rx="3.2" fill="#c7c7c4" />
    <rect x="1" y="1" width="12" height="12" rx="2.6" fill="#0a0a0a" />
    <rect x="4" y="4" width="2" height="4" rx=".6" fill="#fff" />
    <rect x="8" y="4" width="2" height="4" rx=".6" fill="#fff" />
  </svg>
}

type Point = Extract<SkydiveEvent, { type: "move" }>
type Drawing = Extract<SkydiveEvent, { type: "drawing" }>["drawing"]
type Stage = "idle" | "permission" | "connecting" | "acting" | "listening" | "stopping"
const CLEAR = new Set(["clear", "clear_annotations"])

const spec = (p: DeviceInfo) => p.platform === "android" ? "android:" + p.id : p.phone ?? p.id

/** One of Skydive's marks, on the phone's frame. */
function Mark({ mark: m }: { mark: Drawing }) {
  if (m.points.length > 1) return <polyline points={m.points.join(" ")} />
  if (m.radius && m.shape === "arc" && Math.abs(m.end - m.start) < 360) {
    const at = (deg: number) => [m.x + m.radius * Math.cos(deg * Math.PI / 180), m.y + m.radius * Math.sin(deg * Math.PI / 180)].join(" ")
    return <path d={`M${at(m.start)}A${m.radius} ${m.radius} 0 ${Math.abs(m.end - m.start) > 180 ? 1 : 0} ${m.end > m.start ? 1 : 0} ${at(m.end)}`} />
  }
  if (m.radius) return <circle cx={m.x} cy={m.y} r={m.radius} />
  if (m.shape === "line" || m.shape === "angle") return <line x1={m.x} y1={m.y} x2={m.x + m.width} y2={m.y + m.height} />
  if (m.width || m.height) return <rect x={Math.min(m.x, m.x + m.width)} y={Math.min(m.y, m.y + m.height)} width={Math.abs(m.width)} height={Math.abs(m.height)} data-fill={m.shape === "fill" || undefined} />
  return null
}

function Mirror({ api, path, phone, point, marks, t }: { api: Server; path?: string; phone?: DeviceInfo; point?: Point; marks: Drawing[]; t: Words }) {
  const [picture, setPicture] = useState<string>()
  const [size, resize] = useState<[number, number]>()
  const preview = phone && isReady(phone) && !path ? (phone.platform === "android" ? "/phones/screen" : "/iphone/screen") + "?phone=" + encodeURIComponent(spec(phone)) : undefined
  useEffect(() => {
    let left = false
    let timer: ReturnType<typeof setTimeout>
    async function look() {
      if (!document.hidden) {
        let frame: string | undefined
        if (path) frame = await api.frame(path + "/frame")
        else if (preview?.startsWith("/phones/")) {
          const screen = await api.get<Screen>(preview).catch(() => undefined)
          if (screen) frame = "data:image/jpeg;base64," + screen.picture
        } else if (preview) frame = await api.frame(preview)
        // Keep the last preview until the session has its first full-resolution frame.
        if (!left && (frame || !path)) setPicture(frame)
      }
      if (!left) timer = setTimeout(look, path ? 100 : 350)
    }
    void look()
    return () => { left = true; clearTimeout(timer) }
  }, [api, path, preview])
  return picture ? <div className="sd-picture">
    <img alt={t("Live phone screen", "手机实时画面")} src={picture} draggable={false}
      onLoad={({ currentTarget: img }) => resize((old) => old?.[0] === img.naturalWidth && old[1] === img.naturalHeight ? old : [img.naturalWidth, img.naturalHeight])} />
    {(point || marks.length > 0) && size && <svg aria-hidden="true" viewBox={`0 0 ${size[0]} ${size[1]}`}>
      <g className="sd-marks">{marks.map((mark, i) => <Mark key={i} mark={mark} />)}</g>
      {point && <circle className="sd-point" cx={point.x} cy={point.y} r={Math.min(...size) * .032} />}
    </svg>}
  </div> :
    <div className="sd-off"><Icon name="mirror" />{t("Waiting for screen", "等待屏幕镜像")}</div>
}

function describe(event: Entry, t: Words) {
  switch (event.type) {
    case "text": case "notice": return event.text
    // Skydive answers in words it draws: a label's, or any mark's that has some.
    case "drawing": return event.drawing.text.trim() || undefined
    case "voice": return t("Voice session", "语音会话")
    case "ready": return t("Screen sharing started", "开始向 ChatGPT 共享屏幕")
    case "refresh": return t("Screen changed, looking again", "屏幕已变化，正在重新查看")
    case "listening": return t("Listening", "正在听")
    case "acting": {
      const verbs: Record<string, string> = { Tap: "轻点", Type: "输入", Press: "按键", Drag: "拖动", Swipe: "滑动", Home: "主屏幕", Scroll: "滚动" }
      return t(event.label, event.label.replace(/^\w+/, (word) => verbs[word] ?? word))
    }
    case "end": {
      if (event.code === "model_refused" && event.error?.includes("not open")) {
        return t("Skydive is unavailable for this ChatGPT account or region.", "此 ChatGPT 账号或地区暂未开放 Skydive。")
      }
      return event.error ?? {
        finished: t("Task finished", "任务完成"), idle: t("No more actions. Check the screen.", "操作已暂停，请核对屏幕。"),
        stopped: t("Stopped", "已停止"), nothing: t("No actions taken", "未执行操作"), failed: t("Session failed", "会话失败"),
      }[event.reason]
    }
  }
}

const english: Words = (en) => en

/** The transcript with some more events: marks without words are drawn, not told, and words said again right after show once. */
export function told(entries: Entry[], events: SkydiveEvent[]): Entry[] {
  const out = [...entries]
  for (const event of events) {
    if (event.type === "move" || event.type === "accepted" || event.type === "path") continue
    if (event.type === "drawing") {
      const text = describe(event, english)
      if (!text) continue
      let last: Entry | undefined
      for (let i = out.length - 1; i >= 0 && !last; i--) if (describe(out[i]!, english)) last = out[i]
      if (last?.type === "drawing" && describe(last, english) === text) continue
    }
    out.push(event)
  }
  return out
}

/** The marks on the preview after some events: a label is told, not drawn, and a "clear" takes them all away. */
export function drawn(marks: Drawing[], events: SkydiveEvent[]): Drawing[] {
  let out = marks
  for (const event of events) {
    if (event.type !== "drawing") continue
    if (CLEAR.has(event.drawing.shape)) out = []
    else if (event.drawing.shape !== "label") out = [...out, event.drawing]
  }
  return out
}

/** What the session is doing after an event: a voice session listens again once an action is done. */
export function staged(stage: Stage, event: SkydiveEvent, voice: boolean): Stage {
  if (event.type === "acting" || (event.type === "ready" && !voice)) return "acting"
  if (event.type === "listening" || (event.type === "done" && voice)) return "listening"
  return stage
}

function Transcript({ entries, t }: { entries: Entry[]; t: Words }) {
  const log = useRef<HTMLDivElement>(null)
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight }, [entries])
  return <div ref={log} role="log" className="sd-log">{entries.map((event, i) => {
    const line = describe(event, t)
    if (!line) return null
    if (event.type === "text" || event.type === "voice") return <p key={i} className="sd-request">{line}</p>
    const next = entries[i + 1]
    return event.type === "acting" ? <div key={i} className="sd-step">
      <span>{String(event.step).padStart(2, "0")}</span>{line}
      {next?.type === "done" && <small>{!next.effect && t("No change · ", "无变化 · ")}{(next.ms / 1000).toFixed(1)} s</small>}
    </div> : <p key={i} className={event.type === "end" && event.reason === "failed" ? "sd-error" : ""}>{line}</p>
  })}</div>
}

export function Skydive({ api }: { api: Server }) {
  const [zh, language] = useState(() => navigator.language.startsWith("zh"))
  const [dark, theme] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches)
  const t: Words = (en, cn) => zh ? cn : en
  const [phones, list] = useState<DeviceInfo[]>([])
  const [point, aim] = useState<Point>()
  const [marks, mark] = useState<Drawing[]>([])
  const [name, select] = useState("")
  const [issue, warn] = useState<string>()
  const [error, fail] = useState("")
  const [draft, edit] = useState("")
  const [entries, show] = useState<Entry[]>([])
  const [path, session] = useState<string>()
  const [stage, status] = useState<Stage>("idle")
  const [muted, mute] = useState(false)
  const call = useRef<Call | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const phone = phones.find((p) => spec(p) === name)
  const busy = stage !== "idle"
  const voice = call.current?.voice
  const ready = phone && isReady(phone)
  const canSend = !busy ? ready : path && stage !== "stopping"
  const label = {
    idle: ready ? t("Ready", "就绪") : t("Setup", "连接设备"), permission: t("Allow microphone access", "请允许使用麦克风"),
    connecting: t("Connecting to ChatGPT…", "正在连接 ChatGPT…"), acting: t("Working…", "执行中…"),
    listening: muted ? t("Muted", "已静音") : t("Listening", "正在听"), stopping: t("Stopping…", "正在停止…"),
  }[stage]

  useEffect(() => { document.title = "Skydive · Manina"; document.documentElement.lang = zh ? "zh-CN" : "en" }, [zh])
  useEffect(() => {
    let left = false
    let timer: ReturnType<typeof setTimeout>
    async function check() {
      try {
        const { devices } = await api.get<DeviceList>("/devices")
        const phones = devices.filter((p) => p.platform === "iphone" || p.platform === "android")
        if (left) return
        list(phones)
        if (phones.length === 1) select((old) => old || spec(phones[0]!))
        warn("")
      } catch (e) { if (!left) warn((e as Error).message) }
      if (!left) timer = setTimeout(check, 2500)
    }
    void check()
    const leave = () => {
      const live = call.current
      call.current = null
      live?.voice?.close()
      if (live?.path) api.stopOnLeave(live.path)
      aim(undefined)
      mark([])
      session(undefined)
      status("idle")
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) void stop()
    }
    window.addEventListener("keydown", escape)
    window.addEventListener("pagehide", leave)
    return () => {
      left = true
      clearTimeout(timer)
      leave()
      window.removeEventListener("keydown", escape)
      window.removeEventListener("pagehide", leave)
    }
  }, [api])

  async function stop() {
    const live = call.current
    if (!live || live.stopping) return
    status("stopping")
    live.stopping = true
    live.voice?.close()
    if (!live.path) {
      call.current = null
      status("idle")
      return
    }
    try { await api.post(live.path + "/stop") }
    catch (e) {
      if (call.current !== live) return
      live.stopping = false
      status("acting")
      fail((e as Error).message)
    }
  }

  async function start(byVoice = false) {
    const text = draft.trim()
    if (!phone || call.current || !ready || (!byVoice && !text)) return
    const live: Call = {}
    call.current = live
    fail("")
    mute(false)
    mark([])
    status(byVoice ? "permission" : "connecting")
    try {
      if (byVoice) {
        live.voice = new Voice()
        await live.voice.open()
        if (call.current !== live) return
        status("connecting")
      }
      const { id } = await api.post<SkydiveStarted>("/skydive", { phone: spec(phone), ...(byVoice ? { voice: true } : { text }) })
      live.path = "/skydive/" + id
      if (call.current !== live) { await api.post(live.path + "/stop"); return }
      session(live.path)
      if (!byVoice) edit((now) => now === draft ? "" : now)
      show((old) => [...old, byVoice ? { type: "voice" } : { type: "text", text }])
      const audioFailed = () => {
        if (call.current !== live || live.stopping) return
        fail(t("Audio failed. Check your browser’s microphone and speaker permissions.", "音频连接失败，请检查浏览器的麦克风与扬声器权限。"))
        void stop()
      }
      for (let after = 0; ; ) {
        const data = await api.get<SkydiveProgress>(live.path + "?after=" + after + "&wait=15")
        if (call.current !== live) return
        after = data.next
        for (const event of data.events) {
          if (event.type === "move") aim(event)
          if (event.type === "done" || event.type === "refresh") aim(undefined)
        }
        if (data.events.length) {
          show((old) => told(old, data.events))
          mark((old) => drawn(old, data.events))
        }
        if (data.end) break
        if (live.stopping) continue
        for (const e of data.events) {
          if (e.type === "ready" && live.voice) {
            void live.voice.connect(api, live.path, () => {
              if (call.current === live) status((s) => s === "connecting" ? "listening" : s)
            }, audioFailed).catch(audioFailed)
          }
          status((s) => staged(s, e, !!live.voice))
        }
      }
    } catch (e) {
      if (call.current !== live) return
      if (live.path) api.stopOnLeave(live.path)
      if (e instanceof ServerError && e.code === "model_not_connected") {
        fail(t("Sign in with ChatGPT using codex login, then try again.", "请运行 codex login，使用 ChatGPT 登录后重试。"))
      } else if (e instanceof DOMException && ["NotAllowedError", "NotFoundError", "NotReadableError"].includes(e.name)) {
        fail(t("Check your microphone and allow access in your browser.", "请检查麦克风，并在浏览器中允许使用。"))
      } else fail((e as Error).message)
    } finally {
      live.voice?.close()
      if (call.current === live) {
        call.current = null
        status("idle")
        aim(undefined)
        mark([])
        session(undefined)
      }
    }
  }

  async function send() {
    const text = draft.trim()
    if (!text || !canSend) return
    if (!path) return start()
    edit("")
    try {
      const { taken } = await api.post<{ taken: boolean }>(path + "/message", { text })
      if (!taken) throw new Error(t("Session ended. Send again to start another.", "会话已结束，请重新发送。"))
      show((old) => [...old, { type: "text", text }])
    } catch (e) { fail((e as Error).message); edit((now) => now || text) }
  }

  const iphone = phone?.iphone
  const setup = issue ?? t("Checking phones…", "正在检查手机…")
  const guide = setup || (!phones.length ? t("Connect Android with USB debugging, or run manina iphone pair.", "请连接开启 USB 调试的安卓手机，或运行 manina iphone pair。") :
    !phone ? t("Choose a phone", "请选择手机") :
    phone.platform === "android" ? (ready ? "" : t("Reconnect Android and allow USB debugging.", "请重新连接安卓手机并允许 USB 调试。")) :
    !iphone?.paired ? t("Pair your iPhone with manina iphone pair", "请运行 manina iphone pair 配对 iPhone") :
    !iphone.keyboard ? t("Reconnect your iPhone in Bluetooth settings.", "请在蓝牙设置中重新连接 iPhone。") :
    !iphone.mirroring ? t("Control Center → Screen Mirroring → ", "控制中心 → 屏幕镜像 → ") + iphone.receiver : "")
  const switchTheme = t(dark ? "Light mode" : "Dark mode", dark ? "浅色模式" : "深色模式")
  return <main className={"sd" + (dark ? " sd-dark" : "")}>
    <header><Mascot /><b>Manina</b><span>/</span>Skydive
      <button onClick={() => language(!zh)}>{t("中文", "English")}</button>
      <button title={switchTheme} aria-label={switchTheme} onClick={() => theme(!dark)}><Icon name={dark ? "sun" : "moon"} /></button>
    </header>
    <div className="sd-body">
      <section className="sd-view">
        <Mirror key={name} api={api} path={path} phone={phone} point={point} marks={marks} t={t} />
        <div className="sd-device">
          {phones.length > 1 || (!phone && phones.length) ? <select disabled={busy} aria-label={t("Phone", "手机")} value={name} onChange={(e) => { select(e.target.value); show([]); fail("") }}>
            <option value="" disabled>{t("Choose phone", "选择手机")}</option>
            {phones.map((p) => <option key={spec(p)} value={spec(p)}>{p.iphone?.name ?? [p.name, p.id].filter(Boolean).join(" · ")}</option>)}
          </select> : phone?.platform === "android" ? phone.name || "Android" : phone && "iPhone"}
          {phone?.platform === "android" ? <span data-on={!!ready}>ADB</span> : iphone && <>
            <span data-on={iphone.keyboard}>{t("Bluetooth", "蓝牙")}</span><span data-on={iphone.mirroring}>AirPlay</span>
          </>}
        </div>
      </section>
      <section className="sd-panel">
        <div className="sd-state"><h1>{t("Session", "会话")}</h1><span data-on={!!ready} role="status">{label}</span></div>
        {entries.length ? <Transcript entries={entries} t={t} /> :
          <div className="sd-welcome">
            <h2>{t("What should your phone do?", "想让手机做什么？")}</h2>
            {[t("Open Settings", "打开设置"), t("Calculate 12 + 34", "用计算器算 12 + 34")].map((task) =>
              <button key={task} onClick={() => { edit(task); input.current?.focus() }}>{task}<span>↗</span></button>)}
          </div>}
        {guide && <p className="sd-hint">{guide}</p>}
        {error && <p role="alert" className="sd-error">{error}</p>}
        <div className="sd-box">
          <textarea rows={2} ref={input} maxLength={MAX_SKYDIVE_TEXT} aria-label={t("Instruction", "指令")} placeholder={busy ? t("Add an instruction…", "追加指令…") : t("Type an instruction…", "输入指令…")} value={draft}
            onChange={(e) => edit(e.target.value)} onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); void send() }
            }} />
          <div>
            {!busy && <button disabled={!ready} onClick={() => void start(true)}><Icon name="wave" />{t("Voice", "语音")}</button>}
            {voice && path && <button disabled={stage === "stopping"} onClick={() => { voice.mute(!muted); mute(!muted) }}><Icon name={muted ? "muted" : "wave"} />{muted ? t("Unmute", "取消静音") : t("Mute", "静音")}</button>}
            {busy && <button title={t("Stop (Esc)", "停止 (Esc)")} onClick={() => void stop()} disabled={stage === "stopping"}><Icon name="stop" />{t("Stop", "停止")}</button>}
            <button className="sd-send" aria-label={t("Send", "发送")} title={t("Send (Enter)", "发送 (Enter)")} disabled={!canSend || !draft.trim()} onClick={() => void send()}><Icon name="arrow" /></button>
          </div>
        </div>
        <p className="sd-note">{t("ChatGPT sees your screen and acts without asking. Voice also shares your microphone until you mute or stop.", "ChatGPT 会看到屏幕并直接操作。语音会话还会共享麦克风，直到你静音或停止。")}</p>
      </section>
    </div>
  </main>
}
