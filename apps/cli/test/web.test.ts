import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createApp, webAddress } from "@manina/server"
import { hasPage, openPage, openSkydivePage } from "../src/web.ts"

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
  expect(opened).toBe("yes")
  expect(args.join(" ")).not.toContain(info.token)
  // the file that was readable by all is not the one written to: another took its place, and nothing is left over
  expect(readdirSync(dir)).toEqual(["web.html"])
  expect(args.at(-1)).toBe(file)
  if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600)
  const page = readFileSync(file, "utf8")
  expect(page).toContain(`<meta http-equiv="refresh" content="0; url=${webAddress(info)}">`)
  expect(page).not.toContain("<script")
})

const servers: ReturnType<typeof Bun.serve>[] = []
afterAll(() => servers.forEach((server) => server.stop(true)))

test("a server from before the page existed is told apart from one that has it, and from one whose page is broken", async () => {
  const { app } = createApp({ token: "secret" })
  const now = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: app.fetch })
  // the server as it was: everything needs the token, and there is no page
  const before = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json({ error: "unauthorized" }, { status: 401 }) })
  // a server of now whose page could not be built: stopping it would not help, and a task may be going on in it
  let reason: { error: string } | null = { error: "the page could not be built" }
  const broken = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => Response.json(reason, { status: 500 }) })
  servers.push(now, before, broken)
  expect(await hasPage({ port: now.port! })).toBe(true)
  expect(await hasPage({ port: before.port! })).toBe(false)
  await expect(hasPage({ port: broken.port! })).rejects.toThrow("the Manina server could not send the page (HTTP 500: the page could not be built)")
  reason = null
  await expect(hasPage({ port: broken.port! })).rejects.toThrow("the Manina server could not send the page (HTTP 500)")
  const free = before.port!
  before.stop(true)
  await expect(hasPage({ port: free })).rejects.toThrow("the Manina server did not send the page")
}, 30_000)

test("Skydive opens its own view through the private file, even without a browser launcher", async () => {
  const file = join(dir, "skydive.html")
  await openSkydivePage(info, true, file)
  expect(readFileSync(file, "utf8")).toContain(`http://127.0.0.1:${info.port}/web/?skydive#token=${info.token}`)
})
