import { expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SKILL_FILES } from "../src/skill.ts"

const mac = test.skipIf(process.platform !== "darwin")
const temp = () => mkdtempSync(join(tmpdir(), "receive-"))
const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex")
const index = join(import.meta.dir, "../src/index.ts")
const packaged = process.env.MANINA_TEST_RECEIVE_CLI

function start(home: string, ...args: string[]) {
  // Never run a USB request beside a real reader. Only the CLI is copied into this test's private home.
  const binary = join(home, "manina")
  if (packaged && !existsSync(binary)) copyFileSync(packaged, binary)
  const command = packaged ? [binary] : [process.execPath, index]
  const proc = Bun.spawn([...command, "receive", ...args, "--json"], {
    cwd: home, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    env: { PATH: "/usr/bin:/bin", HOME: home, MANINA_NATIVE: packaged ? undefined : join(home, "native"), MANINA_CONFIG_DIR: join(home, "config") },
  })
  return Promise.all([proc.exited, new Response(proc.stdout).json()]).then(([code, answer]) => {
    expect(existsSync(join(home, "config"))).toBe(false)
    return { code, answer }
  })
}

test("ambiguous sources and paths are refused before touching the destination", async () => {
  const home = temp(), into = temp()
  const flags = ["--into", into, "--usb", "0".repeat(40), "--app", "org.example.share"]
  for (const args of [["../clip.mov"], ["clip.mov", "--usb", "1".repeat(40)], ["clip.mov", "--app", "org.example.other"]]) {
    expect((await start(home, ...flags, ...args)).code).toBe(1)
  }
  expect(readdirSync(into)).toEqual([])
})

test.skipIf(!packaged || process.platform !== "darwin")("a packaged CLI without its reader fails before writing a file", async () => {
  const home = temp(), into = temp()
  const result = start(home, "sample.bin", "--into", into, "--usb", "0".repeat(40), "--app", "org.example.share")
  expect(await result).toMatchObject({ code: 1, answer: { status: "error" } })
  expect(readdirSync(into)).toEqual([])
})

mac("the USB helper accepts just one matching, paired USB source and a complete regular document", async () => {
  const home = temp(), into = temp()
  const src = join(import.meta.dir, "../../../native/macos")
  mkdirSync(join(home, "native"))
  // No MobileDevice linkage. All device and AFC functions are test implementations.
  const build = Bun.spawnSync(["/usr/bin/clang", "-fobjc-arc", "-framework", "Foundation", join(src, "receive-usb.m"),
    join(src, "test/receive-usb.m"), "-o", join(home, "native", "manina-receive-usb")])
  expect(build.exitCode).toBe(0)
  const bytes = Buffer.alloc(4 * 1024 * 1024 + 7, 0xab)
  writeFileSync(join(home, "fixture"), bytes)
  const run = (name = "clip.mov", hash = sha(bytes)) =>
    start(home, name, "--into", into, "--usb", "0".repeat(40), "--app", "org.example.share", "--sha256", hash)
  for (const phase of ["wifi", "duplicate", "unpaired", "short", "link"]) {
    writeFileSync(join(home, "scenario"), phase)
    expect((await run()).code).toBe(1)
    expect(readdirSync(into)).toEqual([])
  }
  writeFileSync(join(home, "scenario"), "ok")
  expect((await run("missing.bin")).code).toBe(1)
  expect((await run("../clip.mov")).code).toBe(1)
  expect((await run("clip.mov", "0".repeat(64))).code).toBe(1)
  expect(readdirSync(into)).toEqual([])
  expect((await start(home, "sample.bin", "--into", into, "--usb", "0".repeat(40), "--app", "org.example.share", "--bytes", "1")).code).toBe(1)
  expect(readdirSync(into)).toEqual([])
  expect((await run()).answer).toMatchObject({ data: { bytes: bytes.length, sha256: sha(bytes) } })
  expect((await run()).code).toBe(1)
  expect(readFileSync(join(into, "clip.mov"))).toEqual(bytes)
  const example = /`manina receive ([^`]+)`/.exec(SKILL_FILES["SKILL.md"]!)![1]!
  const values: Record<string, string> = { NAME: "sample.bin", UDID: "0".repeat(40), BUNDLE: "org.example.share", DIR: into }
  const args = example.split(" ").filter(word => word !== "--json").map(word => values[word] ?? word)
  writeFileSync(join(home, "fixture"), "ordinary file")
  expect((await start(home, ...args)).code).toBe(0)
  expect(readFileSync(join(into, "sample.bin"), "utf8")).toBe("ordinary file")
  expect(statSync(join(into, "clip.mov")).mode & 0o777).toBe(0o600)
}, 30000)
