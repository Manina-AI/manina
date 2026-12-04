import { expect, test } from "bun:test"
import type { Connection } from "@manina/client"
import { Output } from "../src/output.ts"
import { history, intents } from "../src/tasks.ts"

/** A server with no intents and no runs, which keeps what is put. */
function server() {
  const put: unknown[] = []
  const api = {
    get: async (path: string) => (path === "/intents" ? { kind: "local", intents: [] } : { runs: [] }),
    put: async (_path: string, body: any) => (put.push(body), { intent: { ...body, id: "i1" } }),
  }
  return { api: api as unknown as Connection, put }
}

// "--platform ios" was saved, and a scheduled intent then failed at each run with `unknown phone "ios"`.
test("intents add takes only a phone the runs can use", async () => {
  const { api, put } = server()
  const out = new Output(true)
  expect(intents(api, out, ["add", "n", "goal", "--platform", "ios"])).rejects.toThrow('--platform takes any, android, android:SERIAL or iphone, not "ios"')
  for (const platform of ["any", "iphone", "android", "android:R5CT"]) await intents(api, out, ["add", "n", "goal", "--platform", platform])
  expect(put.map((body: any) => body.platform)).toEqual(["any", "iphone", "android", "android:R5CT"])
})

test("with no runs, history show says so", async () => {
  expect(history(server().api, new Output(true), ["show", "latest"])).rejects.toThrow("no runs yet")
})
