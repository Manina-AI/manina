# The AirPlay receiver

Manina's AirPlay mirroring receiver: a small program (`receiver.c`) over the library of
[UxPlay](https://github.com/FDH2/UxPlay). An iPhone mirrors its screen to it; it passes the video and what happens
to the program that started it, over a pipe. Manina starts it as a program of its own and talks to it only through
that pipe; what it reads and writes is in
[docs/native-programs.md](https://github.com/Manina-AI/manina/blob/main/docs/native-programs.md#the-receiver).

Its source is this directory, `native/airplay/` of [Manina-AI/manina](https://github.com/Manina-AI/manina). The
receiver in a release's Mac archives was built from this directory at the release's tag `vX.Y.Z`, and the release's
page attaches these files with the UxPlay archive they build, as `manina-receiver-source-X.Y.Z.tar.gz`.

| File | |
|---|---|
| `receiver.c` | the program |
| `CMakeLists.txt` | downloads UxPlay at a pinned commit, checks the archive's SHA-256, patches and builds it |
| `peer.patch` | Manina's changes to UxPlay's library |
| `LICENSE` | GPL-3.0 |

## Licence

The receiver is free software under the GNU General Public License, version 3 ([LICENSE](LICENSE)). UxPlay's
library, which it is built from, is under GPL-3.0-or-later and LGPL-2.1-or-later, and includes csrp (MIT) and llhttp
(MIT). It links libplist (LGPL-2.1-or-later) and OpenSSL (Apache-2.0) statically. The rest of Manina is under its own
licence.

## Build it

On macOS, with the Xcode Command Line Tools and Homebrew, from this directory (CMake downloads UxPlay, so this
needs the network):

```sh
brew install cmake pkg-config openssl libplist
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build -j 4
```

The program is `build/receiver`. In a Mac archive of Manina it goes in place of `native/receiver`.

To link a modified libplist or OpenSSL, build it and name its static library to CMake:

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release \
    -DLIBPLIST=/path/to/libplist-2.0.a -DLIBCRYPTO=/path/to/libcrypto.a
cmake --build build -j 4
```

The headers are those of the version pkg-config finds: on macOS UxPlay's `lib/CMakeLists.txt` looks in
`/usr/local/lib/pkgconfig` first, then in Homebrew's, so a library of another version than Homebrew's needs its
`.pc` file in `/usr/local/lib/pkgconfig`.

Without the network, from the UxPlay archive in `manina-receiver-source-X.Y.Z.tar.gz` (its name ends in the
commit `CMakeLists.txt` pins):

```sh
mkdir uxplay && tar -xzf UxPlay-COMMIT.tar.gz -C uxplay --strip-components 1
(cd uxplay && patch -p1 -i ../peer.patch)
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release -DFETCHCONTENT_SOURCE_DIR_UX="$PWD/uxplay"
cmake --build build -j 4
```

UxPlay is built for any CPU of its architecture; `-DNO_MARCH_NATIVE=OFF` builds it for this one only.
