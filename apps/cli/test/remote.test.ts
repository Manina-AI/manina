import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fingerprint, readRemoteConfig, writeRemoteConfig, type ExecFn, type ServerInfo } from "@manina/server"
import { Output } from "../src/output.ts"
import { remoteCommand } from "../src/remote.ts"

let dir = ""
const savedEnv: Record<string, string | undefined> = {}
const ENV_KEYS = ["MANINA_CONFIG_DIR", "MANINA_URL", "MANINA_TOKEN", "MANINA_LOCAL"] as const

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
  dir = mkdtempSync(join(tmpdir(), "manina-cli-remote-"))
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

async function runJson(args: string[], deps?: Parameters<typeof remoteCommand>[2]): Promise<{ code: number; data: any }> {
  const lines: string[] = []
  const orig = console.log
  console.log = (...items: unknown[]) => lines.push(items.map(String).join(" "))
  try {
    const code = await remoteCommand(new Output(true), args, deps)
    const parsed = JSON.parse(lines.join("\n"))
    return { code, data: parsed.data }
  } finally {
    console.log = orig
  }
}

const fakeLocal = async (): Promise<ServerInfo> => ({
  port: 43210,
  token: "local-tok",
  pid: process.pid,
  version: "0.2.5",
  schedules: false,
})

test("remote setup via Tailscale writes remote.json and prints short-lived onboarding link without raw token in prompt", async () => {
  const calls: string[][] = []
  const exec: ExecFn = async (cmd) => {
    calls.push(cmd)
    if (cmd[1] === "status") {
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          BackendState: "Running",
          Self: { DNSName: "work-mac.tail999.ts.net.", TailscaleIPs: ["100.64.1.2"] },
        }),
        stderr: "",
      }
    }
    return { exitCode: 0, stdout: "", stderr: "" }
  }

  let shortCount = 0
  const shorten = async (_target: string) => ({ url: `https://manina.ai/r/test000${++shortCount}`, shortened: true })

  const setup = await runJson(["setup", "--phone", "iphone:15pro"], {
    ensureLocal: fakeLocal,
    exec,
    findTailscale: () => "/usr/bin/tailscale",
    shorten,
    phonesHere: async () => ["iphone:15pro"],
  })

  expect(setup.code).toBe(0)
  expect(setup.data.ok).toBe(true)
  expect(setup.data.url).toBe("https://work-mac.tail999.ts.net")
  expect(setup.data.via).toBe("tailscale")
  expect(setup.data.localPort).toBe(43210)
  expect(setup.data.phones).toEqual(["iphone:15pro"])
  expect(setup.data.onboardUrl).toBe("https://manina.ai/r/test0001")
  expect(setup.data.directOnboardUrl).toStartWith("https://work-mac.tail999.ts.net/onboard/")
  // Chat prompt uses the temporary manina.ai shortlink and never leaks the raw bearer token
  expect(setup.data.prompt).toBe("Read https://manina.ai/r/test0001 to control my phone via Manina.")
  expect(setup.data.token).toBeUndefined()
  expect(readRemoteConfig().host?.phones).toEqual(["iphone:15pro"])
  expect(calls[1]).toEqual(["/usr/bin/tailscale", "serve", "--bg", "http://127.0.0.1:43210"])

  // `remote link` mints a fresh link, with the name the client it makes gets
  const relink = await runJson(["link", "--ttl", "5", "--name", "laptop"], { ensureLocal: fakeLocal, shorten })
  expect(relink.code).toBe(0)
  expect(relink.data.onboardUrl).toBe("https://manina.ai/r/test0002")
  expect(readRemoteConfig().host?.onboard?.name).toBe("laptop")

  // A shared token of an older version stays through `link`, and `rotate` turns it off
  writeRemoteConfig({ ...readRemoteConfig(), host: { ...readRemoteConfig().host!, token: "old-shared" } })
  await runJson(["link"], { ensureLocal: fakeLocal, shorten })
  expect(readRemoteConfig().host?.token).toBe("old-shared")
  const rotated = await runJson(["rotate"], { ensureLocal: fakeLocal, shorten })
  expect(rotated.code).toBe(0)
  expect(rotated.data.sharedTokenRemoved).toBe(true)
  expect(rotated.data.onboardUrl).toBe("https://manina.ai/r/test0004")
  expect(readRemoteConfig().host?.token).toBeUndefined()

  // Off removes host config and calls tailscale serve off
  const off = await runJson(["off"], {
    exec,
    findTailscale: () => "/usr/bin/tailscale",
  })
  expect(off.code).toBe(0)
  expect(off.data.wasEnabled).toBe(true)
  expect(off.data.tailscaleStopped).toBe(true)
  expect(readRemoteConfig().host).toBeUndefined()
})

