import { expect, test } from "bun:test"
import type { Connection } from "@manina/client"
import type { AuthState } from "@manina/contracts"
import { auth, Cancelled } from "../src/auth.ts"
import { Output } from "../src/output.ts"

const state: AuthState = {
  providers: [
    { id: "manina", name: "Manina", method: "browser", connected: false },
    { id: "mine", name: "Mine", method: "key", connected: false },
  ],
  config: {},
}

test("login with no provider signs in to the Manina account, without asking which provider", async () => {
  const posts: string[] = []
  const account = { balanceMicroUsd: 0, freeCredit: null, freeCreditDeclined: true }
  const api = {
    get: async (path: string) => (path === "/auth" ? state : path === "/account" ? account : { state: "done", email: "a@b.c" }),
    post: async (path: string) => (posts.push(path), { state: "waiting", attempt: 1, url: "https://manina.ai/cli/login" }),
  } as unknown as Connection
  const log = console.log
  const said: string[] = []
  console.log = (text: string) => void said.push(text)
  try {
    await auth(api, new Output(true), ["login", "--no-browser"])
  } finally {
    console.log = log
  }
  expect(posts).toEqual(["/auth/manina/login"])
  expect(JSON.parse(said.at(-1)!).data).toEqual({ provider: "manina", email: "a@b.c", account, creditStatus: "insufficient" })
})

test("a flag only other providers take, with no provider named, does not start the Manina sign-in", async () => {
  const posts: string[] = []
  const api = { get: async () => state, post: async (path: string) => void posts.push(path) } as unknown as Connection
  const tty = process.stdin.isTTY
  process.stdin.isTTY = false
  try {
    await expect(auth(api, new Output(true), ["login", "--key", "k"])).rejects.toThrow("Pass a provider")
    await expect(auth(api, new Output(true), ["login", "--api", "https://example.com/v1", "--model", "m"])).rejects.toThrow("Pass a provider")
  } finally {
    process.stdin.isTTY = tty
  }
  expect(posts).toEqual([])
})

test("Ctrl-C while the browser sign-in is awaited stops the server's wait and ends as Cancelled", async () => {
  const deleted: string[] = []
  const api = {
    get: async (path: string) => (path === "/auth" ? state : { state: "waiting" }),
    post: async () => ({ state: "waiting", attempt: 7, url: "https://manina.ai/cli/login" }),
    delete: async (path: string) => void deleted.push(path),
  } as unknown as Connection
  const [log, error] = [console.log, console.error]
  console.log = console.error = () => {}
  try {
    const waiting = auth(api, new Output(true), ["login", "--no-browser"])
    await Bun.sleep(50)
    process.emit("SIGINT")
    await expect(waiting).rejects.toThrow(Cancelled)
  } finally {
    ;[console.log, console.error] = [log, error]
  }
  expect(deleted).toEqual(["/auth/manina/login?attempt=7"])
})
