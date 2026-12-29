// The names apps go by, for "open" steps.

/** Android apps by package: the name the planner gives ("微信", "Settings") to the package `monkey` launches. */
const apps: string[][] = [
  ["com.android.settings", "设置", "Settings"],
  ["com.tencent.mm", "微信", "WeChat"],
  ["com.tencent.mobileqq", "QQ"],
  ["com.eg.android.AlipayGphone", "支付宝", "Alipay"],
  ["com.taobao.taobao", "淘宝", "Taobao"],
  ["com.ss.android.ugc.aweme", "抖音", "Douyin"],
  ["com.xingin.xhs", "小红书", "RED", "Xiaohongshu"],
  ["com.sankuai.meituan", "美团", "Meituan"],
  ["me.ele", "饿了么"],
  ["com.autonavi.minimap", "高德地图", "高德", "Amap", "地图", "Maps"],
  ["com.baidu.BaiduMap", "百度地图"],
  ["com.baidu.searchbox", "百度"],
  ["tv.danmaku.bili", "哔哩哔哩", "B站", "bilibili"],
  ["com.sina.weibo", "微博", "Weibo"],
  ["com.jingdong.app.mall", "京东", "JD"],
  ["com.xunmeng.pinduoduo", "拼多多"],
  ["com.ximalaya.ting.android", "喜马拉雅"],
  ["com.netease.cloudmusic", "网易云音乐"],
  ["com.tencent.qqmusic", "QQ音乐"],
  ["com.android.chrome", "Chrome", "谷歌浏览器"],
  ["com.android.browser", "浏览器", "Browser"],
  ["com.miui.calculator", "计算器", "Calculator"],
  ["com.android.deskclock", "时钟", "Clock"],
  ["com.miui.notes", "便签", "备忘录", "Notes"],
  ["com.miui.weather2", "天气", "Weather"],
  ["com.miui.gallery", "相册", "照片", "Gallery", "Photos"],
  ["com.google.android.apps.photos", "Google Photos", "Google 相册", "Photos"],
  ["com.android.calendar", "日历", "Calendar"],
  ["com.android.email", "邮件", "电子邮件", "Mail", "Email"],
  ["com.android.camera", "相机", "Camera"],
  ["com.android.contacts", "电话", "联系人", "Phone", "Contacts"],
  ["com.android.mms", "短信", "Messages"],
  ["com.android.fileexplorer", "文件管理", "Files"],
  ["com.xiaomi.smarthome", "米家", "Mi Home"],
  ["com.xiaomi.shop", "小米商城"],
  ["com.xiaomi.market", "应用商店", "小米应用商店", "App Store"],
  ["com.android.vending", "Google Play", "Play Store", "Google Play Store", "Play 商店", "Google Play 商店", "App Store"],
  ["com.duokan.reader", "多看阅读", "多看"],
  ["com.google.android.youtube", "YouTube"],
  ["com.google.android.apps.maps", "Google Maps", "谷歌地图", "Maps"],
  ["com.google.android.gm", "Gmail"],
  ["com.ss.android.lark", "飞书", "Feishu", "Lark"],
  ["com.alibaba.android.rimet", "钉钉", "DingTalk"],
  ["com.tencent.wemeet.app", "腾讯会议", "Tencent Meeting", "VooV Meeting"],
  ["com.tencent.wework", "企业微信", "WeCom"],
  ["com.whatsapp", "WhatsApp"],
  ["org.telegram.messenger", "Telegram"],
  ["com.discord", "Discord"],
  ["com.zhiliaoapp.musically", "TikTok"],
]

/** iOS shows its own apps under these names in an English UI; the planner often writes the Chinese ones. */
export const IOS_APPS: Record<string, string> = {
  "设置": "Settings", "计算器": "Calculator", "时钟": "Clock", "相机": "Camera", "照片": "Photos", "相册": "Photos",
  "备忘录": "Notes", "便签": "Notes", "提醒事项": "Reminders", "日历": "Calendar", "天气": "Weather", "地图": "Maps",
  "信息": "Messages", "短信": "Messages", "电话": "Phone", "通讯录": "Contacts", "联系人": "Contacts", "邮件": "Mail",
  "音乐": "Music", "文件": "Files", "文件管理": "Files", "健康": "Health", "钱包": "Wallet", "快捷指令": "Shortcuts",
  "浏览器": "Safari", "应用商店": "App Store", "翻译": "Translate", "语音备忘录": "Voice Memos", "指南针": "Compass",
  "放大器": "Magnifier", "图书": "Books", "播客": "Podcasts", "股市": "Stocks", "家庭": "Home", "查找": "Find My",
}

/**
 * Apps not Apple's whose English name is not their pinyin, by the Chinese name the planner often writes: an iPhone is
 * opened through Spotlight by the English one (WeChat, not 微信). The others are searched by their pinyin, which is
 * their English name too (淘宝: Taobao).
 */
