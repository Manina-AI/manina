import { expect, test } from "bun:test"
import type { Connection } from "@manina/client"
import { doctor, wrapped } from "../src/doctor.ts"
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
