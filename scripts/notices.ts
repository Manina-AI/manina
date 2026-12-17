// The licence notices of what the compiled program carries: every package the bundler put code of into it or
// into the page it carries (the metafiles say which), each with its licence texts, and Bun, whose runtime the program is built on. Written
// beside LICENSE in every release archive.

import { existsSync, readdirSync, readFileSync } from "node:fs"
import { basename, join, resolve } from "node:path"

const root = resolve(import.meta.dir, "..")
/** Licence texts of packages that ship none, by package name: each copied from the package's own repository. */
const kept = join(root, "third-party-licenses")
const RULE = "-".repeat(78)

/** The directories of the packages with code in the program, from the bundler's metafile. */
function bundled(metafiles: string[]): string[] {
  const dirs = new Set<string>()
  for (const metafile of metafiles) {
    for (const output of Object.values<{ inputs: Record<string, { bytesInOutput: number }> }>(JSON.parse(readFileSync(metafile, "utf8")).outputs)) {
      for (const [file, { bytesInOutput }] of Object.entries(output.inputs)) {
        const found = bytesInOutput > 0 && /^(.*node_modules\/)((?:@[^/]+\/)?[^/]+)\//.exec(file)
        if (found) dirs.add(resolve(root, found[1]!, found[2]!))
      }
    }
  }
  return [...dirs]
}

/** A package's licence and notice files, wherever in it they are: a package may carry code of others inside. */
function texts(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[])
    .filter((file) => !file.includes("node_modules") && /^(licen[sc]e|copying|notice)(\.|-|$)/i.test(basename(file)))
    .sort()
    .map((file) => readFileSync(join(dir, file), "utf8").trim())
}

/** The notices as one text file. A package with no licence text, shipped or kept here, stops the build. */
export async function notices(metafiles: string[]): Promise<string> {
  const parts = bundled(metafiles)
    .map((dir) => {
      const { name, version, license } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
      const own = join(kept, name.replace("/", "__") + ".txt")
      const shipped = texts(dir).filter(Boolean)
      const found = shipped.length > 0 || !existsSync(own) ? shipped : [readFileSync(own, "utf8").trim()].filter(Boolean)
      if (found.length === 0) throw new Error(`${name}@${version} ships no licence text: put its licence in third-party-licenses/${basename(own)}`)
      return `${name} ${version}${typeof license === "string" ? ` (${license})` : ""}\n\n${[...new Set(found)].join("\n\n")}`
    })
    .sort()
  // scrcpy's server is carried as a file and run on Android phones (native/android/README.md).
  parts.push(`scrcpy-server 3.3.3 (Apache-2.0), run on an Android phone for its screen and input\n\n${readFileSync(join(root, "native/android/LICENSE.scrcpy"), "utf8").trim()}`)
  // The H.264 encoder of the video Skydive watches is carried as WebAssembly (packages/core/src/skydive/codec/).
  parts.push(`minih264 (CC0-1.0), the H.264 encoder of the screen's video for Skydive\n\n${readFileSync(join(root, "packages/core/src/skydive/codec/LICENSE.minih264"), "utf8").trim()}`)
  // Bun's licence file lists what its runtime links, and is not installed with it.
  const bun = await fetch(`https://raw.githubusercontent.com/oven-sh/bun/bun-v${Bun.version}/LICENSE.md`)
  if (!bun.ok) throw new Error(`Bun ${Bun.version}'s licence: HTTP ${bun.status}`)
  parts.push(`Bun ${Bun.version}, the runtime the program is built on\n\n${(await bun.text()).trim()}`)
  return `Manina includes the following software. Each is under its own licence, given below.\n\n${RULE}\n${parts.join(`\n\n${RULE}\n`)}\n`
}
