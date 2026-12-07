// The npm package's launcher and its postinstall, run with Node.js as npm runs them, against a release made up here
// and served from this process. HOME is a folder of the test's own: nothing is fetched into this computer's ~/.manina.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const root = join(import.meta.dir, "../../..")
const node = Bun.which("node")
const system = { darwin: "darwin", linux: "linux", win32: "windows" }[process.platform as string]
const name = `manina-${system}-${process.arch}`
const archive = `${name}.tar.gz`

const dir = realpathSync(mkdtempSync(join(tmpdir(), "manina-npm-")))
const release = join(dir, "release")
let requests: string[] = []
let sums = ""
let server: ReturnType<typeof Bun.serve>

beforeAll(async () => {
  // The program: it says what it was given, and where the launcher said it was installed from.
  mkdirSync(join(release, "build", name), { recursive: true })
  const program = join(release, "build", name, "manina")
  writeFileSync(program, '#!/bin/sh\necho "program $* from $MANINA_NPM_PACKAGE"\n')
  chmodSync(program, 0o755)
  await Bun.spawn(["tar", "-czf", join(release, archive), "-C", join(release, "build"), name]).exited
  sums = `${createHash("sha256").update(readFileSync(join(release, archive))).digest("hex")}  ${archive}\n`
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const file = new URL(req.url).pathname.slice(1)
      requests.push(file)
      if (file === "SHA256SUMS") return new Response(sums)
      // A download that trickles: the start of it, then nothing.
      if (file === "slow/SHA256SUMS") return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode("0")) }))
      if (file.startsWith("slow/")) return new Response(Bun.file(join(release, archive)))
      return existsSync(join(release, file)) ? new Response(Bun.file(join(release, file))) : new Response("", { status: 404 })
    },
  })
})
afterAll(() => server?.stop(true))

/** The package as npm installs it globally, in a prefix of its own, at version 9.9.9. */
function installed(): string {
  const pkg = join(mkdtempSync(join(dir, "prefix-")), "lib", "node_modules", "manina")
  mkdirSync(join(pkg, "bin"), { recursive: true })
  const manifest = JSON.parse(readFileSync(join(root, "npm", "package.json"), "utf8"))
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ ...manifest, version: "9.9.9" }))
  for (const file of ["manina.js", "program.js", "postinstall.js"]) copyFileSync(join(root, "npm", "bin", file), join(pkg, "bin", file))
  return pkg
}

/** Node.js running `script` as npm runs it: by default for a global install (`npm i -g`), not in CI. */
async function node_(script: string, args: string[], env: Record<string, string>) {
  const child = Bun.spawn([node!, script, ...args], { env: { PATH: process.env.PATH ?? "", npm_config_global: "true", ...env }, stdout: "pipe", stderr: "pipe" })
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()])
  return { code, stdout, stderr }
}

const skip = !node || process.platform === "win32"

test.skipIf(skip)("npm's postinstall fetches the program, and the first manina runs it at once", async () => {
  const pkg = installed()
  const home = join(dir, "home-1")
  const env = { HOME: home, MANINA_RELEASE_URL: server.url.href.replace(/\/$/, "") }
  expect(JSON.parse(readFileSync(join(root, "npm", "package.json"), "utf8")).scripts.postinstall).toBe("node bin/postinstall.js")
  requests = []
  expect((await node_(join(pkg, "bin", "postinstall.js"), [], env)).code).toBe(0)
  expect(requests.sort()).toEqual(["SHA256SUMS", archive].sort())
  expect(existsSync(join(home, ".manina", "versions", "9.9.9", name, "manina"))).toBe(true)
  requests = []
  const ran = await node_(join(pkg, "bin", "manina.js"), ["version", "--json"], env)
  expect(ran).toMatchObject({ code: 0, stdout: `program version --json from ${pkg}\n` })
  // Installed again: the program is there already.
  expect((await node_(join(pkg, "bin", "postinstall.js"), [], env)).code).toBe(0)
  expect(requests).toEqual([])
})

test.skipIf(skip)("a program that does not match SHA256SUMS is not installed: postinstall still succeeds, the launcher refuses", async () => {
  const pkg = installed()
  const env = { HOME: join(dir, "home-2"), MANINA_RELEASE_URL: server.url.href.replace(/\/$/, "") }
  const good = sums
  sums = `${"0".repeat(64)}  ${archive}\n`
  try {
    const post = await node_(join(pkg, "bin", "postinstall.js"), [], env)
    expect(post.code).toBe(0)
    expect(post.stderr).toContain("does not match the release's SHA256SUMS; the program will be fetched when manina first runs.")
    expect(existsSync(join(env.HOME, ".manina", "versions", "9.9.9", name))).toBe(false)
    const ran = await node_(join(pkg, "bin", "manina.js"), ["version"], env)
    expect(ran.code).toBe(1)
    expect(ran.stderr).toContain("does not match the release's SHA256SUMS")
  } finally {
    sums = good
  }
  // Once the release is right, the first run fetches it.
  expect((await node_(join(pkg, "bin", "manina.js"), ["version"], env)).stdout).toBe(`program version from ${pkg}\n`)
})