export const IOS_ENGLISH: Record<string, string> = {
  "微信": "WeChat", "企业微信": "WeCom", "支付宝": "Alipay", "钉钉": "DingTalk", "哔哩哔哩": "bilibili", "B站": "bilibili",
  "QQ音乐": "QQ Music", "谷歌地图": "Google Maps", "谷歌浏览器": "Chrome",
}

/**
 * The Chinese name of an app asked for by its English one ("Taobao" is 淘宝), from the apps known by name: on a phone in
 * Chinese its icon is labelled so (an "Open Taobao" found the app in Spotlight under 淘宝, and was taken for not found).
 */
export function chineseName(app: string): string | undefined {
  const wanted = clean(app)
  // Apple's own apps have their own Chinese names (IOS_APPS): Notes is 备忘录 on an iPhone, not Android's 便签.
  if (Object.values(IOS_APPS).some((name) => clean(name) === wanted)) return undefined
  const row = wanted ? apps.find(([, ...names]) => names.some((name) => clean(name) === wanted)) : undefined
  return row?.slice(1).find((name) => /\p{Script=Han}/u.test(name) && clean(name) !== wanted)
}

/** The name Spotlight is searched by for `app`: its English name when it has one above, else `app` as it is. */
export function spotlightName(app: string): string {
  return IOS_ENGLISH[app.trim()] ?? app
}

