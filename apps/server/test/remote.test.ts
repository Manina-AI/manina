import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  connect,
  createApp,
  deviceAllowed,
  fingerprint,
  hashToken,
  readRemoteConfig,
  remoteEndpoint,
  tailscaleServeOff,
  tailscaleServeOn,
  tailscaleStatus,
  writeRemoteConfig,
  type ExecFn,
} from "../src/index.ts"
import type { DeviceInfo } from "@manina/core"

let dir = ""
const savedEnv: Record<string, string | undefined> = {}
const ENV_KEYS = ["MANINA_CONFIG_DIR", "MANINA_URL", "MANINA_TOKEN", "MANINA_LOCAL"] as const

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
  dir = mkdtempSync(join(tmpdir(), "manina-remote-"))
  process.env.MANINA_CONFIG_DIR = dir
  delete process.env.MANINA_URL
  delete process.env.MANINA_TOKEN
  delete process.env.MANINA_LOCAL
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
  rmSync(dir, { recursive: true, force: true })
})

test("app allows configured remote host and persistent remote token dynamically, and still blocks unknown hosts", async () => {
  const { app } = createApp({ token: "local-secret" })

  // Before remote is enabled: non-localhost Host is 403
  const blocked = await app.request("http://my-mac.tail1234.ts.net/health", {
    headers: { Authorization: "Bearer local-secret" },
  })
  expect(blocked.status).toBe(403)

  // Enable remote in remote.json (no server restart)
  writeRemoteConfig({
    host: {
      enabled: true,
      token: "remote-secret",
      hosts: ["my-mac.tail1234.ts.net"],
      url: "https://my-mac.tail1234.ts.net",
      via: "tailscale",
    },
  })

  // Missing or wrong token is 401
  const noAuth = await app.request("http://my-mac.tail1234.ts.net/health")
  expect(noAuth.status).toBe(401)
  const wrongAuth = await app.request("http://my-mac.tail1234.ts.net/health", {
    headers: { Authorization: "Bearer wrong-token" },
  })
  expect(wrongAuth.status).toBe(401)

  // Allowed Host + persistent remote token succeeds
  const allowed = await app.request("http://my-mac.tail1234.ts.net/health", {
    headers: { Authorization: "Bearer remote-secret" },
  })
  expect(allowed.status).toBe(200)

  // Unknown Host is still refused even with the valid remote token (DNS rebinding protection)
  const evil = await app.request("http://evil.example.com/health", {
    headers: { Authorization: "Bearer remote-secret" },
  })
  expect(evil.status).toBe(403)

  // Disabling remote takes effect immediately
  writeRemoteConfig({})
  expect(readRemoteConfig().host).toBeUndefined()
  const afterOff = await app.request("http://my-mac.tail1234.ts.net/health", {
    headers: { Authorization: "Bearer remote-secret" },
  })
  expect(afterOff.status).toBe(403)
  const localWithOldRemoteToken = await app.request("http://127.0.0.1/health", {
    headers: { Authorization: "Bearer remote-secret" },
  })
  expect(localWithOldRemoteToken.status).toBe(401)
})

test("remoteEndpoint precedence: env over saved config, MANINA_LOCAL bypasses, missing token throws", () => {
  expect(remoteEndpoint()).toBeUndefined()

  writeRemoteConfig({ client: { url: "https://saved.tail.ts.net/", token: "saved-tok" } })
  expect(remoteEndpoint()).toEqual({
    endpoint: { url: "https://saved.tail.ts.net", token: "saved-tok" },
    source: "config",
  })

  process.env.MANINA_URL = "https://env.tail.ts.net/"
  expect(() => remoteEndpoint()).toThrow("MANINA_URL is set without MANINA_TOKEN")

  process.env.MANINA_TOKEN = "env-tok"
  expect(remoteEndpoint()).toEqual({
    endpoint: { url: "https://env.tail.ts.net", token: "env-tok" },
    source: "env",
  })

  process.env.MANINA_LOCAL = "1"
  expect(remoteEndpoint()).toBeUndefined()
})

