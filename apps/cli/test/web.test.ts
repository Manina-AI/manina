import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createApp, webAddress } from "@manina/server"
import { doorway, openPage, servesPage } from "../src/web.ts"

const dir = mkdtempSync(join(tmpdir(), "manina-web-"))
const info = { port: 4096, token: "0123abcdef" }

test("the browser is sent to a file only this account can read, and the token is in no program's arguments", async () => {
  const file = join(dir, "web.html")
  // one left by an earlier run, readable by all
  writeFileSync(file, "old", { mode: 0o644 })
  let args: string[] = []
  const opened = await openPage(info, file, (given) => {
    args = [process.execPath, "-e", "process.exit(0)", given]
    return args
  })
  expect(opened).toBe(true)
  expect(args.join(" ")).not.toContain(info.token)
  expect(args.at(-1)).toBe(file)
  if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600)
  const page = readFileSync(file, "utf8")
  expect(page).toContain(`<meta http-equiv="refresh" content="0; url=${webAddress(info)}">`)
  expect(page).not.toContain("<script")
})

test("an opener that is not there, or that fails, is said: no browser was opened", async () => {
  const file = join(dir, "web.html")
  expect(await openPage(info, file, () => ["manina-no-such-opener", file])).toBe(false)
  expect(await openPage(info, file, () => [process.execPath, "-e", "process.exit(1)", file])).toBe(false)
})

test("only the address of the page is written into the file", () => {
  for (const url of ["http://evil.test/web/#token=ab", "http://127.0.0.1:1/web/#token=ab\"><script>", "javascript:alert(1)", "http://127.0.0.1:1/web/#token="]) expect(() => doorway(url)).toThrow("not the address of the page")
})

const servers: ReturnType<typeof Bun.serve>[] = []
afterAll(() => servers.forEach((server) => server.stop(true)))

test("a server from before the page existed is told apart from one that has it", async () => {
  const { app } = createApp({ token: "secret" })
  const now = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app.fetch })
  // the server as it was: everything needs the token, and there is no page
  const before = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ error: "unauthorized" }, { status: 401 }) })
  servers.push(now, before)
  expect(await servesPage({ port: now.port! })).toBe(true)
  expect(await servesPage({ port: before.port! })).toBe(false)
  const free = before.port!
  before.stop(true)
  expect(await servesPage({ port: free })).toBe(false)
}, 30_000)
