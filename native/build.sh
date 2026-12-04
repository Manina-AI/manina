#!/bin/bash
# Build the macOS helpers into .build/native:
#   receiver                                   the AirPlay receiver (GPL-3.0, its own program)
#   receiver.libraries                         the libplist and OpenSSL versions linked into it, read from them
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
# Makefiles whatever CMAKE_GENERATOR says: the check below reads the link command from their link.txt, which Ninja does
# not write. A tree made with another generator is made again.
generator="Unix Makefiles"
grep -qx "CMAKE_GENERATOR:INTERNAL=$generator" "$tree/CMakeCache.txt" 2>/dev/null || rm -rf "$tree"
cmake -S native/airplay -B "$tree" -G "$generator" -DCMAKE_BUILD_TYPE=Release >/dev/null
cmake --build "$tree" -j 4 >/dev/null
cp "$tree/receiver" "$out/receiver.new"
mv -f "$out/receiver.new" "$out/receiver"
# The libraries it links statically, for native/SOURCE.receiver and THIRD_PARTY_LICENSES.txt (scripts/receiver.ts):
# "NAME LINKED HEADERS" per line. LINKED is asked of the static library the receiver's link command names (-DLIBPLIST
# and -DLIBCRYPTO replace them), by a program linked with that file; HEADERS is the version pkg-config found, whose
# headers the receiver was compiled with. A package is made only when the two agree; the receiver itself is built
# either way.
cache="$tree/CMakeCache.txt"
: > "$out/receiver.libraries"
for library in "libplist LIBPLIST PLIST libplist_version()" "OpenSSL LIBCRYPTO OPENSSL OpenSSL_version(0)"; do
    read -r name variable module call <<< "$library"
    file=$(sed -n "s/^$variable:[A-Z]*=//p" "$cache")
    headers=$(sed -n "s/^${module}_VERSION:INTERNAL=//p" "$cache")
    if [ -z "$file" ] || ! grep -qF " $file" "$tree/CMakeFiles/receiver.dir/link.txt"; then
        echo "warning: the receiver's link command names no $variable library ($file)" >&2
        continue
    fi
    printf '#include <stdio.h>\nconst char *libplist_version(void);\nconst char *OpenSSL_version(int);\nint main(void) { puts(%s); return 0; }\n' \
        "$call" > "$tree/version.c"
    if ! cc "$tree/version.c" -o "$tree/version" "$file" 2>/dev/null; then
        echo "warning: no $name version could be read from $file" >&2
        continue
    fi
    linked=$("$tree/version" | sed -e 's/^OpenSSL //' -e 's/ .*//')
    [ "$linked" = "$headers" ] || echo "warning: $file is $name $linked, but the receiver was compiled with the headers of $headers" >&2
    echo "$name $linked $headers" >> "$out/receiver.libraries"
done
echo "built $out/receiver"

app="$out/Manina.app"
mkdir -p "$app/Contents/MacOS"
cp native/macos/Info.plist "$app/Contents/Info.plist"
# The plist is also inside the binary: Bluetooth permission is asked for by what it says.
swiftc -O native/macos/*.swift -o "$app/Contents/MacOS/manina-helper" \
    -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker native/macos/Info.plist
codesign --force --sign "${SIGN:--}" "$app"
echo "built $app"