test("connect() routes to remote server over HTTP when MANINA_URL and MANINA_TOKEN are set", async () => {
  // Use a lightweight HTTP stand-in rather than in-process createApp so CI=true stats headers
  // do not flip the process-global holdStatsOff() flag for telemetry tests.
  const srv = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      if (req.headers.get("authorization") !== "Bearer remote-tok") {
        return Response.json({ error: "unauthorized" }, { status: 401 })
      }
      return Response.json({ version: "0.2.6", pid: process.pid, schedules: false })
    },
  })
  try {
    process.env.MANINA_URL = `http://127.0.0.1:${srv.port}`
    process.env.MANINA_TOKEN = "remote-tok"
    const api = await connect("run")
    const health = await api.get("/health")
    expect(health.version).toBe("0.2.6")
  } finally {
    srv.stop(true)
  }
})

test("tailscaleStatus handles not installed, logged out, missing MagicDNS, and running states", async () => {
  const missing = await tailscaleStatus(undefined, () => undefined)
  expect(missing.ok).toBe(false)
  if (!missing.ok) expect(missing.reason).toBe("not_installed")

  const execLoggedOut: ExecFn = async () => ({
    exitCode: 0,
    stdout: JSON.stringify({ BackendState: "NeedsLogin" }),
    stderr: "",
  })
  const loggedOut = await tailscaleStatus(execLoggedOut, () => "/usr/bin/tailscale")
  expect(loggedOut.ok).toBe(false)
  if (!loggedOut.ok) expect(loggedOut.reason).toBe("logged_out")

  const execNoDns: ExecFn = async () => ({
    exitCode: 0,
    stdout: JSON.stringify({ BackendState: "Running", Self: { DNSName: "", TailscaleIPs: ["100.64.0.1"] } }),
    stderr: "",
  })
  const noDns = await tailscaleStatus(execNoDns, () => "/usr/bin/tailscale")
  expect(noDns.ok).toBe(false)
  if (!noDns.ok) expect(noDns.reason).toBe("no_dns_name")

  const execOk: ExecFn = async () => ({
    exitCode: 0,
    stdout: JSON.stringify({
      BackendState: "Running",
      Self: { DNSName: "mac.tail1234.ts.net.", TailscaleIPs: ["100.64.0.1"] },
    }),
    stderr: "",
  })
  const ok = await tailscaleStatus(execOk, () => "/usr/bin/tailscale")
  expect(ok).toEqual({
    ok: true,
    bin: "/usr/bin/tailscale",
    dnsName: "mac.tail1234.ts.net",
    ips: ["100.64.0.1"],
    backendState: "Running",
  })
})

test("tailscaleServeOn surfaces Serve enable URL and succeeds when enabled", async () => {
  const execNeedsEnable: ExecFn = async () => ({
    exitCode: 1,
    stdout: "",
    stderr: "Serve is not enabled on your tailnet.\nTo enable, visit: https://login.tailscale.com/f/serve?node=abc123\n",
  })
  const needs = await tailscaleServeOn("/usr/bin/tailscale", "mac.tail1234.ts.net", 4096, 443, execNeedsEnable)
  expect(needs.ok).toBe(false)
  if (!needs.ok) expect(needs.needsEnableUrl).toBe("https://login.tailscale.com/f/serve?node=abc123")

  const seen: string[][] = []
  const execOk: ExecFn = async (cmd) => {
    seen.push(cmd)
    return { exitCode: 0, stdout: "", stderr: "" }
  }
  const ok = await tailscaleServeOn("/usr/bin/tailscale", "mac.tail1234.ts.net", 4096, 8443, execOk)
  expect(ok).toEqual({ ok: true, url: "https://mac.tail1234.ts.net:8443" })
  expect(seen[0]).toEqual(["/usr/bin/tailscale", "serve", "--bg", "--https=8443", "http://127.0.0.1:4096"])

  const stopped = await tailscaleServeOff("/usr/bin/tailscale", 8443, execOk)
  expect(stopped).toBe(true)
  expect(seen[1]).toEqual(["/usr/bin/tailscale", "serve", "--https=8443", "off"])
})

