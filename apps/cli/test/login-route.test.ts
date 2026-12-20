import { expect, test } from "bun:test"
import { preferEmail } from "../src/login-route.ts"

const page = "https://manina.ai/cli/login?port=1234&state=test&kinds=firebase,manina&from=cli"
const pending = () => new Promise<Response>(() => {})

test("the site can choose email without waiting for the provider or sending callback details", async () => {
  const requests: string[] = []
  const check = async (url: string, options: RequestInit) => {
    const target = new URL(url)
    expect(options.credentials).toBe("omit")
    expect(options.redirect).toBe("error")
    requests.push(url)
    return target.hostname === "manina.ai" ? Response.json({ preferEmailLogin: true }) : pending()
  }
  expect(await preferEmail(page, new AbortController().signal, check)).toBe(true)
  expect(requests).toContain("https://manina.ai/api/auth/config")
  expect(requests.length).toBe(3)
  expect(requests.some((url) => /state=|port=|kinds=/.test(url))).toBe(false)
}, 800)

test("healthy providers keep the normal page, failed or stalled providers switch once", async () => {
  for (const condition of ["ok", "error", "slow", "missing-config"]) {
    const result = await preferEmail(page, new AbortController().signal, async (url) => {
      if (url.startsWith("https://manina.ai/")) return condition === "missing-config" ? pending() : Response.json({ preferEmailLogin: false })
      if (condition === "slow") return pending()
      return new Response(null, { status: condition === "error" ? 503 : 200 })
    }, 25)
    expect(result).toBe(["error", "slow"].includes(condition))
  }
})

test("explicit methods, custom sites, incompatible pages and cancellation never trigger a switch", async () => {
  let count = 0
  const check = () => { count++; return pending() }
  const stop = new AbortController()
  for (const url of [page + "&method=oauth", page + "&method=email", page.replace("manina.ai", "example.org"), page.replace(",manina", "")]) {
    expect(await preferEmail(url, stop.signal, check)).toBe(false)
  }
  expect(count).toBe(0)
  const choice = preferEmail(page, stop.signal, check)
  stop.abort()
  expect(await choice).toBe(false)
}, 800)
