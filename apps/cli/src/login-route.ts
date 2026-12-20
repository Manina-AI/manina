type Check = (url: string, options: RequestInit) => Promise<Response>

/** Only the public, first-party login page gets a routing hint. No callback parameters leave the terminal. */
export async function preferEmail(page: string, signal: AbortSignal, check: Check = fetch, limit = 1500): Promise<boolean> {
  const url = new URL(page)
  if (signal.aborted || url.origin !== "https://manina.ai" || url.pathname !== "/cli/login" ||
      url.searchParams.has("method") || !url.searchParams.get("kinds")?.split(",").includes("manina")) return false

  const stop = new AbortController()
  const options: RequestInit = { credentials: "omit", redirect: "error", signal: stop.signal }
  let reached = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let cancel: () => void = () => {}
  try {
    return await new Promise<boolean>((resolve) => {
      cancel = () => resolve(false)
      signal.addEventListener("abort", cancel, { once: true })
      timer = setTimeout(() => resolve(reached < 2), limit)
      const region = async () => {
        try {
          const response = await check("https://manina.ai/api/auth/config", options)
          if (response.ok && (await response.json() as { preferEmailLogin?: boolean }).preferEmailLogin === true) resolve(true)
        } catch {
          // A missing hint on its own says nothing about provider connectivity.
        }
      }
      const probe = async (address: string) => {
        try {
          // The discovery endpoint only serves GET. Stop after the response headers.
          const response = await check(address, options)
          void response.body?.cancel().catch(() => {})
          if (!response.ok) return resolve(true)
          reached++
        } catch {
          resolve(true)
        }
      }
      void Promise.all([
        region(),
        probe("https://apis.google.com/js/api.js"),
        probe("https://identitytoolkit.googleapis.com/$discovery/rest?version=v1"),
      ]).then(() => resolve(false))
    })
  } finally {
    clearTimeout(timer)
    signal.removeEventListener("abort", cancel)
    stop.abort()
  }
}
