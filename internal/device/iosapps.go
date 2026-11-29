package device

import (
	"regexp"
	"strings"

	"manina.ai/cli/internal/act"
)

// iOS shows its own apps under these names in an English UI; the planner often writes the Chinese ones.
var iosApps = map[string]string{
	"设置": "Settings", "计算器": "Calculator", "时钟": "Clock", "相机": "Camera", "照片": "Photos", "相册": "Photos",
	"备忘录": "Notes", "便签": "Notes", "提醒事项": "Reminders", "日历": "Calendar", "天气": "Weather", "地图": "Maps",
	"信息": "Messages", "短信": "Messages", "电话": "Phone", "通讯录": "Contacts", "联系人": "Contacts", "邮件": "Mail",
	"音乐": "Music", "文件": "Files", "文件管理": "Files", "健康": "Health", "钱包": "Wallet", "快捷指令": "Shortcuts",
	"浏览器": "Safari", "应用商店": "App Store", "翻译": "Translate", "语音备忘录": "Voice Memos", "指南针": "Compass",
	"放大器": "Magnifier", "图书": "Books", "播客": "Podcasts", "股市": "Stocks", "家庭": "Home", "查找": "Find My",
}

var ascii = regexp.MustCompile(`^[\x20-\x7e]+$`)

// iosAppName is the name to search for: English for iOS's own apps and the apps we know an English name of
// (the board types ASCII; Chinese would come out as pinyin), else the name as given.
func iosAppName(name string) string {
	n := strings.TrimSpace(name)
	if en, ok := iosApps[n]; ok {
		return en
	}
	if ascii.MatchString(n) {
		return n
	}
	for _, pkg := range act.AppPackages(n) {
		for _, alias := range act.AppNames(pkg) {
			if ascii.MatchString(alias) {
				return alias
			}
		}
	}
	return n
}
