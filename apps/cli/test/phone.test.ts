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
    if (url.pathname === "/health") return Response.json({ version: VERSION, iphones: true })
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
    expect(none.said).toContain("iPhone: Settings → Bluetooth → Manina → Pair")
    expect(none.said).toContain("No iPhone paired within three minutes. To try again, run `manina iphone pair twelve`")
    expect(none.said).not.toContain("unknown phone")
  } finally {
    await server.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("iphone pointer: where each iPhone's numbers come from; default and measure are sent as such, and a measurement says what it came to", async () => {
  const dir = mkdtempSync(join(tmpdir(), "manina-cli-pointer-"))
  const base = { receiver: "Manina", bluetooth: "powered on", advertising: true, paired: true, keyboard: true, stage: "", mirroring: true, model: "", phoneIp: null, pairingSeconds: 0 }
  const main = { ...base, name: "main", pointer: { travel: [-66, 550, 1207], from: "measured", note: "measured on this iPhone in 7.2 s" } }
  const twelve = { ...base, name: "twelve", pointer: { travel: [-50, 481, 1034], from: "saved" } }
  const sent: unknown[] = []
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/health") return Response.json({ version: VERSION, iphones: true })
    if (url.pathname === "/iphones") return Response.json({ phones: [main, twelve] })
    if (url.pathname === "/iphone/pointer") {
      const body = (await request.json()) as { travel: unknown }
      sent.push(body)
      if (body.travel === "measure") {
        return Response.json({ ...twelve, measured: { travel: [-50, 482, 1035], seconds: 7.4, off: [1, 2, 0, 3], before: { travel: [-50, 481, 1034], off: [2, 1, 1, 3] } } })
      }
      return Response.json({ ...twelve, pointer: { travel: [-71, 543, 1177], from: "default", note: "the pointer travel was not measured: the screen moved by itself (a video, an animation, a list still searching) (tried again at a later command, 2 more times)" } })
    }
    return Response.json({ error: "no" }, { status: 404 })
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
    expect(await run("iphone", "pointer")).toEqual({
      code: 0,
      said: "iphone:main  -66 550 1207  (measured on this iPhone)\niphone:twelve  -50 481 1034  (set by hand with manina iphone pointer)\n",
    })
    const back = await run("iphone", "pointer", "twelve", "default")
    expect(back.said).toContain("iphone:twelve  -71 543 1177  (an iPhone 15 Pro Max's: not measured on this iPhone yet; the pointer travel was not measured: the screen moved by itself")
    const measured = await run("iphone", "pointer", "twelve", "measure")
    expect(measured.code).toBe(0)
    expect(measured.said).toContain("measured in 7.4 s; first aim off by 1 2 0 3 units at the four test places (with -50 481 1034 before: 2 1 1 3)")
    expect(measured.said).toContain("in use: set by hand with manina iphone pointer, which comes before what is measured")
    expect(sent).toEqual([{ phone: "iphone:twelve", travel: null }, { phone: "iphone:twelve", travel: "measure" }])
  } finally {
    await server.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
})

test("iphone rename: says the new name and the receiver it still mirrors to; status says which receiver to choose", async () => {
  const dir = mkdtempSync(join(tmpdir(), "manina-cli-rename-"))
  const base = { bluetooth: "powered on", advertising: true, paired: true, keyboard: true, stage: "", mirroring: true, model: "", phoneIp: null, pairingSeconds: 0 }
  const sent: unknown[] = []
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/health") return Response.json({ version: VERSION, iphones: true })
    if (url.pathname === "/iphone/rename") {
      const body = (await request.json()) as { name: string }
      sent.push(body)
      if (body.name === "main") return Response.json({ error: '"main" is taken: another iPhone of this Mac is iphone:main', code: "input_invalid", stage: "phones.pick" }, { status: 422 })
      return Response.json({ ...base, name: body.name.toLowerCase(), receiver: "Manina twelve" })
    }
    if (url.pathname === "/iphone") return Response.json({ ...base, name: "kitchen", receiver: "Manina twelve" })
    return Response.json({ error: "no" }, { status: 404 })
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
    expect(await run("iphone", "rename", "twelve", "Kitchen")).toEqual({
      code: 0,
      said: 'iphone:twelve is now iphone:kitchen. Its picture still comes to "Manina twelve" under Screen Mirroring: nothing to choose again on the phone.\n',
    })
    expect(sent).toEqual([{ phone: "iphone:twelve", name: "Kitchen" }])
    expect((await run("iphone", "status", "kitchen")).said).toContain("Receiver    Manina twelve (choose it under Screen Mirroring)")
    expect(await run("iphone", "rename", "twelve", "main")).toMatchObject({ code: 1, said: expect.stringContaining('"main" is taken') })
    expect((await run("iphone", "rename", "twelve")).code).not.toBe(0)
  } finally {
    await server.stop(true)
    rmSync(dir, { recursive: true, force: true })
  }
})
