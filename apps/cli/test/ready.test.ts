import { afterAll, expect, spyOn, test } from "bun:test"
import { Connection } from "@manina/client"
import { Output } from "../src/output.ts"
import { wait } from "../src/phone.ts"

// `wait --ready` against a stand-in server whose iPhone is not mirroring for the first looks.
let left = 2
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    if (new URL(req.url).pathname !== "/phones/ready") return Response.json({ error: "no such thing" }, { status: 404 })
    if (left-- > 0) return Response.json({ error: "the iPhone is not mirroring: choose Manina", code: "not_mirroring" }, { status: 409 })
    return Response.json({ phone: "iphone:main", ready: true })
  },
})
afterAll(() => server.stop(true))

test("wait --ready waits until the phone can be used, saying once what it lacks; a phone not ready names it as the next command", async () => {
  const api = new Connection({ url: `http://127.0.0.1:${server.port}`, token: "test" })
  const printed = spyOn(console, "log").mockImplementation(() => {})
  const said = spyOn(console, "error").mockImplementation(() => {})
  try {
    await wait(api, new Output(false), ["--ready"], 0)
    expect(said.mock.calls.map((c) => String(c[0]))).toEqual(["waiting: the iPhone is not mirroring: choose Manina"])
    expect(String(printed.mock.calls[0]![0])).toContain("iphone:main is ready")
    // Not ready at the end: a JSON failure says what to run next.
    left = Infinity
    printed.mockClear()
    const out = new Output(true)
    await wait(api, out, ["--ready", "--timeout", "0.05"], 0).catch((error) => out.fail(error))
    expect(JSON.parse(String(printed.mock.calls[0]![0]))).toMatchObject({ status: "error", error: expect.stringContaining("still not ready") })
    out.fail(Object.assign(new Error("the iPhone is not mirroring"), { code: "not_mirroring" }))
    expect(JSON.parse(String(printed.mock.calls[1]![0])).next).toBe("manina wait --ready")
  } finally {
    printed.mockRestore()
    said.mockRestore()
  }
})
