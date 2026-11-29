#!/bin/sh
# Copy the open-source esp32agent CLI (MIT, github.com/onehumanbeing/esp32-iphone-agent, cli/) into
# third_party/esp32agent so `manina iphone ...` reuses its board code unchanged. Tests are left upstream.
#   scripts/sync-esp32agent.sh [PATH_TO_esp32-iphone-agent] [COMMIT]   (default ~/Desktop/iphone-hid-agent-release, HEAD)
set -eu
src=${1:-$HOME/Desktop/iphone-hid-agent-release}
rev=${2:-HEAD}
here=$(cd "$(dirname "$0")/.." && pwd)
dst=$here/third_party/esp32agent
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git -C "$src" archive "$rev" cli | tar -x -C "$tmp"
commit=$(git -C "$src" rev-parse "$rev")
rm -rf "$dst" && mkdir -p "$dst"
cp -R "$tmp"/cli/internal/. "$dst"/
cp "$tmp"/cli/skill.go "$tmp"/cli/SKILL.md "$dst"/
git -C "$src" show "$rev":LICENSE > "$dst"/LICENSE
find "$dst" -name '*_test.go' -delete
find "$dst" -type d -name testdata -prune -exec rm -rf {} +
find "$dst" -name '*.go' -exec sed -i '' \
  -e 's#github.com/onehumanbeing/esp32-iphone-agent/cli/internal/#manina.ai/cli/third_party/esp32agent/#g' \
  -e 's#"github.com/onehumanbeing/esp32-iphone-agent/cli"#"manina.ai/cli/third_party/esp32agent"#g' {} +
sed -i '' 's/^package cli$/package esp32agent/' "$dst"/skill.go
printf 'esp32agent (MIT) from github.com/onehumanbeing/esp32-iphone-agent cli/ at %s\nCopied by scripts/sync-esp32agent.sh; do not edit here, change it upstream and sync.\n' "$commit" > "$dst"/UPSTREAM
echo "synced $commit"
