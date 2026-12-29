#!/bin/bash
# Build the helpers for this computer into .build/native:
#   receiver[.exe]                             the AirPlay receiver (GPL-3.0, its own program)
#   receiver.libraries                         the libplist and OpenSSL versions linked into it, read from them
#   Manina.app/Contents/MacOS/manina-helper    on a Mac: Bluetooth keyboard and pointer, video decoding, OCR
#   manina-receive-usb                        on a Mac: read a shared document from an iPhone
#   manina-helper.exe                          on Windows: the same
# On a Mac: Xcode Command Line Tools, cmake and pkg-config, and OpenSSL and libplist from Homebrew. SIGN names the
# signing identity (default "-": signed for this computer only). ARCH (arm64 or x86_64) builds them for that
# architecture instead of this Mac's, into .build/native-ARCH; DEPS names a prefix with OpenSSL and libplist built for
# it (native/deps.sh), which another architecture needs: Homebrew's are this Mac's.
# On Windows: run it in an MSYS2 UCRT64 shell with the .NET 8 SDK on PATH, after
#   pacman -S make mingw-w64-ucrt-x86_64-{gcc,cmake,pkgconf,openssl,libplist}
set -eu
cd "$(dirname "$0")/.."
case "$(uname -s)" in
    Darwin) system=macos exe="" generator="Unix Makefiles" crypto=LIBCRYPTO extra="" tools="swiftc cmake pkg-config"
        install="brew install cmake pkg-config openssl libplist" ;;
    MINGW64*|UCRT64*|MSYS*) system=windows exe=.exe generator="MSYS Makefiles" crypto=LIB_EAY
        extra="-lbcrypt -lws2_32 -lcrypt32 -luser32 -ladvapi32" tools="dotnet cmake make pkg-config cc"
        install="pacman -S make mingw-w64-ucrt-x86_64-{gcc,cmake,pkgconf,openssl,libplist}, and the .NET 8 SDK" ;;
    *) echo "The helpers are for macOS and Windows."; exit 1 ;;
esac
for tool in $tools; do
    command -v "$tool" >/dev/null || { echo "Missing $tool: $install"; exit 1; }
done
out=.build/native
# A changed patch needs a fresh source tree.
revision=$({ command -v shasum >/dev/null && shasum -a 256 || sha256sum; } < native/airplay/peer.patch | cut -c1-12)
tree=".build/airplay-$revision"
# The oldest macOS the helpers run on: MACOSX_DEPLOYMENT_TARGET, or this Mac's own (major.0). The release builds them
# for macOS 13.0, the oldest the main program (Bun's runtime) runs on, with OpenSSL and libplist from native/deps.sh
# built for the same: Homebrew's are built for the Mac they were installed on.
# Another architecture than this Mac's: its own output and tree, and the compilers told which.
cmake_args=() cc_args=() swift_args=()
if [ "$system" = macos ]; then
    minos="${MACOSX_DEPLOYMENT_TARGET:-$(sw_vers -productVersion | cut -d. -f1).0}"
    arch="${ARCH:-$(uname -m)}"
    cmake_args=(-DCMAKE_OSX_DEPLOYMENT_TARGET="$minos")
    cc_args=(-mmacosx-version-min="$minos")
    swift_args=(-target "$arch-apple-macos$minos")
    if [ "$arch" != "$(uname -m)" ]; then
        [ -n "${DEPS:-}" ] || { echo "ARCH=$ARCH needs DEPS: OpenSSL and libplist built for $ARCH (native/deps.sh)"; exit 1; }
        out=".build/native-$ARCH" tree="$tree-$ARCH"
        cmake_args+=(-DCMAKE_OSX_ARCHITECTURES="$ARCH")
        cc_args+=(-arch "$ARCH")
    fi
fi
mkdir -p "$out"
if [ "$system" = macos ] && [ -n "${DEPS:-}" ]; then
    deps=$(cd "$DEPS" && pwd)
    # pkg-config (the headers and versions) sees only DEPS: UxPlay's lib/CMakeLists.txt sets PKG_CONFIG_PATH to
    # Homebrew's directories itself.
    printf '#!/bin/sh\nPKG_CONFIG_PATH= PKG_CONFIG_LIBDIR="%s/lib/pkgconfig" exec "%s" "$@"\n' "$deps" "$(command -v pkg-config)" > "$tree.pkg-config"
    chmod +x "$tree.pkg-config"
    cmake_args+=(-DPKG_CONFIG_EXECUTABLE="$PWD/$tree.pkg-config" -DLIBPLIST="$deps/lib/libplist-2.0.a" -DLIBCRYPTO="$deps/lib/libcrypto.a")
