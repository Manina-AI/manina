// Releases made up for the installer's and `manina update`'s tests, served from the test's own process: each
// version's archive holds a program (a small sh script) that says it is that version, or another one for a liar.
// /vVERSION/FILE is a release's file; /latest answers as github.com/…/releases/latest does, with a redirect to the
// tag of `latest`; /latest/download/FILE is the latest release's file; /no-stable answers as it does with none.
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const system = { darwin: "darwin", linux: "linux", win32: "windows" }[process.platform as string] ?? process.platform
export const NAME = `manina-${system}-${process.arch}`
export const ARCHIVE = `${NAME}.tar.gz`

/**
 * A program that says `says` for `version` (plain and --json), and then exits with `exit` (with an error on stderr
 * when it is not 0), noting in $PROBE_LOG whether usage stats were off for it; for anything else it prints what it
 * was given and the install it was started from.
 */
export function program(says: string, exit = 0): string {
  return `#!/bin/sh
if [ "$1" = version ]; then
  [ -z "$PROBE_LOG" ] || echo "telemetry=$MANINA_TELEMETRY" >>"$PROBE_LOG"
  if [ "$2" = --json ]; then echo '{"status":"ok","data":{"version":"${says}"}}'; else echo "manina ${says}"; fi
  [ ${exit} = 0 ] || echo "error while loading shared libraries: libfoo.so.1" >&2
  exit ${exit}
fi
echo "${says} $* root=$MANINA_MANAGED_INSTALL_ROOT"
`
}

/** `liars`: versions whose program says another; `broken`: versions whose program says its version, then fails. */
export async function fakeReleases(dir: string, versions: string[], liars: Record<string, string> = {}, broken: string[] = []) {
  const how = { latest: versions.at(-1)!, badSums: new Set<string>(), requests: [] as string[], onArchive: (_version: string) => {} }
  // This computer's, and Linux arm64's for an installer told by a made-up uname that it runs there (the program is
  // a sh script: it runs here all the same).
  const names = [...new Set([NAME, "manina-linux-arm64"])]
  for (const version of [...versions, ...Object.keys(liars), ...broken]) {
    for (const name of names) {
      const build = join(dir, version, "build", name)
      mkdirSync(join(build, "native"), { recursive: true })
      writeFileSync(join(build, "native", "helper"), version)
      writeFileSync(join(build, "manina"), program(liars[version] ?? version, broken.includes(version) ? 3 : 0))
      chmodSync(join(build, "manina"), 0o755)
      await Bun.spawn(["tar", "-czf", join(dir, version, `${name}.tar.gz`), "-C", join(dir, version, "build"), name]).exited
    }
  }
  const file = (version: string, name: string) => {
    if (!existsSync(join(dir, version, ARCHIVE))) return new Response("", { status: 404 })
    if (name === "SHA256SUMS") {
      const sum = (archive: string) => (how.badSums.has(version) ? "0".repeat(64) : createHash("sha256").update(readFileSync(join(dir, version, archive))).digest("hex"))
      return new Response(names.map((n) => `${sum(`${n}.tar.gz`)}  ${n}.tar.gz\n`).join(""))
    }
    if (!names.some((n) => name === `${n}.tar.gz`)) return new Response("", { status: 404 })
    how.onArchive(version)
    return new Response(Bun.file(join(dir, version, name)))
  }
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const path = new URL(req.url).pathname
      how.requests.push(path)
      if (path === "/latest") return new Response(null, { status: 302, headers: { Location: `https://github.com/Manina-AI/manina/releases/tag/v${how.latest}` } })
      // As github.com answers while there is no stable release.
      if (path === "/no-stable") return new Response(null, { status: 302, headers: { Location: "https://github.com/Manina-AI/manina/releases" } })
      const latest = /^\/latest\/download\/([^/]+)$/.exec(path)
      if (latest) return file(how.latest, latest[1]!)
      const tagged = /^\/v([^/]+)\/([^/]+)$/.exec(path)
      if (tagged) return file(tagged[1]!, tagged[2]!)
      return new Response("", { status: 404 })
    },
  })
  return { server, url: server.url.href.replace(/\/$/, ""), how }
}
