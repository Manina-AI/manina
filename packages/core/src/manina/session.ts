import { randomBytes, timingSafeEqual } from "node:crypto"
import { unreachable } from "../failure.ts"
import { coded, codeOf } from "../stats.ts"
import { account as savedAccount, removeCredential, saveCredential, type AccountCredential, type Env } from "../auth.ts"

export class SignedOutError extends Error {
  constructor() {
    super("not signed in: run `manina login`")
  }
}

/**
 * Tokens good for an hour, by the sign-in they came from, for this process: each command makes its own Session
 * (resolveBrain), and without this every `find` asked for a new token first, a round trip before the model's.
 */
const issued = new Map<string, { token: string; expires: number }>()

/**
 * The signed-in Manina account: a refresh token from the sign-in page; tokens good for an hour come from it. Every
 * sign-in now hands over Manina's own session token, renewed only through manina.ai (`/api/auth/cli/refresh`), so
 * the CLI never needs Google's token service. A Google or Apple sign-in saved by an older version still holds a
 * Firebase refresh token: it is renewed through Google one last time and switched to a Manina session right then.
 */
export class Session {
  private idToken = ""
  private expires = 0
  private switchTried = false
  /** The token taken from the saved sign-in, kept there by a server or command before this one (`refused`). */
  private saved = ""

  constructor(private account: AccountCredential, private persist = true) {}

  /** Verify a new sign-in without touching the current account or its cache until the exchange finishes. */
  static async verify(account: AccountCredential, signal: AbortSignal): Promise<Session> {
    signal.throwIfAborted()
    const session = new Session(account, false)
    const token = await session.fresh(signal, true)
    signal.throwIfAborted()
    session.account = { ...session.account, access: token, expires: session.expires }
    saveCredential("manina", session.account)
    session.persist = true
    issued.set(session.key(), { token, expires: session.expires })
    return session
  }

  static load(): Session {
    const saved = savedAccount()
    if (!saved) throw new SignedOutError()
    return new Session(saved)
  }

  /** A session for tests: a fixed token against `api`, nothing read or saved. */
  static fake(api: string): Session {
    const s = new Session({ type: "oauth", refresh: "", access: "", expires: 0, env: { name: "test", site: "", api }, firebaseApiKey: "" }, false)
    s.idToken = "test"
    s.expires = Date.now() + 3600_000
    return s
  }

  get env(): Env {
    return this.account.env
  }

  get credential(): AccountCredential {
    return this.account
  }

  get email(): string | undefined {
    return this.account.email
  }

  /** A fresh ID token (or Manina access token), refreshed five minutes before it runs out. */
  async token(signal?: AbortSignal): Promise<string> {
    const key = this.key()
    const known = issued.get(key)
    if (!this.idToken && known && this.persist) [this.idToken, this.expires] = [known.token, known.expires]
    // A server started again (idled out, restarted, updated) has the last one's token, good for up to an hour.
    if (!this.idToken && this.account.access && this.persist) [this.idToken, this.expires, this.saved] = [this.account.access, this.account.expires, this.account.access]
    if (this.idToken && this.expires - Date.now() > 5 * 60_000) return this.idToken
    const token = await this.fresh(signal).catch((error) => {
      if (error instanceof SignedOutError) issued.delete(key)
      throw error
    })
    // Under the sign-in as it is now: a Firebase refresh may hand over a new refresh token, saved for the next Session.
    if (this.persist) issued.set(this.key(), { token, expires: this.expires })
    this.keep()
    return token
  }

  /**
   * The API refused `token`. One kept from before this process is let go, on disk too, and true is said: the caller
   * renews it (`token`) and asks once more (so does a call that was sent with it at the same time). Any other is
   * refused as before.
   */
  refused(token: string): boolean {
    if (!token || token !== this.saved) return false
    if (this.idToken === token) {
      ;[this.idToken, this.expires] = ["", 0]
      this.keep()
    }
    return true
  }

  /** The token kept with the saved sign-in (auth.json, 0600) for the next server or command, while that sign-in is still this one. */
  private keep() {
    this.account = { ...this.account, access: this.idToken, expires: this.expires }
    if (!this.persist) return
    const saved = savedAccount()
    if (saved?.refresh !== this.account.refresh || saved.env?.api !== this.account.env.api) return
    if (saved.access !== this.idToken) saveCredential("manina", { ...saved, access: this.idToken, expires: this.expires })
  }

