#!/usr/bin/env bun
// Build the desktop app into apps/desktop/dist: the main process and the preload script for Electron, and the
// window's page for its browser. `electron .` in apps/desktop then runs it.

import { cpSync, mkdirSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dir, "..")
const out = join(root, "dist")
rmSync(out, { recursive: true, force: true })
mkdirSync(join(out, "renderer"), { recursive: true })

async function build(options: Parameters<typeof Bun.build>[0]) {
  const built = await Bun.build(options)
  for (const log of built.logs) console.error(log)
  if (!built.success) throw new Error("the build failed")
}

// Electron runs these two as CommonJS; electron itself is there when they run.
await build({ entrypoints: [join(root, "src", "main.ts")], outdir: out, target: "node", format: "cjs", external: ["electron"], naming: "main.cjs" })
await build({ entrypoints: [join(root, "src", "preload.ts")], outdir: out, target: "node", format: "cjs", external: ["electron"], naming: "preload.cjs" })
await build({ entrypoints: [join(root, "src", "renderer", "index.tsx")], outdir: join(out, "renderer"), target: "browser", format: "esm", minify: true, define: { "process.env.NODE_ENV": '"production"' } })
for (const file of ["index.html", "app.css"]) cpSync(join(root, "src", "renderer", file), join(out, "renderer", file))
console.log("built apps/desktop/dist")
