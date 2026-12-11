#!/bin/sh
# The phone skill here must match skills/phone/ at the repository root: same body, same references/. Only the
# frontmatter differs (Agent Skills metadata must be flat strings, so the one-line openclaw JSON is left out).
set -e
here=$(dirname "$0")
root="$here/../../skills/phone"
body() { awk 'f>=2; /^---$/{f++}' "$1"; }
tmp=$(mktemp -d)
body "$root/SKILL.md" >"$tmp/a.md"
body "$here/skills/phone/SKILL.md" >"$tmp/b.md"
diff -u "$tmp/a.md" "$tmp/b.md"
diff -ru "$root/references" "$here/skills/phone/references"
rm -r "$tmp"
echo "phone skill in sync"