  /**
   * Said when this computer cannot reach where this sign-in is renewed (the site; Google's token service only for a
   * Google or Apple sign-in saved by an older version): runs still start until the token in hand runs out, within the
   * hour, and then none does. Undefined when it is reachable, whatever it answers. The site is asked for its home
   * page: its renewal route takes a POST only, and every look (once a minute while the server is asked for the
   * account or the devices) was a request that route had to answer 404.
   */
  async renewal(signal: AbortSignal = AbortSignal.timeout(5000)): Promise<string | undefined> {
    const url = this.account.tokenKind === "manina" ? `${this.account.env.site}/` : "https://securetoken.googleapis.com/v1/token"
    try {
      await fetch(url, { method: "HEAD", signal })
      return undefined
    } catch (error) {
      const timedOut = (error as Error).name === "TimeoutError"
      const net = unreachable(error)
      if (!net && !timedOut) return undefined
      const host = new URL(url).host
      if (this.account.tokenKind !== "manina") return `the sign-in cannot be renewed: this computer could not reach ${host} (${net?.code ?? "no answer in 5 s"}), which this older sign-in still needs. ${RELOGIN}`
      return `the sign-in cannot be renewed: this computer could not reach ${host} (${net?.code ?? "no answer in 5 s"}), so no task starts once the current sign-in runs out, within the hour. Set a proxy that reaches ${host} (HTTPS_PROXY) for the Manina server, or check the network`
    }
  }

  private key(): string {
    return `${this.account.env.api}\n${this.account.refresh}`
  }

