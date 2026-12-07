// The npm package's launcher and its postinstall, run with Node.js as npm runs them, against a release made up here
// and served from this process. HOME is a folder of the test's own: nothing is fetched into this computer's ~/.manina.
import { afterAll, beforeAll, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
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

async function node_(script: string, args: string[], env: Record<string, string>) {
  const child = Bun.spawn([node!, script, ...args], { env: { PATH: process.env.PATH ?? "", ...env }, stdout: "pipe", stderr: "pipe" })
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
