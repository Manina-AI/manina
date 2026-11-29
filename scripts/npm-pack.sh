#!/bin/sh
# Fill npm/ with the release binaries of one version and pack it (npm publish is a separate step):
#   scripts/npm-pack.sh 0.1.0   ->  npm/binaries/manina-<os>-<arch>/manina + npm/manina-0.1.0.tgz
set -eu
version=${1:?usage: scripts/npm-pack.sh VERSION}
here=$(cd "$(dirname "$0")/.." && pwd)
cd "$here"
grep -q "\"version\": \"$version\"" npm/package.json || { echo "npm/package.json is not at $version" >&2; exit 1; }
scripts/release.sh "$version"
rm -rf npm/binaries && mkdir -p npm/binaries
for t in dist/"$version"/manina-*.tar.gz; do tar -C npm/binaries -xzf "$t"; done
cp README.md npm/README.md
(cd npm && npm pack)
