#!/bin/sh
# Build the release binaries for one version from a clean, committed tree:
#   scripts/release.sh 0.1.0   ->  dist/0.1.0/manina-<os>-<arch>[.tar.gz] + SHA256SUMS
# Run on a Mac: darwin needs cgo (CoreBluetooth); linux builds without cgo (BlueZ over D-Bus).
# Windows is not built yet: the device lock (internal/device/lock.go) uses flock.
set -eu
version=${1:?usage: scripts/release.sh VERSION}
echo "$version" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo "version must be X.Y.Z" >&2; exit 1; }
here=$(cd "$(dirname "$0")/.." && pwd)
cd "$here"
[ -z "$(git status --porcelain)" ] || { echo "commit or stash your changes first" >&2; exit 1; }
grep -q "^## $version " CHANGELOG.md || { echo "CHANGELOG.md has no '## $version' section" >&2; exit 1; }
go vet ./cmd/... ./internal/...
go test ./internal/...
out=dist/$version
rm -rf "$out" && mkdir -p "$out"
commit=$(git rev-parse HEAD)
for target in darwin/arm64 darwin/amd64 linux/amd64 linux/arm64; do
  os=${target%/*} arch=${target#*/} cgo=0
  [ "$os" = darwin ] && cgo=1
  name=manina-$os-$arch
  CGO_ENABLED=$cgo GOOS=$os GOARCH=$arch go build -trimpath \
    -ldflags "-s -w -X manina.ai/cli/internal/api.Version=$version" -o "$out/$name/manina" ./cmd/manina
  cp third_party/esp32agent/LICENSE "$out/$name/LICENSE.esp32agent"
  tar -C "$out" -czf "$out/$name.tar.gz" "$name"
  rm -rf "${out:?}/$name"
done
(cd "$out" && shasum -a 256 ./*.tar.gz | sed 's# \./# #' > SHA256SUMS)
printf 'manina %s from %s\n' "$version" "$commit"
cat "$out/SHA256SUMS"
