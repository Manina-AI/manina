#!/bin/sh
# Builds h264.wasm from h264.c and minih264 (CC0), which is fetched at a fixed commit and checked. Needs zig
# (0.16 built the one kept here) and curl. Run it after changing h264.c, and commit the h264.wasm it writes.
set -eu
cd "$(dirname "$0")"
COMMIT=5d2b0058143ae225a7eb9664bba1f7324ab4a098
SUM=2e1741fd7eebd067d44410d089f7616f7283766fe79304d202a6ee94a4f7d365
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
curl -fsSL -o "$work/minih264e.h" "https://raw.githubusercontent.com/lieff/minih264/$COMMIT/minih264e.h"
echo "$SUM  $work/minih264e.h" | shasum -a 256 -c - >/dev/null
zig cc -target wasm32-wasi -mexec-model=reactor -O3 -msimd128 -DNDEBUG -I "$work" -o h264.wasm h264.c
echo "built $(wc -c < h264.wasm | tr -d ' ') bytes: h264.wasm"