  private async fresh(signal?: AbortSignal, migrate = this.persist): Promise<string> {
    if (this.account.tokenKind === "manina") return this.maninaToken(signal)
    const res = await fetch(
      "https://securetoken.googleapis.com/v1/token?key=" + encodeURIComponent(this.account.firebaseApiKey),
      {
        method: "POST",
        body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: this.account.refresh }),
        signal,
      },
    ).catch((error) => {
      // Google's token service is out of reach from here: only a new sign-in (renewed through manina.ai) helps, so this
      // is said as it is, not as a network error to try again (no cause: callers would read it as one).
      const net = unreachable(error), timedOut = (error as Error).name === "TimeoutError"
      if (!net && !timedOut) throw error
      throw coded(new Error(`this older Google or Apple sign-in cannot be renewed: this computer could not reach securetoken.googleapis.com (${net?.code ?? "no answer"}). ${RELOGIN}`), "account_unavailable", "manina.session", { status: 0 })
    })
    // Revoked, or the account's password or sign-in providers changed.
    if ([400, 401, 403].includes(res.status)) throw new SignedOutError()
    const out = res.ok ? ((await res.json().catch(() => ({}))) as Record<string, string>) : {}
    if (!out.id_token) throw coded(new Error(`sign-in refresh failed (${res.status})`), "account_unavailable", "manina.session", { status: res.status })
    this.idToken = out.id_token
    this.expires = Date.now() + Number(out.expires_in || 0) * 1000
    if (out.refresh_token && out.refresh_token !== this.account.refresh) {
      this.account = { ...this.account, refresh: out.refresh_token }
      if (this.persist) saveCredential("manina", this.account)
    }
    return migrate ? (await this.switchToManina(signal)) ?? this.idToken : this.idToken
  }

  /**
   * A Google or Apple sign-in saved by an older version, just renewed through Google: trade the fresh ID token, once,
   * for Manina's own session, so every later renewal goes through manina.ai only. Any failure keeps the Google sign-in
   * as it is; the next renewal tries again.
   */
  private async switchToManina(signal?: AbortSignal): Promise<string | undefined> {
    if (this.switchTried) return undefined
    this.switchTried = true
    try {
      const res = await fetch(`${this.account.env.site}/api/auth/cli/firebase`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken: this.idToken }),
        signal,
      })
      if (!res.ok) return undefined
      const out = (await res.json()) as { sessionToken?: unknown; accessToken?: unknown; expiresAt?: unknown }
      if (typeof out.sessionToken !== "string" || !out.sessionToken || typeof out.accessToken !== "string" || typeof out.expiresAt !== "number") return undefined
      this.account = { ...this.account, refresh: out.sessionToken, firebaseApiKey: "", tokenKind: "manina" }
      if (this.persist) saveCredential("manina", this.account)
      this.idToken = out.accessToken
      this.expires = out.expiresAt * 1000
      return this.idToken
    } catch {
      return undefined
    }
  }

  /** Manina's own session token (every sign-in now) buys a one-hour access token at manina.ai. It does not rotate. */
  private async maninaToken(signal?: AbortSignal): Promise<string> {
    const res = await fetch(`${this.account.env.site}/api/auth/cli/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionToken: this.account.refresh }),
      signal,
    })
    if ([400, 401, 403].includes(res.status)) throw new SignedOutError()
    const out = res.ok ? ((await res.json().catch(() => ({}))) as { accessToken?: string; expiresIn?: number; expiresAt?: number }) : {}
    if (!out.accessToken) throw coded(new Error(`sign-in refresh failed (${res.status})`), "account_unavailable", "manina.session", { status: res.status })
    this.idToken = out.accessToken
    this.expires = out.expiresAt ? out.expiresAt * 1000 : Date.now() + Number(out.expiresIn || 0) * 1000
    return this.idToken
  }
}

/**
 * Sign in through the site's /cli/login page: once the person allows this computer there, the page posts the
 * session to a one-time server on 127.0.0.1. `open` shows the URL (a browser, or printed when there is none).
 */
export async function login(env: Env, open: (url: string) => void, signal?: AbortSignal): Promise<Session> {
  const state = randomBytes(24).toString("hex")
  let got!: (account: AccountCredential) => void
  const posted = new Promise<AccountCredential>((resolve) => (got = resolve))
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const refused = new Response("This sign-in link is not for this request.", { status: 400 })
      if (req.method !== "POST" || new URL(req.url).pathname !== "/callback") return refused
      const form = await req.formData().catch(() => undefined)
      const field = (name: string) => String(form?.get(name) ?? "")
      // Manina's own session token; a Firebase refresh token only from a site that predates it (switched on first renewal).
      const manina = field("token_kind") === "manina"
      const refresh = manina ? field("session_token") : field("refresh_token")
      if (!same(field("state"), state) || !refresh) return refused
      const account: AccountCredential = {
        type: "oauth",
        refresh,
        access: "",
        expires: 0,
        env,
        email: field("email") || undefined,
        firebaseApiKey: manina ? "" : field("api_key"),
        ...(manina ? { tokenKind: "manina" as const } : {}),
      }
      got(account)
      return new Response(
        `<!doctype html><meta charset="utf-8"><title>Manina</title><body style="font:16px system-ui;margin:15vh auto;max-width:28em;text-align:center"><h1>Checking sign-in</h1><p>Return to Manina to see whether sign-in succeeded. You can close this tab.</p>`,
        { status: 202, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
      )
    },
  })
  try {
    open(`${env.site}/cli/login?port=${server.port}&state=${state}&kinds=firebase,manina&from=cli`)
    const account = await Promise.race([
      posted,
      new Promise<never>((_, reject) => {
        const timer = setTimeout(
          () => reject(new Error("sign-in timed out after 10 minutes: run `manina login` again")),
          10 * 60_000,
        )
        timer.unref()
        signal?.addEventListener("abort", () => reject(signal.reason ?? new Error("stopped")), { once: true })
      }),
    ])
    // The browser has handed over the session. Verification needs a separate, shorter deadline.
    const timeout = AbortSignal.timeout(20_000)
    try {
      return await Session.verify(account, signal ? AbortSignal.any([signal, timeout]) : timeout)
    } catch (error) {
      if (signal?.aborted || error instanceof SignedOutError) throw error
      const failure = codeOf(error)
      if (failure && !failure.status && !timeout.aborted) throw error // The older sign-in already explains how to switch.
      const status = failure?.status
      const reason = timeout.aborted ? "no answer in 20 seconds" : status ? `HTTP ${status}` : "check this computer's connection"
      throw new Error(`could not verify sign-in (${reason}). Run \`manina login\` again`)
    }
  } finally {
    server.stop(true)
  }
}

const RELOGIN = "run `manina login` once; after that the sign-in is renewed through manina.ai only, never Google"

export function logout(): boolean {
  return removeCredential("manina")
}

function same(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)]
  return x.length === y.length && timingSafeEqual(x, y)
}