test.skipIf(skip)("offline, postinstall says the program comes on first run, and succeeds", async () => {
  const pkg = installed()
  const closed = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") })
  const url = closed.url.href.replace(/\/$/, "")
  closed.stop(true)
  const post = await node_(join(pkg, "bin", "postinstall.js"), [], { HOME: join(dir, "home-3"), MANINA_RELEASE_URL: url })
  expect(post.code).toBe(0)
  expect(post.stderr).toEndWith("the program will be fetched when manina first runs.\n")
  expect(post.stderr.trim().split("\n").length).toBeLessThanOrEqual(2) // "fetching…", then why not
})

test.skipIf(skip)("in this repository's own checkout, postinstall fetches nothing", async () => {
  requests = []
  const home = join(dir, "home-4")
  const post = await node_(join(root, "npm", "bin", "postinstall.js"), [], { HOME: home, MANINA_RELEASE_URL: server.url.href.replace(/\/$/, "") })
  expect([post.code, post.stderr, requests, existsSync(join(home, ".manina"))]).toEqual([0, "", [], false])
})

test.skipIf(skip)("postinstall fetches only for a global install, and not in CI", async () => {
  const pkg = installed()
  for (const [i, env] of ([{ npm_config_global: "" }, { npm_config_global: "false" }, { CI: "true" }] as Record<string, string>[]).entries()) {
    requests = []
    const home = join(dir, `home-quiet-${i}`)
    const post = await node_(join(pkg, "bin", "postinstall.js"), [], { HOME: home, MANINA_RELEASE_URL: server.url.href.replace(/\/$/, ""), ...env })
    expect([post.code, post.stderr, requests, existsSync(join(home, ".manina"))]).toEqual([0, "", [], false])
  }
})

test.skipIf(skip)("a download that trickles does not hold npm install past its deadline", async () => {
  const pkg = installed()
  const started = Date.now()
  const post = await node_(join(pkg, "bin", "postinstall.js"), [], { HOME: join(dir, "home-slow"), MANINA_RELEASE_URL: server.url.href + "slow", MANINA_POSTINSTALL_DEADLINE_MS: "500" })
  expect(post.code).toBe(0)
  expect(post.stderr).toContain("fetching it took over a minute; the program will be fetched when manina first runs.")
  expect(Date.now() - started).toBeLessThan(5000)
})

/** A MANINA_INSTALL_DIR whose folder for this computer already holds `files`. */
function installDir(files: Record<string, string>): string {
  const home = mkdtempSync(join(dir, "install-"))
  mkdirSync(join(home, name), { recursive: true })
  for (const [file, text] of Object.entries(files)) {
    writeFileSync(join(home, name, file), text)
    chmodSync(join(home, name, file), 0o755)
  }
  return home
}

test.skipIf(skip)("the launcher never takes away what it did not put there", async () => {
  // The review of 26ad83b: a notes.txt beside an unfinished program, in a MANINA_INSTALL_DIR, was deleted with it.
  const pkg = installed()
  const home = installDir({ "notes.txt": "mine" })
  const ran = await node_(join(pkg, "bin", "manina.js"), ["version"], { HOME: join(dir, "home-5"), MANINA_INSTALL_DIR: home, MANINA_RELEASE_URL: server.url.href.replace(/\/$/, "") })
  expect(ran).toMatchObject({ code: 0, stdout: `program version from ${pkg}\n` })
  expect(readFileSync(join(home, name, "notes.txt"), "utf8")).toBe("mine")
})

test.skipIf(skip)("a MANINA_INSTALL_DIR holding another version's program: the launcher fetches its own", async () => {
  // The review of 26ad83b: the 9.9.9 launcher ran the 0.2.0 program it found there.
  const pkg = installed()
  for (const files of [{ manina: "#!/bin/sh\necho old\n" }, { manina: "#!/bin/sh\necho old\n", ".manina-version": "0.2.0\n", "notes.txt": "mine" }] as Record<string, string>[]) {
    const home = installDir(files)
    requests = []
    const env = { HOME: join(dir, "home-6"), MANINA_INSTALL_DIR: home, MANINA_RELEASE_URL: server.url.href.replace(/\/$/, "") }
    expect((await node_(join(pkg, "bin", "manina.js"), ["version"], env)).stdout).toBe(`program version from ${pkg}\n`)
    expect(requests.sort()).toEqual(["SHA256SUMS", archive].sort())
    if ("notes.txt" in files) expect(readFileSync(join(home, name, "notes.txt"), "utf8")).toBe("mine")
    // Its own is used from then on.
    requests = []
    expect((await node_(join(pkg, "bin", "manina.js"), ["version"], env)).stdout).toBe(`program version from ${pkg}\n`)
    expect(requests).toEqual([])
  }
})

test.skipIf(skip)("two fetches at once both end with the whole program", async () => {
  const pkg = installed()
  for (const files of [undefined, { "notes.txt": "mine" }]) {
    const home = files ? installDir(files) : join(mkdtempSync(join(dir, "install-")), "fresh")
    const env = { HOME: join(dir, "home-7"), MANINA_INSTALL_DIR: home, MANINA_RELEASE_URL: server.url.href.replace(/\/$/, "") }
    const both = await Promise.all([1, 2, 3].map(() => node_(join(pkg, "bin", "manina.js"), ["version"], env)))
    for (const ran of both) expect(ran).toMatchObject({ code: 0, stdout: `program version from ${pkg}\n` })
    expect(readdirSync(home).filter((f) => f.startsWith(".fetching-"))).toEqual([])
  }
})
