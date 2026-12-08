import { expect, test } from "bun:test"
import { ServerError, type Connection } from "@manina/client"
import { diagnose, doctor, wrapped } from "../src/doctor.ts"
import { iphone } from "../src/iphone.ts"
import { Output } from "../src/output.ts"

// What `manina doctor` writes in a terminal: only the mark of each check has a color, and none when NO_COLOR is set.
test("doctor colors the mark of each check in a terminal, and nothing else", async () => {
  const answers: Record<string, unknown> = {
    "/devices": { devices: [{ platform: "iphone", id: "phone" }], problems: [] },
    "/iphone": { name: "main", receiver: "Manina", bluetooth: "powered on", paired: true, keyboard: true, mirroring: false, stage: "" },
    "/auth": { providers: [] },
  }
  const api = { get: async (path: string) => answers[path.split("?")[0]!] } as unknown as Connection
  const [error, tty, noColor] = [console.error, process.stderr.isTTY, process.env.NO_COLOR]
  const said: string[] = []
  console.error = (text: string) => void said.push(text)
  process.stderr.isTTY = true
  try {
    delete process.env.NO_COLOR
    expect(await doctor(new Output(false), async () => api)).toBe(1)
    process.env.NO_COLOR = "1"
    await doctor(new Output(false), async () => api)
  } finally {
    console.error = error
    process.stderr.isTTY = tty
    if (noColor === undefined) delete process.env.NO_COLOR
    else process.env.NO_COLOR = noColor
  }
  const [colored, plain] = said
  expect(colored).toContain("\x1b[32mok  \x1b[39m  server")
  expect(colored).toContain("\x1b[31mFAIL\x1b[39m  mirroring  off: there is no picture")
  expect(colored).toContain("\x1b[31mFAIL\x1b[39m  account    not signed in to Manina: no task can run")
  expect(plain).not.toContain("\x1b")
  expect(colored!.replace(/\x1b\[\d+m/g, "")).toBe(plain!)
})

test("a next step longer than the terminal is broken between words", () => {
  expect(wrapped("choose Screen Mirroring > Manina again", 16)).toEqual(["choose Screen", "Mirroring >", "Manina again"])
  expect(wrapped("one `manina-serve-stop` two", 8)).toEqual(["one", "`manina-serve-stop`", "two"])
  expect(wrapped("as it is", Infinity)).toEqual(["as it is"])
})

// The error-recovery review of 2026-12-08: offline, doctor said to sign in; with no balance, it said nowhere to top up.
test("doctor's account line says what is wrong: signed out, the balance unknown, or none left", async () => {
  const account = async (answer: () => unknown) => {
    const answers: Record<string, () => unknown> = {
      "/devices": () => ({ devices: [], problems: [] }),
      "/auth": () => ({ providers: [{ id: "manina", connected: true }] }),
      "/account": answer,
    }
    const api = { get: async (path: string) => answers[path.split("?")[0]!]!() } as unknown as Connection
    const checks = await diagnose(async () => api)
    const { saw, next } = checks.find((c) => c.name === "account")!
    return `${saw} → ${next}`
  }
  expect(await account(() => Promise.reject(new ServerError("Manina is unavailable right now (503)", 500, "account_unavailable")))).toBe(
    "signed in to Manina, balance unknown: Manina is unavailable right now (503) → check this computer's network, then run `manina doctor` again; the direct commands still work",
  )
  expect(await account(() => Promise.reject(new ServerError("signed out: run `manina login`", 409, "signed_out")))).toBe("signed out of Manina: no task can run → sign in: run `manina login`")
  expect(await account(() => ({ balanceMicroUsd: 0, freeCredit: null }))).toBe("signed in to Manina, $0.00 left: no task can run → top up at manina.ai/account; the direct commands still work")
})

test("iphone status, with a paired phone's mirroring off, says what to do on the phone", async () => {
  const status = { name: "main", receiver: "Manina", bluetooth: "powered on", paired: true, keyboard: true, mirroring: false, mirroringLost: "restart", stage: "", phoneIp: "192.168.1.9" }
  const api = { get: async () => ({ phones: [status] }) } as unknown as Connection
  const said: string[] = []
  const log = console.log
  console.log = (text: string) => void said.push(text)
  try {
    await iphone(api, new Output(false), ["status"])
  } finally {
    console.log = log
  }
  expect(said[0]).toContain(
    "Mirroring   off: the server restarted since it last mirrored\n            → on the iPhone: Control Centre → Screen Mirroring → Manina (needed again after every server restart; if the phone is locked or asleep, wake and unlock it first)",
  )
})
