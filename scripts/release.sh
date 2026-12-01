#!/bin/sh
# Build the release for one version from a clean, committed tree:
#   scripts/release.sh 0.2.0   ->  dist/0.2.0/manina-<os>-<arch>.tar.gz (.zip for Windows) + SHA256SUMS
# Each archive holds the manina program. Built on a Mac, the archive for that Mac's architecture also holds
# native/: the helpers an iPhone needs (the AirPlay receiver, under GPL-3.0 with its licence beside it, and
# Manina.app). The other macOS architecture is built without them; build it on such a Mac to have them.
# SIGN names the signing identity for the helpers (default "-": signed for this computer only).
set -eu
version=${1:?usage: scripts/release.sh VERSION}
echo "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo "version must be X.Y.Z" >&2; exit 1; }
here=$(cd "$(dirname "$0")/.." && pwd)
cd "$here"
[ -z "$(git status --porcelain)" ] || { echo "commit or stash your changes first" >&2; exit 1; }
grep -q "^## $version " CHANGELOG.md || { echo "CHANGELOG.md has no '## $version' section" >&2; exit 1; }
for manifest in package.json packages/*/package.json npm/package.json; do
  grep -q "\"version\": \"$version\"" "$manifest" || { echo "$manifest is not at $version" >&2; exit 1; }
done
bun install --frozen-lockfile
bun run typecheck
bun test
host=""
if [ "$(uname)" = Darwin ]; then
  native/build.sh
  host=darwin-$(uname -m | sed 's/x86_64/x64/')
fi
out=dist/$version
rm -rf "$out" && mkdir -p "$out"
commit=$(git rev-parse HEAD)
for target in darwin-arm64 darwin-x64 linux-x64 linux-arm64 windows-x64; do
  name=manina-$target
  exe=manina
  [ "${target%-*}" = windows ] && exe=manina.exe
  bun build --compile --minify --target="bun-$target" packages/cli/src/index.ts --outfile "$out/$name/$exe" >/dev/null
  cp LICENSE "$out/$name/LICENSE"
  if [ "$target" = "$host" ]; then
    mkdir -p "$out/$name/native"
    cp .build/native/receiver "$out/$name/native/receiver"
    cp -R .build/native/Manina.app "$out/$name/native/Manina.app"
    cp native/airplay/LICENSE "$out/$name/native/LICENSE.receiver"
  fi
  if [ "$exe" = manina.exe ]; then
    (cd "$out" && zip -qr "$name.zip" "$name")
  else
    tar -C "$out" -czf "$out/$name.tar.gz" "$name"
  fi
  rm -rf "${out:?}/$name"
done
(cd "$out" && shasum -a 256 ./*.tar.gz ./*.zip | sed 's# \./# #' > SHA256SUMS)
printf 'manina %s from %s\n' "$version" "$commit"
cat "$out/SHA256SUMS"
