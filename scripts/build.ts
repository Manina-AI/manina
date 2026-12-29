#!/usr/bin/env bun
// Build the programs for a release: one archive per platform in dist/VERSION/, and SHA256SUMS over them.
//   bun scripts/build.ts                    every target
//   bun scripts/build.ts darwin-arm64 ...   these targets
// The version is the one in package.json. On a Mac, the archive for that Mac's architecture also holds
// native/: the helpers an iPhone needs (the AirPlay receiver, under GPL-3.0 with its licence, SOURCE.receiver and its
// source in receiver-source/ beside it, and Manina.app), built by native/build.sh; its THIRD_PARTY_LICENSES.txt also
// has what is built into the receiver (scripts/receiver.ts). SOURCE.receiver names native/airplay/ at the release tag
// of this version only with MANINA_RELEASE=true, which the release workflow sets when it publishes that tag; otherwise
// it names the commit Git says, or an unknown one without Git. Only the archive with native/ asks Git, or needs OpenSSL
// 3.0 or later linked into the receiver (scripts/receiver.ts).
// MANINA_MAC_DEPS names a prefix with OpenSSL and libplist built for the target Mac's architecture (native/deps.sh): the
// receiver links those instead of Homebrew's, and with it a Mac builds the other Mac's helpers too. The release
// workflow builds both Macs that way, for its oldest macOS (MACOSX_DEPLOYMENT_TARGET), darwin-x64 on Apple Silicon.
// The release workflow runs this once per platform, on that platform (darwin-x64 on the darwin-arm64 runner, after it).

import { createHash } from "node:crypto"
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { notices } from "./notices.ts"
import { findOrigin, linked, receiverNotices, SOURCE_FILES, sourceNotice, type System } from "./receiver.ts"

const TARGETS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "windows-x64"]
const root = resolve(import.meta.dir, "..")
const version: string = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version
const targets = process.argv.slice(2).length ? process.argv.slice(2) : TARGETS
const host = `${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`
const out = join(root, "dist", version)
// On Windows a shell may put GNU tar (Git's) first on the PATH: the system's own is the one that knows zip.
const TAR = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar"

function run(command: string[], cwd = root, env: Record<string, string> = {}) {
  const done = Bun.spawnSync(command, { cwd, env: { ...process.env, ...env }, stdout: "inherit", stderr: "inherit" })
  if (done.exitCode !== 0) throw new Error(`${command.join(" ")} failed (${done.exitCode})`)
}

for (const target of targets) if (!TARGETS.includes(target)) throw new Error(`unknown target ${target}: ${TARGETS.join(", ")}`)
// The helpers are built for the computer the build runs on, Mac or Windows (in an MSYS2 UCRT64 shell there).
const system: System | undefined = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : undefined
const MAC_ARCH: Record<string, string> = { "darwin-arm64": "arm64", "darwin-x64": "x86_64" }
const macDeps = system === "macos" ? process.env.MANINA_MAC_DEPS || undefined : undefined
// Where each target's helpers are built (native/build.sh), and the libraries linked into its receiver, for what the
// archive says about it.
const helpers = new Map<string, { dir: string; libraries: Record<string, string> }>()
for (const target of targets) {
  const cross = target !== host
  if (!system || (cross && !(macDeps && target in MAC_ARCH))) continue
  const env: Record<string, string> = cross ? { ARCH: MAC_ARCH[target]!, DEPS: macDeps! } : macDeps ? { DEPS: macDeps } : {}
  run(system === "windows" ? ["bash", "native/build.sh"] : [join(root, "native", "build.sh")], root, env)
  const dir = join(root, ".build", cross ? `native-${MAC_ARCH[target]}` : "native")
  helpers.set(target, { dir, libraries: linked(readFileSync(join(dir, "receiver.libraries"), "utf8")) })
}

// The page for a browser is the same on every platform: built once, and each program carries its text.
run(["bun", join(root, "apps", "web", "build.ts")])
const pageMeta = join(root, "apps", "web", "dist", "meta.json")

mkdirSync(out, { recursive: true })
for (const target of targets) {
  const name = `manina-${target}`
  const windows = target.startsWith("windows")
  const dir = join(out, name)
  rmSync(dir, { recursive: true, force: true })
  // the release puts in the PostHog project key for anonymous usage stats (apps/cli/src/telemetry.ts)
  const stats = process.env.MANINA_TELEMETRY_KEY ? ["--define", `MANINA_TELEMETRY_KEY=${JSON.stringify(process.env.MANINA_TELEMETRY_KEY)}`] : []
  // The metafiles say which packages have code in the program and in the page it carries: their licences go with it.
  const metafile = join(out, name + ".meta.json")
  run(["bun", "build", "--compile", "--minify", ...stats, `--target=bun-${target}`, `--metafile=${metafile}`, "apps/cli/src/index.ts", "--outfile", join(dir, windows ? "manina.exe" : "manina")])
  cpSync(join(root, "LICENSE"), join(dir, "LICENSE"))
  cpSync(join(root, "LICENSES"), join(dir, "LICENSES"), { recursive: true })
  const built = helpers.get(target)
  const dotnet = built && system === "windows"
    ? "\nnative/manina-helper.exe includes the .NET runtime (MIT): its licence is native/dotnet.LICENSE.txt and the notices of what it includes native/dotnet.THIRD-PARTY-NOTICES.txt.\n"
    : ""
  const receiver = built ? `\n${receiverNotices(built.libraries, system)}${dotnet}` : ""
  writeFileSync(join(dir, "THIRD_PARTY_LICENSES.txt"), (await notices([metafile, pageMeta])) + receiver)
  rmSync(metafile)
  if (built) {
    const files = system === "windows"
      ? ["receiver.exe", "manina-helper.exe", "dotnet.LICENSE.txt", "dotnet.THIRD-PARTY-NOTICES.txt"]
      : ["receiver", "Manina.app", "manina-receive-usb"]
    for (const file of files) cpSync(join(built.dir, file), join(dir, "native", file), { recursive: true })
    cpSync(join(root, "native", "airplay", "LICENSE"), join(dir, "native", "LICENSE.receiver"))
    writeFileSync(join(dir, "native", "SOURCE.receiver"), sourceNotice(version, built.libraries, findOrigin(process.env.MANINA_RELEASE === "true"), undefined, system))
    for (const file of SOURCE_FILES) cpSync(join(root, "native", "airplay", file), join(dir, "native", "receiver-source", file))
  }
  if (built && target === "darwin-x64") {
    // Bun's signature covers its original runtime, and the Intel linker leaves the receiver unsigned.
    for (const file of ["manina", "native/receiver"]) run(["codesign", "--force", "--sign", "-", join(dir, file)])
  }
  const archive = name + (windows ? ".zip" : ".tar.gz")
  rmSync(join(out, archive), { force: true })
  // bsdtar (macOS, and Windows' own tar.exe) writes a zip by its name; GNU tar does not, so zip is used on Linux.
  if (windows && process.platform === "linux") run(["zip", "-qr", archive, name], out)
  else run([TAR, "-a", "-c", "-f", archive, name], out)
  rmSync(dir, { recursive: true, force: true })
  console.log(`built dist/${version}/${archive}`)
}

// Over every archive that is there: the release workflow writes it again over all platforms' archives.
const sums = readdirSync(out)
  .filter((file) => /\.(tar\.gz|zip)$/.test(file))
  .sort()
  .map((file) => `${createHash("sha256").update(readFileSync(join(out, file))).digest("hex")}  ${file}`)
writeFileSync(join(out, "SHA256SUMS"), sums.join("\n") + "\n")