test("/onboard/:code serves short-lived credentials + Planner docs, expires with 410, and /docs requires auth", async () => {
  const { app } = createApp({ token: "local-secret" })

  writeRemoteConfig({
    host: {
      enabled: true,
      token: "remote-secret",
      hosts: ["my-mac.tail1234.ts.net"],
      url: "https://my-mac.tail1234.ts.net",
      via: "tailscale",
      phones: ["iphone:15pro"],
      onboard: { code: "good-code", expiresAt: Date.now() + 60_000 },
    },
  })

  // Wrong code is 404
  expect((await app.request("http://my-mac.tail1234.ts.net/onboard/wrong")).status).toBe(404)

  // Valid code returns Markdown with credentials, allowed phone, and Planner mode guidance
  const onboard = await app.request("http://my-mac.tail1234.ts.net/onboard/good-code")
  expect(onboard.status).toBe(200)
  const md = await onboard.text()
  expect(md).toContain("https://my-mac.tail1234.ts.net")
  // A token of the client's own, written once, for the shell; the examples read it from there. Not the shared one.
  const token = md.match(/export MANINA_TOKEN='([0-9a-f]+)'/)![1]!
  expect(md.split(token).length - 1).toBe(1)
  expect(md).not.toContain("remote-secret")
  expect(md).toContain(fingerprint(token))
  expect(md).toContain('-H "Authorization: Bearer $MANINA_TOKEN"')
  expect(md).toContain("iphone:15pro")
  expect(md).toContain("POST /runs")
  // The link works once.
  expect((await app.request("http://my-mac.tail1234.ts.net/onboard/good-code")).status).toBe(404)
  expect(readRemoteConfig().host?.clients?.map((c) => c.scope)).toEqual(["read"])

  // Expired link returns 410 Gone
  writeRemoteConfig({
    host: {
      enabled: true,
      token: "remote-secret",
      hosts: ["my-mac.tail1234.ts.net"],
      url: "https://my-mac.tail1234.ts.net",
      via: "tailscale",
      onboard: { code: "good-code", expiresAt: Date.now() - 1000 },
    },
  })
  expect((await app.request("http://my-mac.tail1234.ts.net/onboard/good-code")).status).toBe(410)

  // /docs requires Bearer token and does not echo the token
  expect((await app.request("http://my-mac.tail1234.ts.net/docs")).status).toBe(401)
  const docs = await app.request("http://my-mac.tail1234.ts.net/docs", {
    headers: { Authorization: "Bearer remote-secret" },
  })
  expect(docs.status).toBe(200)
  const docsText = await docs.text()
  expect(docsText).toContain("POST /runs")
  expect(docsText).not.toContain("remote-secret")
})

test("remote phone allowlist blocks disallowed phones with 403 and defaults to sole allowed phone", async () => {
  const picked: (string | undefined)[] = []
  const { app } = createApp({
    token: "local-secret",
    pickOne: async (spec) => {
      picked.push(spec)
      throw new Error("stop-after-pick")
    },
  })

  writeRemoteConfig({
    host: {
      enabled: true,
      token: "remote-secret",
      hosts: ["my-mac.tail1234.ts.net"],
      url: "https://my-mac.tail1234.ts.net",
      via: "tailscale",
      phones: ["iphone:15pro"],
    },
  })

  // Disallowed phone is 403 before pickOne is even called
  const denied = await app.request("http://my-mac.tail1234.ts.net/phones/screen?phone=android:emulator-5554", {
    headers: { Authorization: "Bearer remote-secret" },
  })
  expect(denied.status).toBe(403)
  expect(picked).toEqual([])

  // Omitting phone defaults to the sole allowed phone ("iphone:15pro")
  await app.request("http://my-mac.tail1234.ts.net/phones/screen", {
    headers: { Authorization: "Bearer remote-secret" },
  })
  expect(picked).toEqual(["iphone:15pro"])
})

