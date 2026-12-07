// install.sh, run by sh as `curl … | sh` runs it, against releases served from this process (fake-releases.ts).
// HOME is a folder of the test's own: this computer's ~/.manina and ~/.local/bin are never touched.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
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
async function install(o: { home?: string; env?: Record<string, string>; shell?: string; text?: string } = {}) {
  const home = o.home ?? temp()
  const child = Bun.spawn([o.shell ?? "sh"], {
    // A UTF-8 locale, as people have: macOS's sh reads letters of other alphabets as part of a variable's name there.
    env: { PATH: process.env.PATH ?? "", HOME: home, SHELL: "/bin/zsh", LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8", MANINA_RELEASE_URL: `${releases.url}/latest/download`, ...o.env },
    stdin: new TextEncoder().encode(o.text ?? readFileSync(script, "utf8")),
    stdout: "pipe",
    stderr: "pipe",
  })
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
  return { home, root: join(home, ".manina"), code, stdout, stderr }
}

/** The command the installer linked, run as the person runs it. */
async function manina(home: string, args: string[]) {
  const child = Bun.spawn([join(home, ".local", "bin", "manina"), ...args], { env: { PATH: process.env.PATH ?? "", HOME: home }, stdout: "pipe", stderr: "pipe" })
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
  return { code, stdout, stderr }
}

test.skipIf(skip)("a fresh install: the newest release, checked, tried and moved in, named, with its command linked into ~/.local/bin", async () => {
  releases.how.latest = "9.9.9"
  const done = await install()
  expect(done).toMatchObject({ code: 0, stderr: "" })
  expect(done.stdout).toContain("Installed manina 9.9.9 in")
  expect(done.stdout).toContain("is not on your PATH")
  expect(done.stdout).toContain(">> $HOME/.zshrc")
  for (const next of ["manina iphone pair", "manina skill install", "manina login manina"]) expect(done.stdout).toContain(next)
  expect(readFileSync(join(done.root, "current-version"), "utf8")).toBe("9.9.9\n")
  expect(JSON.parse(readFileSync(join(done.root, "managed-install.json"), "utf8"))).toEqual({ kind: "manina-managed-install", schemaVersion: 1, layout: "versions-v1" })
  expect(readdirSync(join(done.root, "versions"))).toEqual(["9.9.9"])
  expect(readFileSync(join(done.root, "versions", "9.9.9", NAME, "native", "helper"), "utf8")).toBe("9.9.9")
  expect(readdirSync(join(done.root, "staging"))).toEqual([])
  expect(readlinkSync(join(done.home, ".local", "bin", "manina"))).toBe(join(done.root, "bin", "manina"))
  // Through the link, the command runs the version named, and says where the install is.
  expect(await manina(done.home, ["hi"])).toEqual({ code: 0, stdout: `9.9.9 hi root=${done.root}\n`, stderr: "" })
  // On the PATH already: no line about it.
  const onPath = await install({ env: { PATH: `${join(temp(), ".local", "bin")}:${process.env.PATH}` } })
  expect(onPath.code).toBe(0)
  const again = await install({ home: onPath.home, env: { PATH: `${join(onPath.home, ".local", "bin")}:${process.env.PATH}` } })
  expect(again.stdout).not.toContain("is not on your PATH")
})

test.skipIf(skip)("run again, it keeps a version that is there and whole, and moves to a newer one", async () => {
  releases.how.latest = "9.9.8"
  const first = await install()
  writeFileSync(join(first.root, "versions", "9.9.8", "kept"), "")
  const again = await install({ home: first.home })
  expect(again.code).toBe(0)
  expect(existsSync(join(first.root, "versions", "9.9.8", "kept"))).toBe(true)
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
})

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
  expect(broken.stderr).toContain("the downloaded program does not run on this computer")
  expect(readdirSync(join(broken.root, "versions"))).toEqual([])
})

