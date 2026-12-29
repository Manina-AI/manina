// install.sh, run by sh as `curl … | sh` runs it, against releases served from this process (fake-releases.ts).
// HOME is a folder of the test's own: this computer's ~/.manina and ~/.local/bin are never touched.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fakeReleases, NAME } from "./fake-releases.ts"

const script = join(import.meta.dir, "../../../install.sh")
const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "manina-install-")))
const skip = process.platform === "win32"

let releases: Awaited<ReturnType<typeof fakeReleases>>
beforeAll(async () => {
  releases = await fakeReleases(temp(), ["9.9.8", "9.9.9"], { "9.9.6": "9.9.5" }, ["9.9.3"])
})
afterAll(() => releases?.server.stop(true))

/** The installer piped to `shell`, as `curl … | sh` does, with a home of its own. */
async function install(o: { home?: string; env?: Record<string, string>; shell?: string; text?: string; locale?: string; cwd?: string } = {}) {
  const home = o.home ?? temp()
  const locale = o.locale ?? "en_US.UTF-8"
  const child = Bun.spawn([o.shell ?? "sh"], {
    // A UTF-8 locale by default, as people have: macOS's sh reads letters of other alphabets as part of a variable's
    // name there. DO_NOT_TRACK: the stats notice after the install is not run (no test here looks at it).
    env: { PATH: process.env.PATH ?? "", HOME: home, SHELL: "/bin/zsh", LANG: locale, LC_ALL: locale, DO_NOT_TRACK: "1", MANINA_RELEASE_URL: `${releases.url}/latest/download`, ...o.env },
    stdin: new TextEncoder().encode(o.text ?? readFileSync(script, "utf8")),
    stdout: "pipe",
    stderr: "pipe",
  })
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
  return { home, root: join(home, ".manina"), code, stdout, stderr }
}

/** The command the installer linked (or `command`, run in `cwd`), run as the person runs it. */
async function manina(home: string, args: string[], o: { command?: string; cwd?: string } = {}) {
  const child = Bun.spawn([o.command ?? join(home, ".local", "bin", "manina"), ...args], { cwd: o.cwd, env: { PATH: process.env.PATH ?? "", HOME: home }, stdout: "pipe", stderr: "pipe" })
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
  return { code, stdout, stderr }
}

test.skipIf(skip)("a fresh install: the newest release, checked, tried and moved in, named, with its command linked into ~/.local/bin", async () => {
  releases.how.latest = "9.9.9"
  const done = await install()
  expect(done).toMatchObject({ code: 0, stderr: "" })
  expect(done.stdout).toContain("Installed manina 9.9.9.")
  expect(readFileSync(join(done.root, "current-version"), "utf8")).toBe("9.9.9\n")
  expect(JSON.parse(readFileSync(join(done.root, "managed-install.json"), "utf8"))).toEqual({ kind: "manina-managed-install", schemaVersion: 1, layout: "versions-v1" })
  expect(readdirSync(join(done.root, "versions"))).toEqual(["9.9.9"])
  expect(readFileSync(join(done.root, "versions", "9.9.9", NAME, "native", "helper"), "utf8")).toBe("9.9.9")
  expect(readdirSync(join(done.root, "staging"))).toEqual([])
  expect(readlinkSync(join(done.home, ".local", "bin", "manina"))).toBe(join(done.root, "bin", "manina"))
  // Through the link, the command runs the version named, and says where the install is.
  expect(await manina(done.home, ["hi"])).toEqual({ code: 0, stdout: `9.9.9 hi root=${done.root}\n`, stderr: "" })
})

test.skipIf(skip || !existsSync("/bin/zsh"))("~/.local/bin is put on the PATH in ~/.zshrc once, and a new zsh finds manina", async () => {
  releases.how.latest = "9.9.9"
  const first = await install({ env: { PATH: "/usr/bin:/bin" } })
  expect(first.stdout).toContain("Added ~/.local/bin to your PATH in ~/.zshrc.")
  const again = await install({ home: first.home, env: { PATH: "/usr/bin:/bin" } })
  expect(again.stdout).not.toContain("Added")
  expect(readFileSync(join(first.home, ".zshrc"), "utf8").match(/\.local\/bin/g)).toHaveLength(1)
  const zsh = Bun.spawnSync(["/bin/zsh", "-c", ". ~/.zshrc; command -v manina"], { env: { HOME: first.home, PATH: "/usr/bin:/bin" } })
  expect(zsh.stdout.toString().trim()).toBe(join(first.home, ".local", "bin", "manina"))
})

