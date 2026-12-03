// Stats turned off where a command runs reach a server that is already running, which may be another build (a
// release server used by a command from source): the real command line from source, against a server here. Never
// sent anywhere: the server here has no stats sink, the command has stats off, and any request that would leave
// this computer goes to a proxy that is not there.

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { STATS_HEADERS, type Connection } from "@manina/client"
import { holdStatsOff, setStatsSink, setStatsOffHere, statsHeldOff, statsOffByEnv, VERSION } from "@manina/core"
import { createApp, serviceEnv, statsHeaders } from "@manina/server"
import { iphone } from "../src/iphone.ts"
import { Output } from "../src/output.ts"
import { phone } from "../src/phone.ts"
import { find } from "../src/tasks.ts"

const CLI = join(import.meta.dir, "..", "src", "index.ts")
const { app } = createApp({ token: "secret", resolveBrain: () => ({ actor: { id: "none", act: async () => ({}) as never, locate: async () => ({}) as never } }), pickDevice: async () => ({}) as never })
/** Each request the server here got: its path, and whether it carried the token and the off header. */
const requests: { path: string; token: boolean; off: boolean }[] = []
let server: ReturnType<typeof Bun.serve>

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req) => {
      requests.push({ path: new URL(req.url).pathname, token: req.headers.get("authorization") === "Bearer secret", off: req.headers.get(STATS_HEADERS.off) === "1" })
      return app.fetch(req)
    },
  })
})
afterAll(() => server.stop(true))
afterEach(() => {
  requests.length = 0
  holdStatsOff(false)
})