test("remote setup supports manual reverse-proxy mode without Tailscale", async () => {
  const setup = await runJson(["setup", "--direct", "--host", "phone.example.ts.net", "--url", "https://phone.example.ts.net"], {
    ensureLocal: fakeLocal,
  })
  expect(setup.code).toBe(0)
  expect(setup.data.via).toBe("manual")
  expect(setup.data.hosts).toEqual(["phone.example.ts.net"])
  expect(readRemoteConfig().host?.url).toBe("https://phone.example.ts.net")
})

test("remote setup takes a bare iPhone name as that iPhone, and refuses a phone this computer does not have", async () => {
  const args = ["setup", "--direct", "--host", "phone.example.ts.net", "--url", "https://phone.example.ts.net", "--phone"]
  const phonesHere = async () => ["iphone:main"]
  const ok = await runJson([...args, "main"], { ensureLocal: fakeLocal, phonesHere })
  expect(ok.code).toBe(0)
  expect(ok.data.phones).toEqual(["iphone:main"])
  await expect(remoteCommand(new Output(true), [...args, "fifteen"], { ensureLocal: fakeLocal, phonesHere })).rejects.toThrow(
    /no phone "iphone:fifteen" on this computer/,
  )
})

test("remote connect saves verified client config, status reports it, and disconnect clears it", async () => {
  const connected = await runJson(["connect", "https://mac.tail999.ts.net/", "tok-123"], {
    checkHealth: async (url, token) => {
      expect(url).toBe("https://mac.tail999.ts.net")
      expect(token).toBe("tok-123")
      return { version: "0.2.5", pid: 1, schedules: false }
    },
  })
  expect(connected.code).toBe(0)
  expect(connected.data).toEqual({ ok: true, url: "https://mac.tail999.ts.net", version: "0.2.5", fingerprint: fingerprint("tok-123") })
  expect(readRemoteConfig().client).toEqual({ url: "https://mac.tail999.ts.net", token: "tok-123" })

  const status = await runJson(["status"], {
    checkHealth: async () => ({ version: "0.2.5", pid: 1, schedules: false }),
  })
  expect(status.code).toBe(0)
  expect(status.data.client).toEqual({
    connected: true,
    source: "config",
    url: "https://mac.tail999.ts.net",
    reachable: true,
    version: "0.2.5",
  })

  const disc = await runJson(["disconnect"])
  expect(disc.code).toBe(0)
  expect(disc.data.wasConnected).toBe(true)
  expect(readRemoteConfig().client).toBeUndefined()
})

test("remote add, list, allow and revoke manage the clients, by id, name or fingerprint", async () => {
  writeRemoteConfig({ host: { enabled: true, hosts: ["mac.tail999.ts.net"], url: "https://mac.tail999.ts.net", via: "tailscale" } })
  const added = await runJson(["add", "--name", "bot"])
  expect(added.data.client.scope).toBe("read")
  expect(added.data.client.fingerprint).toBe(fingerprint(added.data.token))
  await runJson(["add", "--name", "other"])

  const listed = await runJson(["list"])
  expect(listed.data.clients.map((c: { id: string; name: string }) => [c.id, c.name])).toEqual([["1", "bot"], ["2", "other"]])

  // No client named: each read-only one is asked about.
  const asked: string[] = []
  await runJson(["allow"], { confirm: async (q) => (asked.push(q), q.includes('"bot"')) })
  expect(asked.length).toBe(2)
  expect(readRemoteConfig().host?.clients?.map((c) => c.scope)).toEqual(["control", "read"])
  await runJson(["allow", added.data.client.fingerprint.toLowerCase(), "--read"])
  expect(readRemoteConfig().host?.clients?.[0]?.scope).toBe("read")

  await runJson(["revoke", "other"])
  expect(readRemoteConfig().host?.clients?.map((c) => c.id)).toEqual(["1"])
  await expect(remoteCommand(new Output(true), ["revoke", "9"])).rejects.toThrow(/no remote client "9"/)
})