test.skipIf(skip)("run again, it keeps a version that is there, puts back a helper gone from it, and moves to a newer one", async () => {
  releases.how.latest = "9.9.8"
  const first = await install()
  const helper = join(first.root, "versions", "9.9.8", NAME, "native", "helper")
  writeFileSync(join(first.root, "versions", "9.9.8", "kept"), "")
  rmSync(helper)
  const again = await install({ home: first.home })
  expect(again.code).toBe(0)
  expect(existsSync(join(first.root, "versions", "9.9.8", "kept"))).toBe(true)
  expect(readFileSync(helper, "utf8")).toBe("9.9.8")
  releases.how.latest = "9.9.9"
  const newer = await install({ home: first.home })
  expect(newer.code).toBe(0)
  expect(readFileSync(join(first.root, "current-version"), "utf8")).toBe("9.9.9\n")
  expect(readdirSync(join(first.root, "versions")).sort()).toEqual(["9.9.8", "9.9.9"])
  expect((await manina(first.home, ["hi"])).stdout).toBe(`9.9.9 hi root=${first.root}\n`)
  // MANINA_VERSION: that release.
  const pinned = await install({ home: first.home, env: { MANINA_VERSION: "v9.9.8", MANINA_RELEASE_URL: `${releases.url}/v{version}` } })
  expect(pinned.code).toBe(0)
  expect(readFileSync(join(first.root, "current-version"), "utf8")).toBe("9.9.8\n")
}, 15_000) // Four complete installs, including the pinned release, each starting the downloaded program.

test.skipIf(skip)("a bad checksum, or a program that is not the version it should be, installs nothing", async () => {
  releases.how.latest = "9.9.9"
  releases.how.badSums.add("9.9.9")
  try {
    const bad = await install()
    expect(bad.code).toBe(1)
    expect(bad.stderr).toContain("does not match the release's SHA256SUMS: nothing was installed")
    expect(readdirSync(join(bad.root, "versions"))).toEqual([])
    expect(existsSync(join(bad.root, "current-version"))).toBe(false)
    expect(existsSync(join(bad.home, ".local"))).toBe(false)
  } finally {
    releases.how.badSums.clear()
  }
  const liar = await install({ env: { MANINA_VERSION: "9.9.6", MANINA_RELEASE_URL: `${releases.url}/v{version}` } })
  expect(liar.code).toBe(1)
  expect(liar.stderr).toContain("the release v9.9.6 holds manina 9.9.5")
  expect(readdirSync(join(liar.root, "versions"))).toEqual([])
  expect(readdirSync(join(liar.root, "staging"))).toEqual([])
  const broken = await install({ env: { MANINA_VERSION: "9.9.3", MANINA_RELEASE_URL: `${releases.url}/v{version}` } })
  expect(broken.code).toBe(1)
  // What the program said on its way out is kept (the review of 1cd0c9a).
  expect(broken.stderr).toContain("the downloaded program did not run on this computer (exit 3: error while loading shared libraries: libfoo.so.1)")
  expect(readdirSync(join(broken.root, "versions"))).toEqual([])
})

test.skipIf(skip)("a link in ~/.local/bin to a manina unpacked by hand is replaced; a link to something else is kept", async () => {
  releases.how.latest = "9.9.9"
  const home = temp()
  const unpacked = join(home, "Downloads", "manina-9.9.8", "manina")
  mkdirSync(join(unpacked, ".."), { recursive: true })
  writeFileSync(unpacked, "")
  mkdirSync(join(home, ".local", "bin"), { recursive: true })
  const link = join(home, ".local", "bin", "manina")
  symlinkSync(unpacked, link)
  const done = await install({ home })
  expect(done.code).toBe(0)
  expect(done.stdout).toContain(`Replaced ${link}`)
  expect(readlinkSync(link)).toBe(join(done.root, "bin", "manina"))

  const other = temp()
  mkdirSync(join(other, ".local", "bin"), { recursive: true })
  symlinkSync("/bin/echo", join(other, ".local", "bin", "manina"))
  const kept = await install({ home: other })
  expect(kept.stdout).toContain("is another manina, not this install")
  expect(readlinkSync(join(other, ".local", "bin", "manina"))).toBe("/bin/echo")
})
