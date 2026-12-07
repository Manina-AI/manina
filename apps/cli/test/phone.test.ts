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
    if (url.pathname === "/health") return Response.json({ version: VERSION })
    if (url.pathname === "/phones/screen") return Response.json({ phone: url.searchParams.get("phone"), width: 100, height: 200, picture: "YWJj" })
    action = await request.json()
    return Response.json({ ok: true, phone: "iphone" })
  } })
  const run = async (...args: string[]) => {
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, "../src/index.ts"), "--json", ...args], {
      env: { ...process.env, MANINA_CONFIG_DIR: dir, DO_NOT_TRACK: "1" }, stdout: "pipe", stderr: "pipe",
    })
    const [code, result] = await Promise.all([proc.exited, new Response(proc.stdout).json()])
    return { code, result }
  }
  try {
    writeFileSync(join(dir, "server.json"), JSON.stringify({ port: server.port, pid: process.pid, version: VERSION, token: "test" }))
    const file = join(dir, "shot.jpg")
    writeFileSync(file, "old", { mode: 0o644 })
    expect(await run("screen", file, "--phone=iphone")).toEqual({ code: 0, result: { status: "ok", data: { file, phone: "iphone", width: 100, height: 200 } } })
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

test("iphone pair: a phone already paired is said so without the steps; a window that ran out with no phone says how to try again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "manina-cli-pair-"))
  const status = { name: "twelve", receiver: "Manina twelve", bluetooth: "powered on", advertising: true, paired: true, keyboard: true, stage: "", mirroring: true, model: "", phoneIp: null, pairingSeconds: 180 }
  let pairing = { ...status }
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/health") return Response.json({ version: VERSION })
    if (url.pathname === "/iphone/pair") return Response.json(pairing)
    // The name nothing paired as is gone once its window closed.
    return Response.json({ error: 'unknown phone "iphone:twelve" (this Mac\'s iPhones: iphone:main)', code: "no_phone", stage: "phones.pick" }, { status: 422 })
  } })
  const run = async (...args: string[]) => {
    const proc = Bun.spawn([process.execPath, join(import.meta.dir, "../src/index.ts"), ...args], {
      env: { ...process.env, MANINA_CONFIG_DIR: dir, DO_NOT_TRACK: "1" }, stdout: "pipe", stderr: "pipe",
    })
    const [code, stdout, stderr] = await Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
    return { code, said: stdout + stderr }
  }
  try {
    writeFileSync(join(dir, "server.json"), JSON.stringify({ port: server.port, pid: process.pid, version: VERSION, token: "test" }))
    const paired = await run("iphone", "pair", "twelve")
    expect(paired).toMatchObject({ code: 0, said: "iphone:twelve is already paired and mirroring.\n" })
    pairing = { ...status, paired: false, keyboard: false, mirroring: false, stage: "waiting for the iPhone to pair" }
    const none = await run("iphone", "pair", "twelve")
    expect(none.code).toBe(1)
    expect(none.said).toContain("Settings > Bluetooth: choose Manina")
    expect(none.said).toContain("No iPhone paired within three minutes. To try again, run `manina iphone pair twelve`")
    expect(none.said).not.toContain("unknown phone")
  } finally {
    await server.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
})
