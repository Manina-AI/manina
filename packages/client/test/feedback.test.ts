import { expect, test } from "bun:test"
import type { RunResult } from "@manina/contracts"
import { feedbackUrl } from "../src/feedback.ts"

const run = (steps: number): RunResult => ({
  id: "61fa92e3-a192-470b-8b06-25764e9ed4f3",
  at: "2026-12-08T07:53:04Z",
  goal: "Turn on Wi-Fi",
  phone: "iPhone (iPhone16,2)",
  local: "iphone:Anna's",
  planner: "auto",
  plan: "1. Open Settings\n2. Tap Wi-Fi",
  status: "max_steps",
  failure: "max_steps",
  seconds: 61,
  steps: Array.from({ length: steps }, (_, i) => ({ n: i + 1, op: "TAP", text: `Wi-Fi switch number ${i + 1} on the settings page`, capture_ms: 100, act_ms: 100 })),
})

test("an explicit public issue URL carries no task or feedback data", () => {
  const url = new URL(feedbackUrl(run(3), { version: "1.2.3", os: "test", words: "private" }))
  expect(url.href).toBe("https://github.com/Manina-AI/manina/issues/new?labels=feedback")
})

test("the SDK checks local delivery even when the caller supplies no request ID", async () => {
  const { Connection, Session } = await import("../src/index.ts")
  let make: (id: string) => string
  const draft = { words: 'a quoted "key": sample', about: "sample", logLines: 0, screenshot: false }
  const stand = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(req) {
      const { feedback_id } = await req.json() as { feedback_id: string }
      return new Response(make(feedback_id), { headers: { "Content-Type": "application/json" } })
    },
  })
  const api = new Connection({ url: `http://127.0.0.1:${stand.port}`, token: "test" })
  const opened: string[] = []
  const session = new Session(api, { version: "test", os: "test", open: (url) => void opened.push(url) })
  const send = () => api.post("/feedback", { send: true, words: "sample" })
  try {
    const valid = (id: string) => ({ via: "feedback", id })
    const replies: ((id: string) => string)[] = [
      (id) => JSON.stringify({ sent: valid(id) }),
      (id) => JSON.stringify({ draft, sent: { id } }),
      (id) => JSON.stringify({ draft, sent: { id, via: "report" } }),
      () => JSON.stringify({ draft, sent: { via: "github", why: "private" } }),
      (id) => JSON.stringify({ draft, sent: { ...valid(id), stored: false } }),
      (id) => JSON.stringify({ draft, sent: valid(id), ok: false }),
      () => JSON.stringify({ draft, sent: valid(crypto.randomUUID()) }),
      (id) => `{"draft":${JSON.stringify(draft)},"sent":null,"sent":${JSON.stringify(valid(id))}}`,
      (id) => `{"draft":${JSON.stringify(draft)},"sent":{"via":"github","via":"feedback","id":"${id}"}}`,
    ]
    for (const reply of replies) {
      make = reply
      await expect(send()).rejects.toThrow("support@manina.ai")
      await expect(session.sendFeedback(undefined, "sample")).rejects.toThrow("support@manina.ai")
    }
    make = (id) => JSON.stringify({ draft, sent: valid(id) })
    await expect(api.post("/feedback", { words: "sample" })).rejects.toThrow("support@manina.ai")
    expect((await send()).sent.id).toMatch(/^[a-f0-9-]{36}$/)
    expect((await session.sendFeedback(undefined, "sample")).url).toBeUndefined()
    expect(opened).toEqual([])
  } finally {
    stand.stop(true)
  }
})