fi
# Makefiles whatever CMAKE_GENERATOR says: the check below reads the link command from their link.txt, which Ninja does
# not write. A tree made with another generator is made again.
grep -qx "CMAKE_GENERATOR:INTERNAL=$generator" "$tree/CMakeCache.txt" 2>/dev/null || rm -rf "$tree"
cmake -S native/airplay -B "$tree" -G "$generator" -DCMAKE_BUILD_TYPE=Release ${cmake_args[@]+"${cmake_args[@]}"} >/dev/null
cmake --build "$tree" -j 4 >/dev/null
cp "$tree/receiver$exe" "$out/receiver.new"
mv -f "$out/receiver.new" "$out/receiver$exe"
# The libraries it links statically, for native/SOURCE.receiver and THIRD_PARTY_LICENSES.txt (scripts/receiver.ts):
# "NAME LINKED HEADERS" per line. LINKED is asked of the static library the receiver's link command names (-DLIBPLIST
# and -DLIBCRYPTO replace them), by a program linked with that file; HEADERS is the version pkg-config found, whose
# headers the receiver was compiled with. A package is made only when the two agree; the receiver itself is built
# either way.
cache="$tree/CMakeCache.txt"
# MSYS Makefiles (Windows) write the link command into build.make, with the libraries it links as its dependencies.
link="$tree/CMakeFiles/receiver.dir/link.txt"
[ -f "$link" ] || link="$tree/CMakeFiles/receiver.dir/build.make"
: > "$out/receiver.libraries"
for library in "libplist LIBPLIST PLIST libplist_version()" "OpenSSL $crypto OPENSSL OpenSSL_version(0)"; do
    read -r name variable module call <<< "$library"
    file=$(sed -n "s/^$variable:[A-Z]*=//p" "$cache")
    headers=$(sed -n "s/^${module}_VERSION:INTERNAL=//p" "$cache")
    # CMake's own FindOpenSSL (Windows) keeps the version only in its message details: [...][v4.1.1(1.1.1)]
    [ -n "$headers" ] || headers=$(sed -n "s/^FIND_PACKAGE_MESSAGE_DETAILS_OpenSSL:INTERNAL=.*\[v\([0-9.]*\).*/\1/p" "$cache")
    if [ -z "$file" ] || ! grep -qF " $file" "$link"; then
        echo "warning: the receiver's link command names no $variable library ($file)" >&2
        continue
    fi
    printf '#include <stdio.h>\nconst char *libplist_version(void);\nconst char *OpenSSL_version(int);\nint main(void) { puts(%s); return 0; }\n' \
        "$call" > "$tree/version.c"
    # shellcheck disable=SC2086 # the system libraries a static OpenSSL needs on Windows, one word each
    if ! cc ${cc_args[@]+"${cc_args[@]}"} "$tree/version.c" -o "$tree/version" "$file" $extra 2>/dev/null; then
        echo "warning: no $name version could be read from $file" >&2
        continue
    fi
    # (another architecture's runs under Rosetta)
    linked=$("$tree/version" | sed -e 's/^OpenSSL //' -e 's/ .*//')
    [ "$linked" = "$headers" ] || echo "warning: $file is $name $linked, but the receiver was compiled with the headers of $headers" >&2
    echo "$name $linked $headers" >> "$out/receiver.libraries"
done
echo "built $out/receiver$exe"

if [ "$system" = windows ]; then
    # One manina-helper.exe with the .NET runtime in it: nothing to install beside it.
    dotnet publish native/windows -c Release -o "$out" --nologo -v quiet
    echo "built $out/manina-helper.exe"
    exit 0
fi
app="$out/Manina.app"
mkdir -p "$app/Contents/MacOS"
cp native/macos/Info.plist "$app/Contents/Info.plist"
# The plist is also inside the binary: Bluetooth permission is asked for by what it says.
swiftc -O ${swift_args[@]+"${swift_args[@]}"} native/macos/*.swift -o "$app/Contents/MacOS/manina-helper" \
    -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker native/macos/Info.plist
codesign --force --sign "${SIGN:--}" "$app"
echo "built $app"

# Keep MobileDevice in its own process. Only an explicit USB transfer loads the system framework.
reader="$out/manina-receive-usb"
clang -arch "$arch" -mmacosx-version-min="$minos" -fobjc-arc -framework Foundation \
    -F/Library/Apple/System/Library/PrivateFrameworks -framework MobileDevice native/macos/receive-usb.m -o "$reader"
codesign --force --sign "${SIGN:--}" "$reader"
codesign --verify --strict "$reader"
echo "built $reader"