/** The command line from source, as a release build (with a key) unless `source`, on a config dir that names the server here. */
async function cli(args: string[], o: { env?: Record<string, string>; source?: boolean; off?: boolean } = {}) {
  const config = mkdtempSync(join(tmpdir(), "manina-stats-off-"))
  writeFileSync(join(config, "server.json"), JSON.stringify({ port: server.port, token: "secret", pid: process.pid, version: VERSION, schedules: false }), { mode: 0o600 })
  if (o.off) writeFileSync(join(config, "telemetry.json"), JSON.stringify({ id: crypto.randomUUID(), off: true, noticed: 2, first: new Date().toISOString() }))
  const env: Record<string, string | undefined> = { ...process.env, MANINA_CONFIG_DIR: config, HTTPS_PROXY: "http://127.0.0.1:9", HTTP_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,localhost", NODE_ENV: "production", ...o.env }
  for (const name of ["DO_NOT_TRACK", "MANINA_TELEMETRY", "CI"]) if (!o.env?.[name]) delete env[name]
  const define = o.source ? [] : ["--define", 'MANINA_TELEMETRY_KEY="test-key"']
  const child = Bun.spawn([process.execPath, ...define, CLI, ...args], { env, stdout: "pipe", stderr: "pipe" })
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  return { out, err, code }
}

/** Every request with the token carried the off header, there was one at least, and the server holds its stats off. */
function heldOffByEach() {
  const authed = requests.filter((r) => r.token)
  expect(authed.length).toBeGreaterThan(0)
  expect(authed.filter((r) => !r.off)).toEqual([])
  expect(statsHeldOff()).toBe(true)
}

test("DO_NOT_TRACK where `manina web --no-open` runs: every request it makes says so, and the running server stops its stats", async () => {
  await cli(["web", "--no-open"], { env: { DO_NOT_TRACK: "1" } })
  expect(requests.some((r) => r.path === "/health")).toBe(true)
  expect(requests).toContainEqual({ path: "/web/", token: false, off: true })
  heldOffByEach()
}, 30_000)

test("starting a server while one already runs carries the off flag on its health check", async () => {
  const { code } = await cli(["serve"], { source: true })
  expect(code).toBe(0)
  expect(requests).toEqual([{ path: "/health", token: true, off: true }])
  heldOffByEach()
}, 30_000)

test("DO_NOT_TRACK where `manina serve --ensure` runs: the same, and it still prints where the server is", async () => {
  const { out, code } = await cli(["serve", "--ensure"], { env: { DO_NOT_TRACK: "1" } })
  expect(code).toBe(0)
  expect(JSON.parse(out)).toMatchObject({ url: `http://127.0.0.1:${server.port}`, version: VERSION })
  heldOffByEach()
}, 30_000)

test("CI, MANINA_TELEMETRY=0, or `manina telemetry off` where a command runs: the server stops its stats", async () => {
  const cases: Parameters<typeof cli>[1][] = [{ env: { CI: "true" } }, { env: { MANINA_TELEMETRY: "0" } }, { off: true }]
  for (const o of cases) {
    await cli(["serve", "--ensure"], o)
    heldOffByEach()
    requests.length = 0
    holdStatsOff(false)
  }
}, 30_000)

test("a command from source, which has no key, makes a running release server stop its stats too", async () => {
  await cli(["serve", "--ensure"], { source: true })
  heldOffByEach()
}, 30_000)

test("a client whose stats are on says nothing of it, and says the way in and its agent", () => {
  setStatsOffHere(() => undefined)
  try {
    expect(statsHeaders("run")[STATS_HEADERS.off]).toBeUndefined()
    expect(statsHeaders("run")[STATS_HEADERS.way]).toBe("run")
  } finally {
    setStatsOffHere(() => statsOffByEnv())
  }
  setStatsOffHere(() => "off")
  try {
    expect(statsHeaders()[STATS_HEADERS.off]).toBe("1")
  } finally {
    setStatsOffHere(() => statsOffByEnv())
  }
})

test("the background service keeps stats off when any switch turned them off where it was installed, CI too", () => {
  expect(serviceEnv({ PATH: "/bin", CI: "true" })).toEqual({ PATH: "/bin", MANINA_TELEMETRY: "0" })
  expect(serviceEnv({ PATH: "/bin", DO_NOT_TRACK: "1" })).toEqual({ PATH: "/bin", MANINA_TELEMETRY: "0" })
  expect(serviceEnv({ PATH: "/bin", MANINA_TELEMETRY: "off", MANINA_CONFIG_DIR: "/c" })).toEqual({ PATH: "/bin", MANINA_CONFIG_DIR: "/c", MANINA_TELEMETRY: "0" })
  expect(serviceEnv({ PATH: "/bin" })).toEqual({ PATH: "/bin" })
})

test("phone use counts a screenshot, the result of a find and each direct command; raw keyboard and pointer reports are command totals only", async () => {
  const acted: unknown[] = []
  const out = new Output(false)
  out.print = () => {}
  let tapped = false
  const api = {
    bytes: async () => new Uint8Array(),
    get: async () => ({ phone: "iphone", name: "", width: 1, height: 1, picture: "" }),
    post: async (path: string) => (path === "/phones/act" ? { ok: true, phone: "iphone" } : { x: 0, y: 0, on_screen: tapped, present_prob: Number(tapped), tapped }),
  } as unknown as Connection
  setStatsSink((event, props) => { if (event === "phone_used") acted.push(props.acted) })
  try {
    await iphone(api, out, ["input", "home"])
    expect(acted).toEqual([])
    await iphone(api, out, ["shot", join(mkdtempSync(join(tmpdir(), "manina-shot-")), "shot.jpg")])
    await find(api, out, ["example", "--tap"])
    tapped = true
    await find(api, out, ["example", "--tap"])
    expect(acted).toEqual([false, false, true])
    acted.length = 0
    // A picture of the screen only looks; a tap or typing acts.
    await phone(api, out, "screen", [join(mkdtempSync(join(tmpdir(), "manina-screen-")), "screen.jpg")])
    await phone(api, out, "tap", ["1", "1"])
    await phone(api, out, "type", ["hello"])
    expect(acted).toEqual([false, true, true])
  } finally {
    setStatsSink(undefined)
  }
})
