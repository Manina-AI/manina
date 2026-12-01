#!/bin/sh
# Pack the npm release of one version (npm publish is a separate step, platform packages first):
#   scripts/npm-pack.sh 0.2.0   ->  npm/platforms/manina-<os>-<arch>-0.2.0.tgz (one program each) + npm/manina-0.2.0.tgz
# The main package "manina" holds only the launcher; each platform's program is its own package, an optional
# dependency npm installs only where it runs (all five in one package went over npm's size limit, 413).
set -eu
version=${1:?usage: scripts/npm-pack.sh VERSION}
here=$(cd "$(dirname "$0")/.." && pwd)
cd "$here"
scripts/release.sh "$version"
rm -rf npm/binaries npm/platforms && mkdir -p npm/platforms
deps=""
for target in darwin-arm64 darwin-x64 linux-x64 linux-arm64 windows-x64; do
  name=manina-$target
  dir=npm/platforms/$name
  mkdir -p "$dir"
  if [ -f "dist/$version/$name.zip" ]; then unzip -q "dist/$version/$name.zip" -d npm/platforms/tmp; else mkdir -p npm/platforms/tmp && tar -C npm/platforms/tmp -xzf "dist/$version/$name.tar.gz"; fi
  cp -R npm/platforms/tmp/"$name"/. "$dir"/ && rm -rf npm/platforms/tmp
  os=${target%-*}; [ "$os" = windows ] && os=win32
  cat > "$dir/package.json" <<JSON
{
  "name": "$name",
  "version": "$version",
  "description": "The Manina CLI program for ${target}. Install \"manina\" instead.",
  "license": "MIT",
  "os": ["$os"],
  "cpu": ["${target#*-}"],
  "preferUnplugged": true
}
JSON
  (cd "$dir" && npm pack --pack-destination .. >/dev/null)
  deps="$deps\"$name\": \"$version\","
done
node -e '
const fs = require("fs"); const p = "npm/package.json"; const j = JSON.parse(fs.readFileSync(p, "utf8"));
j.files = ["bin/", "README.md", "LICENSE"];
j.optionalDependencies = Object.fromEntries(process.argv[1].split(",").filter(Boolean).map(d => d.replace(/"/g, "").split(": ")));
fs.writeFileSync(p, JSON.stringify(j, null, 2) + "\n");' "$deps"
cp README.md npm/README.md
cp LICENSE npm/LICENSE
(cd npm && npm pack)
ls -la npm/platforms/*.tgz npm/manina-"$version".tgz
