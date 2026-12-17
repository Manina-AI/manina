// What a package with the AirPlay receiver says about it: where its source is (native/SOURCE.receiver, with the
// source itself in native/receiver-source/), and the notices of what is built into it (added to
// THIRD_PARTY_LICENSES.txt). The receiver is GPL-3.0. Its source is native/airplay/ of this repository: a release's
// is that directory at the tag vVERSION of REPO, and the release's page has it with UxPlay's archive (the release
// workflow bundles it); a build that is not a release names no tag, only its commit.

import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"

export const REPO = "https://github.com/Manina-AI/manina"
export const RELEASES = `${REPO}/releases`
/** The files of native/airplay, all of them: what the receiver is built from and how (README.md), what
 * native/receiver-source/ holds, and what the release's source bundle holds besides UxPlay's archive. */
export const SOURCE_FILES = ["CMakeLists.txt", "LICENSE", "README.md", "gop.h", "peer.patch", "receiver.c"]

const root = resolve(import.meta.dir, "..")
const airplay = join(root, "native", "airplay")
const RULE = "-".repeat(78)

/** What is built into the receiver besides its own code: its notice in third-party-licenses/receiver/, its licence,
 * and whether it is a library linked from outside (with a version native/build.sh reads) or a part of UxPlay. */
const NOTICES = [
  { name: "UxPlay", notice: "uxplay.txt", license: "GPL-3.0-or-later and LGPL-2.1-or-later", how: "compiled into" },
  { name: "csrp", notice: "csrp.txt", license: "MIT", how: "compiled into" },
  { name: "llhttp", notice: "llhttp.txt", license: "MIT", how: "compiled into" },
  { name: "libplist", notice: "libplist.txt", license: "LGPL-2.1-or-later", how: "linked into" },
  { name: "OpenSSL", notice: "openssl.txt", license: "Apache-2.0", how: "linked into" },
  { name: "MinGW-w64 runtime", notice: "mingw-w64.txt", license: "ZPL-2.1, MIT and BSD-3-Clause", how: "linked into", only: "windows" },
] as const

/** The computer a receiver is built for: what it is called in a package, and how its source is built. */
export type System = "macos" | "windows"
export const RECEIVER: Record<System, string> = { macos: "native/receiver", windows: "native/receiver.exe" }
const LINKED = ["libplist", "OpenSSL"]

/** The versions in native/build.sh's receiver.libraries: "NAME LINKED HEADERS" per line, the version read from the
 * static library the receiver was linked with and the one its headers were. Both have to be there, and agree. OpenSSL
 * has to be 3.0 or later: before 3.0 it is under the OpenSSL and SSLeay licences, not Apache-2.0, and its tags are
 * named otherwise, so what a package says of it would be wrong. The receiver itself builds and links with it. */
export function linked(text: string): Record<string, string> {
  const versions: Record<string, string> = {}
  for (const line of text.split("\n")) {
    const [name, version, headers] = line.trim().split(/\s+/)
    if (!name || !version) continue
    if (version !== headers) throw new Error(`the receiver links ${name} ${version}, but was compiled with the headers of ${headers ?? "no version"}`)
    versions[name] = version
  }
  for (const name of LINKED) if (!versions[name]) throw new Error(`receiver.libraries names no ${name} version read from the library linked`)
  if (!/^([3-9]|\d{2,})\./.test(versions.OpenSSL!)) {
    throw new Error(`the receiver links OpenSSL ${versions.OpenSSL}: a package needs OpenSSL 3.0 or later (Apache-2.0); the receiver itself can still be built with it`)
  }
  return versions
}

/** UxPlay's commit and the SHA-256 of its archive, as CMakeLists.txt pins them. */
export function uxplay(cmake: string): { commit: string; url: string; sha256: string } {
  const url = /https:\/\/codeload\.github\.com\/FDH2\/UxPlay\/tar\.gz\/([0-9a-f]{40})/.exec(cmake)
  const sha256 = /URL_HASH SHA256=([0-9a-f]{64})/.exec(cmake)?.[1]
  if (!url?.[1] || !sha256) throw new Error("native/airplay/CMakeLists.txt pins no UxPlay commit")
  return { commit: url[1], url: url[0], sha256 }
}

/** Where a build's source is said to be. A release (the workflow, building the tag) names the tag of its version;
 * any other build names only the commit it was built from, and whether native/airplay had changes. */
export type Origin = { release: true } | { release: false; commit?: string; changed?: boolean }

/** The origin of a build, asked of Git only for a package with the receiver. Without Git, or outside a checkout, the
 * commit is unknown, which SOURCE.receiver says. */
export function findOrigin(release: boolean, git: (...args: string[]) => string = runGit): Origin {
  if (release) return { release: true }
  try {
    const commit = git("rev-parse", "HEAD")
    if (!commit) return { release: false }
    return { release: false, commit, changed: git("status", "--porcelain", "--", "native/airplay") !== "" }
  } catch {
    return { release: false }
  }
}

function runGit(...args: string[]): string {
  const done = Bun.spawnSync(["git", ...args], { cwd: root, stderr: "ignore" })
  return done.exitCode === 0 ? done.stdout.toString().trim() : ""
}