test.skipIf(skip)("a version folder there that is not whole is said and left as it is", async () => {
  const home = temp()
  mkdirSync(join(home, ".manina", "versions", "9.9.9", NAME), { recursive: true })
  writeFileSync(join(home, ".manina", "versions", "9.9.9", NAME, "notes.txt"), "mine")
  releases.how.latest = "9.9.9"
  const done = await install({ home })
  expect(done.code).toBe(1)
  expect(done.stderr).toContain("is there, but its program does not run as 9.9.9: remove that folder")
  expect(readdirSync(join(home, ".manina", "versions", "9.9.9", NAME))).toEqual(["notes.txt"])
})

test.skipIf(skip)("on a computer with no build, it says so and installs nothing", async () => {
  for (const [system, machine, says] of [
    ["FreeBSD", "amd64", "this installer is for macOS and Linux"],
    ["Linux", "riscv64", "there is no build of Manina for riscv64"],
  ]) {
    const bin = temp()
    writeFileSync(join(bin, "uname"), `#!/bin/sh\nif [ "$1" = -s ]; then echo ${system}; else echo ${machine}; fi\n`)
    chmodSync(join(bin, "uname"), 0o755)
    const done = await install({ env: { PATH: `${bin}:${process.env.PATH}` } })
    expect(done.code).toBe(1)
    expect(done.stderr).toContain(says!)
    expect(existsSync(done.root)).toBe(false)
  }
})

test.skipIf(skip)("a manina in ~/.local/bin that is not this install's is left as it is", async () => {
  const home = temp()
  mkdirSync(join(home, ".local", "bin"), { recursive: true })
  writeFileSync(join(home, ".local", "bin", "manina"), "#!/bin/sh\necho mine\n")
  const linked = temp()
  mkdirSync(join(linked, ".local", "bin"), { recursive: true })
  symlinkSync("/elsewhere/manina", join(linked, ".local", "bin", "manina"))
  for (const at of [home, linked]) {
    const done = await install({ home: at })
    expect(done.code).toBe(0)
    expect(done.stdout).toContain("is already there and is not this install's: it was left as it is")
  }
  expect(readFileSync(join(home, ".local", "bin", "manina"), "utf8")).toBe("#!/bin/sh\necho mine\n")
  expect(readlinkSync(join(linked, ".local", "bin", "manina"))).toBe("/elsewhere/manina")
})

test.skipIf(skip)("a script cut off on its way runs nothing", async () => {
  const text = readFileSync(script, "utf8")
  for (const cut of [text.indexOf("main() {") + 200, text.indexOf("write_launcher() {") + 100, text.length - 4]) {
    const done = await install({ text: text.slice(0, cut) })
    expect([cut, existsSync(done.root), existsSync(join(done.home, ".local"))]).toEqual([cut, false, false])
  }
})

test.skipIf(skip)("the command says what is wrong when current-version is missing or not a version", async () => {
  const done = await install()
  const pointer = join(done.root, "current-version")
  for (const [text, says] of [
    ["../../etc\n", "does not name a version: run the installer again"],
    ["9.9.1\n", `${join(done.root, "versions", "9.9.1", NAME, "manina")} is missing: run the installer again`],
  ]) {
    writeFileSync(pointer, text!)
    const ran = await manina(done.home, ["hi"])
    expect(ran.code).toBe(1)
    expect(ran.stderr).toContain(says!)
  }
  writeFileSync(pointer, "9.9.9") // no line end: still read
  expect((await manina(done.home, ["hi"])).code).toBe(0)
  require("node:fs").rmSync(pointer)
  expect((await manina(done.home, ["hi"])).stderr).toContain("could not read")
})

test.skipIf(skip || !Bun.which("dash"))("under dash too", async () => {
  const done = await install({ shell: "dash" })
  expect(done).toMatchObject({ code: 0, stderr: "" })
  expect(lstatSync(join(done.home, ".local", "bin", "manina")).isSymbolicLink()).toBe(true)
  expect((await manina(done.home, ["hi"])).code).toBe(0)
})
