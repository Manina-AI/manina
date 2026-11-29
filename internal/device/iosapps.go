package device

import (
	"regexp"
	"strings"

	"manina.ai/cli/internal/act"
)

var ascii = regexp.MustCompile(`^[\x20-\x7e]+$`)

// iosAppName is the name to search for: English for iOS's own apps and the apps we know an English name of
// (the board types ASCII; Chinese would come out as pinyin), else the name as given.
func iosAppName(name string) string {
	n := strings.TrimSpace(name)
	if en, ok := act.IOSApps[n]; ok {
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
