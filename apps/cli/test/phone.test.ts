import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { VERSION } from "@manina/core"

test("phone CLI results are JSON, screenshot replacements are private, and -- preserves literal text", async () => {
  const dir = mkdtempSync(join(tmpdir(), "manina-cli-phone-"))
  let action: unknown
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/health") return Response.json({ version: VERSION, iphones: true })
    if (url.pathname === "/phones/screen") return Response.json({ phone: url.searchParams.get("phone"), width: 100, height: 200, picture: "YWJj" })
    action = await request.json()
    return Response.json({ ok: true, phone: "iphone" })
  } })
  const run = async (...args: string[]) => {
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, "../src/index.ts"), "--json", ...args], {
      env: { ...process.env, MANINA_CONFIG_DIR: dir, DO_NOT_TRACK: "1", CI: "1" }, stdout: "pipe", stderr: "pipe",
    })
    const [code, result] = await Promise.all([proc.exited, new Response(proc.stdout).json()])
    return { code, result }
  }
  try {
    writeFileSync(join(dir, "server.json"), JSON.stringify({ port: server.port, pid: process.pid, version: VERSION, token: "test" }))
    const file = join(dir, "shot.jpg")
    writeFileSync(file, "old", { mode: 0o644 })
    expect(await run("screen", file, "--phone=iphone")).toEqual({ code: 0, result: { status: "ok", data: { file, phone: "iphone", width: 100, height: 200, next: expect.stringContaining('manina find "LABEL" --tap') } } })
    expect(readFileSync(file, "utf8")).toBe("abc")
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600)
    expect((await run("type", "--phone", "iphone", "--", "--json")).code).toBe(0)
    expect(action).toEqual({ op: "type", text: "--json", phone: "iphone" })
    for (const text of ["draft\\n", "draft\n", "a\nb"]) {
      expect((await run("type", text, "--phone", "iphone")).code).toBe(0)
      expect(action).toEqual({ op: "type", text, phone: "iphone" })
    }
    for (const args of [["tap", "2"], ["screen", "--text=false"], ["home", "--phone="], ["type", "--phone", "--", "hello"]]) {
      expect(await run(...args)).toMatchObject({ code: 1, result: { status: "error" } })
    }
  } finally {
    await server.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
})
