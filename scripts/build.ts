#!/usr/bin/env bun
// Build the programs for a release: one archive per platform in dist/VERSION/, and SHA256SUMS over them.
//   bun scripts/build.ts                    every target
//   bun scripts/build.ts darwin-arm64 ...   these targets
// The version is the one in package.json. On a Mac, the archive for that Mac's architecture also holds
// native/: the helpers an iPhone needs (the AirPlay receiver, under GPL-3.0 with its licence, SOURCE.receiver and its
// source in receiver-source/ beside it, and Manina.app), built by native/build.sh; its THIRD_PARTY_LICENSES.txt also
// has what is built into the receiver (scripts/receiver.ts). SOURCE.receiver names the release tag of this version
// only with MANINA_RELEASE=true, which the release workflow sets when it publishes, after checking that tag.
// The release workflow runs this once per platform, on that platform.

import { createHash } from "node:crypto"
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { notices } from "./notices.ts"
import { linked, type Origin, receiverNotices, SOURCE_FILES, sourceNotice } from "./receiver.ts"

const TARGETS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "windows-x64"]
const root = resolve(import.meta.dir, "..")
const version: string = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version
const targets = process.argv.slice(2).length ? process.argv.slice(2) : TARGETS
const host = `${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`
const out = join(root, "dist", version)
// On Windows a shell may put GNU tar (Git's) first on the PATH: the system's own is the one that knows zip.
const TAR = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar"

function run(command: string[], cwd = root) {
  const done = Bun.spawnSync(command, { cwd, stdout: "inherit", stderr: "inherit" })
  if (done.exitCode !== 0) throw new Error(`${command.join(" ")} failed (${done.exitCode})`)
}

for (const target of targets) if (!TARGETS.includes(target)) throw new Error(`unknown target ${target}: ${TARGETS.join(", ")}`)
const withHelpers = process.platform === "darwin" && targets.includes(host)
if (withHelpers) run([join(root, "native", "build.sh")])
// The libraries linked into the receiver, and where its source is said to be, for what the archive says about it.
const receiverLibraries = withHelpers ? linked(readFileSync(join(root, ".build", "native", "receiver.libraries"), "utf8")) : {}
const git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: root }).stdout.toString().trim()
const origin: Origin = process.env.MANINA_RELEASE === "true"
  ? { release: true }
  : { release: false, commit: git("rev-parse", "HEAD") || undefined, changed: git("status", "--porcelain", "--", "native/airplay") !== "" }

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
  const helpers = withHelpers && target === host
  const receiver = helpers ? `\n${receiverNotices(receiverLibraries)}` : ""
  writeFileSync(join(dir, "THIRD_PARTY_LICENSES.txt"), (await notices([metafile, pageMeta])) + receiver)
  rmSync(metafile)
  if (helpers) {
    cpSync(join(root, ".build", "native", "receiver"), join(dir, "native", "receiver"))
    cpSync(join(root, ".build", "native", "Manina.app"), join(dir, "native", "Manina.app"), { recursive: true })
    cpSync(join(root, "native", "airplay", "LICENSE"), join(dir, "native", "LICENSE.receiver"))
    writeFileSync(join(dir, "native", "SOURCE.receiver"), sourceNotice(version, receiverLibraries, origin))
    for (const file of SOURCE_FILES) cpSync(join(root, "native", "airplay", file), join(dir, "native", "receiver-source", file))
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