test("a remote token limited to one iPhone cannot drive or watch another, nor read every phone's history", async () => {
  const { app } = createApp({ token: "local-secret", iphoneInput: async () => {} })
  writeRemoteConfig({
    host: { enabled: true, token: "remote-secret", hosts: ["my-mac.tail1234.ts.net"], url: "https://my-mac.tail1234.ts.net", via: "tailscale", phones: ["iphone:work"] },
  })
  const headers = { Authorization: "Bearer remote-secret", "Content-Type": "application/json" }
  const input = await app.request("http://my-mac.tail1234.ts.net/iphone/input", { method: "POST", headers, body: JSON.stringify({ phone: "iphone:personal", line: "key home" }) })
  expect(input.status).toBe(403)
  expect((await app.request("http://my-mac.tail1234.ts.net/iphone/screen?phone=iphone:personal", { headers })).status).toBe(403)
  expect((await app.request("http://my-mac.tail1234.ts.net/history", { headers })).status).toBe(403)
  // Nor have another phone driven by a saved task, nor sign the owner out.
  const task = { title: "x", goal: "Open Settings", platform: "iphone:personal", schedule: { kind: "interval", minutes: 5 } }
  expect((await app.request("http://my-mac.tail1234.ts.net/intents", { method: "PUT", headers, body: JSON.stringify(task) })).status).toBe(403)
  expect((await app.request("http://my-mac.tail1234.ts.net/auth/manina", { method: "DELETE", headers })).status).toBe(403)
})

test("GET /devices for a remote token shows the only iPhone, listed as iphone, when it is allowed by its name", () => {
  const iphone = (name: string, id: string): DeviceInfo => ({ id, platform: "iphone", state: "device", iphone: { name } as NonNullable<DeviceInfo["iphone"]> })
  expect(deviceAllowed(iphone("thirteen", "iphone"), ["iphone:thirteen"])).toBe(true)
  expect(deviceAllowed(iphone("thirteen", "iphone:thirteen"), ["iphone:thirteen"])).toBe(true)
  expect(deviceAllowed(iphone("fifteen", "iphone:fifteen"), ["iphone:thirteen"])).toBe(false)
  expect(deviceAllowed({ id: "emulator-5554", platform: "android" }, ["iphone:thirteen"])).toBe(false)
})

test("a client token of its own: read-only sees but cannot tap, allowed it can, revoked it gets 401 on its next request; the shared token still works with a warning", async () => {
  const device = { id: "test", platform: "android" } as never
  const { app } = createApp({ token: "local-secret", pickOne: async () => ({ phone: "android:test", device }) })
  const host = (scope: "read" | "control", clients = true) => ({
    host: {
      enabled: true,
      token: "shared-secret",
      hosts: ["my-mac.tail1234.ts.net"],
      url: "https://my-mac.tail1234.ts.net",
      via: "tailscale" as const,
      ...(clients ? { clients: [{ id: "1", tokenHash: hashToken("client-secret"), scope, createdAt: 0 }] } : {}),
    },
  })
  const ask = (token: string, path: string, body?: object) =>
    app.request("http://my-mac.tail1234.ts.net" + path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    })

  writeRemoteConfig(host("read"))
  expect((await ask("client-secret", "/health")).status).toBe(200)
  const refused = await ask("client-secret", "/phones/act", { op: "home" })
  expect(refused.status).toBe(403)
  expect(((await refused.json()) as { code: string }).code).toBe("read_only")
  expect((await ask("client-secret", "/runs", { goal: "open Settings" })).status).toBe(403)

  writeRemoteConfig(host("control"))
  const allowed = await ask("client-secret", "/phones/act", { op: "home" })
  expect(allowed.status).not.toBe(403)
  expect(allowed.status).not.toBe(401)
  // What is the owner's stays the owner's.
  expect((await ask("client-secret", "/shutdown", {})).status).toBe(403)

  writeRemoteConfig(host("control", false))
  expect((await ask("client-secret", "/health")).status).toBe(401)

  const shared = await ask("shared-secret", "/health")
  expect(shared.status).toBe(200)
  expect(shared.headers.get("Manina-Warning")).toContain("manina remote rotate")
})