function clean(name: string): string {
  return name
    .trim()
    .replace(/^(打开|启动|open)\s*/i, "")
    .replace(/[「」"“”'‘’\s]/g, "")
    .toLowerCase()
}

/** The packages whose row names this app exactly. */
function exactPackages(name: string): string[] {
  const wanted = clean(name)
  return wanted ? (apps as [string, ...string[]][]).filter(([pkg, ...names]) => pkg.toLowerCase() === wanted || names.map(clean).includes(wanted)).map(([pkg]) => pkg) : []
}

/** What an app name may stand for: itself, its English name on an iPhone, and the packages that go by it. */
function appForms(name: string): string[] {
  // "the Calculator app", as a plan of the model's says it, is Calculator.
  const n = name.trim().replace(/^the\s+/i, "").replace(/\s+app$/i, "")
  return [clean(n), clean(IOS_APPS[n] ?? ""), clean(IOS_ENGLISH[n] ?? ""), ...exactPackages(n)].filter(Boolean)
}

/**
 * Whether two names are one app: "相册", "Photos" and "Gallery" are the gallery, "设置" and "Settings" Settings. The
 * planner writes the iPhone's English name for what the person wrote in Chinese, and an app opened as 相册 was
 * asked for again as "Photos".
 */
export function sameApp(a: string, b: string): boolean {
  const forms = new Set(appForms(a))
  return appForms(b).some((form) => forms.has(form))
}

/** The names the phone may show this app under, for a search by name: the name, and the Chinese ones it stands for. */
export function appLabels(app: string): string[] {
  const name = app.trim()
  const other = [...Object.entries(IOS_APPS), ...Object.entries(IOS_ENGLISH)].filter(([, english]) => clean(english) === clean(name)).map(([chinese]) => chinese)
  return [...new Set([name, ...other])]
}

/** The packages that may be the app with this name, best first. */
export function appPackages(name: string): string[] {
  const wanted = clean(name)
  if (!wanted) return []
  const exact: string[] = []
  const partial: string[] = []
  for (const [pkg, ...names] of apps as [string, ...string[]][]) {
    const forms = names.map(clean)
    if (pkg.toLowerCase() === wanted || forms.includes(wanted)) exact.push(pkg)
    else if (forms.some((form) => [...form].length > 1 && (wanted.includes(form) || form.includes(wanted)))) partial.push(pkg)
  }
  return [...exact, ...partial]
}

/**
 * The app a step like "打开设置" / "Open Settings" names, when it is one we know; else "". The names of every kind
 * of phone count, also the ones iOS shows its own apps under ("打开 Safari", "Open App Store"): the phone's own
 * `open` says so when it has no such app. A step that goes on after the app ("打开时钟，用秒表开始计时", a goal that
 * is its own plan) names the app of its first clause.
 */
export function appFromStep(step: string): string {
  // The first clause, also before "and" / "then" / 然后 / 再: "Open Settings and go to General, then Keyboard" (a
  // goal sent back as the step) opens Settings, not an app called "Settings and go to General".
  const first = step.trim().split(/[，,。;；!！\n>›»]|\s+(?:and|then)\s+|然后|再/i)[0]!.trim()
  const m = /^(?:\d+\.\s*)?(?:打开|启动|open|launch)\s*(?:the\s+)?[「"“]?(.+?)[」"”]?(?:\s*app)?[.!]?$/i.exec(first)
  const name = m?.[1]?.trim() ?? ""
  const own = Object.values(IOS_APPS).some((form) => clean(form) === clean(name))
  // A name known in part only when it is short: a clause of several words that holds an app's name is no app.
  const partly = name.split(/\s+/).length <= 3 && appPackages(name).length > 0
  return name && (name in IOS_APPS || name in IOS_ENGLISH || own || partly) ? name : ""
}

/**
 * The app a step or goal opens by name, known here or not ("Open TikTok", "打开 Instagram"): the name, when it is
 * short (20 characters, two words at most), else "". Only the first clause counts, as in `appFromGoal`.
 */
export function namedApp(step: string): string {
  const first = step.trim().split(/[，,。.;；!！\n]|\s+(?:and|then)\s+|然后|再/i)[0]!.trim()
  const name = /^(?:\d+\.\s*)?(?:打开|启动|open|launch)\s*[「"“]?(.+?)[」"”]?(?:\s+app)?$/i.exec(first)?.[1]?.trim() ?? ""
  return name.length <= 20 && name.split(/\s+/).length <= 2 ? name : ""
}

/**
 * The app a goal opens first, as in "打开地图，搜索咖啡店" / "Open Settings and go to Wi-Fi", by its exact name; else "".
 * Not "Open About phone": a step may name an app in part, a goal must name it whole.
 */
export function appFromGoal(goal: string): string {
  const name = appFromStep(goal.trim().split(/[，,。.;；!！\n>›»]|\s+(?:and|then)\s+|然后|再/i)[0] ?? "")
  const forms = [...Object.keys(IOS_APPS), ...Object.values(IOS_APPS), ...apps.flatMap((row) => row.slice(1))].map(clean)
  return name && forms.includes(clean(name)) ? name : ""
}

/**
 * The app a goal starts in, by its first words: the app it opens (`appFromGoal`), or the first place of a path
 * ("Settings > General > Keyboard", "设置 › 通用") when that is an app's exact name; else "".
 */
export function goalApp(goal: string): string {
  const path = /^\s*([^>›»]+?)\s*[>›»]/.exec(goal)?.[1] ?? ""
  return appFromGoal(goal) || (path && appFromGoal("Open " + path))
}

/**
 * A step of the person's own that pastes a text (`paste "TEXT"`, `paste: TEXT`, 粘贴"TEXT", 粘贴 TEXT; not `paste TEXT`): the same step
 * as typing it (`type "TEXT"`), which is what the model is shown, or undefined for any other step. The run puts the
 * text in through the phone's paste where it has one (an iPhone from a Mac), else types it.
 */
export function pastedStep(step: string): string | undefined {
  const m = /^(?:\d+\.\s*)?(?:paste|粘贴)(\s*[:：]|\s+|(?=["“「]))(.*)$/iu.exec(step.trim())
  // "Paste the link" pastes what the clipboard holds: only a quoted text, or one after a colon, is the text (粘贴 too).
  if (!m || (/^paste/i.test(step.trim().replace(/^\d+\.\s*/, "")) && !m[1]!.trim() && !/^["“「]/.test(m[2]!))) return undefined
  const text = typedText("type" + (m[1]!.trim() ? m[1]! : " ") + m[2]!)
  return text ? `type "${text.replace(/["\\]/g, "\\$&")}"` : undefined
}

/**
 * The text a step of the person's own types, only when the whole step says so: `type "TEXT"` (\" and \\ inside
 * for a quote and a backslash), `type: TEXT` or `type TEXT` (the rest of the line), 输入"TEXT", 输入“TEXT”,
 * 输入「TEXT」, 输入：TEXT or 输入 TEXT (a space after 输入). Else "": not "type" or 输入 later in a step, nor 输入框 or
 * 输入你好 (no space), nor a quote followed by more (`type "tea" then tap "Search"`), nor an empty text.
 */
export function typedText(step: string): string {
  const m = /^(?:type\s*(?:[:：]\s*(.*)|"((?:[^"\\]|\\.)*)")|type\s+([^\s"“「:：].*)|输入\s*(?:[:：]\s*(.*)|"((?:[^"\\]|\\.)*)"|“([^”]*)”|「([^」]*)」)|输入\s+([^\s"“「:：].*))$/iu.exec(step.trim())
  if (!m) return ""
  const [, typeRest, typeQuoted, typeBare, rest, quoted, curly, corner, bare] = m
  const line = typeRest ?? typeBare ?? rest ?? bare
  if (line !== undefined) return line.trim()
  const escaped = typeQuoted ?? quoted
  return escaped !== undefined ? escaped.replace(/\\(["\\])/g, "$1") : (curly ?? corner ?? "")
}

/** The text a step like 输入"你好" / Type "hello" quotes; unquoted only at the start. */
export function textFromStep(step: string): string {
  const text = step.trim().replace(/^\d+\.\s*/, "")
  const quoted = /(?:输入|键入|写上|type|enter)\s*[「"“'](.+?)[」"”']/i.exec(text)
  if (quoted) return quoted[1]!
  return /^(?:输入|键入|写上|type|enter)[:：]?\s*(\S.*)$/i.exec(text)?.[1]?.trim() ?? ""
}
