#!/usr/bin/env bun
// Build the page for a browser: index.html, app.css and index.js, as text. The server sends these under /web/
// (apps/server/src/web.ts): built anew when Manina runs from source, and carried inside the compiled program,
// which is why `bun apps/web/build.ts` writes them to apps/web/dist before a release is compiled.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const src = join(import.meta.dir, "src")

/** The page's files by name, and the bundler's account of which packages have code in them (for the licence notices). */
export async function buildWeb(): Promise<{ files: Record<string, string>; metafile: unknown }> {
  const built = await Bun.build({ entrypoints: [join(src, "index.tsx")], target: "browser", format: "esm", minify: true, metafile: true, define: { "process.env.NODE_ENV": '"production"' } })
  for (const log of built.logs) console.error(log)
  const script = built.outputs.find((output) => output.kind === "entry-point")
  if (!built.success || !script) throw new Error("the page could not be built")
  return {
    files: { "index.html": readFileSync(join(src, "index.html"), "utf8"), "app.css": ["app.css", "skydive.css"].map((name) => readFileSync(join(src, name), "utf8")).join("\n"), "index.js": await script.text() },
    metafile: built.metafile,
  }
}

if (import.meta.main) {
  const out = join(import.meta.dir, "dist")
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const { files, metafile } = await buildWeb()
  for (const [name, text] of Object.entries(files)) writeFileSync(join(out, name), text)
  writeFileSync(join(out, "meta.json"), JSON.stringify(metafile))
  console.log("built apps/web/dist")
}
