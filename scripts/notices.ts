// The licence notices of everything the compiled program carries: each package the workspace's packages
// depend on, and what those depend on, with its licence text. Written beside LICENSE in every release archive.

import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs"
import { dirname, join, resolve } from "node:path"

const root = resolve(import.meta.dir, "..")

interface Found {
  name: string
  version: string
  licence: string
  text: string
}

/** A package's directory, looked for the way Node resolves it: node_modules of each directory upward. */
function locate(name: string, from: string): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    const at = join(dir, "node_modules", name, "package.json")
    if (existsSync(at)) return dirname(realpathSync(at))
    if (dir === dirname(dir)) return undefined
  }
}

function licenceText(dir: string): string {
  const file = readdirSync(dir).find((entry) => /^(licen[sc]e|copying|notice)(\.|-|$)/i.test(entry))
  return file ? readFileSync(join(dir, file), "utf8").trim() : ""
}

/** Every package that is installed for the program to run, by name and version. Optional ones that are not installed are skipped. */
export function thirdParty(): Found[] {
  const seen = new Map<string, Found>()
  const walk = (dir: string) => {
    const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
    const wanted = { ...manifest.dependencies, ...manifest.optionalDependencies, ...manifest.peerDependencies }
    for (const name of Object.keys(wanted)) {
      if (name.startsWith("@manina/")) {
        walk(join(root, "packages", name.slice("@manina/".length)))
        continue
      }
      const at = locate(name, dir)
      if (!at) continue
      const found = JSON.parse(readFileSync(join(at, "package.json"), "utf8"))
      const key = `${found.name}@${found.version}`
      if (seen.has(key)) continue
      const licence = typeof found.license === "string" ? found.license : (found.license?.type ?? "")
      seen.set(key, { name: found.name, version: found.version, licence, text: licenceText(at) })
      walk(at)
    }
  }
  walk(join(root, "packages", "cli"))
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))
}

/** The notices as one text file. A package with neither a licence text nor a licence name stops the build. */
export function notices(): string {
  const all = thirdParty()
  const bare = all.filter((p) => !p.text && !p.licence)
  if (bare.length) throw new Error("no licence found for: " + bare.map((p) => `${p.name}@${p.version}`).join(", "))
  const rule = "-".repeat(78)
  const parts = all.map((p) => `${p.name} ${p.version}${p.licence ? ` (${p.licence})` : ""}\n\n${p.text || `Licensed under ${p.licence}. The package ships no licence text.`}`)
  return `Manina includes the following software. Each is under its own licence, given below.\n\n${rule}\n${parts.join(`\n\n${rule}\n`)}\n`
}

if (import.meta.main) {
  const all = thirdParty()
  const count = new Map<string, number>()
  for (const p of all) count.set(p.licence || "(none named)", (count.get(p.licence || "(none named)") ?? 0) + 1)
  console.log(`${all.length} packages:`, [...count].map(([licence, n]) => `${licence} ${n}`).join(", "))
  console.log("without a licence text:", all.filter((p) => !p.text).map((p) => `${p.name}@${p.version}`).join(", ") || "none")
}
