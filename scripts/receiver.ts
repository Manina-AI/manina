// What a package with the AirPlay receiver says about it: where its source is (native/SOURCE.receiver), and the
// licences of the libraries linked into it (added to THIRD_PARTY_LICENSES.txt). The receiver is GPL-3.0; its source
// for each release is the tag vVERSION of SOURCE_REPO, which has the files of native/airplay as they were built.

import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"

export const SOURCE_REPO = "https://github.com/Manina-AI/manina-airplay-receiver"
/** The files of native/airplay that the source repository holds at each tag, as they are here. */
export const SOURCE_FILES = ["CMakeLists.txt", "LICENSE", "peer.patch", "receiver.c"]

const root = resolve(import.meta.dir, "..")
const airplay = join(root, "native", "airplay")
const RULE = "-".repeat(78)

/** The libraries the receiver links statically, by name: its notice in third-party-licenses/receiver/, and its licence. */
const LIBRARIES = [
  { name: "libplist", notice: "libplist.txt", license: "LGPL-2.1-or-later" },
  { name: "OpenSSL", notice: "openssl.txt", license: "Apache-2.0" },
  { name: "llhttp", notice: "llhttp.txt", license: "MIT" },
] as const

/** The versions native/build.sh read back from CMake, from its receiver.libraries: "libplist 2.8.1" per line. */
export function linked(text: string): Record<string, string> {
  const versions: Record<string, string> = {}
  for (const line of text.split("\n")) {
    const [name, version] = line.trim().split(/\s+/)
    if (name && version) versions[name] = version
  }
  for (const name of ["libplist", "OpenSSL"]) if (!versions[name]) throw new Error(`receiver.libraries names no ${name} version`)
  return versions
}

/** UxPlay's commit and the SHA-256 of its archive, as CMakeLists.txt pins them. */
function uxplay(cmake: string): { commit: string; sha256: string } {
  const commit = /FDH2\/UxPlay\/tar\.gz\/([0-9a-f]{40})/.exec(cmake)?.[1]
  const sha256 = /URL_HASH SHA256=([0-9a-f]{64})/.exec(cmake)?.[1]
  if (!commit || !sha256) throw new Error("native/airplay/CMakeLists.txt pins no UxPlay commit")
  return { commit, sha256 }
}

/** native/SOURCE.receiver: where the receiver's source is, for this version, and how to tell it is the one. */
export function sourceNotice(version: string, versions: Record<string, string>, commit?: string, dir = airplay): string {
  const tag = `v${version}`
  const sums = SOURCE_FILES.map((file) => `  ${createHash("sha256").update(readFileSync(join(dir, file))).digest("hex")}  ${file}`)
  const ux = uxplay(readFileSync(join(dir, "CMakeLists.txt"), "utf8"))
  return [
    "The AirPlay receiver",
    "====================",
    "",
    "native/receiver is free software under the GNU General Public License, version 3 (native/LICENSE.receiver).",
    "It is a program of its own, which Manina starts and talks to over a pipe; the rest of Manina is under its own",
    "licence (LICENSE).",
    "",
    `Its complete source, as built for Manina ${version}, is the tag ${tag} of`,
    "",
    `  ${SOURCE_REPO}/tree/${tag}`,
    `  git clone --branch ${tag} ${SOURCE_REPO}.git`,
    "",
    `The tag holds these files (SHA-256), the ones this receiver was built from${commit ? ` (Manina commit ${commit}, native/airplay)` : ""}:`,
    "",
    ...sums,
    "",
    `CMakeLists.txt downloads UxPlay at commit ${ux.commit}`,
    `(https://github.com/FDH2/UxPlay/tree/${ux.commit}, archive SHA-256 ${ux.sha256}),`,
    "applies peer.patch, and builds UxPlay's lib/ and receiver.c. The tag's README says how to build it.",
    "",
    "Linked in statically (their licences are in THIRD_PARTY_LICENSES.txt):",
    "",
    `  libplist ${versions.libplist} (LGPL-2.1-or-later)  https://github.com/libimobiledevice/libplist/releases/tag/${versions.libplist}`,
    `  OpenSSL ${versions.OpenSSL} (Apache-2.0)  https://github.com/openssl/openssl/releases/tag/openssl-${versions.OpenSSL}`,
    "  llhttp, as UxPlay carries it in lib/llhttp (MIT)",
    "",
    "To use a modified libplist with this receiver, build it from the source above with that library (the tag's",
    "README says how) and put the result in place of native/receiver.",
    "",
  ].join("\n")
}

/** The part of THIRD_PARTY_LICENSES.txt for the libraries linked into the receiver, in the archives that carry it. */
export function receiverNotices(versions: Record<string, string>): string {
  const parts = LIBRARIES.map(({ name, notice, license }) => {
    const text = readFileSync(join(root, "third-party-licenses", "receiver", notice), "utf8").trim()
    return `${name}${versions[name] ? ` ${versions[name]}` : ""} (${license}), linked into native/receiver\n\n${text}`
  })
  return `The AirPlay receiver (native/receiver, GPL-3.0, see native/SOURCE.receiver) includes the following software.\n\n${RULE}\n${parts.join(`\n\n${RULE}\n`)}\n`
}
