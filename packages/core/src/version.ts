import pkg from "../package.json" with { type: "json" }

/** The version every package in this repo is released as. */
export const VERSION: string = pkg.version

/**
 * The oldest macOS Manina runs on. Bun's runtime, and with it the program, is built for macOS 13.0, and the release
 * builds the helpers for the same (MACOSX_DEPLOYMENT_TARGET in .github/workflows/release.yml). install.sh and
 * npm/bin/manina.js check it too, before they download anything.
 */
export const MACOS_MIN = 13

/** A version as semver: major, minor, patch, then the prerelease, if any. */
const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

/** -1, 0 or 1 as `a` is older than, the same as or newer than `b`, by semver; undefined when either is not a version. */
export function compareVersions(a: string, b: string): number | undefined {
  const x = SEMVER.exec(a)
  const y = SEMVER.exec(b)
  if (!x || !y) return undefined
  for (const i of [1, 2, 3]) {
    const d = Number(x[i]) - Number(y[i])
    if (d) return Math.sign(d)
  }
  const p = x[4]?.split(".") ?? []
  const q = y[4]?.split(".") ?? []
  // A release is newer than its prereleases.
  if (!p.length || !q.length) return Math.sign(q.length - p.length)
  for (let i = 0; i < Math.min(p.length, q.length); i++) {
    const [s, t] = [p[i]!, q[i]!]
    const [m, n] = [/^\d+$/.test(s), /^\d+$/.test(t)]
    if (m && n && Number(s) !== Number(t)) return Math.sign(Number(s) - Number(t))
    if (m !== n) return m ? -1 : 1
    if (!m && s !== t) return s < t ? -1 : 1
  }
  return Math.sign(p.length - q.length)
}
