import { randomBytes, timingSafeEqual } from "node:crypto"
import { credential, removeCredential, saveCredential, type Credential, type Env } from "../auth.ts"

type Account = Extract<Credential, { type: "account" }>

export class SignedOutError extends Error {
  constructor() {
    super("not signed in: run `manina auth login manina`")
  }
}

/** The signed-in Manina account: a Firebase refresh token from the sign-in page; ID tokens (1 h) come from it. */
export class Session {
  private idToken = ""
  private expires = 0

  constructor(private account: Account, private persist = true) {}

  static load(): Session {
    const saved = credential("manina")
    if (saved?.type !== "account" || !saved.refreshToken) throw new SignedOutError()
    return new Session(saved)
  }

  /** A session for tests: a fixed token against `api`, nothing read or saved. */
  static fake(api: string): Session {
    const s = new Session({ type: "account", env: { name: "test", site: "", api }, firebaseApiKey: "", refreshToken: "" }, false)
    s.idToken = "test"
    s.expires = Date.now() + 3600_000
    return s
  }

  get env(): Env {
    return this.account.env
  }

  get email(): string | undefined {
    return this.account.email
  }

  /** A fresh ID token, refreshed five minutes before it runs out. */
  async token(signal?: AbortSignal): Promise<string> {
    if (this.idToken && this.expires - Date.now() > 5 * 60_000) return this.idToken
    const res = await fetch(
      "https://securetoken.googleapis.com/v1/token?key=" + encodeURIComponent(this.account.firebaseApiKey),
      {
        method: "POST",
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: this.account.refreshToken }),
        signal,
      },
    )
    // Revoked, or the account's password or sign-in providers changed.
    if ([400, 401, 403].includes(res.status)) throw new SignedOutError()
    const out = res.ok ? ((await res.json().catch(() => ({}))) as Record<string, string>) : {}
    if (!out.id_token) throw new Error(`sign-in refresh failed (${res.status})`)
    this.idToken = out.id_token
    this.expires = Date.now() + Number(out.expires_in || 0) * 1000
    if (out.refresh_token && out.refresh_token !== this.account.refreshToken) {
      this.account = { ...this.account, refreshToken: out.refresh_token }
      if (this.persist) saveCredential("manina", this.account)
    }
    return this.idToken
  }
}

/**
 * Sign in through the site's /cli/login page: once the person allows this computer there, the page posts the
 * session to a one-time server on 127.0.0.1. `open` shows the URL (a browser, or printed when there is none).
 */
export async function login(env: Env, open: (url: string) => void, signal?: AbortSignal): Promise<Session> {
  const state = randomBytes(24).toString("hex")
  let got!: (account: Account) => void
  const posted = new Promise<Account>((resolve) => (got = resolve))
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const refused = new Response("This sign-in link is not for this request.", { status: 400 })
      if (req.method !== "POST" || new URL(req.url).pathname !== "/callback") return refused
      const form = await req.formData().catch(() => undefined)
      const field = (name: string) => String(form?.get(name) ?? "")
      if (!same(field("state"), state) || !field("refresh_token")) return refused
      const account: Account = {
        type: "account",
        env,
        email: field("email") || undefined,
        firebaseApiKey: field("api_key"),
        refreshToken: field("refresh_token"),
      }
      got(account)
      return new Response(
        `<!doctype html><meta charset="utf-8"><title>Manina</title><body style="font:16px system-ui;margin:15vh auto;max-width:28em;text-align:center"><h1>Signed in</h1><p>Manina is signed in as ${escape(account.email ?? "")}. You can close this tab.</p>`,
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      )
    },
  })
  try {
    open(`${env.site}/cli/login?port=${server.port}&state=${state}`)
    const account = await Promise.race([
      posted,
      new Promise<never>((_, reject) => {
        const timer = setTimeout(
          () => reject(new Error("sign-in timed out after 10 minutes: run `manina auth login manina` again")),
          10 * 60_000,
        )
        timer.unref()
        signal?.addEventListener("abort", () => reject(signal.reason ?? new Error("stopped")), { once: true })
      }),
    ])
    const session = new Session(account)
    await session.token(signal)
    saveCredential("manina", account)
    return session
  } finally {
    server.stop(true)
  }
}

export function logout(): boolean {
  return removeCredential("manina")
}

function same(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)]
  return x.length === y.length && timingSafeEqual(x, y)
}

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
}
