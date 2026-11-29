package act

import (
	"regexp"
	"strings"
)

// Android apps by package, for OPEN: the name the planner gives ("微信", "Settings") to the package `monkey` launches.
var apps = [][]string{
	{"com.android.settings", "设置", "Settings"},
	{"com.tencent.mm", "微信", "WeChat"},
	{"com.tencent.mobileqq", "QQ"},
	{"com.eg.android.AlipayGphone", "支付宝", "Alipay"},
	{"com.taobao.taobao", "淘宝", "Taobao"},
	{"com.ss.android.ugc.aweme", "抖音", "Douyin"},
	{"com.xingin.xhs", "小红书", "RED", "Xiaohongshu"},
	{"com.sankuai.meituan", "美团", "Meituan"},
	{"me.ele", "饿了么"},
	{"com.autonavi.minimap", "高德地图", "高德", "Amap"},
	{"com.baidu.BaiduMap", "百度地图"},
	{"com.baidu.searchbox", "百度"},
	{"tv.danmaku.bili", "哔哩哔哩", "B站", "bilibili"},
	{"com.sina.weibo", "微博", "Weibo"},
	{"com.jingdong.app.mall", "京东", "JD"},
	{"com.xunmeng.pinduoduo", "拼多多"},
	{"com.ximalaya.ting.android", "喜马拉雅"},
	{"com.netease.cloudmusic", "网易云音乐"},
	{"com.tencent.qqmusic", "QQ音乐"},
	{"com.android.chrome", "Chrome", "谷歌浏览器"},
	{"com.android.browser", "浏览器", "Browser"},
	{"com.miui.calculator", "计算器", "Calculator"},
	{"com.android.deskclock", "时钟", "Clock"},
	{"com.miui.notes", "便签", "Notes"},
	{"com.miui.weather2", "天气", "Weather"},
	{"com.miui.gallery", "相册", "Gallery"},
	{"com.android.camera", "相机", "Camera"},
	{"com.android.contacts", "电话", "联系人", "Phone", "Contacts"},
	{"com.android.mms", "短信", "Messages"},
	{"com.android.fileexplorer", "文件管理", "Files"},
	{"com.xiaomi.smarthome", "米家", "Mi Home"},
	{"com.xiaomi.shop", "小米商城"},
	{"com.duokan.reader", "多看阅读", "多看"},
	{"com.google.android.youtube", "YouTube"},
	{"com.google.android.apps.maps", "Google Maps", "谷歌地图"},
	{"com.google.android.gm", "Gmail"},
}

var (
	openPrefix = regexp.MustCompile(`(?i)^(打开|启动|open)\s*`)
	quotes     = regexp.MustCompile(`[「」"“”'‘’\s]`)
)

func clean(name string) string {
	return strings.ToLower(quotes.ReplaceAllString(openPrefix.ReplaceAllString(strings.TrimSpace(name), ""), ""))
}

// AppPackages lists the packages that may be the app with this name, best first.
func AppPackages(name string) []string {
	wanted := clean(name)
	if wanted == "" {
		return nil
	}
	var exact, partial []string
	for _, row := range apps {
		pkg, hit, near := row[0], strings.ToLower(row[0]) == wanted, false
		for _, n := range row[1:] {
			form := clean(n)
			hit = hit || form == wanted
			near = near || len([]rune(form)) > 1 && (strings.Contains(wanted, form) || strings.Contains(form, wanted))
		}
		if hit {
			exact = append(exact, pkg)
		} else if near {
			partial = append(partial, pkg)
		}
	}
	return append(exact, partial...)
}

var (
	openStep    = regexp.MustCompile(`(?i)^(?:\d+\.\s*)?(?:打开|启动|open|launch)\s*[「"“]?(.+?)[」"”]?(?:\s*app)?$`)
	quotedText  = regexp.MustCompile(`(?i)(?:输入|键入|写上|type|enter)\s*[「"“'](.+?)[」"”']`)
	leadingText = regexp.MustCompile(`(?i)^(?:输入|键入|写上|type|enter)[:：]?\s*(\S.*)$`)
	stepNumber  = regexp.MustCompile(`^\d+\.\s*`)
)

// AppFromStep is the app a step like "打开设置" / "Open Settings" names, when it is one we know; else "".
func AppFromStep(step string) string {
	m := openStep.FindStringSubmatch(strings.TrimSpace(step))
	if m == nil {
		return ""
	}
	name := strings.TrimSpace(m[1])
	if _, ios := IOSApps[name]; ios || len(AppPackages(name)) > 0 {
		return name
	}
	return ""
}

// TextFromStep is the text a step like 输入"你好" / Type "hello" quotes; unquoted only at the start.
func TextFromStep(step string) string {
	text := stepNumber.ReplaceAllString(strings.TrimSpace(step), "")
	if m := quotedText.FindStringSubmatch(text); m != nil {
		return m[1]
	}
	if m := leadingText.FindStringSubmatch(text); m != nil {
		return strings.TrimSpace(m[1])
	}
	return ""
}

// AppNames are the names an app goes by (the package's row), for the iPhone's English names.
func AppNames(pkg string) []string {
	for _, row := range apps {
		if row[0] == pkg {
			return row[1:]
		}
	}
	return nil
}

// iOS shows its own apps under these names in an English UI; the planner often writes the Chinese ones.
// IOSApps maps the Chinese names to the English ones iOS shows in an English UI.
var IOSApps = map[string]string{
	"设置": "Settings", "计算器": "Calculator", "时钟": "Clock", "相机": "Camera", "照片": "Photos", "相册": "Photos",
	"备忘录": "Notes", "便签": "Notes", "提醒事项": "Reminders", "日历": "Calendar", "天气": "Weather", "地图": "Maps",
	"信息": "Messages", "短信": "Messages", "电话": "Phone", "通讯录": "Contacts", "联系人": "Contacts", "邮件": "Mail",
	"音乐": "Music", "文件": "Files", "文件管理": "Files", "健康": "Health", "钱包": "Wallet", "快捷指令": "Shortcuts",
	"浏览器": "Safari", "应用商店": "App Store", "翻译": "Translate", "语音备忘录": "Voice Memos", "指南针": "Compass",
	"放大器": "Magnifier", "图书": "Books", "播客": "Podcasts", "股市": "Stocks", "家庭": "Home", "查找": "Find My",
}
