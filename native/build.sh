#!/bin/bash
# Build the macOS helpers into .build/native:
#   receiver                                   the AirPlay receiver (GPL-3.0, its own program)
#   receiver.libraries                         the libplist and OpenSSL versions linked into it
#   Manina.app/Contents/MacOS/manina-helper    Bluetooth keyboard and pointer, video decoding, OCR
# Needs Xcode Command Line Tools, cmake and pkg-config, and OpenSSL and libplist from Homebrew.
# SIGN names the signing identity (default "-": signed for this computer only).
set -eu
cd "$(dirname "$0")/.."
[ "$(uname)" = Darwin ] || { echo "The helpers are for macOS."; exit 1; }
for tool in swiftc cmake pkg-config; do
    command -v "$tool" >/dev/null || { echo "Missing $tool: brew install cmake pkg-config openssl libplist"; exit 1; }
done
out=.build/native
mkdir -p "$out"
# A changed patch needs a fresh source tree.
revision=$(shasum -a 256 native/airplay/peer.patch | cut -c1-12)
tree=".build/airplay-$revision"
cmake -S native/airplay -B "$tree" -DCMAKE_BUILD_TYPE=Release >/dev/null
cmake --build "$tree" -j 4 >/dev/null
cp "$tree/receiver" "$out/receiver.new"
mv -f "$out/receiver.new" "$out/receiver"
# The libraries it links statically, as CMake found them: a release names them in native/SOURCE.receiver and
# THIRD_PARTY_LICENSES.txt (scripts/receiver.ts).
grep -E '^(PLIST|OPENSSL)_VERSION:INTERNAL=' "$tree/CMakeCache.txt" | sed -e 's/^PLIST/libplist/' -e 's/^OPENSSL/OpenSSL/' \
    -e 's/_VERSION:INTERNAL=/ /' > "$out/receiver.libraries"
echo "built $out/receiver"

app="$out/Manina.app"
mkdir -p "$app/Contents/MacOS"
cp native/macos/Info.plist "$app/Contents/Info.plist"
# The plist is also inside the binary: Bluetooth permission is asked for by what it says.
swiftc -O native/macos/*.swift -o "$app/Contents/MacOS/manina-helper" \
    -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker native/macos/Info.plist
codesign --force --sign "${SIGN:--}" "$app"
echo "built $app"
