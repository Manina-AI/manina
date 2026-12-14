#!/bin/bash
# Build what the AirPlay receiver links statically on a Mac, OpenSSL and libplist, from their source at the versions
# pinned here, for one architecture (arm64 or x86_64), into a prefix:
#   native/deps.sh x86_64 .build/deps-x86_64
# Then ARCH=x86_64 DEPS=.build/deps-x86_64 native/build.sh links them. The release builds both Macs' this way, for
# its oldest macOS (MACOSX_DEPLOYMENT_TARGET): Homebrew's bottles are built for the Mac they are installed on, and it
# has no Intel ones. It caches the prefix by this file. Needs the Xcode Command Line Tools, Perl and the network.
# MACOSX_DEPLOYMENT_TARGET defaults to this Mac's macOS (major.0), as for the helpers.
set -eu
OPENSSL=4.1.1
OPENSSL_SHA256=cb6a1080edd2f71fd0cf785d57df479fe67998aa166151f407cb50e50db8fc62
LIBPLIST=2.8.1
LIBPLIST_SHA256=2a1792e5820e1657c173735fde75baeebd6dd967d2ac47be1e3891ddc64ebefa

[ $# -eq 2 ] || { echo "usage: native/deps.sh arm64|x86_64 PREFIX"; exit 1; }
arch=$1
case "$arch" in
    arm64|x86_64) ;;
    *) echo "unknown architecture $arch: arm64 or x86_64"; exit 1 ;;
esac
mkdir -p "$2"
prefix=$(cd "$2" && pwd)
export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-$(sw_vers -productVersion | cut -d. -f1).0}"
jobs=$(sysctl -n hw.ncpu)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

fetch() { # URL SHA256: unpacked into $work
    curl -fsSL --retry 3 "$1" -o "$work/archive"
    echo "$2  $work/archive" | shasum -a 256 -c - >/dev/null
    tar -xf "$work/archive" -C "$work"
}

fetch "https://github.com/openssl/openssl/releases/download/openssl-$OPENSSL/openssl-$OPENSSL.tar.gz" "$OPENSSL_SHA256"
(
    cd "$work/openssl-$OPENSSL"
    ./Configure "darwin64-$arch" no-shared no-tests no-docs --prefix="$prefix" --openssldir="$prefix/ssl" --libdir=lib >/dev/null
    make -j "$jobs" build_sw >/dev/null
    make install_sw >/dev/null
)
echo "built OpenSSL $OPENSSL for $arch"

fetch "https://github.com/libimobiledevice/libplist/releases/download/$LIBPLIST/libplist-$LIBPLIST.tar.bz2" "$LIBPLIST_SHA256"
(
    cd "$work/libplist-$LIBPLIST"
    ./configure --host="$arch-apple-darwin" --prefix="$prefix" --disable-shared --enable-static \
        --without-cython --without-tools --without-tests CC="clang -arch $arch" CXX="clang++ -arch $arch" >/dev/null
    make -j "$jobs" >/dev/null
    make install >/dev/null
)
echo "built libplist $LIBPLIST for $arch"
lipo -info "$prefix/lib/libcrypto.a" "$prefix/lib/libplist-2.0.a"
