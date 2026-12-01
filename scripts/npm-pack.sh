#!/bin/sh
# Fill npm/ with the release of one version and pack it (npm publish is a separate step):
#   scripts/npm-pack.sh 0.2.0   ->  npm/binaries/manina-<os>-<arch>/ + npm/manina-0.2.0.tgz
set -eu
version=${1:?usage: scripts/npm-pack.sh VERSION}
here=$(cd "$(dirname "$0")/.." && pwd)
cd "$here"
scripts/release.sh "$version"
rm -rf npm/binaries && mkdir -p npm/binaries
for t in dist/"$version"/manina-*.tar.gz; do tar -C npm/binaries -xzf "$t"; done
for z in dist/"$version"/manina-*.zip; do unzip -q "$z" -d npm/binaries; done
cp README.md npm/README.md
cp LICENSE npm/LICENSE
(cd npm && npm pack)