/** native/SOURCE.receiver: where the receiver's source is, how to tell it is the one, and how to build it. */
export function sourceNotice(version: string, versions: Record<string, string>, origin: Origin, dir = airplay, system: System = "macos"): string {
  const receiver = RECEIVER[system]
  const tag = `v${version}`
  const sums = SOURCE_FILES.map((file) => `  ${createHash("sha256").update(readFileSync(join(dir, file))).digest("hex")}  ${file}`)
  const ux = uxplay(readFileSync(join(dir, "CMakeLists.txt"), "utf8"))
  const where = origin.release
    ? [
        `This is the receiver of Manina ${version}. Its source is native/receiver-source/ beside it, and native/airplay/`,
        `of Manina at the tag ${tag}, which holds the same files:`,
        "",
        `  ${REPO}/tree/${tag}/native/airplay`,
        `  ${REPO}/archive/refs/tags/${tag}.tar.gz (all of Manina; the receiver is its native/airplay/)`,
        "",
        `The release's page has them with UxPlay's source, as manina-receiver-source-${version}.tar.gz:`,
        "",
        `  ${RELEASES}/tag/${tag}`,
      ]
    : [
        `This receiver is not from a release of Manina: no release tag holds its source. Its source is`,
        ...(origin.commit
          ? [`native/receiver-source/ beside it, native/airplay of Manina commit ${origin.commit}${origin.changed ? " with changes not committed" : ""}.`]
          : [
              "native/receiver-source/ beside it, native/airplay of Manina commit unknown (Git could not say which commit",
              "it was built from; the SHA-256 of the files below says which files they are).",
            ]),
        `Manina is ${REPO}.`,
      ]
  return [
    "The AirPlay receiver",
    "====================",
    "",
    `${receiver} is free software under the GNU General Public License, version 3 (native/LICENSE.receiver).`,
    "It is a program of its own, which Manina starts and talks to over a pipe; the rest of Manina is under its own",
    "licence (LICENSE).",
    "",
    ...where,
    "",
    "It was built from these files (SHA-256):",
    "",
    ...sums,
    "",
    `CMakeLists.txt downloads UxPlay at commit ${ux.commit} from`,
    `${ux.url} (archive SHA-256 ${ux.sha256}),`,
    "applies peer.patch, and builds UxPlay's lib/ and receiver.c.",
    "",
    "Linked in statically (their licences are in THIRD_PARTY_LICENSES.txt), as read from the libraries it was linked with:",
    "",
    `  libplist ${versions.libplist} (LGPL-2.1-or-later)  https://github.com/libimobiledevice/libplist/releases/tag/${versions.libplist}`,
    `  OpenSSL ${versions.OpenSSL} (Apache-2.0)  https://github.com/openssl/openssl/releases/tag/openssl-${versions.OpenSSL}`,
    "",
    ...(system === "windows" ? BUILD_WINDOWS : BUILD_MACOS),
    "",
  ].join("\n")
}

const BUILD_MACOS = [
  "To build it on macOS, with the Xcode Command Line Tools and Homebrew (CMake downloads UxPlay, so this needs the",
  "network), from the directory that holds native/ (in a checkout of Manina, name native/airplay in place of",
  "native/receiver-source; native/receiver-source/README.md says more):",
  "",
  "  brew install cmake pkg-config openssl libplist",
  "  cmake -S native/receiver-source -B build -DCMAKE_BUILD_TYPE=Release",
  "  cmake --build build -j 4",
  "",
  "and put build/receiver in place of native/receiver. To link a modified libplist or OpenSSL, build it and name its",
  "static library to CMake:",
  "",
  "  cmake -S native/receiver-source -B build -DCMAKE_BUILD_TYPE=Release \\",
  "      -DLIBPLIST=/path/to/libplist-2.0.a -DLIBCRYPTO=/path/to/libcrypto.a",
  "  cmake --build build -j 4",
  "",
  "The headers are those of the version pkg-config finds: on macOS UxPlay's lib/CMakeLists.txt looks in",
  "/usr/local/lib/pkgconfig first, then in Homebrew's, so a library of another version than Homebrew's needs its",
  ".pc file in /usr/local/lib/pkgconfig.",
]

const BUILD_WINDOWS = [
  "To build it on Windows, in an MSYS2 UCRT64 shell (https://www.msys2.org; CMake downloads UxPlay, so this needs the",
  "network), from the directory that holds native/ (in a checkout of Manina, name native/airplay in place of",
  "native/receiver-source; native/receiver-source/README.md says more):",
  "",
  "  pacman -S make mingw-w64-ucrt-x86_64-{gcc,cmake,pkgconf,openssl,libplist}",
  '  cmake -S native/receiver-source -B build -G "MSYS Makefiles" -DCMAKE_BUILD_TYPE=Release',
  "  cmake --build build -j 4",
  "",
  "and put build/receiver.exe in place of native/receiver.exe. To link a modified libplist or OpenSSL, build it and",
  "name its static library to CMake:",
  "",
  '  cmake -S native/receiver-source -B build -G "MSYS Makefiles" -DCMAKE_BUILD_TYPE=Release \\',
  "      -DLIBPLIST=/path/to/libplist-2.0.a -DLIB_EAY=/path/to/libcrypto.a -DOPENSSL_INCLUDE_DIR=/path/to/include",
  "  cmake --build build -j 4",
  "",
  "The headers are libplist's that pkg-config finds and OpenSSL's in OPENSSL_INCLUDE_DIR (MSYS2's by default).",
]

/** The part of THIRD_PARTY_LICENSES.txt for what is built into the receiver, in the archives that carry it. */
export function receiverNotices(versions: Record<string, string>, system: System = "macos"): string {
  const receiver = RECEIVER[system]
  const parts = NOTICES.filter((n) => !("only" in n) || n.only === system).map(({ name, notice, license, how }) => {
    const text = readFileSync(join(root, "third-party-licenses", "receiver", notice), "utf8").trim()
    const version = LINKED.includes(name) && versions[name] ? ` ${versions[name]}` : ""
    return `${name}${version} (${license}), ${how} ${receiver}\n\n${text}`
  })
  return `The AirPlay receiver (${receiver}, GPL-3.0, see native/SOURCE.receiver) includes the following software.\n\n${RULE}\n${parts.join(`\n\n${RULE}\n`)}\n`
}
